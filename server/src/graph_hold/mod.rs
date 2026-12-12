//! Held graph results (board Graph087, frames 2 and 17 to 20; decisions D2, D3, D18, D20, D22).
//!
//! A graph query that streams (`routes::graph_stream`) and reads more than `HOLD_FROM_NODES`
//! nodes or `HOLD_FROM_EDGES` edges does not send its result to the browser: the server that read
//! it keeps it in memory, and the browser asks it for groups, single groups and search hits
//! (`groups`, `routes::graph_results`). A held result
//!
//! - lives only in this process's memory: never on disk, in a backup or a log;
//! - belongs to the person who read it in their organization (or to one public link and panel,
//!   for all its visitors), and every request checks that again, together with the right that let
//!   it be read: `datasources:query` on its sources for a free query, reading the dashboard for a
//!   panel's stored query, the link's creator's current rights for a public link;
//! - is dropped `graph.hold_idle_minutes` after its last access, when its owner holds more than
//!   `graph.hold_max_per_person` (the oldest goes), when its owner releases it or a new read
//!   that replaces it ends well (a failed or stopped one keeps it), or when the right to read it
//!   is gone;
//! - counts its memory against `graph.hold_max_server_bytes`; a full server refuses the next read
//!   instead of waiting (`graph.hold_busy`).
//!
//! Its id carries a tag of the server process that read it. With several Kalzit servers behind a
//! load balancer, a request for a result that another server (or an earlier run of this one)
//! holds answers `graph.result_gone` with `cause: elsewhere`, and the UI reads again (D22).

pub mod frozen;
pub mod groups;
pub mod rows;
pub mod saved;
pub mod share;
pub mod tap;

use std::collections::HashMap;
use std::sync::atomic::{AtomicI64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, Weak};

use base64::Engine;
use sha2::{Digest, Sha256};

use crate::app::AppState;
use crate::datasources::frame::{Loan, ResponseBudget, string_size};
use crate::datasources::graph::{edge_size, node_size};
use crate::error::{ApiError, ApiResult};
use crate::locks::MutexExt;
use crate::shapes::GraphSet;

/// Up to this many nodes and edges a streamed result goes to the browser whole, as before (D3).
pub const HOLD_FROM_NODES: usize = 5_000;
pub const HOLD_FROM_EDGES: usize = 20_000;

pub const SETTING_MAX_NODES: &str = "graph.hold_max_nodes";
pub const SETTING_MAX_EDGES: &str = "graph.hold_max_edges";
pub const SETTING_MAX_RESULT_BYTES: &str = "graph.hold_max_result_bytes";
pub const SETTING_MAX_PER_PERSON: &str = "graph.hold_max_per_person";
pub const SETTING_IDLE_MINUTES: &str = "graph.hold_idle_minutes";
pub const SETTING_MAX_SERVER_BYTES: &str = "graph.hold_max_server_bytes";

/// The defaults of the settings (D20) and the most an admin may set.
pub const DEFAULT_MAX_NODES: usize = 100_000;
pub const MAX_NODES_CEILING: usize = 1_000_000;
pub const DEFAULT_MAX_EDGES: usize = 500_000;
pub const MAX_EDGES_CEILING: usize = 5_000_000;
pub const DEFAULT_MAX_RESULT_BYTES: usize = 512_000_000;
pub const MAX_RESULT_BYTES_CEILING: usize = 16_000_000_000;
pub const DEFAULT_MAX_PER_PERSON: usize = 3;
pub const MAX_PER_PERSON_CEILING: usize = 20;
pub const DEFAULT_IDLE_MINUTES: u64 = 15;
pub const IDLE_MINUTES_CEILING: u64 = 240;
pub const DEFAULT_MAX_SERVER_BYTES: usize = 2_000_000_000;
pub const MAX_SERVER_BYTES_CEILING: usize = 256_000_000_000;

/// Panels one held result is shared with at most, besides the one that read it.
const MAX_VIEWS: usize = 100;
/// Community and component levels one held result keeps worked out (board Graph087, frame 5: at
/// most 3 levels, and a person tries another one now and then).
pub const MAX_PARTITIONS: usize = 4;

/// How often expired results are dropped even when nobody asks for them.
const SWEEP_EVERY: std::time::Duration = std::time::Duration::from_secs(60);

/// The hold limits in effect for an organization: the server's, or the organization's where it set
/// a lower one. The memory of the whole server is the server's alone.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HoldLimits {
    pub max_nodes: usize,
    pub max_edges: usize,
    pub max_result_bytes: usize,
    pub max_per_person: usize,
    pub idle_ms: i64,
    pub max_server_bytes: usize,
}

impl Default for HoldLimits {
    fn default() -> Self {
        Self {
            max_nodes: DEFAULT_MAX_NODES,
            max_edges: DEFAULT_MAX_EDGES,
            max_result_bytes: DEFAULT_MAX_RESULT_BYTES,
            max_per_person: DEFAULT_MAX_PER_PERSON,
            idle_ms: (DEFAULT_IDLE_MINUTES * 60_000) as i64,
            max_server_bytes: DEFAULT_MAX_SERVER_BYTES,
        }
    }
}

impl HoldLimits {
    pub async fn load(state: &AppState, org_id: &str) -> ApiResult<Self> {
        let get = |key: &'static str, ceiling: u64| async move {
            let server = crate::settings::get(state, key).await?.as_u64().unwrap_or(1).clamp(1, ceiling);
            let own = crate::settings::get_org(state, org_id, key).await?.as_u64();
            Ok::<u64, ApiError>(own.map_or(server, |own| own.clamp(1, server)))
        };
        let size = |v: u64| usize::try_from(v).unwrap_or(usize::MAX);
        let server_bytes = crate::settings::get(state, SETTING_MAX_SERVER_BYTES).await?.as_u64().unwrap_or(1);
        Ok(Self {
            max_nodes: size(get(SETTING_MAX_NODES, MAX_NODES_CEILING as u64).await?),
            max_edges: size(get(SETTING_MAX_EDGES, MAX_EDGES_CEILING as u64).await?),
            max_result_bytes: size(get(SETTING_MAX_RESULT_BYTES, MAX_RESULT_BYTES_CEILING as u64).await?),
            max_per_person: size(get(SETTING_MAX_PER_PERSON, MAX_PER_PERSON_CEILING as u64).await?),
            idle_ms: (get(SETTING_IDLE_MINUTES, IDLE_MINUTES_CEILING).await? * 60_000) as i64,
            max_server_bytes: size(server_bytes.clamp(1, MAX_SERVER_BYTES_CEILING as u64)),
        })
    }

    /// What a streamed query may read under these limits.
    pub fn caps(&self) -> tap::Caps {
        tap::Caps {
            max_nodes: self.max_nodes,
            max_edges: self.max_edges,
            max_bytes: self.max_result_bytes,
            server_bytes: self.max_server_bytes,
        }
    }
}

/// Who a held result belongs to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Owner {
    /// The person who read it, in the organization they read it in.
    Person { org_id: String, user_id: String },
    /// One public link's panel, for all its visitors (D18).
    Link { org_id: String, link_id: String, panel_id: String },
}

/// What let the owner read the result, checked again on every request.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Origin {
    /// A free query: `datasources:query` on each of these sources.
    Free { sources: Vec<String> },
    /// A panel's stored query: reading the dashboard, and the panel still being there.
    Panel { dashboard_id: String, panel_id: String },
    /// A public link's panel: the link working with its creator's rights; `key` names the stored
    /// content, values and range it ran with, so the next visitor's same request reuses it.
    Link { key: String },
}

/// Ids, degrees and edge ends by position, for grouping, opening and searching.
pub struct Index {
    pub by_id: HashMap<String, u32>,
    pub degree: Vec<u32>,
    /// The positions of each edge's ends; `u32::MAX` for an end that is not among the nodes.
    pub ends: Vec<(u32, u32)>,
}

impl Index {
    fn of(graph: &GraphSet) -> Self {
        let mut by_id = HashMap::with_capacity(graph.nodes.len());
        for (i, n) in graph.nodes.iter().enumerate() {
            by_id.entry(n.id.clone()).or_insert(i as u32);
        }
        let mut degree = vec![0u32; graph.nodes.len()];
        let ends: Vec<(u32, u32)> = graph
            .edges
            .iter()
            .map(|e| {
                let at = |id: &str| by_id.get(id).copied().unwrap_or(u32::MAX);
                (at(&e.from), at(&e.to))
            })
            .collect();
        for &(a, b) in &ends {
            for end in [a, b] {
                if let Some(d) = degree.get_mut(end as usize) {
                    *d = d.saturating_add(1);
                }
            }
        }
        Self { by_id, degree, ends }
    }

    fn size(&self) -> usize {
        self.by_id.keys().map(|k| string_size(k) + 16).sum::<usize>() + self.degree.len() * 4 + self.ends.len() * 8
    }
}

/// One held result.
pub struct Held {
    pub id: String,
    /// The query of its request it answers.
    pub ref_id: String,
    pub owner: Owner,
    pub origin: Origin,
    pub graph: GraphSet,
    pub index: Index,
    /// The memory it takes, counted like a query's answer (`datasources::graph`).
    pub bytes: usize,
    /// False when the read ended early (the request closed or the source's time ran out). A
    /// result cut at a limit is complete as read; its `graph.truncated` says where it was cut.
    pub complete: bool,
    /// When it was read (the wall clock) and how long that took.
    pub read_at_ms: i64,
    pub read_ms: u64,
    /// The data source its query read, where community levels may run in its library (D10);
    /// `None` for a public link's result, whose levels run here.
    pub source: Option<String>,
    /// What a panel's result was read for (`request_key`): a snapshot keeps the levels worked
    /// out on it only for the same range and values.
    pub request: Option<String>,
    /// The community and component levels worked out on it, by `Level::partition_key`, at most
    /// `MAX_PARTITIONS`; 4 bytes per node each, counted in `bytes` from the start.
    partitions: Mutex<Vec<(String, Arc<groups::Partition>)>>,
    /// Held while a level's partition is worked out, so a second request waits for it instead of
    /// working it out again.
    pub computing: tokio::sync::Mutex<()>,
    idle_ms: i64,
    created: i64,
    /// The order it was held in, for the oldest of a person when the clock stands still.
    seq: u64,
    last_access: AtomicI64,
    /// Other panels of the dashboard that show it (`share`): a panel's result may be read with
    /// the right to any of them.
    views: Mutex<Vec<String>>,
}

impl Held {
    /// A result to hold; `complete` says whether the read ended on its own.
    pub fn new(
        id: String,
        ref_id: String,
        owner: Owner,
        origin: Origin,
        graph: GraphSet,
        complete: bool,
        read_ms: u64,
    ) -> Self {
        let index = Index::of(&graph);
        // The room its partitions may take is counted from the start (`MAX_PARTITIONS`).
        let bytes = graph_size(&graph) + index.size() + MAX_PARTITIONS * graph.nodes.len() * 4;
        Self {
            id,
            ref_id,
            owner,
            origin,
            graph,
            index,
            bytes,
            complete,
            read_at_ms: 0,
            read_ms,
            source: None,
            request: None,
            partitions: Mutex::default(),
            computing: tokio::sync::Mutex::new(()),
            idle_ms: 0,
            created: 0,
            seq: 0,
            last_access: AtomicI64::new(0),
            views: Mutex::default(),
        }
    }

    /// Adds a panel that shows this result too (`share`).
    pub fn add_view(&self, panel_id: &str) {
        let mut views = self.views.lock_or_recover();
        if views.len() < MAX_VIEWS && !views.iter().any(|v| v == panel_id) {
            views.push(panel_id.to_string());
        }
    }

    /// The other panels that show it.
    pub fn views(&self) -> Vec<String> {
        self.views.lock_or_recover().clone()
    }

    /// The data source its query read (`source`).
    pub fn with_source(mut self, source: Option<String>) -> Self {
        self.source = source;
        self
    }

    /// What it was read for (`request`).
    pub fn with_request(mut self, request: Option<String>) -> Self {
        self.request = request;
        self
    }

    /// A level's partition worked out before.
    pub fn partition(&self, key: &str) -> Option<Arc<groups::Partition>> {
        self.partitions.lock_or_recover().iter().find(|(k, _)| k == key).map(|(_, p)| p.clone())
    }

    /// Keeps a level's partition; the oldest goes beyond `MAX_PARTITIONS`.
    pub fn keep_partition(&self, key: String, part: Arc<groups::Partition>) {
        let mut kept = self.partitions.lock_or_recover();
        kept.retain(|(k, _)| *k != key);
        if kept.len() >= MAX_PARTITIONS {
            kept.remove(0);
        }
        kept.push((key, part));
    }

    /// Milliseconds until it is dropped when nobody asks for it, at `now` (the monotonic clock).
    pub fn expires_in_ms(&self, now: i64) -> i64 {
        (self.last_access.load(Ordering::Relaxed) + self.idle_ms - now).max(0)
    }

    fn expired(&self, now: i64) -> bool {
        now - self.last_access.load(Ordering::Relaxed) >= self.idle_ms
    }
}

/// What a panel's query is read for: what the panel reads (its kind, queries, steps and time
/// overrides), its range and the values of the dashboard's variables
/// (`sharing::current_variables`), as one key.
pub fn request_key(
    panel: &crate::dashboards::model::Panel,
    range: &crate::shapes::TimeRange,
    variables: &std::collections::BTreeMap<String, serde_json::Value>,
) -> String {
    use sha2::Digest;
    let reads = (&panel.kind, &panel.targets, &panel.transformations, &panel.time_from, &panel.time_shift);
    let content = serde_json::to_vec(&(reads, range.from, range.to, variables)).unwrap_or_default();
    hex::encode(sha2::Sha256::digest(&content))
}

/// The memory a graph takes, as `GraphBuilder` counts it while reading.
pub fn graph_size(graph: &GraphSet) -> usize {
    graph.nodes.iter().map(node_size).sum::<usize>()
        + graph.edges.iter().map(edge_size).sum::<usize>()
        + graph.suggested.iter().flatten().map(edge_size).sum::<usize>()
        + graph
            .paths
            .iter()
            .flatten()
            .map(|p| std::mem::size_of_val(p) + p.nodes.iter().chain(&p.edges).map(string_size).sum::<usize>())
            .sum::<usize>()
}

/// Why a held result is not there.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Gone {
    /// Expired, released, never there, or someone else's: all look the same.
    Gone,
    /// Read by another server, or by an earlier run of this one (D22).
    Elsewhere,
    /// Its owner lost the right that let them read it; it was released (frame 17).
    Rights,
}

impl Gone {
    pub fn error(self) -> ApiError {
        let cause = match self {
            Gone::Gone => "gone",
            Gone::Elsewhere => "elsewhere",
            Gone::Rights => "rights",
        };
        ApiError::not_found().because("graph.result_gone").param("cause", cause)
    }
}

/// The memory for held results is full (`graph.hold_max_server_bytes`).
pub fn busy() -> ApiError {
    ApiError::new(
        axum::http::StatusCode::SERVICE_UNAVAILABLE,
        "busy",
        "the memory for held graph results is full; try again later",
    )
    .because("graph.hold_busy")
}

/// Public links hold at most this part of `graph.hold_max_server_bytes` together (a quarter).
const PUBLIC_SHARE: usize = 4;

#[derive(Default)]
struct Inner {
    entries: HashMap<String, Arc<Held>>,
    used: usize,
    next_seq: u64,
    /// `graph.hold_max_server_bytes` as last seen, and the bytes of it still free: held results
    /// and the reads of streamed graph queries (`reading_budget`) both draw from it. One counter
    /// for the life of the server, since running reads give their bytes back to the one they drew
    /// from.
    limit: usize,
    free: Arc<AtomicUsize>,
    /// What a lowered limit still takes from `free` once reads give their bytes back.
    owed: usize,
    /// The held results whose memory is lent to the reads that stand in for them (`lend`), one
    /// loan per result, shared by all such reads.
    loans: HashMap<String, Weak<Loan>>,
}

impl Inner {
    /// Follows a changed server limit by the difference: a raised one frees more, a lowered one
    /// takes what is free now and the rest as reads and results give their bytes back.
    fn sync(&mut self, limit: usize) {
        if limit > self.limit {
            let more = limit - self.limit;
            let paid = more.min(self.owed);
            self.owed -= paid;
            self.free.fetch_add(more - paid, Ordering::SeqCst);
        } else {
            self.owed += self.limit - limit;
        }
        self.limit = limit;
        let mut left = self.free.load(Ordering::SeqCst);
        while self.owed > 0 && left > 0 {
            let pay = left.min(self.owed);
            match self.free.compare_exchange_weak(left, left - pay, Ordering::SeqCst, Ordering::SeqCst) {
                Ok(_) => {
                    self.owed -= pay;
                    left -= pay;
                }
                Err(now) => left = now,
            }
        }
    }
}

/// Takes `bytes` from `free`; false (and nothing taken) when not enough is left.
fn take(free: &AtomicUsize, bytes: usize) -> bool {
    // A compare-exchange loop, as `datasources::frame` reserves: `fetch_update` is deprecated
    // under another name on newer toolchains.
    let mut left = free.load(Ordering::SeqCst);
    loop {
        let Some(rest) = left.checked_sub(bytes) else { return false };
        match free.compare_exchange_weak(left, rest, Ordering::SeqCst, Ordering::SeqCst) {
            Ok(_) => return true,
            Err(now) => left = now,
        }
    }
}

/// The held results of this server process.
pub struct HeldResults {
    /// The first characters of a hash of this process's cluster id: in every result id.
    tag: String,
    inner: Mutex<Inner>,
    /// Reads shared by the panels of a dashboard (`share`).
    pub shares: Arc<share::Shares>,
}

impl HeldResults {
    pub fn new(instance_id: &str) -> Self {
        let tag = hex::encode(Sha256::digest(instance_id.as_bytes()))[..8].to_string();
        Self { tag, inner: Mutex::default(), shares: Arc::default() }
    }

    /// A new result id: `r_<server tag>_<random>`, long and random, but never the key to it.
    pub fn new_id(&self) -> String {
        let random = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(rand::random::<[u8; 16]>());
        format!("r_{}_{random}", self.tag)
    }

    fn is_ours(&self, id: &str) -> bool {
        id.strip_prefix("r_").and_then(|rest| rest.split_once('_')).is_some_and(|(tag, _)| tag == self.tag)
    }

    /// Whether another result may be read now: the server's memory for held and reading results
    /// is not full.
    pub fn has_room(&self, limits: &HoldLimits, now: i64) -> bool {
        self.has_room_replacing(limits, now, None)
    }

    /// Like `has_room`, with the memory of `replaces` (the result the new read stands in for,
    /// released once the new one is held) counted as free.
    pub fn has_room_replacing(&self, limits: &HoldLimits, now: i64, replaces: Option<&str>) -> bool {
        let mut inner = self.inner.lock_or_recover();
        inner.sync(limits.max_server_bytes);
        sweep(&mut inner, now);
        // What the reads standing in for it borrowed already is not free any more.
        let freed = replaces.map_or(0, |id| freed_by(&inner, id));
        inner.free.load(Ordering::SeqCst).saturating_add(freed) > 0
    }

    /// The memory of the held result `id`, lent to the reads that stand in for it until it is
    /// released (`Loan`): `has_room_replacing` admits such a read on it, so its budget may draw
    /// on it too. One loan per result, shared by all reads that replace it; `None` when it is not
    /// held.
    pub fn lend(&self, id: &str) -> Option<Arc<Loan>> {
        let mut inner = self.inner.lock_or_recover();
        let bytes = inner.entries.get(id)?.bytes;
        inner.loans.retain(|_, loan| loan.strong_count() > 0);
        if let Some(loan) = inner.loans.get(id).and_then(Weak::upgrade) {
            return Some(loan);
        }
        let loan = Arc::new(Loan::new(bytes));
        inner.loans.insert(id.to_string(), Arc::downgrade(&loan));
        Some(loan)
    }

    /// The budget of one graph query of a stream: up to `caps.max_bytes`, drawn from the memory
    /// for held results while it reads (not from the in-flight pool of other answers), so reads
    /// and held results together stay within `graph.hold_max_server_bytes`. What a read drew goes
    /// back when its answer is dropped; holding it then takes its bytes again (`insert`). A read
    /// that replaces a held result draws on that result's memory (`loan`) once the rest is taken.
    pub fn reading_budget(&self, caps: &tap::Caps, loan: Option<Arc<Loan>>) -> ResponseBudget {
        let mut inner = self.inner.lock_or_recover();
        inner.sync(caps.server_bytes);
        ResponseBudget::within_lent(caps.max_bytes, inner.free.clone(), loan)
    }

    /// Holds `held` from `now` (the monotonic clock; `read_at_ms` the wall clock). A person's
    /// oldest results make room for the new one beyond `max_per_person`; a public link's panel
    /// keeps one. `busy` when the server's memory for held results is full.
    pub fn insert(&self, held: Held, limits: &HoldLimits, now: i64, read_at_ms: i64) -> ApiResult<Arc<Held>> {
        self.insert_replacing(held, limits, now, read_at_ms, None)
    }

    /// Like `insert`, and `replaces` (an earlier result of the same person the new one stands in
    /// for) goes first: it makes room before any older result does, and it goes with the new one.
    pub fn insert_replacing(
        &self,
        held: Held,
        limits: &HoldLimits,
        now: i64,
        read_at_ms: i64,
        replaces: Option<&str>,
    ) -> ApiResult<Arc<Held>> {
        self.insert_with(held, limits, now, read_at_ms, replaces, None)
    }

    /// Like `insert`, and `spare` (an earlier result of the same person a view still shows) does
    /// not go for the new one, even beyond `max_per_person`: what a stopped read that was to
    /// replace it kept.
    pub fn insert_sparing(
        &self,
        held: Held,
        limits: &HoldLimits,
        now: i64,
        read_at_ms: i64,
        spare: Option<&str>,
    ) -> ApiResult<Arc<Held>> {
        self.insert_with(held, limits, now, read_at_ms, None, spare)
    }

    fn insert_with(
        &self,
        mut held: Held,
        limits: &HoldLimits,
        now: i64,
        read_at_ms: i64,
        replaces: Option<&str>,
        spare: Option<&str>,
    ) -> ApiResult<Arc<Held>> {
        held.created = now;
        held.idle_ms = limits.idle_ms;
        held.read_at_ms = read_at_ms;
        held.last_access.store(now, Ordering::Relaxed);
        let mut inner = self.inner.lock_or_recover();
        inner.sync(limits.max_server_bytes);
        inner.next_seq += 1;
        held.seq = inner.next_seq;
        sweep(&mut inner, now);
        remove_locked(&mut inner, &held.id);
        // What the new result replaces: a person's oldest beyond their limit (in the same
        // organization), or what a public link's panel held before.
        let replaced: Vec<String> = match &held.owner {
            Owner::Person { org_id, user_id } => {
                let mine = |owner: &Owner| {
                    matches!(owner, Owner::Person { org_id: o, user_id: u } if o == org_id && u == user_id)
                };
                let first = replaces.and_then(|id| inner.entries.get(id)).filter(|h| mine(&h.owner)).map(|h| h.id.clone());
                let mut own: Vec<((i64, u64), String)> = inner
                    .entries
                    .values()
                    .filter(|h| {
                        mine(&h.owner) && first.as_deref() != Some(h.id.as_str()) && spare != Some(h.id.as_str())
                    })
                    .map(|h| ((h.created, h.seq), h.id.clone()))
                    .collect();
                own.sort();
                // A spared result still counts: the others make room for it too.
                let spared = spare.and_then(|id| inner.entries.get(id)).is_some_and(|h| mine(&h.owner));
                let over = (own.len() + 1 + usize::from(spared)).saturating_sub(limits.max_per_person.max(1));
                first.into_iter().chain(own.into_iter().take(over).map(|(_, id)| id)).collect()
            }
            Owner::Link { link_id, panel_id, .. } => inner
                .entries
                .values()
                .filter(|h| matches!(&h.owner, Owner::Link { link_id: l, panel_id: p, .. } if l == link_id && p == panel_id))
                .map(|h| h.id.clone())
                .collect(),
        };
        // Refused before anything is released: a busy server keeps the person's older results.
        let freed: usize = replaced.iter().map(|id| freed_by(&inner, id)).sum();
        // Visitors of public links hold at most a share of the memory together, so people who
        // sign in always find the rest.
        if matches!(held.owner, Owner::Link { .. }) {
            let public: usize = inner
                .entries
                .values()
                .filter(|h| matches!(h.owner, Owner::Link { .. }) && !replaced.contains(&h.id))
                .map(|h| h.bytes)
                .sum();
            if public.saturating_add(held.bytes) > inner.limit / PUBLIC_SHARE {
                return Err(busy());
            }
        }
        if inner.free.load(Ordering::SeqCst).saturating_add(freed) < held.bytes {
            return Err(busy());
        }
        for id in &replaced {
            remove_locked(&mut inner, id);
        }
        if !take(&inner.free, held.bytes) {
            return Err(busy());
        }
        inner.used += held.bytes;
        let held = Arc::new(held);
        inner.entries.insert(held.id.clone(), held.clone());
        Ok(held)
    }

    /// The result `id` at `now` when `mine` says it belongs to the caller; only then does the
    /// request count as an access. Someone else's answers like an unknown id. The rights behind it
    /// are the caller's to check (`routes::graph_results`).
    pub fn get(&self, id: &str, now: i64, mine: impl FnOnce(&Owner) -> bool) -> Result<Arc<Held>, Gone> {
        let mut inner = self.inner.lock_or_recover();
        let found = inner.entries.get(id).cloned();
        match found {
            Some(h) if h.expired(now) => {
                remove_locked(&mut inner, id);
                Err(Gone::Gone)
            }
            Some(h) if !mine(&h.owner) => Err(Gone::Gone),
            Some(h) => {
                h.last_access.store(now, Ordering::Relaxed);
                Ok(h)
            }
            None if !self.is_ours(id) && id.starts_with("r_") => Err(Gone::Elsewhere),
            None => Err(Gone::Gone),
        }
    }

    /// The result a public link's panel holds for this stored content, if any.
    pub fn for_link(&self, link_id: &str, panel_id: &str, key: &str, now: i64) -> Option<Arc<Held>> {
        let mut inner = self.inner.lock_or_recover();
        sweep(&mut inner, now);
        let found = inner
            .entries
            .values()
            .find(|h| {
                matches!(&h.owner, Owner::Link { link_id: l, panel_id: p, .. } if l == link_id && p == panel_id)
                    && matches!(&h.origin, Origin::Link { key: k } if k == key)
            })
            .cloned();
        if let Some(h) = &found {
            h.last_access.store(now, Ordering::Relaxed);
        }
        found
    }

    /// Releases `id`; whether it was held.
    pub fn remove(&self, id: &str) -> bool {
        remove_locked(&mut self.inner.lock_or_recover(), id)
    }

    /// Drops what expired by `now`, and the shared reads whose results are gone.
    pub fn sweep(&self, now: i64) {
        let mut inner = self.inner.lock_or_recover();
        sweep(&mut inner, now);
        self.shares.retain_held(|id| inner.entries.contains_key(id));
    }

    /// The memory held now, and how many results.
    pub fn usage(&self) -> (usize, usize) {
        let inner = self.inner.lock_or_recover();
        (inner.used, inner.entries.len())
    }
}

/// The bytes releasing `id` gives back at once: its size, or of a lent one what is not lent.
fn freed_by(inner: &Inner, id: &str) -> usize {
    inner.entries.get(id).map_or(0, |h| inner.loans.get(id).and_then(Weak::upgrade).map_or(h.bytes, |loan| loan.left()))
}

/// Releases `id` and gives its bytes back. A computation on it that is still running
/// (`routes::graph_results::blocking`) keeps the graph alive through its `Arc` until it ends, so
/// for that while the memory may hold up to one result more per running computation (at most 8)
/// than it counts; accepted, since waiting for them would let one slow computation block a release.
/// A result whose memory is lent (`HeldResults::lend`) gives back now only what was not lent;
/// the rest comes back as the reads return it.
fn remove_locked(inner: &mut Inner, id: &str) -> bool {
    match inner.entries.remove(id) {
        Some(h) => {
            inner.used = inner.used.saturating_sub(h.bytes);
            let back = match inner.loans.remove(id).and_then(|loan| loan.upgrade()) {
                Some(loan) => loan.close(),
                None => h.bytes,
            };
            inner.free.fetch_add(back, Ordering::SeqCst);
            true
        }
        None => false,
    }
}

fn sweep(inner: &mut Inner, now: i64) {
    let expired: Vec<String> = inner.entries.values().filter(|h| h.expired(now)).map(|h| h.id.clone()).collect();
    for id in expired {
        remove_locked(inner, &id);
    }
}

/// Drops expired results every minute, so their memory comes back without a request.
pub fn spawn_sweeper(state: AppState) {
    let stopping = state.background.stopping();
    let background = state.background.clone();
    background.spawn(async move {
        let mut tick = tokio::time::interval(SWEEP_EVERY);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                () = stopping.cancelled() => return,
                _ = tick.tick() => state.graph_results.sweep(state.clock.monotonic_ms()),
            }
        }
    });
}

#[cfg(test)]
mod tests;
