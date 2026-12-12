//! Sharing with people without an account (docs/api/sharing.md): public live links to a
//! dashboard and snapshots of its panel results. The routes live in `routes/sharing.rs`.
//!
//! A public link runs only the dashboard's stored panel queries, with the rights its creator
//! holds at that moment: every request checks the server's and the organization's switch, the
//! expiry, that the creator is still a member who holds `dashboards:public`, may read the
//! dashboard and may query every source its panels use. Whatever fails, the visitor gets the same
//! answer (`unavailable`), so a token reveals nothing about why it does not work, or whether it
//! ever did. Public snapshots go through the same checks, but never run a query.
//!
//! What a visitor sees of a dashboard is `PublicDashboard`: layout, panel types, options and
//! steps, the fixed variable values; no query, no data source, no annotation, no link to another
//! dashboard or page, no library panel or saved analysis id. Answers lose the executed statement,
//! paging cursors and error details.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use crate::locks::MutexExt;

use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::app::AppState;
use crate::auth::ratelimit::{Capacity, RateLimiter};
use crate::authz::{DatasourceAccess, OrgCtx, Permission};
use crate::dashboards::model::{self, DashboardModel, VariableType};
use crate::error::{ApiError, ApiResult};
use crate::net::RequestInfo;
use crate::shapes::{ErrorBody, QueryOutcome, QueryResponse, TimeRange};

const DAY_MS: i64 = 24 * 3_600_000;
/// How long a link or snapshot stays valid when the request names no expiry (capped by
/// `sharing.max_expiry_days`).
pub const DEFAULT_EXPIRY_DAYS: i64 = 30;
/// How far back a visitor may look when the link names no window; a window is at most
/// `sharing.max_expiry_days`.
pub const DEFAULT_WINDOW_MS: i64 = 7 * DAY_MS;
pub const MIN_WINDOW_MS: i64 = 60_000;
/// Tokens that do not exist (or cannot be tokens) one client address (IPv6 per /64) may send in
/// `RATE_WINDOW_SECS`; then that address is refused for every token until the window ends.
/// Guessing costs the guesser only, never the visitors of a real link. Many people behind one
/// address (a company's NAT) share this budget: an old link in a browser's history counts as
/// known for 90 days after its row was deleted (`share_tombstones`), so only made-up tokens use
/// it up.
pub const MAX_UNKNOWN_PER_ADDRESS: u32 = 120;
/// Requests one client address may make to one existing token in `RATE_WINDOW_SECS`: a
/// dashboard asks once per panel and refresh. Counted per address and token, so one visitor
/// cannot use up a link for the others.
pub const MAX_PER_VISITOR: u32 = 600;
/// Requests to one existing token from all addresses together in `RATE_WINDOW_SECS` before each
/// further one waits `TOKEN_THROTTLE` first: never refused, so a flood cannot take a link
/// offline, but slowed.
pub const SOFT_MAX_PER_TOKEN: u32 = 6_000;
/// Requests for map images and map information one client address may make to one existing
/// token in `RATE_WINDOW_SECS`: a bucket of their own, so a map that pans does not use up the
/// page budget of `MAX_PER_VISITOR`. What reaches the map service is capped per link besides
/// (`map::MAX_FETCHES_PER_VIEWER`).
pub const MAX_MAP_PER_VISITOR: u32 = 3_000;
/// How long a link found to show a map is taken as such without checking it again: map images
/// come in dozens per view. A revoked or suspended link stops serving them within this time.
pub const MAP_LINK_TTL_MS: i64 = 5_000;
/// Links kept as showing a map at once; more start the list afresh.
const MAX_MAP_LINKS: usize = 10_000;
pub const TOKEN_THROTTLE: std::time::Duration = std::time::Duration::from_millis(500);
pub const RATE_WINDOW_SECS: u64 = 60;
/// How long the answer a visitor got for a panel is reused for the same range.
pub const SHOWN_TTL_MS: i64 = 30_000;
/// The share of `datasources.cache_max_bytes` the answers visitors got may take together, as
/// their JSON text; beyond, the oldest go.
pub const SHOWN_SHARE: usize = 8;
/// One answer is kept only up to this share of that budget; a larger one is sent, not kept.
pub const SHOWN_ENTRY_SHARE: usize = 16;
/// How long a run of panel steps waits for a slot before it answers the neutral error.
pub const STEP_SLOT_WAIT: std::time::Duration = std::time::Duration::from_secs(10);
/// What one kept answer costs besides its text (key, rights, stamps, map and queue entries),
/// counted into the byte budget.
pub const SHOWN_ENTRY_OVERHEAD: usize = 512;
/// Answers kept at most, however small.
pub const MAX_SHOWN: usize = 4096;
/// How long an internal snapshot stays valid when the request names no expiry: a snapshot keeps
/// its frozen results on the server, so it does not stay around longer than people need it.
pub const DEFAULT_INTERNAL_SNAPSHOT_DAYS: i64 = 7;
/// Snapshots one person may make in `RATE_WINDOW_SECS`; each one runs every panel query of its
/// dashboard. Beyond, creating one answers 429.
pub const MAX_SNAPSHOTS_PER_USER: u32 = 10;
/// Panel answers that may run for visitors of one organization's public links at the same time
/// on this server, in slots of their own (never the slots their links' creators work with).
pub const PUBLIC_RUNS_PER_ORG: usize = 4;
/// Requests that may wait for one of those slots at once; one more is refused with 429 at once.
pub const MAX_PUBLIC_WAITERS_PER_ORG: usize = 4 * PUBLIC_RUNS_PER_ORG;
/// How long a visitor's panel waits for one of those slots before it is refused with 429.
pub const PUBLIC_SLOT_WAIT: std::time::Duration = std::time::Duration::from_secs(10);
/// Distinct time ranges the visitors of one link may have run (not answered from an answer kept
/// for the link) in `RATE_WINDOW_SECS`; a further range answers 429 until the window ends. Ranges
/// already run in the window run again freely.
pub const MAX_RANGES_PER_LINK: usize = 30;
/// Links whose ranges are counted at once; beyond, the oldest windows go first.
const MAX_COUNTED_LINKS: usize = 10_000;
/// How often the page loads counted in memory are written to the database.
pub const VIEWS_FLUSH_EVERY: std::time::Duration = std::time::Duration::from_secs(10);
/// Graph answers with more nodes and edges than this are trimmed off the request threads.
const BLOCKING_GRAPH_ITEMS: usize = 10_000;
/// What every refused public request answers with.
const UNAVAILABLE: &str = "this shared dashboard is not available";

/// The rate limits of the public routes, the answers visitors were given lately and the slots
/// for running panel steps for them.
pub struct Sharing {
    unknown: RateLimiter,
    visitors: RateLimiter,
    /// Map images and map information per address and token (`MAX_MAP_PER_VISITOR`).
    map_visitors: RateLimiter,
    /// Links lately found to show a map, by token hash: when and the link's id.
    map_links: std::sync::Mutex<HashMap<String, (i64, String)>>,
    tokens: RateLimiter,
    shown: std::sync::Mutex<ShownCache>,
    /// Panel steps run for visitors at the same time; further runs wait for a slot.
    steps: std::sync::Arc<tokio::sync::Semaphore>,
    /// How long a run waits for a slot (`STEP_SLOT_WAIT`; tests shorten it).
    step_wait: std::sync::Mutex<std::time::Duration>,
    /// Snapshots made per person (`MAX_SNAPSHOTS_PER_USER`).
    snapshots: RateLimiter,
    /// The slots panel answers run in for visitors, per organization (`PUBLIC_RUNS_PER_ORG`).
    public_runs: std::sync::Mutex<HashMap<String, PublicPool>>,
    /// How long a request waits for one of them (`PUBLIC_SLOT_WAIT`; tests shorten it).
    public_wait: std::sync::Mutex<std::time::Duration>,
    /// The ranges run per link in the current window (`MAX_RANGES_PER_LINK`).
    ranges: std::sync::Mutex<HashMap<String, RangeWindow>>,
    /// Page loads not yet written, by link or snapshot (`flush_views`).
    views: std::sync::Mutex<HashMap<(Viewed, String), PendingViews>>,
}

/// The ranges run for one link's visitors since `start` (monotonic milliseconds).
struct RangeWindow {
    start: i64,
    seen: std::collections::HashSet<(i64, i64)>,
}

/// What a page load counts for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Viewed {
    Link,
    Snapshot,
    /// A public link to an exploration (`routes::exploration_sharing`).
    ExplorationLink,
    /// A public snapshot of an exploration.
    ExplorationSnapshot,
}

/// Page loads counted in memory and the latest of them.
#[derive(Clone, Copy, Debug, Default)]
struct PendingViews {
    count: i64,
    last: i64,
}

/// The answers visitors got lately, with the bytes they take together (`SHOWN_ENTRY_OVERHEAD`
/// included) and their keys in the order they were kept: the TTL is the same for all, so the
/// front is always the one that expires first.
#[derive(Default)]
struct ShownCache {
    entries: HashMap<ShownKey, Shown>,
    order: std::collections::VecDeque<(i64, ShownKey)>,
    bytes: usize,
}

impl Default for Sharing {
    fn default() -> Self {
        let slots = std::thread::available_parallelism().map_or(2, |n| n.get()).clamp(2, 8) / 2;
        Self {
            unknown: RateLimiter::new(MAX_UNKNOWN_PER_ADDRESS, RATE_WINDOW_SECS, Capacity::LARGE),
            visitors: RateLimiter::new(MAX_PER_VISITOR, RATE_WINDOW_SECS, Capacity::LARGE),
            map_visitors: RateLimiter::new(MAX_MAP_PER_VISITOR, RATE_WINDOW_SECS, Capacity::LARGE),
            map_links: std::sync::Mutex::default(),
            tokens: RateLimiter::new(SOFT_MAX_PER_TOKEN, RATE_WINDOW_SECS, Capacity::LARGE),
            shown: std::sync::Mutex::default(),
            steps: std::sync::Arc::new(tokio::sync::Semaphore::new(slots.max(1))),
            step_wait: std::sync::Mutex::new(STEP_SLOT_WAIT),
            // One key per account, so bounded by the accounts that exist.
            snapshots: RateLimiter::new(MAX_SNAPSHOTS_PER_USER, RATE_WINDOW_SECS, Capacity::UNBOUNDED),
            public_runs: std::sync::Mutex::default(),
            public_wait: std::sync::Mutex::new(PUBLIC_SLOT_WAIT),
            ranges: std::sync::Mutex::default(),
            views: std::sync::Mutex::default(),
        }
    }
}

/// A shown answer by link, panel and rounded range. `content` is a digest of what decides the
/// answer besides the range: the dashboard model as stored now (variables, constants and their
/// options included), the panel with its linked content resolved, and the link's values. Any
/// edit makes a new key.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct ShownKey {
    pub link_id: String,
    pub panel_id: String,
    pub content: String,
    pub from: i64,
    pub to: i64,
}

/// A shown answer as the JSON text sent, with what it was made under: the creator's permissions
/// and the query cache's rights generations of the panel's sources. Anything else and it is made
/// anew.
struct Shown {
    until: i64,
    rights: String,
    stamps: Vec<crate::datasources::cache::Stamp>,
    body: axum::body::Bytes,
}

/// What a shown answer must have been made under to be reused.
pub struct ShownRights {
    rights: String,
    stamps: Vec<crate::datasources::cache::Stamp>,
}

impl ShownRights {
    /// `chosen`: the sources the share's values pick for its data source variables
    /// (`query::chosen_sources`), so a change of a picked source starts a new answer too.
    pub fn of(
        state: &AppState,
        ctx: &OrgCtx,
        model: &model::DashboardModel,
        panel: &model::Panel,
        chosen: &BTreeMap<String, String>,
    ) -> Self {
        let rights = ctx.permissions.iter().map(|p| p.as_str()).collect::<Vec<_>>().join(" ");
        let cache = state.datasources.query_cache();
        let sources: BTreeSet<&str> =
            panel.targets.iter().map(|t| target_source(model, &t.datasource_id, chosen)).collect();
        let stamps = sources.into_iter().map(|id| cache.stamp(&ctx.org_id, id)).collect();
        Self { rights: format!("{}:{rights}", ctx.user.id), stamps }
    }
}

fn rate_limited(wait: std::time::Duration) -> ApiError {
    ApiError::rate_limited("too many requests for shared dashboards; wait a minute", wait)
        .because("sharing.rate_limited")
}

/// The keys of a client address: its own and its network's.
fn address_keys(info: &RequestInfo) -> (String, String) {
    let ip = info.client_ip;
    (crate::auth::ratelimit::address_key("sharing", ip), crate::auth::ratelimit::network_key(ip))
}

impl Sharing {
    /// Before a token is looked up: an address that sent too many unknown tokens is refused,
    /// whatever it sends now, so the refusal says nothing about the token.
    pub fn check_address(&self, state: &AppState, info: &RequestInfo) -> ApiResult<()> {
        let (address, _) = address_keys(info);
        match self.unknown.wait(&address, state.clock.monotonic_ms()) {
            Some(wait) => Err(rate_limited(wait)),
            None => Ok(()),
        }
    }

    /// A token that does not exist, or a path that cannot be one: counted for the address only.
    pub fn unknown(&self, state: &AppState, info: &RequestInfo) {
        let (address, network) = address_keys(info);
        self.unknown.record(&address, &network, state.clock.monotonic_ms());
    }

    /// A token whose hash exists (in any state): counted per address and token. A full table
    /// never refuses, so a flood of addresses cannot take a link offline. Beyond
    /// `SOFT_MAX_PER_TOKEN` from all addresses the request waits `TOKEN_THROTTLE` first.
    pub async fn admit_known(&self, state: &AppState, info: &RequestInfo, hash: &str) -> ApiResult<()> {
        let (address, network) = address_keys(info);
        let now = state.clock.monotonic_ms();
        let key = format!("{address}|{hash}");
        self.visitors.try_count(&key, &network, now).map_err(rate_limited)?;
        let all = self.tokens.record(&format!("token|{hash}"), "sharing-tokens", now);
        if all.is_some_and(|c| c.earlier >= SOFT_MAX_PER_TOKEN) {
            tokio::time::sleep(TOKEN_THROTTLE).await;
        }
        Ok(())
    }

    /// `admit_known` for map images and map information: their own bucket per address and token,
    /// and no part in the token's soft limit (the map service is capped per link besides).
    pub fn admit_known_map(&self, state: &AppState, info: &RequestInfo, hash: &str) -> ApiResult<()> {
        let (address, network) = address_keys(info);
        let key = format!("{address}|{hash}");
        self.map_visitors.try_count(&key, &network, state.clock.monotonic_ms()).map_err(rate_limited)?;
        Ok(())
    }

    /// The link id of a token hash found lately to show a map (`MAP_LINK_TTL_MS`).
    pub fn map_link(&self, hash: &str, mono_ms: i64) -> Option<String> {
        let links = self.map_links.lock_or_recover();
        links.get(hash).filter(|(at, _)| mono_ms - at < MAP_LINK_TTL_MS).map(|(_, id)| id.clone())
    }

    pub fn remember_map_link(&self, hash: &str, link_id: &str, mono_ms: i64) {
        let mut links = self.map_links.lock_or_recover();
        if links.len() >= MAX_MAP_LINKS {
            links.retain(|_, (at, _)| mono_ms - *at < MAP_LINK_TTL_MS);
            if links.len() >= MAX_MAP_LINKS {
                links.clear();
            }
        }
        links.insert(hash.to_string(), (mono_ms, link_id.to_string()));
    }

    /// The answer a visitor got for `key` lately, as the JSON text sent, when it was made under
    /// `rights`. A hit shares the kept bytes; nothing is copied.
    pub fn shown(&self, state: &AppState, key: &ShownKey, rights: &ShownRights) -> Option<axum::body::Bytes> {
        let now = state.clock.monotonic_ms();
        let mut cache = self.shown.lock_or_recover();
        match cache.entries.get(key) {
            Some(s) if s.until > now && s.rights == rights.rights && s.stamps == rights.stamps => Some(s.body.clone()),
            Some(_) => {
                cache.remove(key);
                None
            }
            None => None,
        }
    }

    /// Keeps the answer `body` for `key` for `SHOWN_TTL_MS`, within `budget` bytes for all kept
    /// answers together (`shown_budget`, `SHOWN_ENTRY_OVERHEAD` per answer included) and at most
    /// `MAX_SHOWN` answers: the expired go first, then the oldest, each in O(1) from the front of
    /// the queue. An answer above `budget / SHOWN_ENTRY_SHARE` is not kept.
    pub fn keep_shown(
        &self,
        state: &AppState,
        key: ShownKey,
        rights: ShownRights,
        body: axum::body::Bytes,
        budget: usize,
    ) {
        let cost = body.len() + SHOWN_ENTRY_OVERHEAD;
        if cost > budget / SHOWN_ENTRY_SHARE {
            return;
        }
        let now = state.clock.monotonic_ms();
        let mut cache = self.shown.lock_or_recover();
        cache.remove(&key);
        while let Some(&(until, _)) = cache.order.front() {
            let full = cache.bytes + cost > budget || cache.entries.len() >= MAX_SHOWN;
            if until > now && !full {
                break;
            }
            cache.pop_front();
        }
        let until = now + SHOWN_TTL_MS;
        cache.bytes += cost;
        cache.order.push_back((until, key.clone()));
        cache.entries.insert(key, Shown { until, rights: rights.rights, stamps: rights.stamps, body });
    }

    /// The bytes all kept answers take now, `SHOWN_ENTRY_OVERHEAD` each included.
    pub fn shown_bytes(&self) -> usize {
        self.shown.lock_or_recover().bytes
    }

    /// The answers kept now.
    pub fn shown_count(&self) -> usize {
        self.shown.lock_or_recover().entries.len()
    }

    /// Takes every step slot, so runs for visitors wait (`step_wait`) and then answer the neutral
    /// error: for tests of what happens when the server is busy.
    #[doc(hidden)]
    pub fn take_all_step_slots(&self, step_wait: std::time::Duration) -> tokio::sync::OwnedSemaphorePermit {
        *self.step_wait.lock_or_recover() = step_wait;
        let all = u32::try_from(self.steps.available_permits()).unwrap_or(u32::MAX);
        self.steps.clone().try_acquire_many_owned(all).expect("the step slots are open")
    }

    /// Counts a snapshot `user_id` is about to make: refused with 429 once they made
    /// `MAX_SNAPSHOTS_PER_USER` within the window.
    pub fn admit_snapshot(&self, state: &AppState, user_id: &str) -> ApiResult<()> {
        let key = format!("snapshot|{user_id}");
        match self.snapshots.try_acquire(&key, &key, state.clock.monotonic_ms()) {
            Ok(_) => Ok(()),
            Err(wait) => Err(ApiError::rate_limited(
                format!(
                    "you made {MAX_SNAPSHOTS_PER_USER} snapshots within a minute; wait a moment before the next one"
                ),
                wait,
            )
            .because("sharing.snapshot_rate_limited")
            .param("max", MAX_SNAPSHOTS_PER_USER)),
        }
    }

    /// The public slots of `org_id`.
    fn public_pool(&self, org_id: &str) -> PublicPool {
        let mut pools = self.public_runs.lock_or_recover();
        // Forget idle organizations, so the map does not grow with every one ever seen.
        pools.retain(|_, p| {
            std::sync::Arc::strong_count(&p.slots) > 1
                || p.slots.available_permits() < PUBLIC_RUNS_PER_ORG
                || p.waiting.load(std::sync::atomic::Ordering::SeqCst) > 0
        });
        pools
            .entry(org_id.to_string())
            .or_insert_with(|| PublicPool {
                slots: std::sync::Arc::new(tokio::sync::Semaphore::new(PUBLIC_RUNS_PER_ORG)),
                waiting: std::sync::Arc::default(),
            })
            .clone()
    }

    /// A slot to run a panel answer for a visitor of a link of `org_id`. A page asks for all its
    /// panels at once, so a request waits for a slot up to `PUBLIC_SLOT_WAIT`, behind at most
    /// `MAX_PUBLIC_WAITERS_PER_ORG` others; beyond that, or after the wait, it is refused with 429
    /// (`sharing.busy`). So one client cannot fill the queue and keep the organization's other
    /// visitors waiting.
    pub async fn public_run(&self, org_id: &str) -> ApiResult<tokio::sync::OwnedSemaphorePermit> {
        let pool = self.public_pool(org_id);
        if let Ok(slot) = pool.slots.clone().try_acquire_owned() {
            return Ok(slot);
        }
        let waiting = pool.waiting.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let _waiter = Waiter(pool.waiting.clone());
        if waiting >= MAX_PUBLIC_WAITERS_PER_ORG {
            return Err(busy());
        }
        let wait = *self.public_wait.lock_or_recover();
        match tokio::time::timeout(wait, pool.slots.acquire_owned()).await {
            Ok(slot) => slot.map_err(|e| ApiError::internal("sharing", e)),
            Err(_) => Err(busy()),
        }
    }
    /// How long a visitor's request waits for a slot (`PUBLIC_SLOT_WAIT`).
    pub fn public_wait(&self) -> std::time::Duration {
        *self.public_wait.lock_or_recover()
    }

    /// Takes every public slot of `org_id`, and makes a request wait `public_wait` for one: for
    /// tests of a busy organization.
    #[doc(hidden)]
    pub fn take_all_public_runs(
        &self,
        org_id: &str,
        public_wait: std::time::Duration,
    ) -> tokio::sync::OwnedSemaphorePermit {
        *self.public_wait.lock_or_recover() = public_wait;
        let all = u32::try_from(PUBLIC_RUNS_PER_ORG).unwrap_or(u32::MAX);
        self.public_pool(org_id).slots.try_acquire_many_owned(all).expect("the public slots are open")
    }

    /// Counts the range `range` of link `link_id` before it runs: a range already run in the
    /// window passes, a new one only while fewer than `MAX_RANGES_PER_LINK` ran; else 429.
    pub fn admit_range(&self, state: &AppState, link_id: &str, range: TimeRange) -> ApiResult<()> {
        let now = state.clock.monotonic_ms();
        let window = i64::try_from(RATE_WINDOW_SECS * 1000).unwrap_or(i64::MAX);
        let mut ranges = self.ranges.lock_or_recover();
        if ranges.len() >= MAX_COUNTED_LINKS && !ranges.contains_key(link_id) {
            ranges.retain(|_, w| w.start + window > now);
            if ranges.len() >= MAX_COUNTED_LINKS {
                // Still full of windows that run: the one that ends first goes.
                if let Some(oldest) = ranges.iter().min_by_key(|(_, w)| w.start).map(|(k, _)| k.clone()) {
                    ranges.remove(&oldest);
                }
            }
        }
        let entry = ranges
            .entry(link_id.to_string())
            .or_insert_with(|| RangeWindow { start: now, seen: std::collections::HashSet::new() });
        if entry.start + window <= now {
            *entry = RangeWindow { start: now, seen: std::collections::HashSet::new() };
        }
        let key = (range.from, range.to);
        if entry.seen.contains(&key) {
            return Ok(());
        }
        if entry.seen.len() >= MAX_RANGES_PER_LINK {
            let left = (entry.start + window - now).max(1);
            let wait = std::time::Duration::from_millis(u64::try_from(left).unwrap_or(1)).max(RETRY_BUSY);
            return Err(rate_limited(wait));
        }
        entry.seen.insert(key);
        Ok(())
    }

    /// Counts a page load of a link or snapshot; written by `flush_views`.
    pub fn count_view(&self, state: &AppState, of: Viewed, id: &str) {
        let now = state.clock.now_ms();
        let mut views = self.views.lock_or_recover();
        let pending = views.entry((of, id.to_string())).or_default();
        pending.count += 1;
        pending.last = pending.last.max(now);
    }

    /// The page loads counted and not yet written.
    pub fn pending_views(&self) -> i64 {
        self.views.lock_or_recover().values().map(|p| p.count).sum()
    }
}

/// One organization's slots for visitors and the requests waiting for one.
#[derive(Clone)]
struct PublicPool {
    slots: std::sync::Arc<tokio::sync::Semaphore>,
    waiting: std::sync::Arc<std::sync::atomic::AtomicUsize>,
}

/// Counts a request among the waiting until it is done waiting, however that ends.
struct Waiter(std::sync::Arc<std::sync::atomic::AtomicUsize>);

impl Drop for Waiter {
    fn drop(&mut self) {
        self.0.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
    }
}

/// `sharing.busy`: the organization's slots for visitors stayed busy.
pub fn busy() -> ApiError {
    ApiError::rate_limited("shared dashboards of this organization are busy; try again in a moment", RETRY_BUSY)
        .because("sharing.busy")
}
/// How long a visitor refused because the public slots are busy waits before trying again.
const RETRY_BUSY: std::time::Duration = std::time::Duration::from_secs(1);

/// Page loads taken out of memory for a write: put back when the write did not commit, whatever
/// ended it (an error, or the task dropped while the server stops), so none is lost to a cancel.
struct TakenViews {
    state: AppState,
    pending: Vec<((Viewed, String), PendingViews)>,
    written: bool,
}

impl Drop for TakenViews {
    fn drop(&mut self) {
        if self.written {
            return;
        }
        let mut views = self.state.sharing.views.lock_or_recover();
        for (key, back) in self.pending.drain(..) {
            let kept = views.entry(key).or_default();
            kept.count += back.count;
            kept.last = kept.last.max(back.last);
        }
    }
}

/// Writes the page loads counted in memory, all in one transaction; on failure they are kept for
/// the next try. The write runs in a task of its own, so a caller that goes away (a list request
/// whose client disconnected) neither loses the counts nor leaves them half written. Answers the
/// links and snapshots written.
pub async fn flush_views(state: &AppState) -> ApiResult<usize> {
    let pending: Vec<((Viewed, String), PendingViews)> = state.sharing.views.lock_or_recover().drain().collect();
    if pending.is_empty() {
        return Ok(0);
    }
    let mut taken = TakenViews { state: state.clone(), pending, written: false };
    let write = tokio::spawn(async move {
        write_views(&taken.state.db, &taken.pending).await?;
        taken.written = true;
        Ok::<usize, ApiError>(taken.pending.len())
    });
    write.await.map_err(|e| ApiError::internal("sharing", e))?
}

async fn write_views(db: &sqlx::AnyPool, pending: &[((Viewed, String), PendingViews)]) -> ApiResult<()> {
    let mut tx = crate::db::begin(db).await?;
    for ((of, id), views) in pending {
        let sql = match of {
            Viewed::Link => {
                "UPDATE public_links SET views = views + $1, last_viewed_at = CASE WHEN last_viewed_at IS NULL \
                 OR last_viewed_at < $2 THEN $2 ELSE last_viewed_at END WHERE id = $3"
            }
            Viewed::Snapshot => {
                "UPDATE snapshots SET views = views + $1, last_viewed_at = CASE WHEN last_viewed_at IS NULL \
                 OR last_viewed_at < $2 THEN $2 ELSE last_viewed_at END WHERE id = $3"
            }
            Viewed::ExplorationLink => {
                "UPDATE exploration_links SET views = views + $1, last_viewed_at = CASE WHEN last_viewed_at IS NULL \
                 OR last_viewed_at < $2 THEN $2 ELSE last_viewed_at END WHERE id = $3"
            }
            Viewed::ExplorationSnapshot => {
                "UPDATE exploration_snapshots SET views = views + $1, last_viewed_at = CASE WHEN last_viewed_at \
                 IS NULL OR last_viewed_at < $2 THEN $2 ELSE last_viewed_at END WHERE id = $3"
            }
        };
        sqlx::query(sql).bind(views.count).bind(views.last).bind(id).execute(&mut *tx).await?;
    }
    crate::db::commit(tx).await?;
    Ok(())
}

/// Writes the counted page loads every `VIEWS_FLUSH_EVERY`, and once more when the server stops.
/// Every server of a cluster writes its own.
pub fn spawn_views_flusher(state: AppState) {
    let stopping = state.background.stopping();
    let background = state.background.clone();
    background.spawn(async move {
        let mut tick = tokio::time::interval(VIEWS_FLUSH_EVERY);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            let last = tokio::select! {
                () = stopping.cancelled() => true,
                _ = tick.tick() => false,
            };
            match flush_views(&state).await {
                Ok(_) => {}
                // The last write before the server stops: what it did not write is lost.
                Err(e) if last => {
                    tracing::warn!("writing the views of shared dashboards before stopping: {}", e.message)
                }
                Err(e) => tracing::debug!(
                    "writing the views of shared dashboards, next try in {VIEWS_FLUSH_EVERY:?}: {}",
                    e.message
                ),
            }
            if last {
                return;
            }
        }
    });
}

impl ShownCache {
    fn remove(&mut self, key: &ShownKey) {
        // Its place in the queue stays until it reaches the front (`pop_front` skips it).
        if let Some(s) = self.entries.remove(key) {
            self.bytes -= s.body.len() + SHOWN_ENTRY_OVERHEAD;
        }
    }

    /// Drops the front of the queue, and its answer unless that key was kept again since.
    fn pop_front(&mut self) {
        let Some((until, key)) = self.order.pop_front() else { return };
        if self.entries.get(&key).is_some_and(|s| s.until == until) {
            self.remove(&key);
        }
    }
}

/// The bytes the answers visitors got may take together: `1 / SHOWN_SHARE` of
/// `datasources.cache_max_bytes`.
pub async fn shown_budget(state: &AppState) -> ApiResult<usize> {
    let max = crate::settings::get(state, "datasources.cache_max_bytes").await?.as_u64().unwrap_or(256 << 20);
    Ok(usize::try_from(max).unwrap_or(usize::MAX) / SHOWN_SHARE)
}

/// The time range of a visitor's request rounded up to whole minutes, so visitors of the same
/// link share the creator's cached answers (the query cache keys on the range).
pub fn round_range(range: TimeRange) -> TimeRange {
    let up = |t: i64| t.saturating_add(59_999).div_euclid(60_000).saturating_mul(60_000);
    let to = up(range.to);
    TimeRange { from: up(range.from).min(to), to }
}

/// The one answer of a public route for a token that does not work, whatever the cause.
pub fn unavailable() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "not_found", UNAVAILABLE).because("sharing.unavailable")
}

/// A new token and its hash: 256 random bits, as for mail links.
pub fn new_token() -> (String, String) {
    let token = crate::mail::links::new_token();
    let hash = crate::mail::links::hash(&token);
    (token, hash)
}

/// The hash a public route looks a token up by, or `None` for anything that cannot be a token.
pub fn token_hash(raw: &str) -> Option<String> {
    crate::mail::links::is_token(raw).then(|| crate::mail::links::hash(raw))
}

/// Whether public links and snapshots may be served in `org_id` now: the server's switch, then the
/// organization's, which can only turn them off.
/// Never for an organization in the trash.
pub async fn public_enabled(state: &AppState, org_id: &str) -> ApiResult<bool> {
    let server = crate::settings::get(state, "sharing.public_enabled").await?.as_bool().unwrap_or(false);
    if !server || crate::orgs::is_deleted(&state.db, org_id).await? {
        return Ok(false);
    }
    Ok(crate::settings::get_org(state, org_id, "sharing.org_public_enabled").await?.as_bool().unwrap_or(true))
}

/// The expiry of a link or snapshot, new or changed: `requested`, or `DEFAULT_EXPIRY_DAYS` from
/// now; never beyond `sharing.max_expiry_days` counted from now.
pub async fn expiry(state: &AppState, requested: Option<i64>, now: i64) -> ApiResult<i64> {
    expiry_or(state, requested, now, DEFAULT_EXPIRY_DAYS).await
}

/// `expiry` with `default_days` when the request names none.
pub async fn expiry_or(state: &AppState, requested: Option<i64>, now: i64, default_days: i64) -> ApiResult<i64> {
    let max_days = max_expiry_days(state).await?;
    let latest = now.saturating_add(max_days.saturating_mul(DAY_MS));
    match requested {
        None => Ok(now.saturating_add(default_days.saturating_mul(DAY_MS)).min(latest)),
        Some(at) if at > now && at <= latest => Ok(at),
        Some(_) => Err(ApiError::validation(format!("expiresAt must lie within the next {max_days} days"))
            .with_field("expiresAt")
            .because("sharing.expiry_invalid")
            .param("maxDays", max_days)),
    }
}

/// The largest snapshot, `sharing.snapshot_max_bytes`.
pub async fn snapshot_max_bytes(state: &AppState) -> ApiResult<usize> {
    let max = crate::settings::get(state, "sharing.snapshot_max_bytes").await?.as_i64().unwrap_or(10 * 1024 * 1024);
    Ok(usize::try_from(max).unwrap_or(usize::MAX))
}

/// What one organization may keep in snapshots: `sharing.snapshots_per_org` and
/// `sharing.snapshot_bytes_per_org`.
#[derive(Clone, Copy, Debug)]
pub struct SnapshotCaps {
    pub count: i64,
    pub bytes: i64,
}

pub async fn snapshot_caps(state: &AppState) -> ApiResult<SnapshotCaps> {
    let count = crate::settings::get(state, "sharing.snapshots_per_org").await?.as_i64().unwrap_or(500);
    let bytes = crate::settings::get(state, "sharing.snapshot_bytes_per_org").await?.as_i64().unwrap_or(1 << 30);
    Ok(SnapshotCaps { count, bytes })
}

/// The snapshots of `org_id` whose frozen results are still kept, and their bytes: every one
/// not revoked, expired ones too until the cleanup deletes them (revoking drops the results at
/// once), and the snapshots of explorations, which count against the same caps.
pub async fn stored_snapshots(conn: &mut sqlx::AnyConnection, org_id: &str) -> ApiResult<(i64, i64)> {
    let (count, bytes): (i64, i64) = sqlx::query_as(
        "SELECT CAST(COALESCE(SUM(n), 0) AS BIGINT), CAST(COALESCE(SUM(b), 0) AS BIGINT) FROM ( \
         SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes), 0) AS b FROM snapshots \
         WHERE org_id = $1 AND revoked_at IS NULL \
         UNION ALL \
         SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes), 0) AS b FROM exploration_snapshots \
         WHERE org_id = $1 AND revoked_at IS NULL \
         ) kept",
    )
    .bind(org_id)
    .fetch_one(conn)
    .await?;
    Ok((count, bytes))
}

/// Refuses a new snapshot of `size` bytes when `org_id` would keep more than `caps` allow, with
/// what to do about it.
pub async fn check_snapshot_caps(
    conn: &mut sqlx::AnyConnection,
    org_id: &str,
    caps: SnapshotCaps,
    size: i64,
) -> ApiResult<()> {
    let (count, bytes) = stored_snapshots(conn, org_id).await?;
    if count >= caps.count {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "conflict",
            format!(
                "this organization keeps {} snapshots, as many as it may; revoke ones nobody needs any more",
                caps.count
            ),
        )
        .because("sharing.too_many_snapshots")
        .param("max", caps.count));
    }
    if bytes.saturating_add(size) > caps.bytes {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "conflict",
            format!(
                "the snapshots of this organization would take more than {} bytes together; revoke ones nobody \
                 needs any more",
                caps.bytes
            ),
        )
        .because("sharing.snapshot_storage_full")
        .param("max", caps.bytes));
    }
    Ok(())
}

/// The creator of a link or snapshot as a member of `org_id` now, with their current rights, or
/// through server-admin reach while they are an enabled server admin without a membership there
/// (`auth::server_admin::background_ctx`); `None` when the account is gone or disabled or neither
/// applies.
pub async fn creator_ctx(state: &AppState, org_id: &str, created_by: Option<&str>) -> ApiResult<Option<OrgCtx>> {
    let Some(user_id) = created_by else { return Ok(None) };
    crate::auth::server_admin::background_ctx(state, org_id, user_id).await
}

/// `readable_model` as the creator: `None` when they may no longer read the dashboard or it is in
/// the trash.
pub async fn creator_model(state: &AppState, ctx: &OrgCtx, dashboard_id: &str) -> ApiResult<Option<DashboardModel>> {
    match crate::routes::query::readable_model(state, ctx, dashboard_id).await {
        Ok(model) => Ok(Some(model)),
        Err(e) if matches!(e.status, StatusCode::NOT_FOUND | StatusCode::FORBIDDEN) => Ok(None),
        Err(e) => Err(e),
    }
}

/// A panel as shared: the slot with what it links (a library panel's or a saved analysis's
/// queries and steps) in place, so it runs and renders without the linked item.
pub struct SharedPanel {
    pub panel: model::Panel,
}

/// The panels of `model` with their linked content resolved. A panel whose library panel or
/// saved analysis is gone is left out.
pub async fn shared_panels(state: &AppState, org_id: &str, model: &DashboardModel) -> ApiResult<Vec<SharedPanel>> {
    let mut out = Vec::with_capacity(model.panels.len());
    for slot in &model.panels {
        let linked = match crate::dashboards::linked_content(&state.db, org_id, slot).await {
            Ok(linked) => linked,
            Err(e) if e.status == StatusCode::NOT_FOUND => continue,
            Err(e) => return Err(e),
        };
        let panel = match linked {
            None => slot.clone(),
            Some(content) if slot.library_panel_id.is_some() => model::Panel {
                id: slot.id.clone(),
                grid: slot.grid,
                row_id: slot.row_id.clone(),
                title: if content.title.is_empty() { slot.title.clone() } else { content.title.clone() },
                repeat: None,
                links: Vec::new(),
                library_panel_id: None,
                analysis_id: None,
                // The interplay belongs to the dashboard's slot (Graph084 board, frame 20).
                interplay: slot.interplay.clone(),
                ..content
            },
            Some(content) => model::Panel {
                targets: content.targets,
                transformations: content.transformations,
                analysis_id: None,
                // A search template's inputs as the slot binds them, with its fixed values.
                template_inputs: content.template_inputs,
                template_parameters: content.template_parameters,
                ..slot.clone()
            },
        };
        out.push(SharedPanel { panel });
    }
    Ok(out)
}

/// Saving a dashboard with active public links needs `dashboards:public` (owner decision D1):
/// the change goes live to people without an account at once. The same holds for a library panel
/// or saved analysis such a dashboard shows (`dashboards`: every dashboard the change reaches).
/// Refused with the number of links, on `field`.
pub async fn check_live_links(
    state: &AppState,
    ctx: &OrgCtx,
    dashboards: &[String],
    field: &'static str,
) -> ApiResult<()> {
    if dashboards.is_empty() || ctx.permissions.contains(&Permission::DashboardsPublic) {
        return Ok(());
    }
    let now = state.clock.now_ms();
    let mut links = 0;
    for id in dashboards {
        let (n,): (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM public_links WHERE org_id = $1 AND dashboard_id = $2 AND revoked_at IS NULL \
             AND expires_at > $3",
        )
        .bind(&ctx.org_id)
        .bind(id)
        .bind(now)
        .fetch_one(&state.db)
        .await?;
        links += n;
    }
    if links == 0 {
        return Ok(());
    }
    Err(ApiError::forbidden(format!(
        "this change would reach {links} active public link(s) at once; saving it needs dashboards:public"
    ))
    .with_field(field)
    .because("sharing.public_links_active")
    .param("links", links))
}

/// The dashboards whose saves `check_live_links` refuses for the caller right now: those with
/// live public links, when the caller lacks `dashboards:public` (none otherwise). Read once for a
/// list, so each row can say so before a save is tried.
pub async fn dashboards_with_live_links(
    state: &AppState,
    ctx: &OrgCtx,
) -> ApiResult<std::collections::HashSet<String>> {
    if ctx.permissions.contains(&Permission::DashboardsPublic) {
        return Ok(std::collections::HashSet::new());
    }
    let rows: Vec<(String,)> = sqlx::query_as(
        "SELECT DISTINCT dashboard_id FROM public_links WHERE org_id = $1 AND revoked_at IS NULL AND expires_at > $2",
    )
    .bind(&ctx.org_id)
    .bind(state.clock.now_ms())
    .fetch_all(&state.db)
    .await?;
    Ok(rows.into_iter().map(|(id,)| id).collect())
}

/// Saving an exploration with active public links needs `dashboards:public` (rule D1, board
/// Graph084 frame 14): the change goes live to people without an account. Refused with the
/// number of links, on `field`.
pub async fn check_exploration_links(
    state: &AppState,
    ctx: &OrgCtx,
    analysis_id: &str,
    field: &'static str,
) -> ApiResult<()> {
    check_links_of(state, ctx, analysis_id, field, false).await
}

/// Writing a note (new, changed or copied) on an exploration whose active public links show
/// notes needs `dashboards:public` too (rule D1): the text goes live to people without an
/// account. Links without notes are not reached.
pub async fn check_note_links(state: &AppState, ctx: &OrgCtx, analysis_id: &str, field: &'static str) -> ApiResult<()> {
    check_links_of(state, ctx, analysis_id, field, true).await
}

async fn check_links_of(
    state: &AppState,
    ctx: &OrgCtx,
    analysis_id: &str,
    field: &'static str,
    with_notes: bool,
) -> ApiResult<()> {
    if ctx.permissions.contains(&Permission::DashboardsPublic) {
        return Ok(());
    }
    let (links,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM exploration_links WHERE org_id = $1 AND analysis_id = $2 AND revoked_at IS NULL \
         AND expires_at > $3 AND (notes <> 0 OR $4 = 0)",
    )
    .bind(&ctx.org_id)
    .bind(analysis_id)
    .bind(state.clock.now_ms())
    .bind(i64::from(with_notes))
    .fetch_one(&state.db)
    .await?;
    if links == 0 {
        return Ok(());
    }
    Err(ApiError::forbidden(format!(
        "this exploration has {links} active public link(s); saving it needs dashboards:public"
    ))
    .with_field(field)
    .because("exploration.public_links_active")
    .param("links", links))
}

/// The dashboards that show the library panel or saved analysis `id` (`library_panel_uses`,
/// `analysis_uses`), for `check_live_links`.
pub async fn dashboards_showing(state: &AppState, org_id: &str, linked: Linked, id: &str) -> ApiResult<Vec<String>> {
    let sql = match linked {
        Linked::LibraryPanel => {
            "SELECT dashboard_id FROM library_panel_uses WHERE org_id = $1 AND library_panel_id = $2"
        }
        Linked::Analysis => "SELECT dashboard_id FROM analysis_uses WHERE org_id = $1 AND analysis_id = $2",
    };
    let rows: Vec<(String,)> = sqlx::query_as(sql).bind(org_id).bind(id).fetch_all(&state.db).await?;
    Ok(rows.into_iter().map(|(id,)| id).collect())
}

/// What a dashboard panel can link.
#[derive(Clone, Copy, Debug)]
pub enum Linked {
    LibraryPanel,
    Analysis,
}

/// Panel types that draw a graph; their public answers hold only what they draw (`Cut`). Network
/// and hierarchy panels without property details (`clickDetails: false`) show only the properties
/// their options name; a path panel has no such option and shows its nodes' and edges'
/// properties (`PathPanel`), so it is not pruned by it.
const GRAPH_PANELS: &[&str] = &[crate::map::NETWORK_PANEL, HIERARCHY_PANEL, PATH_PANEL];
const HIERARCHY_PANEL: &str = "hierarchy";
/// The graph panel that lists paths; it has no node limit of its own.
const PATH_PANEL: &str = "path";
/// The paths a path panel lists at most; it counts the others (`MAX_PATHS` in
/// `ui/src/panels/path/PathPanel.tsx`).
const MAX_SHOWN_PATHS: usize = 50;
/// Options of a graph panel that name a node or edge property (the caption is picked per node,
/// `caption_of`).
const PROPERTY_OPTIONS: &[&str] = &["colorProperty", "sizeBy", "edgeWidthBy", "timeProperty", "variableProperty"];

/// The properties the panel's saved filters read (`options.filters.filters[].property`, and the
/// end of a lifetime, `condition.until`) and the ones its time bar reads (`options.timeBar.sources`,
/// with their `until`), each on its target only: a node filter on the nodes of its label (all
/// nodes without one), an edge filter on the edges of its type (all edges without one). The
/// derived ones (`@label`, `@type`, `@degree`) are left out; the page works them out itself.
#[derive(Default)]
struct FilterReads<'a> {
    /// (label, property); no label is every node.
    nodes: Vec<(Option<&'a str>, &'a str)>,
    /// (type, property); no type is every edge.
    edges: Vec<(Option<&'a str>, &'a str)>,
}

impl<'a> FilterReads<'a> {
    fn of(options: &'a Value) -> Self {
        let mut reads = Self::default();
        let filters = options.pointer("/filters/filters").and_then(Value::as_array).into_iter().flatten();
        let sources = options.pointer("/timeBar/sources").and_then(Value::as_array).into_iter().flatten();
        for item in filters.chain(sources) {
            let target = item.get("target");
            let kind = target.and_then(|t| t.get("kind")).and_then(Value::as_str);
            let named = |key: &str| target.and_then(|t| t.get(key)).and_then(Value::as_str);
            // A filter's lifetime ends at `condition.until`, a time bar source's at `until`.
            let until = item.pointer("/condition/until").or_else(|| item.get("until")).and_then(Value::as_str);
            for property in item.get("property").and_then(Value::as_str).into_iter().chain(until) {
                if property.is_empty() || property.starts_with('@') {
                    continue;
                }
                match kind {
                    Some("node") => reads.nodes.push((named("label"), property)),
                    Some("edge") => reads.edges.push((named("type"), property)),
                    _ => {}
                }
            }
        }
        reads
    }

    /// Whether a filter reads `key` on a node with these labels.
    fn node_reads(&self, labels: &[String], key: &str) -> bool {
        self.nodes
            .iter()
            .any(|(label, property)| *property == key && label.is_none_or(|label| labels.iter().any(|l| l == label)))
    }

    /// Whether a filter reads `key` on an edge of this type.
    fn edge_reads(&self, edge_type: &str, key: &str) -> bool {
        self.edges.iter().any(|(kind, property)| *property == key && kind.is_none_or(|kind| edge_type == kind))
    }
}
/// The layouts of the network panel that place nodes by their own values (`layoutX`, `layoutY`,
/// `layoutPoint`, else a choice of their own); no other layout or panel keeps a place.
const COORDINATES_LAYOUT: &str = "coordinates";
const MAP_LAYOUT: &str = "map";
/// Number properties tried as a pair when the panel names none (`PAIR_CANDIDATES` in
/// `ui/src/panels/graph/layouts/inputs.ts`).
const LAYOUT_PAIR_CANDIDATES: usize = 8;
/// Typed values a public answer keeps as `{$type, value}`: the numbers and points in time the
/// panel reads for colour, size, width and time (`readNumber`: `int64`, `decimal`;
/// `TEMPORAL_TYPES` of `readTime`: `date`, `dateTime`, `localDateTime`, in
/// `ui/src/panels/graph/adapter.ts`). Every other typed value is left out.
const SCALAR_TYPES: &[&str] = &["int64", "decimal", "date", "dateTime", "localDateTime"];
/// The nodes a graph panel draws at most (`nodeLimit`; `DEFAULT_NODE_LIMIT`, `MAX_NODE_LIMIT` in
/// `ui/src/panels/graph/options.ts`).
const DEFAULT_NODE_LIMIT: u64 = 5_000;
/// The properties a node is shown with when its caption property has no text, the first one with
/// (`CAPTION_KEYS` in `ui/src/panels/graph/adapter.ts`).
const CAPTION_KEYS: &[&str] = &["name", "title", "label", "displayName", "caption", "id", "key"];

/// The map panel (`ui/src/panels/map`): of a graph it shows a node's name and place and nothing
/// else, so a link's visitors get no other property, whatever its options say.
const MAP_PANEL: &str = "map";
/// The names the map takes for latitude and longitude when a layer names none, the earliest
/// first, in lower case (`LAT_NAMES` and `LON_NAMES` in `ui/src/panels/map/suggest.ts`). `y` and
/// `x` are only taken as a pair, and only when no other name is there.
const MAP_LAT_NAMES: &[&str] = &["lat", "latitude", "breite", "breitengrad"];
const MAP_LON_NAMES: &[&str] = &["lon", "lng", "long", "longitude", "länge", "laenge", "längengrad"];
/// The names under which the map looks for a point value (`POINT_NAMES` there).
const MAP_POINT_NAMES: &[&str] = &["location", "standort", "point", "position", "coordinates", "geo", "ort"];
/// The names under which the map looks for a geohash (`GEOHASH_NAMES` there).
const MAP_GEOHASH_NAMES: &[&str] = &["geohash", "geohash_grid", "hash", "zelle", "cell"];
/// Reference systems the map takes a typed point in (WGS 84 in two and three dimensions).
const MAP_GEOGRAPHIC_SRIDS: &[f64] = &[4326.0, 4979.0];
/// The map's limits on stored layers (`MAX_LAYERS`, `MAX_FIELD_CHARS` in
/// `ui/src/panels/map/options.ts`) and on a geohash (`MAX_GEOHASH_CHARS`).
const MAP_MAX_LAYERS: usize = 4;
const MAP_MAX_FIELD_CHARS: usize = 100;
const MAP_MAX_GEOHASH_CHARS: usize = 12;
const MAP_GEOHASH_ALPHABET: &str = "0123456789bcdefghjkmnpqrstuvwxyz";
/// How deep a typed number or a list is followed into for a value's text; the UI follows any
/// depth, real values are one or two levels deep.
const MAP_MAX_DEPTH: usize = 8;

/// Sets the flag when the request that runs steps goes away, so the blocking run stops.
pub(crate) struct CancelOnDrop(pub(crate) std::sync::Arc<std::sync::atomic::AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, std::sync::atomic::Ordering::Relaxed);
    }
}

/// What a panel shows of an answer (owner decision D2), worked out on the server: the panel's
/// enabled steps run here (graph steps that already ran with their query are not run again),
/// answers of hidden queries are left out, a graph panel without property details keeps only
/// the properties its options name and each node's caption, and a map keeps of a graph's nodes
/// only each points layer's caption text and the place it reads, in their smallest form. Errors
/// keep their place; a step that fails, or does not even parse, answers a neutral error for every
/// shown query. The visitor's page then draws the answers without steps. Runs hold one of
/// `Sharing`'s step slots and stop when the request goes away.
///
/// The flag says whether the answer may be kept for other visitors: only when every shown query
/// answered. An error (a busy server, a failed or timed-out step, a source that failed) is sent
/// to this visitor alone, so the next one gets a fresh try.
pub async fn shown_response(
    state: &AppState,
    panel: &model::Panel,
    response: QueryResponse,
) -> ApiResult<(QueryResponse, bool)> {
    shown_response_as(state, panel, response, Drawn::Nodes).await
}

/// How a graph panel draws an answer, for what of it a shared page may hold.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Drawn {
    /// Node by node, up to its node limit: only the nodes it draws go out.
    Nodes,
    /// As a held result's groups when a graph is larger than the server sends whole
    /// (`graph_hold::HOLD_FROM_NODES`; board Graph087, D18 and D19): visitors and snapshot
    /// readers see the overview of all nodes and may open its groups, so no node is cut for the
    /// node limit. Hidden queries, steps and properties are trimmed as for `Nodes`.
    Groups,
}

/// `shown_response` for a panel that draws its answer as `drawn` says: public streams and
/// snapshots of graph panels, whose large results are held and grouped.
pub async fn shown_response_as(
    state: &AppState,
    panel: &model::Panel,
    response: QueryResponse,
    drawn: Drawn,
) -> ApiResult<(QueryResponse, bool)> {
    let timeout = crate::settings::get(state, "datasources.query_timeout_secs").await?.as_u64().unwrap_or(30);
    let cancelled = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let keepable = |r: QueryResponse| {
        let keep = r.results.values().all(|o| matches!(o, QueryOutcome::Ok { .. }));
        (r, keep)
    };
    // Without an enabled step there is nothing to run: no slot. A step that does not parse
    // counts: `shown` answers the neutral error for it.
    let has_steps =
        panel.transformations.iter().any(|v| !matches!(crate::analysis::parse_step(v), Ok(s) if s.disabled));
    if !has_steps {
        // Trimming a large graph still takes its time, off the request threads.
        if graph_items(&response) <= BLOCKING_GRAPH_ITEMS {
            return Ok(keepable(shown_as(panel, response, timeout, cancelled, drawn)));
        }
        let panel = panel.clone();
        let _cancel = CancelOnDrop(cancelled.clone());
        return tokio::task::spawn_blocking(move || keepable(shown_as(&panel, response, timeout, cancelled, drawn)))
            .await
            .map_err(|e| ApiError::internal("sharing", e));
    }
    let wait = *state.sharing.step_wait.lock_or_recover();
    let slot = match tokio::time::timeout(wait, state.sharing.steps.clone().acquire_owned()).await {
        Ok(slot) => slot.map_err(|e| ApiError::internal("sharing", e))?,
        // Every slot busy for too long: the visitor gets the neutral error, not a queue.
        Err(_) => return Ok((failed(panel), false)),
    };
    let panel = panel.clone();
    let _cancel = CancelOnDrop(cancelled.clone());
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        keepable(shown_as(&panel, response, timeout, cancelled, drawn))
    })
    .await
    .map_err(|e| ApiError::internal("sharing", e))
}

/// The nodes and edges of the graph answers in `response`.
fn graph_items(response: &QueryResponse) -> usize {
    response
        .results
        .values()
        .map(|o| match o {
            QueryOutcome::Ok { result: crate::shapes::QueryResult::Graph { graph }, .. } => {
                graph.nodes.len() + graph.edges.len()
            }
            _ => 0,
        })
        .sum()
}

/// The neutral error for every shown query of `panel`.
fn failed(panel: &model::Panel) -> QueryResponse {
    let results = panel.targets.iter().filter(|t| !t.hide).map(|t| (t.ref_id.clone(), neutral_failure())).collect();
    QueryResponse { results, panel_options: None }
}

fn neutral_failure() -> QueryOutcome {
    QueryOutcome::Err { error: neutral_body() }
}

fn neutral_body() -> ErrorBody {
    ErrorBody {
        code: "validation".into(),
        message: String::new(),
        field: None,
        reason: None,
        params: None,
        request_id: None,
        retry_after_secs: None,
    }
}

/// `shown_as` for a panel that draws node by node.
#[cfg(test)]
fn shown(
    panel: &model::Panel,
    response: QueryResponse,
    timeout_secs: u64,
    cancelled: std::sync::Arc<std::sync::atomic::AtomicBool>,
) -> QueryResponse {
    shown_as(panel, response, timeout_secs, cancelled, Drawn::Nodes)
}

fn shown_as(
    panel: &model::Panel,
    mut response: QueryResponse,
    timeout_secs: u64,
    cancelled: std::sync::Arc<std::sync::atomic::AtomicBool>,
    drawn: Drawn,
) -> QueryResponse {
    use crate::analysis::steps::{self, Control, Input};
    let hidden: BTreeSet<&str> = panel.targets.iter().filter(|t| t.hide).map(|t| t.ref_id.as_str()).collect();
    let parsed: Result<Vec<crate::analysis::Step>, String> =
        panel.transformations.iter().map(crate::analysis::parse_step).collect();
    let Ok(parsed) = parsed else {
        // A step that does not parse is never skipped: what is left would show more than the panel.
        return failed(panel);
    };
    let steps: Vec<crate::analysis::Step> = parsed.into_iter().filter(|s| !s.disabled).collect();
    let mut inputs = Vec::new();
    let mut errors = BTreeMap::new();
    let mut done = BTreeSet::new();
    for target in &panel.targets {
        match response.results.remove(&target.ref_id) {
            Some(QueryOutcome::Ok { result, steps: ran, .. }) => {
                done.extend(ran.into_iter().flatten().filter(|p| p.error.is_none()).map(|p| p.id));
                inputs.push((target.ref_id.clone(), Input::from(result)));
            }
            Some(QueryOutcome::Err { error }) => {
                errors.insert(target.ref_id.clone(), QueryOutcome::Err { error });
            }
            None => {}
        }
    }
    let ok = |result| QueryOutcome::Ok { result, steps: None, cache: None, elapsed_ms: None };
    let mut results: BTreeMap<String, QueryOutcome> = BTreeMap::new();
    let control = Control::new(cancelled, timeout_secs);
    match steps::run_outputs(&steps, inputs, &control, &done) {
        Ok(out) => {
            for f in out.frames {
                results.insert(f.name, ok(crate::shapes::QueryResult::Frame { frame: f.frame }));
            }
            for (name, documents) in out.documents {
                results.insert(name, ok(crate::shapes::QueryResult::Documents { documents }));
            }
            for (name, graph) in out.graphs {
                results.insert(name, ok(crate::shapes::QueryResult::Graph { graph }));
            }
            for (name, trace) in out.traces {
                results.insert(name, ok(crate::shapes::QueryResult::Trace { trace }));
            }
        }
        Err(_) => {
            for t in &panel.targets {
                results.insert(t.ref_id.clone(), neutral_failure());
            }
        }
    }
    results.extend(errors);
    results.retain(|name, _| !hidden.contains(name.as_str()));
    let mut panel_options = None;
    if GRAPH_PANELS.contains(&panel.kind.as_str()) {
        // The nodes the panel draws, as the page puts them together (`buildGraphModel`): only
        // they and the edges between them go out.
        let limit = node_limit(panel);
        let order: Vec<&str> = panel
            .targets
            .iter()
            .filter(|t| {
                matches!(
                    results.get(&t.ref_id),
                    Some(QueryOutcome::Ok { result: crate::shapes::QueryResult::Graph { .. }, .. })
                )
            })
            .map(|t| t.ref_id.as_str())
            .collect();
        let as_groups = drawn == Drawn::Groups && panel.kind != PATH_PANEL;
        let drawn = {
            let graphs: Vec<&crate::shapes::GraphSet> = order
                .iter()
                .filter_map(|name| match results.get(*name) {
                    Some(QueryOutcome::Ok { result: crate::shapes::QueryResult::Graph { graph }, .. }) => Some(graph),
                    _ => None,
                })
                .collect();
            // A graph the page draws as groups shows all its nodes (`Drawn::Groups`); the panel's
            // other graphs are cut as the canvas cuts them.
            if as_groups {
                held_drawing(&graphs, limit)
            } else {
                drawn_nodes(&graphs, Some(limit), &vec![false; graphs.len()])
            }
        };
        // What the panel's stored hiding filters leave out of the graphs that go out whole, worked
        // out on what the canvas draws before properties are trimmed (D2); held graphs keep to
        // them on the server where they are held (`graph_hold::groups::held_part`).
        let hidden = {
            let graphs: Vec<&crate::shapes::GraphSet> = order
                .iter()
                .filter_map(|name| match results.get(*name) {
                    Some(QueryOutcome::Ok { result: crate::shapes::QueryResult::Graph { graph }, .. }) => Some(graph),
                    _ => None,
                })
                .collect();
            let ids: BTreeSet<String> = drawn.iter().map(|node| node.id.clone()).collect();
            hidden_on_canvas(panel, &graphs, ids, as_groups, &control)
        };
        let mut plan: HashMap<(usize, String), BTreeMap<String, Value>> = HashMap::new();
        if panel.kind != PATH_PANEL && panel.options.get("clickDetails") == Some(&Value::Bool(false)) {
            let option = |k: &str| panel.options.get(k).and_then(Value::as_str).unwrap_or_default();
            let extra = interplay_and_action_properties(panel);
            let named: BTreeSet<&str> = PROPERTY_OPTIONS
                .iter()
                .map(|k| option(k))
                .filter(|v| !v.is_empty())
                .chain(extra.iter().map(String::as_str))
                .collect();
            // The panel's saved filters (`options.filters`, docs/api/dashboard-features.md) run on
            // the page and read their properties there: without them a hidden node would show.
            let reads = FilterReads::of(&panel.options);
            let caption = option("caption");
            // A node keeps only the coordinates of its place, never the object around them: on
            // the network panel's layouts that place nodes by their values, the properties the
            // layout reads as the app picks them (`coordinateChoice`, `mapChoice` in
            // `ui/src/panels/graph/layouts/inputs.ts`), as bare numbers or points.
            let layout = if panel.kind == crate::map::NETWORK_PANEL { option("layout") } else { "" };
            let settings = LayoutSettings { x: option("layoutX"), y: option("layoutY"), point: option("layoutPoint") };
            let nodes: Vec<&BTreeMap<String, Value>> = drawn.iter().map(|node| &node.properties).collect();
            let choice = match layout {
                COORDINATES_LAYOUT => coordinate_choice(&nodes, &settings),
                MAP_LAYOUT => map_choice(&nodes, &settings),
                _ => None,
            };
            if let Some(choice) = &choice {
                plan = choice.plan(&drawn, layout == MAP_LAYOUT);
                // The page places the nodes by what was picked here and does not pick again among
                // what is left (a size property is a number too); nothing when no node has a place.
                if !plan.is_empty() {
                    panel_options = Some(choice.options());
                }
            }
            for (index, name) in order.iter().enumerate() {
                if let Some(QueryOutcome::Ok { result: crate::shapes::QueryResult::Graph { graph }, .. }) =
                    results.get_mut(*name)
                {
                    let keep_place = |id: &str| plan.get(&(index, id.to_string())).cloned().unwrap_or_default();
                    prune_graph(graph, &named, &reads, caption, keep_place);
                }
            }
        }
        let ids: BTreeSet<String> = drawn.iter().map(|node| node.id.clone()).collect();
        let cut = {
            let graphs: Vec<&crate::shapes::GraphSet> = order
                .iter()
                .filter_map(|name| match results.get(*name) {
                    Some(QueryOutcome::Ok { result: crate::shapes::QueryResult::Graph { graph }, .. }) => Some(graph),
                    _ => None,
                })
                .collect();
            Cut::of(&graphs, ids, panel.kind == PATH_PANEL)
        };
        for (index, name) in order.iter().enumerate() {
            if let Some(QueryOutcome::Ok { result: crate::shapes::QueryResult::Graph { graph }, .. }) =
                results.get_mut(*name)
            {
                cut.apply(graph, index);
            }
        }
        if let Some(Hidden { whole, outcome }) = hidden {
            for (index, name) in order.iter().enumerate() {
                if !whole.get(index).copied().unwrap_or(false) {
                    continue;
                }
                match &outcome {
                    Ok(None) => {}
                    Ok(Some(out)) => {
                        if let Some(QueryOutcome::Ok { result: crate::shapes::QueryResult::Graph { graph }, .. }) =
                            results.get_mut(*name)
                        {
                            leave_out(graph, out);
                        }
                    }
                    // Nothing of a graph whose hiding filters could not be worked out (D2).
                    Err(error) => {
                        results.insert(name.to_string(), QueryOutcome::Err { error: (**error).clone() });
                    }
                }
            }
        }
    }
    if panel.kind == MAP_PANEL {
        let layers = map_points_layers(&panel.options);
        for outcome in results.values_mut() {
            if let QueryOutcome::Ok { result: crate::shapes::QueryResult::Graph { graph }, .. } = outcome {
                for node in &mut graph.nodes {
                    node.properties = map_node_properties(&layers, &node.properties);
                }
                for edge in &mut graph.edges {
                    edge.properties.clear();
                }
                prune_schema(graph);
            }
        }
    }
    QueryResponse { results, panel_options }
}

/// Whether a property shows as text in a caption (`propertyText` in the UI gives no text for
/// these).
fn has_text(value: &Value) -> bool {
    !matches!(value, Value::Null) && value.as_str() != Some("")
}

/// The property a node is shown with, as `nodeCaption` in `ui/src/panels/graph/adapter.ts`
/// picks it: the panel's caption property when it has text, else the first `CAPTION_KEYS`
/// property with text; `None` when the node shows its label and id.
fn caption_of<'a>(properties: &'a BTreeMap<String, Value>, caption: &str) -> Option<&'a str> {
    let with_text = |key: &str| properties.get_key_value(key).filter(|(_, v)| has_text(v)).map(|(k, _)| k.as_str());
    (!caption.is_empty())
        .then(|| with_text(caption))
        .flatten()
        .or_else(|| CAPTION_KEYS.iter().find_map(|k| with_text(k)))
}

/// Reduces kept properties to what a panel reads from them: texts, numbers and yes/no as they
/// are, typed numbers and points in time (`SCALAR_TYPES`) as `{$type, value}`; an object or a
/// list (a name made of parts, a whole address) is left out.
fn keep_scalars(properties: &mut BTreeMap<String, Value>) {
    properties.retain(|_, v| match v {
        Value::String(_) | Value::Number(_) | Value::Bool(_) => true,
        Value::Object(o) => {
            let typed = o.get("$type").and_then(Value::as_str).filter(|t| SCALAR_TYPES.contains(t)).map(str::to_string);
            match (typed, o.get("value").cloned()) {
                (Some(t), Some(value @ (Value::String(_) | Value::Number(_)))) => {
                    *v = serde_json::json!({ "$type": t, "value": value });
                    true
                }
                _ => false,
            }
        }
        _ => false,
    });
}

/// Keeps the properties `named`, the ones the saved filters read on that node or edge (`reads`)
/// and the one each node is shown with (`caption_of`) as scalars (`keep_scalars`), plus what
/// `also` gives; the schema lists only what is left.
fn prune_graph(
    graph: &mut crate::shapes::GraphSet,
    named: &BTreeSet<&str>,
    reads: &FilterReads<'_>,
    caption: &str,
    also: impl Fn(&str) -> BTreeMap<String, Value>,
) {
    for node in &mut graph.nodes {
        let shown = caption_of(&node.properties, caption).map(str::to_string);
        let extra = also(&node.id);
        let labels = &node.labels;
        node.properties.retain(|k, _| {
            named.contains(k.as_str()) || reads.node_reads(labels, k) || shown.as_deref() == Some(k.as_str())
        });
        keep_scalars(&mut node.properties);
        // What a layout reads in its own form; a value kept above under the same name is a
        // scalar by now and stays as it is.
        for (k, v) in extra {
            node.properties.entry(k).or_insert(v);
        }
    }
    for edge in &mut graph.edges {
        let kind = edge.edge_type.as_str();
        edge.properties.retain(|k, _| named.contains(k.as_str()) || reads.edge_reads(kind, k));
        keep_scalars(&mut edge.properties);
    }
    prune_schema(graph);
}

/// The panels whose stored filters (`options.filters`) the page runs (`graph_filters::refusal`).
const FILTER_PANELS: &[&str] = &[crate::map::NETWORK_PANEL, HIERARCHY_PANEL];

/// What a panel's stored hiding filters do to its graphs that go out whole (D2).
struct Hidden {
    /// Per graph of the panel, in the order of its queries: whether it goes out whole, so its
    /// filters are worked out here. A held one keeps to them where it is held
    /// (`graph_hold::groups::held_part`).
    whole: Vec<bool>,
    /// What the filters leave out of those graphs, or the error that goes out in their place:
    /// `422 graph.filter_unsupported` with the filter's place for a set a held result does not
    /// take either (`groups::held_part`), and the neutral error when the work on it failed or the
    /// stored set does not read.
    outcome: Result<Option<crate::graph_hold::groups::LeftOut>, Box<ErrorBody>>,
}

/// `Hidden` for a network or hierarchy panel with a stored hiding set; `None` for every other
/// panel and for dimming filters, which hide nothing. `drawn` are the nodes the page draws; with
/// `as_groups` a graph larger than the server sends whole once cut is held instead.
fn hidden_on_canvas(
    panel: &model::Panel,
    graphs: &[&crate::shapes::GraphSet],
    drawn: BTreeSet<String>,
    as_groups: bool,
    control: &crate::analysis::steps::Control,
) -> Option<Hidden> {
    use crate::dashboards::graph_filters::{self, FilterMode};
    use crate::graph_hold::{HOLD_FROM_EDGES, HOLD_FROM_NODES, groups};
    if !FILTER_PANELS.contains(&panel.kind.as_str()) {
        return None;
    }
    let raw = panel.options.get("filters").filter(|v| !v.is_null())?;
    let body = |e: ApiError| Box::new(crate::datasources::api_error_body(e));
    let set = match graph_filters::of_options(&panel.options) {
        Some(set) if set.mode != FilterMode::Hide => return None,
        Some(set) => groups::held_part(set).map_err(|at| body(crate::routes::graph_stream::unsupported_filter(at))),
        // A stored hiding set that does not read is never left aside: it would show what it hides.
        None if raw.get("mode").and_then(Value::as_str) == Some("hide") => Err(Box::new(neutral_body())),
        None => return None,
    };
    let cut = Cut::of(graphs, drawn, false);
    let whole: Vec<bool> = graphs
        .iter()
        .enumerate()
        .map(|(index, graph)| {
            let (nodes, edges) = cut.counts(graph, index);
            !as_groups || (nodes <= HOLD_FROM_NODES && edges <= HOLD_FROM_EDGES)
        })
        .collect();
    let outcome = set.and_then(|set| {
        let canvas = canvas_graph(graphs, &cut, &whole);
        groups::left_out_on_canvas(&canvas, &set, control).map_err(|d| body(groups::work_error(d, "filters")))
    });
    Some(Hidden { whole, outcome })
}

/// The graphs marked in `whole` as the canvas puts them together (`buildGraphModel`): the drawn
/// nodes, a repeated one with the labels and properties a later result adds, and each drawn edge
/// once, in the place of its first copy with the content of its last (`cut`).
fn canvas_graph(graphs: &[&crate::shapes::GraphSet], cut: &Cut, whole: &[bool]) -> crate::shapes::GraphSet {
    let mut nodes: Vec<crate::shapes::Node> = Vec::new();
    let mut at: HashMap<&str, usize> = HashMap::new();
    for (index, graph) in graphs.iter().enumerate() {
        if !whole.get(index).copied().unwrap_or(false) {
            continue;
        }
        for node in graph.nodes.iter().filter(|node| cut.nodes.contains(&node.id)) {
            match at.get(node.id.as_str()) {
                Some(&i) => {
                    let merged = &mut nodes[i];
                    for label in &node.labels {
                        if !merged.labels.contains(label) {
                            merged.labels.push(label.clone());
                        }
                    }
                    merged.properties.extend(node.properties.iter().map(|(k, v)| (k.clone(), v.clone())));
                }
                None => {
                    at.insert(node.id.as_str(), nodes.len());
                    nodes.push(node.clone());
                }
            }
        }
    }
    let mut edges: Vec<&EdgeSlot> =
        cut.edges.values().filter(|slot| slot.out && whole.get(slot.first.0).copied().unwrap_or(false)).collect();
    edges.sort_by_key(|slot| slot.first);
    crate::shapes::GraphSet {
        nodes,
        edges: edges.into_iter().map(|slot| slot.last.clone()).collect(),
        ..Default::default()
    }
}

/// Leaves out of a graph that goes out whole what its panel's hiding filters leave out: the
/// schema names only what is left, and of the notices only that the read ended early, as for a
/// held result (`notices_within_hiding`): others may name or count what is hidden.
fn leave_out(graph: &mut crate::shapes::GraphSet, out: &crate::graph_hold::groups::LeftOut) {
    graph.nodes.retain(|node| !out.nodes.contains(&node.id));
    graph.edges.retain(|edge| {
        !out.edges.contains(&edge.id) && !out.nodes.contains(&edge.from) && !out.nodes.contains(&edge.to)
    });
    graph.notices = graph
        .notices
        .take()
        .map(crate::routes::graph_stream::notices_within_hiding)
        .filter(|notices| !notices.is_empty());
    prune_schema(graph);
}

/// What of a graph panel's results the page shows, worked out over all of them as
/// `buildGraphModel` puts them together: the drawn nodes (`drawn_nodes`), and each edge once, in
/// the place of its first copy with the content of its last (`Map.set` keeps the first place),
/// when both ends of the last copy are drawn. A path panel shows only its first
/// `MAX_SHOWN_PATHS` paths: their nodes and edges and the ends of those edges.
struct Cut {
    /// The nodes that go out.
    nodes: BTreeSet<String>,
    edges: HashMap<String, EdgeSlot>,
    /// For a path panel, the paths each result keeps whole; `None` for other panels, which show
    /// no paths.
    paths: Option<Vec<usize>>,
}

/// Where an edge goes out: the place of its first copy (result, position), the content of its
/// last, and whether it goes out at all.
struct EdgeSlot {
    first: (usize, usize),
    last: crate::shapes::Edge,
    out: bool,
}

impl Cut {
    fn of(graphs: &[&crate::shapes::GraphSet], drawn: BTreeSet<String>, path_panel: bool) -> Self {
        let mut edges: HashMap<String, EdgeSlot> = HashMap::new();
        for (index, graph) in graphs.iter().enumerate() {
            for (position, edge) in graph.edges.iter().enumerate() {
                edges.entry(edge.id.clone()).and_modify(|slot| slot.last = edge.clone()).or_insert_with(|| EdgeSlot {
                    first: (index, position),
                    last: edge.clone(),
                    out: false,
                });
            }
        }
        for slot in edges.values_mut() {
            slot.out = drawn.contains(&slot.last.from) && drawn.contains(&slot.last.to);
        }
        if !path_panel {
            return Self { nodes: drawn, edges, paths: None };
        }
        // The shown paths across the results in order; a step of a path the page cannot find
        // shows as its bare id, so a path is never left out for it.
        let mut budget = MAX_SHOWN_PATHS;
        let mut kept = Vec::with_capacity(graphs.len());
        let mut on_paths: BTreeSet<&str> = BTreeSet::new();
        let mut path_edges: BTreeSet<&str> = BTreeSet::new();
        for graph in graphs {
            let shown = graph.paths.as_deref().unwrap_or_default();
            let take = shown.len().min(budget);
            budget -= take;
            kept.push(take);
            for path in &shown[..take] {
                on_paths.extend(path.nodes.iter().map(String::as_str));
                path_edges.extend(path.edges.iter().map(String::as_str));
            }
        }
        let mut nodes: BTreeSet<String> =
            on_paths.into_iter().filter(|id| drawn.contains(*id)).map(str::to_string).collect();
        for (id, slot) in &mut edges {
            slot.out &= path_edges.contains(id.as_str());
            if slot.out {
                // The page reads an edge's direction from its ends.
                nodes.insert(slot.last.from.clone());
                nodes.insert(slot.last.to.clone());
            }
        }
        Self { nodes, edges, paths: Some(kept) }
    }

    /// The nodes and edges of the result at `index` that go out (`apply`), without changing it.
    fn counts(&self, graph: &crate::shapes::GraphSet, index: usize) -> (usize, usize) {
        let nodes = graph.nodes.iter().filter(|node| self.nodes.contains(&node.id)).count();
        let edges = graph
            .edges
            .iter()
            .enumerate()
            .filter(|(position, edge)| {
                self.edges.get(&edge.id).is_some_and(|slot| slot.out && slot.first == (index, *position))
            })
            .count();
        (nodes, edges)
    }

    /// Leaves out of the result at `index` what the page does not show: other nodes, the copies
    /// of an edge but the one in its first place (holding its last content), suggested edges
    /// (no panel draws them), and on a path panel the paths after the shown ones, which stay as
    /// empty paths so the count of all paths holds; other panels show no paths. The schema lists
    /// only what is left.
    fn apply(&self, graph: &mut crate::shapes::GraphSet, index: usize) {
        graph.nodes.retain(|node| self.nodes.contains(&node.id));
        let edges = std::mem::take(&mut graph.edges);
        graph.edges = edges
            .iter()
            .enumerate()
            .filter_map(|(position, edge)| {
                let slot = self.edges.get(&edge.id)?;
                (slot.out && slot.first == (index, position)).then(|| slot.last.clone())
            })
            .collect();
        graph.suggested = None;
        match (&self.paths, &mut graph.paths) {
            (Some(kept), Some(paths)) => {
                let whole = kept.get(index).copied().unwrap_or_default();
                // The page lists no values a step computed along a path.
                for path in paths.iter_mut().take(whole) {
                    path.values = None;
                }
                for path in paths.iter_mut().skip(whole) {
                    *path = crate::shapes::GraphPath::new(Vec::new(), Vec::new());
                }
            }
            (None, paths) => *paths = None,
            _ => {}
        }
        prune_schema(graph);
    }
}

/// The schema names only the labels of the nodes and the types of the edges left, and per label
/// and edge type only the property keys those nodes or edges still have.
fn prune_schema(graph: &mut crate::shapes::GraphSet) {
    // Labels and edge types apart: a name can be both, and what one holds is not listed for the
    // other. A key kept on the nodes of one label (or the edges of one type) is not listed for
    // another either.
    let mut node_keys: HashMap<String, BTreeSet<String>> = HashMap::new();
    for node in &graph.nodes {
        for label in &node.labels {
            node_keys.entry(label.clone()).or_default().extend(node.properties.keys().cloned());
        }
    }
    let mut edge_keys: HashMap<String, BTreeSet<String>> = HashMap::new();
    for edge in &graph.edges {
        edge_keys.entry(edge.edge_type.clone()).or_default().extend(edge.properties.keys().cloned());
    }
    // A label or type whose nodes or edges were all left out is not named: the page shows none.
    let schema = &mut graph.schema;
    schema.labels.retain(|label| node_keys.contains_key(label));
    schema.edge_types.retain(|kind| edge_keys.contains_key(kind));
    schema.property_keys.retain(|name, keys| {
        // `propertyKeys` is keyed by name alone; a name that is a label left reads as the label.
        let Some(held) = node_keys.get(name).or_else(|| edge_keys.get(name)) else {
            return false;
        };
        keys.retain(|k| held.contains(k));
        true
    });
}

/// A number as the map reads one (`readNumber` in `ui/src/panels/graph/adapter.ts`): a finite
/// number, a decimal text, or a typed `int64` or `decimal`.
fn map_number(value: &Value) -> Option<f64> {
    let mut value = value;
    for _ in 0..MAP_MAX_DEPTH {
        match value {
            Value::Number(n) => return n.as_f64().filter(|f| f.is_finite()),
            Value::String(s) => {
                let digits = s.strip_prefix('-').unwrap_or(s);
                let (int, frac) = digits.split_once('.').map_or((digits, None), |(i, f)| (i, Some(f)));
                let all = |t: &str| !t.is_empty() && t.bytes().all(|b| b.is_ascii_digit());
                return (all(int) && frac.is_none_or(all))
                    .then(|| s.parse().ok())
                    .flatten()
                    .filter(|f: &f64| f.is_finite());
            }
            Value::Object(o) if matches!(o.get("$type").and_then(Value::as_str), Some("int64" | "decimal")) => {
                value = o.get("value")?;
            }
            _ => return None,
        }
    }
    None
}

/// A latitude and a longitude that make a place on the map (`latLon` there).
fn map_lat_lon(lat: Option<&Value>, lon: Option<&Value>) -> Option<(f64, f64)> {
    let (lat, lon) = (map_number(lat?)?, map_number(lon?)?);
    (lat.abs() <= 90.0 && lon.abs() <= 180.0).then_some((lat, lon))
}

/// The panel's names for the properties a layout reads (`layoutX`, `layoutY`, `layoutPoint`).
struct LayoutSettings<'a> {
    x: &'a str,
    y: &'a str,
    point: &'a str,
}

/// Where a layout reads every node's place: one `point` property, or two number properties
/// (`x` and `y`; on the map `y` is the latitude and `x` the longitude).
enum PlaceChoice {
    Point(String),
    Pair { x: String, y: String },
}

impl PlaceChoice {
    /// The panel options that name the choice (`layoutPoint`, or `layoutX` and `layoutY`).
    fn options(&self) -> Value {
        match self {
            Self::Point(key) => serde_json::json!({ "layoutPoint": key, "layoutX": "", "layoutY": "" }),
            Self::Pair { x, y } => serde_json::json!({ "layoutPoint": "", "layoutX": x, "layoutY": y }),
        }
    }

    /// What each result keeps of the place of each drawn node, by result (in the panel's order)
    /// and node id, decided over the node as the page puts it together: a key goes only into the
    /// last result that carries it (its value wins on the page), in its smallest form, the point
    /// as `{$type, srid?, x, y}`, the pair as bare numbers and only when the node has both. On the
    /// map a place counts only on the earth (`isCoordinate` in the app's `planLayout`).
    fn plan(&self, drawn: &[DrawnNode], on_map: bool) -> HashMap<(usize, String), BTreeMap<String, Value>> {
        let on_earth = |x: f64, y: f64| !on_map || (y.abs() <= 90.0 && x.abs() <= 180.0);
        let mut plan: HashMap<(usize, String), BTreeMap<String, Value>> = HashMap::new();
        for node in drawn {
            let mut keep = |key: &str, value: Value| {
                if let Some(&index) = node.last.get(key) {
                    plan.entry((index, node.id.clone())).or_default().insert(key.to_string(), value);
                }
            };
            match self {
                Self::Point(key) => {
                    if let Some(value) = node.properties.get(key)
                        && layout_point(value).is_some_and(|(x, y)| on_earth(x, y))
                        && let Some(point) = layout_value(value)
                    {
                        keep(key, point);
                    }
                }
                Self::Pair { x, y } => {
                    let number = |k: &str| node.properties.get(k).and_then(map_number);
                    if let (Some(xv), Some(yv)) = (number(x), number(y))
                        && on_earth(xv, yv)
                    {
                        keep(x, serde_json::json!(xv));
                        keep(y, serde_json::json!(yv));
                    }
                }
            }
        }
        plan
    }
}

/// A node a graph panel draws, put together from the results that hold it.
struct DrawnNode {
    id: String,
    properties: BTreeMap<String, Value>,
    /// For each property, the result (by its place in the panel's order) whose value it is.
    last: BTreeMap<String, usize>,
}

/// The properties of the nodes a graph panel draws, as `buildGraphModel` in
/// `ui/src/panels/graph/model.ts` puts them together: the results in the order of the panel's
/// queries, a node repeated by id taking the later properties over the earlier ones, then cut to
/// the `limit` best connected nodes (ties keep the order of the results); `limit` is taken up to
/// `MAX_NODE_LIMIT`, as the panel takes it.
fn drawn_nodes(graphs: &[&crate::shapes::GraphSet], limit: Option<usize>, held: &[bool]) -> Vec<DrawnNode> {
    let max = usize::try_from(crate::dashboards::panel_options::MAX_NODE_LIMIT).unwrap_or(usize::MAX);
    // `None`: every node (a graph drawn as groups). `Some(0)`: none but the held graphs' (their
    // overview takes every place); a panel's own limit is at least 1 (`node_limit`).
    let limit = limit.map_or(usize::MAX, |l| l.min(max));
    let mut order: Vec<&str> = Vec::new();
    let mut nodes: HashMap<&str, DrawnNode> = HashMap::new();
    let mut edges: HashMap<&str, (&str, &str)> = HashMap::new();
    // The nodes of held graphs (`held`): all of them go out, the limit counts the others.
    let mut pinned: HashSet<&str> = HashSet::new();
    for (index, graph) in graphs.iter().enumerate() {
        let whole = held.get(index).copied().unwrap_or(false);
        for node in &graph.nodes {
            if whole {
                pinned.insert(node.id.as_str());
            }
            let drawn = nodes.entry(node.id.as_str()).or_insert_with(|| {
                order.push(node.id.as_str());
                DrawnNode { id: node.id.clone(), properties: BTreeMap::new(), last: BTreeMap::new() }
            });
            for (k, v) in &node.properties {
                drawn.properties.insert(k.clone(), v.clone());
                drawn.last.insert(k.clone(), index);
            }
        }
        for edge in &graph.edges {
            edges.insert(edge.id.as_str(), (edge.from.as_str(), edge.to.as_str()));
        }
    }
    let (mut kept, free): (Vec<usize>, Vec<usize>) = (0..order.len()).partition(|i| pinned.contains(order[*i]));
    let mut free = free;
    if free.len() > limit {
        let position: HashMap<&str, usize> = order.iter().enumerate().map(|(i, id)| (*id, i)).collect();
        let mut degree = vec![0u32; order.len()];
        for (from, to) in edges.values() {
            if let (Some(&s), Some(&t)) = (position.get(from), position.get(to)) {
                degree[s] += 1;
                degree[t] += 1;
            }
        }
        free.sort_by(|a, b| degree[*b].cmp(&degree[*a]).then(a.cmp(b)));
        free.truncate(limit);
    }
    kept.extend(free);
    kept.sort_unstable();
    kept.into_iter().filter_map(|i| nodes.remove(order[i])).collect()
}

/// The nodes a panel draws whose page draws large graphs as groups (`Drawn::Groups`): a graph
/// that goes out held (more than `HOLD_FROM_NODES` nodes or `HOLD_FROM_EDGES` edges once trimmed,
/// as `routes::graph_stream` decides on what goes out) keeps all its nodes; the others are cut
/// to the panel's `limit` as the canvas cuts them, less the places the held graphs' overview
/// takes (one per label group, `placesTaken` in `ui/src/panels/graph/held/heldView.ts`). A graph
/// that is large only by edges the cut leaves out is not held, and is cut too.
fn held_drawing(graphs: &[&crate::shapes::GraphSet], limit: usize) -> Vec<DrawnNode> {
    let large = |cut: &Cut, held: &[bool]| -> Vec<bool> {
        graphs
            .iter()
            .enumerate()
            .map(|(index, graph)| {
                held[index] && {
                    let (nodes, edges) = cut.counts(graph, index);
                    nodes > crate::graph_hold::HOLD_FROM_NODES || edges > crate::graph_hold::HOLD_FROM_EDGES
                }
            })
            .collect()
    };
    let ids = |drawn: &[DrawnNode]| drawn.iter().map(|node| node.id.clone()).collect::<BTreeSet<String>>();
    // What would go out uncut decides which graphs may be held at all.
    let everything = drawn_nodes(graphs, None, &vec![false; graphs.len()]);
    let mut held = large(&Cut::of(graphs, ids(&everything), false), &vec![true; graphs.len()]);
    // Cutting the others can leave a held graph's edges to them out: until nothing changes.
    while held.iter().any(|h| *h) {
        let places = overview_places(graphs, &held);
        // No place left beside the overview: none of the other graphs' nodes (the canvas draws none).
        let drawn = drawn_nodes(graphs, Some(limit.saturating_sub(places)), &held);
        let still = large(&Cut::of(graphs, ids(&drawn), false), &held);
        if still == held {
            return drawn;
        }
        held = still;
    }
    drawn_nodes(graphs, Some(limit), &held)
}

/// The places the overview of the held graphs takes on the canvas at first: one per label group
/// (the first label of a node, or none).
fn overview_places(graphs: &[&crate::shapes::GraphSet], held: &[bool]) -> usize {
    let mut labels: HashSet<Option<&str>> = HashSet::new();
    for (graph, held) in graphs.iter().zip(held) {
        if *held {
            labels.extend(graph.nodes.iter().map(|n| n.labels.first().map(String::as_str)));
        }
    }
    labels.len()
}

/// The places a graph panel draws: its node limit, between 1 and `MAX_NODE_LIMIT` (the
/// browser's `parseGraphOptions`). A path panel has no node limit of its own and draws up to
/// `MAX_NODE_LIMIT` (`ui/src/panels/path/PathPanel.tsx`).
pub fn node_limit(panel: &model::Panel) -> usize {
    let max = u64::from(crate::dashboards::panel_options::MAX_NODE_LIMIT);
    let limit = if panel.kind == PATH_PANEL {
        max
    } else {
        panel.options.get("nodeLimit").and_then(Value::as_u64).unwrap_or(DEFAULT_NODE_LIMIT).clamp(1, max)
    };
    usize::try_from(limit).unwrap_or(usize::MAX)
}

/// A `point` value as its two coordinates (`readPoint` in the UI).
fn layout_point(value: &Value) -> Option<(f64, f64)> {
    let o = value.as_object()?;
    if o.get("$type").and_then(Value::as_str) != Some("point") {
        return None;
    }
    Some((o.get("x").and_then(map_number)?, o.get("y").and_then(map_number)?))
}

/// The number and point properties of a result, the most widely used first, then by name
/// (`layoutProperties` in `ui/src/panels/graph/layouts/inputs.ts`; a point in time is neither).
fn layout_properties(nodes: &[&BTreeMap<String, Value>]) -> (Vec<String>, Vec<String>) {
    let mut numbers: BTreeMap<&str, usize> = BTreeMap::new();
    let mut points: BTreeMap<&str, usize> = BTreeMap::new();
    for properties in nodes {
        for (key, value) in properties.iter() {
            if layout_point(value).is_some() {
                *points.entry(key).or_default() += 1;
            } else if map_number(value).is_some() {
                *numbers.entry(key).or_default() += 1;
            }
        }
    }
    let ranked = |counts: BTreeMap<&str, usize>| {
        let mut list: Vec<(&str, usize)> = counts.into_iter().collect();
        list.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
        list.into_iter().map(|(k, _)| k.to_string()).collect::<Vec<_>>()
    };
    (ranked(numbers), ranked(points))
}

/// Nodes that have both numbers.
fn layout_pair_count(nodes: &[&BTreeMap<String, Value>], x: &str, y: &str) -> usize {
    nodes.iter().filter(|p| p.get(x).and_then(map_number).is_some() && p.get(y).and_then(map_number).is_some()).count()
}

/// Which properties the coordinates read (`coordinateChoice` in the UI): the panel's point, else
/// its two numbers, else the pair of numbers most nodes carry both of, else the most used point.
fn coordinate_choice(nodes: &[&BTreeMap<String, Value>], settings: &LayoutSettings<'_>) -> Option<PlaceChoice> {
    let (numbers, points) = layout_properties(nodes);
    let has = |list: &[String], key: &str| !key.is_empty() && list.iter().any(|k| k == key);
    if has(&points, settings.point) {
        return Some(PlaceChoice::Point(settings.point.to_string()));
    }
    let x = has(&numbers, settings.x).then_some(settings.x);
    let y = has(&numbers, settings.y).then_some(settings.y);
    if let (Some(x), Some(y)) = (x, y) {
        return Some(PlaceChoice::Pair { x: x.to_string(), y: y.to_string() });
    }
    let candidates: Vec<&str> = numbers.iter().take(LAYOUT_PAIR_CANDIDATES).map(String::as_str).collect();
    let at = |k: &str| candidates.iter().position(|c| *c == k);
    let mut best: Option<(&str, &str, usize)> = None;
    for a in x.map_or_else(|| candidates.clone(), |x| vec![x]) {
        for b in y.map_or_else(|| candidates.clone(), |y| vec![y]) {
            // Without a choice of the panel, each pair is tried once, in the order of the list.
            if a == b || (x.is_none() && y.is_none() && at(a) > at(b)) {
                continue;
            }
            let count = layout_pair_count(nodes, a, b);
            if count > 0 && best.is_none_or(|(_, _, c)| count > c) {
                best = Some((a, b, count));
            }
        }
    }
    if let Some((x, y, _)) = best {
        return Some(PlaceChoice::Pair { x: x.to_string(), y: y.to_string() });
    }
    points.into_iter().next().map(PlaceChoice::Point)
}

/// Whether every node with both values has them in the range of latitude and longitude, and one
/// node at least has both (`onEarth` in the UI).
fn layout_on_earth(nodes: &[&BTreeMap<String, Value>], lat: &str, lon: &str) -> bool {
    let mut any = false;
    for p in nodes {
        let (Some(la), Some(lo)) = (p.get(lat).and_then(map_number), p.get(lon).and_then(map_number)) else {
            continue;
        };
        if la.abs() > 90.0 || lo.abs() > 180.0 {
            return false;
        }
        any = true;
    }
    any
}

/// The first of `keys` that has one of `names`, the earliest name first (`named` in the UI).
fn layout_named<'a>(keys: &'a [String], names: &[&str]) -> Option<&'a str> {
    names.iter().find_map(|name| keys.iter().find(|k| k.to_lowercase() == *name).map(String::as_str))
}

/// Which properties the map layout reads (`mapChoice` in the UI): the panel's point, else its two
/// numbers when they lie on the earth, else the two numbers with the usual names of latitude and
/// longitude (`y` and `x` only as a pair, without a usual name), else the most used point.
fn map_choice(nodes: &[&BTreeMap<String, Value>], settings: &LayoutSettings<'_>) -> Option<PlaceChoice> {
    let (numbers, points) = layout_properties(nodes);
    let has = |list: &[String], key: &str| !key.is_empty() && list.iter().any(|k| k == key);
    if has(&points, settings.point) {
        return Some(PlaceChoice::Point(settings.point.to_string()));
    }
    if has(&numbers, settings.x) && has(&numbers, settings.y) && layout_on_earth(nodes, settings.y, settings.x) {
        return Some(PlaceChoice::Pair { x: settings.x.to_string(), y: settings.y.to_string() });
    }
    let pair = match (layout_named(&numbers, MAP_LAT_NAMES), layout_named(&numbers, MAP_LON_NAMES)) {
        (Some(lat), Some(lon)) => Some((lat, lon)),
        (None, None) => layout_named(&numbers, &["y"]).zip(layout_named(&numbers, &["x"])),
        _ => None,
    };
    if let Some((lat, lon)) = pair
        && layout_on_earth(nodes, lat, lon)
    {
        return Some(PlaceChoice::Pair { x: lon.to_string(), y: lat.to_string() });
    }
    points.into_iter().next().map(PlaceChoice::Point)
}

/// A spatial reference id as the whole number it is (`4326`, not `4326.0`).
fn srid_value(srid: f64) -> Value {
    if srid.fract() == 0.0 && srid.abs() < 1e15 { serde_json::json!(srid as i64) } else { serde_json::json!(srid) }
}

/// A value a layout places a node by, in its smallest form (`readPoint` and `readNumber` in the
/// UI): a `point` as `{$type, srid?, x, y}`, anything else that reads as a number as that number.
/// Nothing for every other value, so an object holding a place never goes out whole.
fn layout_value(value: &Value) -> Option<Value> {
    if let Some(o) = value.as_object()
        && o.get("$type").and_then(Value::as_str) == Some("point")
    {
        let (x, y) = (o.get("x").and_then(map_number)?, o.get("y").and_then(map_number)?);
        let mut point = serde_json::json!({ "$type": "point", "x": x, "y": y });
        if let Some(srid) = o.get("srid").and_then(map_number) {
            point["srid"] = srid_value(srid);
        }
        return Some(point);
    }
    map_number(value).map(|n| serde_json::json!(n))
}

/// The place in one value as the map reads it (`readPoint` there): a typed `point` in WGS 84, a
/// GeoJSON point, an object with latitude and longitude, or a `POINT(lon lat)` text.
fn map_point(value: &Value) -> Option<(f64, f64)> {
    if let Some(text) = value.as_str() {
        let upper = text.trim().to_ascii_uppercase();
        let inner = upper.strip_prefix("POINT")?.trim_start().strip_prefix('(')?.strip_suffix(')')?;
        let mut parts = inner.split_whitespace();
        let (lon, lat) = (parts.next()?, parts.next()?);
        if parts.next().is_some() {
            return None;
        }
        return map_lat_lon(Some(&Value::String(lat.into())), Some(&Value::String(lon.into())));
    }
    let o = value.as_object()?;
    if o.get("$type").and_then(Value::as_str) == Some("point") {
        let srid = o.get("srid").and_then(map_number)?;
        return if MAP_GEOGRAPHIC_SRIDS.contains(&srid) { map_lat_lon(o.get("y"), o.get("x")) } else { None };
    }
    // A GeoJSON point needs its list of coordinates; without one it reads as an object.
    if o.get("type").and_then(Value::as_str) == Some("Point")
        && let Some(c) = o.get("coordinates").and_then(Value::as_array)
    {
        return map_lat_lon(c.get(1), c.first());
    }
    // `latitude ?? lat`: a missing or null value takes the next name.
    let first = |names: &[&str]| names.iter().find_map(|k| o.get(*k).filter(|v| !v.is_null()));
    map_lat_lon(first(&["latitude", "lat"]), first(&["longitude", "lon", "lng"]))
}

/// A value as JavaScript's `String()` writes it, as far as a property value goes.
fn map_js_string(value: &Value, depth: usize) -> String {
    match value {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => map_js_number(n),
        Value::String(s) => s.clone(),
        Value::Array(items) if depth < MAP_MAX_DEPTH => items
            .iter()
            .map(|v| if v.is_null() { String::new() } else { map_js_string(v, depth + 1) })
            .collect::<Vec<_>>()
            .join(","),
        Value::Array(_) => String::new(),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// A number as JavaScript writes it: whole numbers without a decimal point.
fn map_js_number(n: &serde_json::Number) -> String {
    match n.as_f64() {
        Some(f) if !n.is_i64() && !n.is_u64() && f.fract() == 0.0 && f.abs() < 1e21 => format!("{f:.0}"),
        _ => n.to_string(),
    }
}

/// A property value as the text a node is shown with (`propertyText` in
/// `ui/src/panels/graph/adapter.ts`).
fn map_property_text(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(v @ (Value::Number(_) | Value::Bool(_))) => map_js_string(v, 0),
        Some(Value::Object(o)) if o.get("$type").is_some_and(Value::is_string) && o.contains_key("value") => {
            map_js_string(&o["value"], 0)
        }
        Some(v) => v.to_string(),
    }
}

/// A geohash as the map reads one: the value as text, trimmed, 1 to 12 characters of the
/// geohash alphabet (`isGeohash` in `ui/src/panels/map/geohash.ts`).
fn map_geohash(value: &Value) -> Option<String> {
    let text = match value {
        Value::String(s) => s.trim().to_string(),
        Value::Number(_) | Value::Bool(_) => map_js_string(value, 0),
        _ => return None,
    };
    let ok = (1..=MAP_MAX_GEOHASH_CHARS).contains(&text.chars().count())
        && text.chars().all(|c| MAP_GEOHASH_ALPHABET.contains(c.to_ascii_lowercase()));
    ok.then_some(text)
}

/// The first key with one of `names`, the earliest name first; case does not matter (`named`).
fn map_named<'a>(properties: &'a BTreeMap<String, Value>, names: &[&str]) -> Option<&'a str> {
    names.iter().find_map(|name| properties.keys().find(|k| k.to_lowercase() == *name).map(String::as_str))
}

/// Where a points layer takes a node's place from (`PlaceMode`; a graph node is not looked up by
/// code, so "lookup" reads as automatic).
#[derive(Clone, Copy, PartialEq, Eq)]
enum MapPlace {
    Auto,
    Coords,
    Geohash,
}

/// What of a stored map layer decides a graph node's name and place (`parseLayer` in
/// `ui/src/panels/map/options.ts`): fields trimmed and cut as the UI cuts them.
struct MapPointsLayer {
    place: MapPlace,
    lat: String,
    lon: String,
    point: String,
    geohash: String,
    caption: String,
}

/// The points layers of a map panel as the UI reads its options (`parseMapOptions`): the first
/// four stored layers, or one automatic points layer when none is stored. Areas layers read rows,
/// never a graph's nodes.
fn map_points_layers(options: &Value) -> Vec<MapPointsLayer> {
    let field = |layer: &Value, key: &str| -> String {
        layer
            .get(key)
            .and_then(Value::as_str)
            .map(|s| s.trim().chars().take(MAP_MAX_FIELD_CHARS).collect())
            .unwrap_or_default()
    };
    let stored: Vec<&Value> = options
        .get("layers")
        .and_then(Value::as_array)
        .map(|layers| layers.iter().take(MAP_MAX_LAYERS).collect())
        .unwrap_or_default();
    let default = Value::Object(serde_json::Map::new());
    let stored = if stored.is_empty() { vec![&default] } else { stored };
    stored
        .into_iter()
        .filter(|layer| layer.get("kind").and_then(Value::as_str) != Some("areas"))
        .map(|layer| MapPointsLayer {
            place: match layer.get("place").and_then(Value::as_str) {
                Some("coords") => MapPlace::Coords,
                Some("geohash") => MapPlace::Geohash,
                _ => MapPlace::Auto,
            },
            lat: field(layer, "latField"),
            lon: field(layer, "lonField"),
            point: field(layer, "pointField"),
            geohash: field(layer, "geohashField"),
            caption: field(layer, "caption"),
        })
        .collect()
}

/// The keys a points layer reads a node's place from (`resolveKeys` in
/// `ui/src/panels/map/points.ts`).
enum MapKeys {
    Coords { point: Option<String>, pair: Option<(String, String)> },
    Geohash(String),
}

fn map_coords_keys(layer: &MapPointsLayer, properties: &BTreeMap<String, Value>) -> Option<MapKeys> {
    let pair = if !layer.lat.is_empty() && !layer.lon.is_empty() {
        Some((layer.lat.clone(), layer.lon.clone()))
    } else {
        match (map_named(properties, MAP_LAT_NAMES), map_named(properties, MAP_LON_NAMES)) {
            (Some(lat), Some(lon)) => Some((lat.to_string(), lon.to_string())),
            // `x` and `y` only as a pair, and only when no other name is there.
            (None, None) => map_named(properties, &["y"])
                .zip(map_named(properties, &["x"]))
                .map(|(y, x)| (y.to_string(), x.to_string())),
            _ => None,
        }
    };
    let point = if layer.point.is_empty() {
        // A usual point name counts only when its value reads as a place.
        map_named(properties, MAP_POINT_NAMES).filter(|k| map_point(&properties[*k]).is_some()).map(str::to_string)
    } else {
        Some(layer.point.clone())
    };
    if point.is_none() && pair.is_none() {
        // A point value under another name, never a text.
        let found = properties.iter().find(|(_, v)| !v.is_string() && map_point(v).is_some())?;
        return Some(MapKeys::Coords { point: Some(found.0.clone()), pair: None });
    }
    Some(MapKeys::Coords { point, pair })
}

fn map_geohash_keys(layer: &MapPointsLayer, properties: &BTreeMap<String, Value>) -> Option<MapKeys> {
    let key = if layer.geohash.is_empty() {
        map_named(properties, MAP_GEOHASH_NAMES)?.to_string()
    } else {
        layer.geohash.clone()
    };
    Some(MapKeys::Geohash(key))
}

/// The properties a node is shown with on a public map, each in its smallest form: per points
/// layer the caption's text (the layer's caption property, else the first usual name property,
/// as `nodeCaption` picks it) and the place the layer finds (`locate` in
/// `ui/src/panels/map/points.ts`): a point as a GeoJSON point, a latitude and a longitude as two
/// numbers, a geohash as its text. A coordinate without its partner, values that are no place,
/// keys inside a value and every other property are left out.
fn map_node_properties(layers: &[MapPointsLayer], properties: &BTreeMap<String, Value>) -> BTreeMap<String, Value> {
    let mut out = BTreeMap::new();
    for layer in layers {
        let caption = (!layer.caption.is_empty())
            .then(|| (layer.caption.as_str(), map_property_text(properties.get(&layer.caption))))
            .filter(|(_, text)| !text.is_empty())
            .or_else(|| {
                CAPTION_KEYS
                    .iter()
                    .map(|k| (*k, map_property_text(properties.get(*k))))
                    .find(|(_, text)| !text.is_empty())
            });
        if let Some((key, text)) = caption {
            out.entry(key.to_string()).or_insert(Value::String(text));
        }
    }
    // Places last: when a caption property also holds the place, the place is kept.
    for layer in layers {
        let keys = match layer.place {
            MapPlace::Coords => map_coords_keys(layer, properties),
            MapPlace::Geohash => map_geohash_keys(layer, properties),
            MapPlace::Auto => map_coords_keys(layer, properties).or_else(|| map_geohash_keys(layer, properties)),
        };
        match keys {
            Some(MapKeys::Coords { point, pair }) => {
                if let Some(key) = point
                    && let Some((lat, lon)) = properties.get(&key).and_then(map_point)
                {
                    out.insert(key, serde_json::json!({ "type": "Point", "coordinates": [lon, lat] }));
                } else if let Some((lat_key, lon_key)) = pair
                    && let Some((lat, lon)) = map_lat_lon(properties.get(&lat_key), properties.get(&lon_key))
                {
                    out.insert(lat_key, serde_json::json!(lat));
                    out.insert(lon_key, serde_json::json!(lon));
                }
            }
            Some(MapKeys::Geohash(key)) => {
                if let Some(hash) = properties.get(&key).and_then(map_geohash) {
                    out.insert(key, Value::String(hash));
                }
            }
            None => {}
        }
    }
    out
}

/// The data sources the panels' stored queries use (hidden ones included: a step may read them).
/// A target of a data source variable (`$name`) counts with the source the share's values pick
/// (`chosen`, from `query::chosen_sources`), else the variable's saved default; every data
/// source variable's pick counts too, so a creator who loses the right to query it suspends the
/// share.
pub fn panel_sources(
    model: &model::DashboardModel,
    panels: &[SharedPanel],
    chosen: &BTreeMap<String, String>,
) -> BTreeSet<String> {
    panels
        .iter()
        .flat_map(|p| p.panel.targets.iter().map(|t| target_source(model, &t.datasource_id, chosen).to_string()))
        .chain(chosen.values().cloned())
        .collect()
}

/// The source a target runs on with the share's picks: a `$name` through `chosen`, else as the
/// model says (`DashboardModel::default_source`).
pub fn target_source<'a>(
    model: &'a model::DashboardModel,
    datasource_id: &'a str,
    chosen: &'a BTreeMap<String, String>,
) -> &'a str {
    match model::source_variable(datasource_id).and_then(|name| chosen.get(name)) {
        Some(id) => id,
        None => model.default_source(datasource_id),
    }
}

/// Whether the creator may still query every one of `sources`.
pub async fn may_query_all(state: &AppState, ctx: &OrgCtx, sources: &BTreeSet<String>) -> ApiResult<bool> {
    if sources.is_empty() {
        return Ok(true);
    }
    let access = DatasourceAccess::load(&state.db, ctx).await?;
    Ok(sources.iter().all(|id| access.allows(Permission::DatasourcesQuery, id)))
}

/// Why a public link or snapshot is suspended. Suspension is not stored: it is what the checks
/// find at each request, so the link works again once the cause is gone (until it expires).
/// Shown to the creator and the organization's admins only, never to visitors.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum SuspendedReason {
    /// Public sharing is off for the server or the organization.
    SharingOff,
    /// The creator's account is gone or disabled, or they left the organization.
    CreatorRemoved,
    /// The creator no longer holds `dashboards:public`, read on the dashboard or query rights on
    /// one of its sources.
    CreatorRights,
    /// The dashboard is in the trash.
    DashboardTrashed,
    /// The exploration is in the trash (a public link or snapshot of an exploration).
    ExplorationTrashed,
}

/// The outcome of `creator_gate`.
pub enum Gate {
    Open(Box<OrgCtx>, Box<DashboardModel>),
    Suspended(SuspendedReason),
}

/// What a public link or snapshot needs on every request: public sharing on for the server and
/// the organization, and a creator who is still a member, still holds `dashboards:public` and may
/// still read the dashboard (not in the trash). The creator's context and the dashboard come back.
/// The caller checks expiry, revocation and the creator's query rights.
pub async fn creator_gate(
    state: &AppState,
    org_id: &str,
    created_by: Option<&str>,
    dashboard_id: &str,
) -> ApiResult<Gate> {
    if !public_enabled(state, org_id).await? {
        return Ok(Gate::Suspended(SuspendedReason::SharingOff));
    }
    let Some(ctx) = creator_ctx(state, org_id, created_by).await? else {
        return Ok(Gate::Suspended(SuspendedReason::CreatorRemoved));
    };
    if !ctx.permissions.contains(&Permission::DashboardsPublic) {
        return Ok(Gate::Suspended(SuspendedReason::CreatorRights));
    }
    let trashed: Option<(Option<i64>,)> =
        sqlx::query_as("SELECT deleted_at FROM dashboards WHERE org_id = $1 AND id = $2")
            .bind(org_id)
            .bind(dashboard_id)
            .fetch_optional(&state.db)
            .await?;
    if matches!(trashed, Some((Some(_),))) {
        return Ok(Gate::Suspended(SuspendedReason::DashboardTrashed));
    }
    match creator_model(state, &ctx, dashboard_id).await? {
        Some(model) => Ok(Gate::Open(Box::new(ctx), Box::new(model))),
        None => Ok(Gate::Suspended(SuspendedReason::CreatorRights)),
    }
}

/// The variable values a dashboard opens with: each variable's current value, constants left out
/// (they are the dashboard's own and never sent).
pub fn default_variables(model: &DashboardModel) -> BTreeMap<String, Value> {
    model
        .variables
        .iter()
        .filter(|v| v.kind != VariableType::Constant)
        .filter_map(|v| crate::dashboards::variables::saved_value(v).map(|value| (v.name.clone(), value)))
        .collect()
}

/// The stored values of a link that the dashboard still has, so a variable removed since does
/// not break the link; a value that no longer fits is refused when the queries run.
pub fn current_variables(model: &DashboardModel, stored: &BTreeMap<String, Value>) -> BTreeMap<String, Value> {
    let known: BTreeSet<&str> =
        model.variables.iter().filter(|v| v.kind != VariableType::Constant).map(|v| v.name.as_str()).collect();
    stored.iter().filter(|(k, _)| known.contains(k.as_str())).map(|(k, v)| (k.clone(), v.clone())).collect()
}

/// A dashboard's relative time range, as links store it (`now-6h` to `now`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct SharedTimeRange {
    pub from: String,
    pub to: String,
}

/// A dashboard as people without an account see it: what draws it, nothing that reaches past it.
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct PublicDashboard {
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub refresh_seconds: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub time_zone: Option<String>,
    /// `monday`, `sunday` or `saturday`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub week_start: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub fiscal_year_start_month: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub now_delay: Option<String>,
    /// `off`, `crosshair` or `tooltip`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub shared_cursor: Option<String>,
    /// The variables with their fixed values, for the header; constants are left out.
    pub variables: Vec<PublicVariable>,
    pub rows: Vec<PublicRow>,
    pub panels: Vec<PublicPanel>,
}

/// What a public page shows of a variable's value: the value itself, except that a data source
/// variable shows none (no source ids) and ad hoc filters only how many there are (no keys or
/// values), so the header can say "2 Filter".
fn public_value(v: &model::Variable, given: Option<&Value>) -> Option<Value> {
    match v.kind {
        VariableType::Datasource => None,
        VariableType::Adhoc => {
            let count = match given {
                Some(Value::Array(items)) => items.len(),
                Some(_) => 0,
                None => model::adhoc_current(v).map_or(0, |f| f.len()),
            };
            Some(Value::from(count))
        }
        _ => given.cloned(),
    }
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct PublicVariable {
    pub name: String,
    /// `query`, `custom`, `textbox` or `interval`.
    #[serde(rename = "type")]
    #[cfg_attr(test, ts(rename = "type"))]
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub label: Option<String>,
    /// The fixed value (a list for several values); absent when there is none and for data source
    /// variables; for ad hoc filters only their number.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "unknown"))]
    pub value: Option<Value>,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct PublicRow {
    pub id: String,
    pub title: String,
    pub collapsed: bool,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct PublicPanel {
    pub id: String,
    #[serde(rename = "type")]
    #[cfg_attr(test, ts(rename = "type"))]
    pub kind: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
    pub grid: PublicGrid,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub row_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub time_from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub time_shift: Option<String>,
    pub transparent: bool,
    /// The panel's shown queries by reference id only. Its steps ran on the server
    /// (`shown_response`): the answers are what the panel draws, without steps of their own.
    pub targets: Vec<PublicTarget>,
    /// The panel's options and field settings without links (`dataLinks`, cell `link`); of a
    /// graph panel's actions only those marked for public links that leave Kalzit.
    #[cfg_attr(test, ts(type = "unknown"))]
    pub options: Value,
    #[cfg_attr(test, ts(type = "unknown"))]
    pub field_config: Value,
    /// The panel's part in the interplay, which runs in the visitor's browser.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "unknown"))]
    pub interplay: Option<model::PanelInterplay>,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PublicGrid {
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct PublicTarget {
    pub ref_id: String,
    pub hide: bool,
}

/// Keys of panel options and field settings that hold addresses (data links of document and
/// graph panels, a table cell's link): removed at any depth.
const LINK_KEYS: &[&str] = &["dataLinks", "link", "links"];

fn without_links(value: &Value) -> Value {
    match value {
        Value::Object(map) => Value::Object(
            map.iter()
                .filter(|(k, _)| !LINK_KEYS.contains(&k.as_str()))
                .map(|(k, v)| (k.clone(), without_links(v)))
                .collect(),
        ),
        Value::Array(items) => Value::Array(items.iter().map(without_links).collect()),
        other => other.clone(),
    }
}

/// Whether a graph panel's action is offered on public links: marked for them, and leading out
/// of Kalzit (an address, never a dashboard or a page of this server; Graph084 board, frame 21).
fn is_public_action(action: &Value) -> bool {
    action.get("public") == Some(&Value::Bool(true))
        && action.get("target").and_then(Value::as_str) == Some("url")
        && action.get("url").and_then(Value::as_str).is_some_and(|url| !url.starts_with('/'))
}

/// Options with only the public actions (`is_public_action`); an empty list is left out.
fn public_actions(mut options: Value) -> Value {
    if let Some(map) = options.as_object_mut()
        && let Some(Value::Array(actions)) = map.remove("actions")
    {
        let kept: Vec<Value> = actions.into_iter().filter(is_public_action).collect();
        if !kept.is_empty() {
            map.insert("actions".into(), Value::Array(kept));
        }
    }
    options
}

/// Node properties a graph panel reads beyond its options' own names: the properties its
/// interplay keys carry and those its public actions fill in. They belong to the public answer
/// (Graph084 board, frames 20 and 21).
fn interplay_and_action_properties(panel: &model::Panel) -> BTreeSet<String> {
    // Keys only while the panel gives or takes: switched off, they reach no one (D2).
    let mut out: BTreeSet<String> = panel
        .interplay
        .iter()
        .filter(|i| i.give || i.take)
        .flat_map(|i| i.keys.iter().map(|k| k.property.clone()))
        .collect();
    if let Some(Value::Array(actions)) = panel.options.get("actions") {
        for action in actions.iter().filter(|a| is_public_action(a)) {
            if let Some(Value::Array(params)) = action.get("params") {
                for param in params {
                    if param.get("from").and_then(Value::as_str) == Some("property")
                        && let Some(property) = param.get("property").and_then(Value::as_str)
                    {
                        out.insert(property.to_string());
                    }
                }
            }
        }
    }
    out
}

fn enum_text<T: Serialize>(value: &T) -> Option<String> {
    serde_json::to_value(value).ok().and_then(|v| v.as_str().map(str::to_string))
}

/// What a visitor sees of `model`, with `panels` resolved (`shared_panels`) and the fixed
/// `variables`.
pub fn public_dashboard(
    model: &DashboardModel,
    panels: &[SharedPanel],
    variables: &BTreeMap<String, Value>,
) -> PublicDashboard {
    PublicDashboard {
        title: model.title.clone(),
        refresh_seconds: model.refresh_seconds,
        time_zone: model.time_zone.clone(),
        week_start: model.week_start.as_ref().and_then(enum_text),
        fiscal_year_start_month: model.fiscal_year_start_month,
        now_delay: model.now_delay.clone(),
        shared_cursor: model.shared_cursor.as_ref().and_then(enum_text),
        variables: model
            .variables
            .iter()
            // A hidden variable stays out of the public page as out of the bar.
            .filter(|v| {
                v.kind != VariableType::Constant && v.hide != Some(crate::dashboards::model::VariableHide::Variable)
            })
            .map(|v| PublicVariable {
                name: v.name.clone(),
                kind: enum_text(&v.kind).unwrap_or_default(),
                label: v.label.clone(),
                value: public_value(v, variables.get(&v.name)),
            })
            .collect(),
        rows: model
            .rows
            .iter()
            .map(|r| PublicRow { id: r.id.clone(), title: r.title.clone(), collapsed: r.collapsed })
            .collect(),
        panels: panels
            .iter()
            .map(|SharedPanel { panel: p }| PublicPanel {
                id: p.id.clone(),
                kind: p.kind.clone(),
                title: p.title.clone(),
                description: p.description.clone(),
                grid: PublicGrid { x: p.grid.x, y: p.grid.y, w: p.grid.w, h: p.grid.h },
                row_id: p.row_id.clone(),
                time_from: p.time_from.clone(),
                time_shift: p.time_shift.clone(),
                transparent: p.transparent,
                targets: p
                    .targets
                    .iter()
                    .filter(|t| !t.hide)
                    .map(|t| PublicTarget { ref_id: t.ref_id.clone(), hide: false })
                    .collect(),
                options: public_actions(without_links(&p.options)),
                field_config: without_links(&p.field_config),
                interplay: p.interplay.clone(),
            })
            .collect(),
    }
}

/// An answer as people without an account get it: the results in their shapes without the
/// executed statement, paging cursors, notices or step reports, errors reduced to their code and
/// a generic message. No query text, source name or text from the source passes.
pub fn public_response(response: QueryResponse) -> QueryResponse {
    let panel_options = response.panel_options;
    let results = response
        .results
        .into_iter()
        .map(|(ref_id, outcome)| {
            let outcome = match outcome {
                QueryOutcome::Ok { mut result, .. } => {
                    result.strip_for_sharing();
                    QueryOutcome::Ok { result, steps: None, cache: None, elapsed_ms: None }
                }
                QueryOutcome::Err { error } => QueryOutcome::Err { error: neutral_error(&error) },
            };
            (ref_id, outcome)
        })
        .collect();
    QueryResponse { results, panel_options }
}

fn neutral_error(error: &ErrorBody) -> ErrorBody {
    // A panel that hides by a filter the server cannot work out says so with the filter's place
    // in its stored set (`hidden_on_canvas`), as for a held result: nothing of the source in it.
    if error.code == "validation" && error.reason.as_deref() == Some("graph.filter_unsupported") {
        let at = error.params.as_ref().and_then(|p| p.get("filter")).and_then(|v| v.parse::<usize>().ok());
        if let Some(at) = at {
            return crate::datasources::api_error_body(crate::routes::graph_stream::unsupported_filter(at));
        }
    }
    // The code says what kind of failure it was; the message, reason and its parameters can name
    // hosts, tables or fields of the source and stay on the server.
    let code = match error.code.as_str() {
        "query_timeout" | "rate_limited" | "busy" => error.code.clone(),
        _ => "datasource_error".to_string(),
    };
    ErrorBody {
        code,
        message: "the query failed".into(),
        field: None,
        reason: None,
        params: None,
        request_id: None,
        retry_after_secs: None,
    }
}

/// The range a visitor asks for must lie within the link's window: from `now - max_window_ms` to
/// now, each with `CLOCK_SLACK_MS` of slack. A page that asks for the whole window names its start
/// from its own clock and the request arrives a moment later, and a browser clock may run
/// slightly ahead or behind: without the slack at the start, the widest range a link offers
/// would be refused.
pub fn check_window(range: TimeRange, max_window_ms: i64, now: i64) -> ApiResult<()> {
    crate::datasources::check_range(range)?;
    let earliest = now.saturating_sub(max_window_ms).saturating_sub(CLOCK_SLACK_MS);
    if range.from < earliest || range.to > now.saturating_add(CLOCK_SLACK_MS) {
        return Err(ApiError::validation(format!("the time range must lie within the last {max_window_ms} ms"))
            .with_field("timeRange")
            .because("sharing.window_exceeded")
            .param("maxWindowMs", max_window_ms));
    }
    Ok(())
}

/// How far a visitor's `to` may lie ahead of the server's clock, and their `from` before the
/// start of the window.
pub const CLOCK_SLACK_MS: i64 = 60_000;

/// The window of a new link: `requested` or `DEFAULT_WINDOW_MS`, at most `max_expiry_days`.
pub fn window(requested: Option<i64>, max_expiry_days: i64) -> ApiResult<i64> {
    let max = max_expiry_days.saturating_mul(DAY_MS);
    let window = requested.unwrap_or(DEFAULT_WINDOW_MS.min(max));
    if !(MIN_WINDOW_MS..=max).contains(&window) {
        return Err(ApiError::validation(format!("maxWindowMs must be {MIN_WINDOW_MS} to {max}"))
            .with_field("maxWindowMs")
            .because("sharing.window_invalid")
            .param("min", MIN_WINDOW_MS)
            .param("max", max));
    }
    Ok(window)
}

/// `sharing.max_expiry_days`.
pub async fn max_expiry_days(state: &AppState) -> ApiResult<i64> {
    Ok(crate::settings::get(state, "sharing.max_expiry_days").await?.as_i64().unwrap_or(365))
}

/// How long revoked and expired links and snapshots are kept (listed with their status) before
/// they are deleted, a snapshot's frozen results with it.
pub const KEEP_ENDED_MS: i64 = 30 * DAY_MS;

/// How long the hash of a deleted link or snapshot still counts as a known token.
pub const KEEP_TOMBSTONES_MS: i64 = 90 * DAY_MS;

/// Deletes links and snapshots that expired or were revoked `KEEP_ENDED_MS` before `now`, keeping
/// their token hashes as tombstones for `KEEP_TOMBSTONES_MS`; the number of links and snapshots
/// deleted. All in one transaction.
pub async fn purge_ended(db: &sqlx::AnyPool, now: i64) -> ApiResult<u64> {
    let before = now.saturating_sub(KEEP_ENDED_MS);
    let mut tx = crate::db::begin(db).await?;
    for sql in [
        "INSERT INTO share_tombstones (token_hash, purged_at) SELECT token_hash, $2 FROM public_links \
         WHERE expires_at <= $1 OR revoked_at <= $1 ON CONFLICT (token_hash) DO NOTHING",
        "INSERT INTO share_tombstones (token_hash, purged_at) SELECT token_hash, $2 FROM snapshots \
         WHERE token_hash IS NOT NULL AND (expires_at <= $1 OR revoked_at <= $1) ON CONFLICT (token_hash) DO NOTHING",
        "INSERT INTO share_tombstones (token_hash, purged_at) SELECT token_hash, $2 FROM exploration_links \
         WHERE expires_at <= $1 OR revoked_at <= $1 ON CONFLICT (token_hash) DO NOTHING",
        "INSERT INTO share_tombstones (token_hash, purged_at) SELECT token_hash, $2 FROM exploration_snapshots \
         WHERE token_hash IS NOT NULL AND (expires_at <= $1 OR revoked_at <= $1) ON CONFLICT (token_hash) DO NOTHING",
    ] {
        sqlx::query(sql).bind(before).bind(now).execute(&mut *tx).await?;
    }
    let mut deleted = 0;
    for sql in [
        "DELETE FROM public_links WHERE expires_at <= $1 OR revoked_at <= $1",
        "DELETE FROM snapshots WHERE expires_at <= $1 OR revoked_at <= $1",
        // Public links and snapshots of explorations (`routes::exploration_sharing`).
        "DELETE FROM exploration_links WHERE expires_at <= $1 OR revoked_at <= $1",
        "DELETE FROM exploration_snapshots WHERE expires_at <= $1 OR revoked_at <= $1",
    ] {
        deleted += sqlx::query(sql).bind(before).execute(&mut *tx).await?.rows_affected();
    }
    sqlx::query("DELETE FROM share_tombstones WHERE purged_at <= $1")
        .bind(now.saturating_sub(KEEP_TOMBSTONES_MS))
        .execute(&mut *tx)
        .await?;
    crate::db::commit(tx).await?;
    Ok(deleted)
}

/// Deletes ended links and snapshots every hour, on one server of a cluster (the leader).
pub fn spawn_cleanup(state: AppState) {
    use crate::db::JobError;
    let cluster_state = state.clone();
    crate::cluster::spawn_job(
        &cluster_state,
        "sharing:cleanup",
        "deleting ended public links and snapshots",
        crate::db::Schedule::hourly(),
        move || {
            let state = state.clone();
            async move {
                match purge_ended(state.background.db(), state.clock.now_ms()).await {
                    Ok(0) => Ok(()),
                    Ok(n) => {
                        tracing::info!("deleted {n} public links and snapshots 30 days after they ended");
                        Ok(())
                    }
                    Err(e) if e.code == "busy" => Err(JobError::Busy(e.message)),
                    Err(e) => Err(JobError::Failed(e.message)),
                }
            }
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shapes::QueryResult;
    use serde_json::json;

    fn model(value: Value) -> DashboardModel {
        model::parse(value).unwrap()
    }

    fn sample() -> DashboardModel {
        model(json!({
            "schemaVersion": model::SCHEMA_VERSION, "title": "Umsatz", "timeRange": { "from": "now-6h", "to": "now" },
            "tags": ["intern"],
            "variables": [
                { "name": "region", "type": "custom", "options": ["Nord", "Süd"], "current": { "value": "Nord" } },
                { "name": "secret", "type": "constant", "current": "db-intern-01" }
            ],
            "annotations": [ { "id": "a", "name": "Releases", "datasourceId": "ds-a", "query": { "sql": "SELECT 1" } } ],
            "links": [ { "type": "url", "title": "Intern", "url": "https://intern.example/" } ],
            "panels": [ {
                "id": "p1", "type": "table", "title": "Bestellungen", "grid": { "x": 0, "y": 0, "w": 12, "h": 8 },
                "targets": [ { "refId": "A", "datasourceId": "ds-1", "query": { "sql": "SELECT * FROM orders" } } ],
                "links": [ { "title": "Details", "url": "/dashboards/other" } ],
                "fieldConfig": { "defaults": {}, "overrides": [ { "matcher": { "type": "name", "value": "url" },
                    "properties": { "cellDisplay": "link", "link": "https://example.org/q?v=${__value}" } } ] }
            } ]
        }))
    }

    #[test]
    fn the_public_view_holds_no_query_source_annotation_or_link() {
        let m = sample();
        let panels: Vec<SharedPanel> = m.panels.iter().map(|p| SharedPanel { panel: p.clone() }).collect();
        let view = public_dashboard(&m, &panels, &default_variables(&m));
        let text = serde_json::to_string(&view).unwrap();
        for leak in [
            "SELECT",
            "ds-1",
            "ds-a",
            "Releases",
            "intern.example",
            "/dashboards/other",
            "example.org",
            "db-intern-01",
            "secret",
        ] {
            assert!(!text.contains(leak), "{leak} in {text}");
        }
        assert_eq!(view.variables.len(), 1);
        assert_eq!(view.variables[0].value, Some(json!("Nord")));
        assert_eq!(view.panels[0].targets[0].ref_id, "A");
        assert_eq!(view.panels[0].field_config["overrides"][0]["properties"]["cellDisplay"], "link");
    }

    #[test]
    fn defaults_take_current_values_and_leave_constants_out() {
        let m = sample();
        assert_eq!(default_variables(&m), BTreeMap::from([("region".to_string(), json!("Nord"))]));
        let stored = BTreeMap::from([("region".to_string(), json!("Süd")), ("gone".to_string(), json!(1))]);
        assert_eq!(current_variables(&m, &stored), BTreeMap::from([("region".to_string(), json!("Süd"))]));
    }

    #[test]
    fn public_answers_keep_their_shape_and_lose_how_they_were_made() {
        let graph: QueryResult = serde_json::from_value(json!({ "shape": "graph", "graph": {
            "nodes": [ { "id": "1", "labels": ["Person"], "properties": { "name": "Ana" } } ],
            "edges": [], "schema": { "labels": ["Person"], "edgeTypes": [], "propertyKeys": {} } } }))
        .unwrap();
        let frame: QueryResult = serde_json::from_value(json!({ "shape": "frame", "frame": {
            "fields": [ { "name": "n", "type": "number", "values": [1] } ],
            "meta": { "executedQuery": "SELECT n FROM secret_table", "rowsTruncated": false, "notices": [] } } }))
        .unwrap();
        let error = ErrorBody {
            code: "datasource_error".into(),
            message: "connection to db-intern-01:5432 refused".into(),
            field: None,
            reason: Some("target.refused".into()),
            params: Some(BTreeMap::from([("host".into(), "db-intern-01".into())])),
            request_id: None,
            retry_after_secs: None,
        };
        let response = QueryResponse {
            panel_options: None,
            results: BTreeMap::from([
                ("G".into(), QueryOutcome::Ok { result: graph.clone(), steps: None, cache: None, elapsed_ms: Some(5) }),
                ("F".into(), QueryOutcome::Ok { result: frame, steps: None, cache: None, elapsed_ms: None }),
                ("E".into(), QueryOutcome::Err { error }),
            ]),
        };
        let shared = public_response(response);
        let text = serde_json::to_string(&shared).unwrap();
        assert!(
            !text.contains("secret_table") && !text.contains("db-intern-01") && !text.contains("elapsedMs"),
            "{text}"
        );
        let QueryOutcome::Ok { result, .. } = &shared.results["G"] else { panic!("{text}") };
        assert_eq!(result, &graph);
        assert!(matches!(&shared.results["F"], QueryOutcome::Ok { result: QueryResult::Frame { .. }, .. }));
    }

    #[test]
    fn windows_are_bounded_by_the_longest_expiry() {
        assert_eq!(window(None, 365).unwrap(), DEFAULT_WINDOW_MS);
        assert_eq!(window(None, 2).unwrap(), 2 * DAY_MS);
        assert!(window(Some(MIN_WINDOW_MS - 1), 365).is_err());
        assert!(window(Some(30 * DAY_MS), 30).is_ok() && window(Some(30 * DAY_MS + 1), 30).is_err());
    }

    #[test]
    fn visitors_look_back_within_the_window_only() {
        let hour = 3_600_000;
        let now = 1_800_000_000_000;
        let ok = |from, to| check_window(TimeRange { from, to }, 24 * hour, now);
        assert!(ok(now - 24 * hour, now).is_ok());
        assert!(ok(now - hour, now + CLOCK_SLACK_MS).is_ok());
        // The whole window, named by a page a moment before the request arrived or by a browser
        // whose clock is a little behind: the start has the same slack as the end.
        assert!(ok(now - 24 * hour - 250, now - 250).is_ok());
        assert!(ok(now - 24 * hour - CLOCK_SLACK_MS, now).is_ok());
        for (from, to) in [
            (now - 24 * hour - CLOCK_SLACK_MS - 1, now),
            (now - hour, now + CLOCK_SLACK_MS + 1),
            (now - 48 * hour, now - 30 * hour),
        ] {
            let e = ok(from, to).unwrap_err();
            assert_eq!(e.reason.unwrap().code, "sharing.window_exceeded");
        }
    }

    #[test]
    fn tokens_are_long_random_and_looked_up_by_hash() {
        let (token, hash) = new_token();
        // 256 random bits, at least the 128 the owner asked for.
        assert!(token.len() >= 43);
        assert_eq!(token_hash(&token), Some(hash));
        assert_eq!(token_hash("short"), None);
        assert_eq!(token_hash(&format!("{}!", &token[1..])), None);
    }

    fn ok(result: Value) -> QueryOutcome {
        QueryOutcome::Ok { result: serde_json::from_value(result).unwrap(), steps: None, cache: None, elapsed_ms: None }
    }

    fn panel(value: Value) -> model::Panel {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn answers_hold_what_the_panel_shows_after_its_steps() {
        let frame = |values: Value| json!({ "shape": "frame", "frame": { "fields": [ { "name": "amount", "type": "number", "values": values } ] } });
        let p = panel(json!({
            "id": "p", "type": "table", "grid": { "x": 0, "y": 0, "w": 1, "h": 1 },
            "targets": [ { "refId": "A", "datasourceId": "d", "query": {} },
                         { "refId": "B", "datasourceId": "d", "query": {}, "hide": true } ],
            "transformations": [ { "id": "s", "type": "calculate", "frame": "A", "name": "double", "expression": "amount * 2" } ]
        }));
        let response = QueryResponse {
            panel_options: None,
            results: BTreeMap::from([("A".into(), ok(frame(json!([1, 2])))), ("B".into(), ok(frame(json!([99]))))]),
        };
        let shown = serde_json::to_value(shown(&p, response, 5, Default::default())).unwrap();
        assert!(shown["results"].get("B").is_none(), "the hidden query is left out: {shown}");
        let fields = &shown["results"]["A"]["result"]["frame"]["fields"];
        assert_eq!(fields[1]["name"], "double", "{shown}");
        assert_eq!(fields[1]["values"], json!([2.0, 4.0]), "{shown}");
    }

    #[test]
    fn graph_panels_without_details_keep_only_named_properties() {
        let graph = json!({ "shape": "graph", "graph": {
            "nodes": [ { "id": "1", "labels": ["Person"], "properties": { "name": "Ana", "salary": 9000, "team": "A" } } ],
            "edges": [ { "id": "e", "type": "KENNT", "from": "1", "to": "1", "properties": { "since": 2020, "note": "x" } } ],
            "schema": { "labels": ["Person"], "edgeTypes": ["KENNT"],
                        "propertyKeys": { "Person": ["name", "salary", "team"], "KENNT": ["since", "note"] } } } });
        let with = |details: bool, caption: &str| {
            let p = panel(json!({
                "id": "p", "type": "network", "grid": { "x": 0, "y": 0, "w": 1, "h": 1 },
                "targets": [ { "refId": "A", "datasourceId": "d", "query": {} } ],
                "options": { "clickDetails": details, "caption": caption, "colorProperty": "team", "edgeWidthBy": "since" }
            }));
            let response =
                QueryResponse { panel_options: None, results: BTreeMap::from([("A".into(), ok(graph.clone()))]) };
            serde_json::to_value(shown(&p, response, 5, Default::default())).unwrap()
        };
        // Without a caption of its own the node keeps the first usual name property.
        let lean = with(false, "");
        let g = &lean["results"]["A"]["result"]["graph"];
        assert_eq!(g["nodes"][0]["properties"], json!({ "name": "Ana", "team": "A" }));
        assert_eq!(g["edges"][0]["properties"], json!({ "since": 2020 }));
        assert_eq!(g["schema"]["propertyKeys"], json!({ "Person": ["name", "team"], "KENNT": ["since"] }));
        // A named caption is kept instead.
        let named = with(false, "salary");
        let g = &named["results"]["A"]["result"]["graph"];
        assert_eq!(g["nodes"][0]["properties"], json!({ "salary": 9000, "team": "A" }));
        // A named caption the node has no text for falls back to the usual name properties.
        let missing = with(false, "spitzname");
        let g = &missing["results"]["A"]["result"]["graph"];
        assert_eq!(g["nodes"][0]["properties"], json!({ "name": "Ana", "team": "A" }));
        let full = with(true, "");
        assert_eq!(full["results"]["A"]["result"]["graph"]["nodes"][0]["properties"]["salary"], 9000);
    }

    #[test]
    fn graph_panels_without_details_keep_what_their_filters_read() {
        let graph = json!({ "shape": "graph", "graph": {
            "nodes": [ { "id": "1", "labels": ["Person"], "properties": { "name": "Ana", "salary": 9000, "city": "Kiel", "secret": "x" } },
                       { "id": "2", "labels": ["Person"], "properties": { "name": "Ben", "salary": 100, "city": "Bonn", "secret": "y" } },
                       { "id": "3", "labels": ["Company"], "properties": { "name": "Werft", "salary": 5, "city": "Kiel", "since": 1999 } } ],
            "edges": [ { "id": "e", "type": "KENNT", "from": "1", "to": "2", "properties": { "since": 2020, "salary": 1, "weight": 2, "note": "x" } },
                       { "id": "w", "type": "ARBEITET", "from": "1", "to": "3", "properties": { "since": 2010, "salary": 7, "weight": 3 } } ],
            "schema": { "labels": ["Person", "Company"], "edgeTypes": ["KENNT", "ARBEITET"],
                        "propertyKeys": { "Person": ["name", "salary", "city", "secret"], "Company": ["name", "salary", "city", "since"],
                                          "KENNT": ["since", "salary", "weight", "note"], "ARBEITET": ["since", "salary", "weight"] } } } });
        let with = |mode: &str| {
            let p = panel(json!({
                "id": "p", "type": "network", "grid": { "x": 0, "y": 0, "w": 1, "h": 1 },
                "targets": [ { "refId": "A", "datasourceId": "d", "query": {} } ],
                "options": { "clickDetails": false, "filters": { "mode": mode, "filters": [
                    { "id": "a", "target": { "kind": "node", "label": "Person" }, "property": "salary",
                      "condition": { "kind": "range", "min": 1000 } },
                    { "id": "b", "target": { "kind": "node" }, "property": "city",
                      "condition": { "kind": "values", "values": ["Kiel"] } },
                    { "id": "c", "target": { "kind": "edge", "type": "KENNT" }, "property": "since",
                      "condition": { "kind": "range", "max": 2021 } },
                    { "id": "d", "target": { "kind": "edge" }, "property": "weight",
                      "condition": { "kind": "range", "min": 1 } },
                    { "id": "f", "target": { "kind": "node" }, "property": "@degree",
                      "condition": { "kind": "range", "min": 1 } } ] } }
            }));
            let response =
                QueryResponse { panel_options: None, results: BTreeMap::from([("A".into(), ok(graph.clone()))]) };
            serde_json::to_value(shown(&p, response, 5, Default::default())).unwrap()
        };
        // Dimming: everything goes, and the page fades what does not match.
        let shown = with("dim");
        let g = &shown["results"]["A"]["result"]["graph"];
        let find = |list: &str, id: &str| {
            g[list].as_array().unwrap().iter().find(|item| item["id"] == id).unwrap()["properties"].clone()
        };
        // The page filters the same values as the panel: each filter's property stays on its
        // target only; what nothing reads there still goes.
        assert_eq!(find("nodes", "1"), json!({ "name": "Ana", "salary": 9000, "city": "Kiel" }), "{shown}");
        assert_eq!(find("nodes", "2"), json!({ "name": "Ben", "salary": 100, "city": "Bonn" }), "{shown}");
        // The salary filter is about Person: a Company keeps no salary, and no edge either.
        assert_eq!(find("nodes", "3"), json!({ "name": "Werft", "city": "Kiel" }), "{shown}");
        assert_eq!(find("edges", "e"), json!({ "since": 2020, "weight": 2 }), "{shown}");
        // The since filter is about KENNT, the weight filter about every edge.
        assert_eq!(find("edges", "w"), json!({ "weight": 3 }), "{shown}");
        // The schema lists per label and type only what is left there.
        assert_eq!(
            g["schema"]["propertyKeys"],
            json!({ "Person": ["name", "salary", "city"], "Company": ["name", "city"],
                    "KENNT": ["since", "weight"], "ARBEITET": ["weight"] }),
            "{shown}"
        );
        // Hiding: what the panel hides does not go out (D2). Ben earns too little and is not from
        // Kiel, so he and his edge are left out, and with it the edge type KENNT.
        let shown = with("hide");
        let g = &shown["results"]["A"]["result"]["graph"];
        let ids = |list: &str| -> Vec<&str> {
            g[list].as_array().unwrap().iter().map(|item| item["id"].as_str().unwrap()).collect()
        };
        assert_eq!((ids("nodes"), ids("edges")), (vec!["1", "3"], vec!["w"]), "{shown}");
        assert_eq!(g["nodes"][0]["properties"], json!({ "name": "Ana", "salary": 9000, "city": "Kiel" }), "{shown}");
        assert_eq!(g["schema"]["edgeTypes"], json!(["ARBEITET"]), "{shown}");
        assert_eq!(
            g["schema"]["propertyKeys"],
            json!({ "Person": ["name", "salary", "city"], "Company": ["name", "city"], "ARBEITET": ["weight"] }),
            "{shown}"
        );
    }

    /// A network panel with details over `graph`, hiding by `filters`, and what of it the panel
    /// shows (`shown`; visitors get it through `public_response`).
    fn hidden_by(filters: Value, graph: Value) -> QueryResponse {
        let p = panel(json!({
            "id": "p", "type": "network", "grid": { "x": 0, "y": 0, "w": 1, "h": 1 },
            "targets": [ { "refId": "A", "datasourceId": "d", "query": {} } ],
            "options": { "filters": { "mode": "hide", "filters": filters } }
        }));
        let response = QueryResponse { panel_options: None, results: BTreeMap::from([("A".into(), ok(graph))]) };
        shown(&p, response, 5, Default::default())
    }

    fn ids_in(shown: &Value, list: &str) -> Vec<String> {
        shown["results"]["A"]["result"]["graph"][list]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["id"].as_str().unwrap().to_string())
            .collect()
    }

    /// Ana and Ben (Person) know each other, Ana works at the Werft (Company), Cem (Person) is alone.
    fn people() -> Value {
        json!({ "shape": "graph", "graph": {
            "nodes": [ { "id": "1", "labels": ["Person"], "properties": { "name": "Ana", "age": 40 } },
                       { "id": "2", "labels": ["Person"], "properties": { "name": "Ben", "age": "unbekannt" } },
                       { "id": "3", "labels": ["Company"], "properties": { "name": "Werft" } },
                       { "id": "4", "labels": ["Person"], "properties": { "name": "Cem", "age": 20 } } ],
            "edges": [ { "id": "e", "type": "KENNT", "from": "1", "to": "2", "properties": { "since": 2020 } },
                       { "id": "w", "type": "ARBEITET", "from": "1", "to": "3", "properties": {} } ],
            "notices": [ { "severity": "info", "code": "graph.columns_omitted", "params": { "label": "Company" }, "text": "x" },
                         { "severity": "warning", "code": "graph.incomplete", "text": "" } ],
            "schema": { "labels": ["Person", "Company"], "edgeTypes": ["KENNT", "ARBEITET"],
                        "propertyKeys": { "Person": ["name", "age"], "Company": ["name"], "KENNT": ["since"] } } } })
    }

    #[test]
    fn hiding_filters_work_as_the_canvas_works_them_on_a_graph_sent_whole() {
        let hidden = |filters: Value| serde_json::to_value(hidden_by(filters, people())).unwrap();
        // A label hidden as a whole is not named, nor are the notices that may name it.
        let shown = hidden(json!([{ "id": "l", "target": { "kind": "node" }, "property": "@label",
                                    "condition": { "kind": "values", "values": ["Person"] } }]));
        assert_eq!(
            (ids_in(&shown, "nodes"), ids_in(&shown, "edges")),
            (vec!["1".into(), "2".into(), "4".into()], vec!["e".to_string()])
        );
        let g = &shown["results"]["A"]["result"]["graph"];
        assert_eq!(
            (g["schema"]["labels"].clone(), g["schema"]["edgeTypes"].clone()),
            (json!(["Person"]), json!(["KENNT"]))
        );
        assert_eq!(g["notices"], json!([{ "severity": "warning", "code": "graph.incomplete", "text": "" }]), "{shown}");
        assert!(!shown.to_string().contains("Company") && !shown.to_string().contains("Werft"), "{shown}");
        // An edge filter leaves out a node whose edges it reads when none of them passes (Ben),
        // never one it reads no edge of (Cem).
        let shown = hidden(json!([{ "id": "s", "target": { "kind": "edge", "type": "KENNT" }, "property": "since",
                                    "condition": { "kind": "range", "min": 2021 } }]));
        assert_eq!(ids_in(&shown, "nodes"), vec!["3", "4"], "{shown}");
        assert_eq!(ids_in(&shown, "edges"), Vec::<String>::new(), "{shown}");
        // A value of another kind counts as none: Ben's age is text, kept as missing.
        let shown = hidden(json!([{ "id": "a", "target": { "kind": "node", "label": "Person" }, "property": "age",
                                    "condition": { "kind": "range", "min": 30 } }]));
        assert_eq!(ids_in(&shown, "nodes"), vec!["1", "2", "3"], "{shown}");
        // An open filter lets everything through, as on the canvas.
        let shown = hidden(json!([{ "id": "o", "target": { "kind": "node" }, "property": "name", "keepMissing": false,
                                    "condition": { "kind": "values", "values": [] } }]));
        assert_eq!(ids_in(&shown, "nodes").len(), 4, "{shown}");
        assert_eq!(shown["results"]["A"]["result"]["graph"]["notices"].as_array().unwrap().len(), 2, "{shown}");
    }

    #[test]
    fn a_hiding_set_the_server_cannot_work_out_sends_nothing_of_the_graph() {
        // A lifetime: `422 graph.filter_unsupported` with the filter's place, as for a held result.
        let filters = json!([
            { "id": "ok", "target": { "kind": "node" }, "property": "name", "condition": { "kind": "values", "values": ["Ana"] } },
            { "id": "life", "target": { "kind": "node" }, "property": "von", "condition": { "kind": "time", "from": 0, "until": "bis" } }
        ]);
        let answer = serde_json::to_value(public_response(hidden_by(filters, people()))).unwrap();
        let error = &answer["results"]["A"]["error"];
        assert_eq!(
            (error["code"].as_str(), error["reason"].as_str()),
            (Some("validation"), Some("graph.filter_unsupported"))
        );
        assert_eq!(error["params"], json!({ "filter": "1" }), "{answer}");
        assert!(answer["results"]["A"].get("result").is_none(), "{answer}");
        // A stored hiding set that does not read: the neutral error, nothing of the graph.
        let p = panel(json!({
            "id": "p", "type": "network", "grid": { "x": 0, "y": 0, "w": 1, "h": 1 },
            "targets": [ { "refId": "A", "datasourceId": "d", "query": {} } ],
            "options": { "filters": { "mode": "hide", "filters": [ { "id": "x", "unknown": true } ] } }
        }));
        let response = QueryResponse { panel_options: None, results: BTreeMap::from([("A".into(), ok(people()))]) };
        let answer = serde_json::to_value(public_response(shown(&p, response, 5, Default::default()))).unwrap();
        assert_eq!(answer["results"]["A"]["error"]["code"], "datasource_error", "{answer}");
        assert!(!answer.to_string().contains("Ana"), "{answer}");
        // A path panel has no filter bar: its graph goes as before.
        let p = panel(json!({
            "id": "p", "type": "path", "grid": { "x": 0, "y": 0, "w": 1, "h": 1 },
            "targets": [ { "refId": "A", "datasourceId": "d", "query": {} } ],
            "options": { "filters": { "mode": "hide", "filters": [ { "id": "x", "unknown": true } ] } }
        }));
        let response = QueryResponse { panel_options: None, results: BTreeMap::from([("A".into(), ok(people()))]) };
        let answer = serde_json::to_value(shown(&p, response, 5, Default::default())).unwrap();
        assert!(answer["results"]["A"].get("result").is_some(), "{answer}");
    }

    #[test]
    fn graph_panels_without_details_keep_what_their_time_bar_reads() {
        let graph = json!({ "shape": "graph", "graph": {
            "nodes": [ { "id": "1", "labels": ["Person"], "properties": { "name": "Ana", "seit": "2020-01-01", "bis": "2026-01-01", "secret": "x" } },
                       { "id": "2", "labels": ["Firma"], "properties": { "name": "Werft", "seit": "1999-01-01", "changed": "2026-02-02", "bis": "2030-01-01" } } ],
            "edges": [ { "id": "e", "type": "KAUFT", "from": "1", "to": "2", "properties": { "am": "2026-03-01", "note": "x" } } ],
            "schema": { "labels": ["Person", "Firma"], "edgeTypes": ["KAUFT"],
                        "propertyKeys": { "Person": ["name", "seit", "bis", "secret"], "Firma": ["name", "seit", "changed", "bis"],
                                          "KAUFT": ["am", "note"] } } } });
        let p = panel(json!({
            "id": "p", "type": "network", "grid": { "x": 0, "y": 0, "w": 1, "h": 1 },
            "targets": [ { "refId": "A", "datasourceId": "d", "query": {} } ],
            "options": { "clickDetails": false,
                "timeBar": { "sources": [
                    { "target": { "kind": "edge", "type": "KAUFT" }, "property": "am" },
                    { "target": { "kind": "node", "label": "Firma" }, "property": "changed", "changed": true } ] },
                "filters": { "mode": "dim", "filters": [
                    { "id": "t", "target": { "kind": "node", "label": "Person" }, "property": "seit",
                      "condition": { "kind": "time", "from": 0, "to": 1, "until": "bis" } } ] } }
        }));
        let response = QueryResponse { panel_options: None, results: BTreeMap::from([("A".into(), ok(graph))]) };
        let shown = serde_json::to_value(shown(&p, response, 5, Default::default())).unwrap();
        let g = &shown["results"]["A"]["result"]["graph"];
        // The lifetime of the filter (start and end) stays on Person, the time bar's sources on
        // their own label and type; nothing else the panel does not show.
        assert_eq!(
            g["nodes"][0]["properties"],
            json!({ "name": "Ana", "seit": "2020-01-01", "bis": "2026-01-01" }),
            "{shown}"
        );
        assert_eq!(g["nodes"][1]["properties"], json!({ "name": "Werft", "changed": "2026-02-02" }), "{shown}");
        assert_eq!(g["edges"][0]["properties"], json!({ "am": "2026-03-01" }), "{shown}");
    }

    #[test]
    fn the_public_schema_names_only_what_is_left() {
        let mut graph: crate::shapes::GraphSet = serde_json::from_value(json!({
            "nodes": [
                { "id": "a", "labels": ["Person"], "properties": { "name": "Ada" } },
                { "id": "b", "labels": ["Company"], "properties": { "city": "Bonn" } },
            ],
            "edges": [{ "id": "e", "type": "KENNT", "from": "a", "to": "a", "properties": {} }],
            "schema": {
                "labels": ["Person", "Whistleblower", "Company"],
                "edgeTypes": ["MELDET", "KENNT"],
                "propertyKeys": {
                    "Person": ["name", "city"], "Company": ["name", "city"],
                    "Whistleblower": ["name"], "KENNT": ["since"], "MELDET": ["at"],
                },
            },
        }))
        .unwrap();
        prune_schema(&mut graph);
        // Labels and types the cut left without a node or edge are not named, in the order kept.
        assert_eq!(graph.schema.labels, ["Person", "Company"]);
        assert_eq!(graph.schema.edge_types, ["KENNT"]);
        // A key left on one label is not listed for another; KENNT stays, as one edge does, with
        // no key, as that edge has none.
        assert_eq!(
            serde_json::to_value(&graph.schema.property_keys).unwrap(),
            json!({ "Person": ["name"], "Company": ["city"], "KENNT": [] })
        );
    }

    #[test]
    fn a_label_and_an_edge_type_of_one_name_keep_their_own_keys() {
        let schema = json!({
            "labels": ["Rolle", "Person"],
            "edgeTypes": ["Rolle"],
            "propertyKeys": { "Rolle": ["titel", "seit"], "Person": ["name"] },
        });
        let graph = |nodes: Value, edges: Value| -> crate::shapes::GraphSet {
            let mut graph: crate::shapes::GraphSet =
                serde_json::from_value(json!({ "nodes": nodes, "edges": edges, "schema": schema })).unwrap();
            prune_schema(&mut graph);
            graph
        };
        let person = json!({ "id": "p", "labels": ["Person"], "properties": { "name": "Ada" } });
        let node = json!({ "id": "r", "labels": ["Rolle"], "properties": { "titel": "Chefin" } });
        let edge = json!({ "id": "e", "type": "Rolle", "from": "p", "to": "p", "properties": { "seit": 2020 } });
        // Both left: the name reads as the label, and an edge's key does not join the label's.
        let both = graph(json!([person, node]), json!([edge]));
        assert_eq!(both.schema.labels, ["Rolle", "Person"]);
        assert_eq!(both.schema.edge_types, ["Rolle"]);
        assert_eq!(both.schema.property_keys["Rolle"], ["titel"]);
        // Only the edge left: the label is not named, and the name lists the edge's keys.
        let edge_only = graph(json!([person]), json!([edge]));
        assert_eq!(edge_only.schema.labels, ["Person"]);
        assert_eq!(edge_only.schema.edge_types, ["Rolle"]);
        assert_eq!(edge_only.schema.property_keys["Rolle"], ["seit"]);
        // Only the node left: the edge type is not named, and the edge's key is not listed.
        let node_only = graph(json!([person, node]), json!([]));
        assert_eq!(node_only.schema.edge_types, Vec::<String>::new());
        assert_eq!(node_only.schema.property_keys["Rolle"], ["titel"]);
    }

    #[test]
    fn public_views_offer_only_public_actions_out_of_kalzit_and_keep_the_interplay() {
        let mut m = sample();
        let mut graph = panel(json!({
            "id": "g", "type": "network", "title": "Kunden", "grid": { "x": 0, "y": 8, "w": 12, "h": 8 },
            "targets": [ { "refId": "A", "datasourceId": "ds-1", "query": {} } ],
            "interplay": { "give": true, "take": true, "keys": [{ "label": "Kunde", "property": "kundennr", "key": "kundennr" }] },
            "options": { "actions": [
                { "title": "CRM", "target": "url", "url": "https://crm.example/${k}", "public": true,
                  "params": [{ "name": "k", "from": "property", "property": "kundennr" }] },
                { "title": "Intern", "target": "url", "url": "https://intern.example/${k}",
                  "params": [{ "name": "k", "from": "id" }] },
                { "title": "Detail", "target": "dashboard", "dashboardId": "d-secret" },
                { "title": "Seite", "target": "page", "url": "/explore" }
            ] }
        }));
        let panels = |m: &DashboardModel| -> Vec<SharedPanel> {
            m.panels.iter().map(|p| SharedPanel { panel: p.clone() }).collect()
        };
        m.panels.push(graph.clone());
        let view = public_dashboard(&m, &panels(&m), &default_variables(&m));
        let text = serde_json::to_string(&view).unwrap();
        for leak in ["intern.example", "d-secret", "/explore", "Seite"] {
            assert!(!text.contains(leak), "{leak} in {text}");
        }
        let actions = view.panels[1].options["actions"].as_array().unwrap();
        assert_eq!(actions.len(), 1);
        assert_eq!(actions[0]["title"], "CRM");
        assert_eq!(view.panels[1].interplay.as_ref().unwrap().keys[0].property, "kundennr");
        assert!(view.panels[0].interplay.is_none());
        // Without a public action the list is left out.
        graph.options = json!({ "actions": [{ "title": "Detail", "target": "dashboard", "dashboardId": "d" }] });
        m.panels[1] = graph;
        let view = public_dashboard(&m, &panels(&m), &default_variables(&m));
        assert!(view.panels[1].options.get("actions").is_none());
    }

    #[test]
    fn lean_public_graphs_keep_the_properties_of_keys_and_public_actions() {
        let graph = json!({ "shape": "graph", "graph": {
            "nodes": [ { "id": "1", "labels": ["Kunde"],
                         "properties": { "name": "Ana", "kundennr": "K-1", "crm": "c-9", "geheim": "x", "intern": "y" } } ],
            "edges": [], "schema": { "labels": ["Kunde"], "edgeTypes": [], "propertyKeys": {} } } });
        let nodes = |interplay: Value| {
            let p = panel(json!({
                "id": "p", "type": "network", "grid": { "x": 0, "y": 0, "w": 1, "h": 1 },
                "targets": [ { "refId": "A", "datasourceId": "d", "query": {} } ],
                "interplay": interplay,
                "options": { "clickDetails": false, "actions": [
                    { "title": "CRM", "target": "url", "url": "https://crm.example/${c}", "public": true,
                      "params": [{ "name": "c", "from": "property", "property": "crm" }] },
                    { "title": "Intern", "target": "url", "url": "https://intern.example/${c}",
                      "params": [{ "name": "c", "from": "property", "property": "intern" }] }
                ] }
            }));
            let response =
                QueryResponse { panel_options: None, results: BTreeMap::from([("A".into(), ok(graph.clone()))]) };
            serde_json::to_value(shown(&p, response, 5, Default::default())).unwrap()["results"]["A"]["result"]["graph"]
                ["nodes"][0]["properties"]
                .clone()
        };
        assert_eq!(
            nodes(json!({ "give": true, "keys": [{ "label": "Kunde", "property": "kundennr", "key": "kundennr" }] })),
            json!({ "name": "Ana", "kundennr": "K-1", "crm": "c-9" })
        );
        assert_eq!(
            nodes(json!({ "take": true, "keys": [{ "label": "Kunde", "property": "kundennr", "key": "kundennr" }] })),
            json!({ "name": "Ana", "kundennr": "K-1", "crm": "c-9" })
        );
        assert_eq!(nodes(json!({})), json!({ "name": "Ana", "crm": "c-9" }));
        // Keys of a panel that neither gives nor takes stay out.
        assert_eq!(
            nodes(json!({ "give": false, "take": false,
                          "keys": [{ "label": "Kunde", "property": "kundennr", "key": "kundennr" }] })),
            json!({ "name": "Ana", "crm": "c-9" })
        );
    }

    /// The node properties a network panel's public answer keeps with `options`.
    fn public_graph_nodes(kind: &str, options: Value, graph: &Value) -> Vec<Value> {
        let p = panel(json!({
            "id": "p", "type": kind, "grid": { "x": 0, "y": 0, "w": 1, "h": 1 },
            "targets": [ { "refId": "A", "datasourceId": "d", "query": {} } ],
            "options": options
        }));
        let response =
            QueryResponse { panel_options: None, results: BTreeMap::from([("A".into(), ok(graph.clone()))]) };
        let shown = serde_json::to_value(shown(&p, response, 5, Default::default())).unwrap();
        let nodes = shown["results"]["A"]["result"]["graph"]["nodes"].as_array().unwrap().clone();
        nodes.into_iter().map(|n| n["properties"].clone()).collect()
    }

    #[test]
    fn graphs_on_the_map_layout_without_details_keep_their_place() {
        let graph = json!({ "shape": "graph", "graph": {
            "nodes": [
                { "id": "1", "labels": ["Lager"], "properties": {
                    "name": "Nord", "lat": 53.55, "lon": 9.99, "umsatz": 12, "tiefe": 500,
                    "pos": { "$type": "point", "srid": 4326, "x": 9.9, "y": 53.5, "notiz": "Tor 3" } } },
                { "id": "2", "labels": ["Lager"], "properties": {
                    "name": "Sued", "breite": 48.1, "laenge": 11.6, "umsatz": 7, "tiefe": 300 } },
                { "id": "3", "labels": ["Kunde"], "properties": {
                    "name": "Anna",
                    "location": { "lat": 52.5, "lon": 13.4, "street": "Hauptstr. 1", "customer": "geheim" },
                    "plan": { "$type": "point", "srid": 7203, "x": 3, "y": 4 } } }
            ],
            "edges": [],
            "schema": { "labels": ["Lager", "Kunde"], "edgeTypes": [],
                        "propertyKeys": { "Lager": ["name", "lat", "lon", "umsatz", "tiefe", "pos", "breite", "laenge"],
                                          "Kunde": ["name", "location", "plan"] } } } });
        let with = |options: Value| public_graph_nodes("network", options, &graph);
        let pos = json!({ "$type": "point", "srid": 4326, "x": 9.9, "y": 53.5 });
        // The map picks for the whole result as the app does: latitude and longitude by their
        // usual names, as bare numbers. A node with other names stands beside the map, in the app
        // as here, and nothing else comes along.
        let found = json!([{ "name": "Nord", "lat": 53.55, "lon": 9.99 }, { "name": "Sued" }, { "name": "Anna" }]);
        assert_eq!(Value::Array(with(json!({ "clickDetails": false, "layout": "map" }))), found);
        // A named pair off the earth, and a named property that is no point, fall back alike.
        for options in [
            json!({ "clickDetails": false, "layout": "map", "layoutX": "umsatz", "layoutY": "tiefe" }),
            json!({ "clickDetails": false, "layout": "map", "layoutPoint": "location" }),
        ] {
            assert_eq!(Value::Array(with(options.clone())), found, "{options}");
        }
        // A named point: its coordinates only, without what else the value holds.
        for layout in ["map", "coordinates"] {
            let named = with(json!({ "clickDetails": false, "layout": layout, "layoutPoint": "pos" }));
            assert_eq!(
                Value::Array(named),
                json!([{ "name": "Nord", "pos": pos }, { "name": "Sued" }, { "name": "Anna" }])
            );
        }
        let pair = with(json!({ "clickDetails": false, "layout": "map", "layoutX": "laenge", "layoutY": "breite" }));
        assert_eq!(
            Value::Array(pair),
            json!([{ "name": "Nord" }, { "name": "Sued", "breite": 48.1, "laenge": 11.6 }, { "name": "Anna" }])
        );
        // The coordinates without names: the pair of numbers most nodes carry, as in the app.
        let auto = with(json!({ "clickDetails": false, "layout": "coordinates" }));
        assert_eq!(
            Value::Array(auto),
            json!([{ "name": "Nord", "tiefe": 500.0, "umsatz": 12.0 }, { "name": "Sued", "tiefe": 300.0, "umsatz": 7.0 }, { "name": "Anna" }])
        );
        let plan = with(json!({ "clickDetails": false, "layout": "coordinates", "layoutPoint": "plan" }));
        assert_eq!(plan[2], json!({ "name": "Anna", "plan": { "$type": "point", "srid": 7203, "x": 3.0, "y": 4.0 } }));
        // Another layout keeps no place, not even one its stored options still name; nor does a
        // hierarchy or path panel whose stored options say "coordinates" or "map".
        let none = json!([{ "name": "Nord" }, { "name": "Sued" }, { "name": "Anna" }]);
        let stale = json!({ "clickDetails": false, "layout": "grid", "layoutPoint": "pos", "layoutX": "lon", "layoutY": "lat" });
        assert_eq!(Value::Array(with(stale)), none);
        for kind in ["hierarchy", "path"] {
            for layout in ["coordinates", "map"] {
                let options = json!({ "clickDetails": false, "layout": layout, "layoutPoint": "pos" });
                // A path panel sends only the nodes on its paths, and this result lists none.
                let expected = if kind == "path" { json!([]) } else { none.clone() };
                assert_eq!(Value::Array(public_graph_nodes(kind, options, &graph)), expected, "{kind} {layout}");
            }
        }
    }

    /// The public answer of a network panel with `options` over `results` (query name, graph).
    fn public_graph_answer(options: Value, results: &[(&str, Value)]) -> Value {
        public_answer_of("network", options, results)
    }

    /// The public answer of a panel of `kind` with `options` over `results` (query name, graph).
    fn public_answer_of(kind: &str, options: Value, results: &[(&str, Value)]) -> Value {
        let targets: Vec<Value> =
            results.iter().map(|(name, _)| json!({ "refId": name, "datasourceId": "d", "query": {} })).collect();
        let p = panel(json!({
            "id": "p", "type": kind, "grid": { "x": 0, "y": 0, "w": 1, "h": 1 },
            "targets": targets, "options": options
        }));
        let results = results.iter().map(|(name, graph)| (name.to_string(), ok(graph.clone()))).collect();
        serde_json::to_value(shown(&p, QueryResponse { panel_options: None, results }, 5, Default::default())).unwrap()
    }

    fn graph_of(nodes: Value, edges: Value) -> Value {
        json!({ "shape": "graph", "graph": { "nodes": nodes, "edges": edges,
                "schema": { "labels": [], "edgeTypes": [], "propertyKeys": {} } } })
    }

    #[test]
    fn places_are_picked_over_the_nodes_the_panel_draws() {
        // Two queries repeat node 1: the later one's latitude wins, as on the page, so the pair
        // lies on the earth and is picked over the point of node 2.
        let first = graph_of(
            json!([{ "id": "1", "labels": [], "properties": { "name": "Nord", "lat": 500, "lon": 9.9 } }]),
            json!([]),
        );
        let second = graph_of(
            json!([{ "id": "1", "labels": [], "properties": { "lat": 53.5 } },
                   { "id": "2", "labels": [], "properties": { "name": "Sued",
                       "pos": { "$type": "point", "srid": 4326, "x": 11.6, "y": 48.1 } } }]),
            json!([]),
        );
        let options = json!({ "clickDetails": false, "layout": "map" });
        let answer = public_graph_answer(options.clone(), &[("A", first.clone()), ("B", second.clone())]);
        assert_eq!(
            answer["panelOptions"],
            json!({ "layoutPoint": "", "layoutX": "lon", "layoutY": "lat" }),
            "{answer}"
        );
        // Each number goes only into the last result that carries it: its value wins on the page.
        assert_eq!(
            answer["results"]["A"]["result"]["graph"]["nodes"][0]["properties"],
            json!({ "name": "Nord", "lon": 9.9 })
        );
        assert_eq!(answer["results"]["B"]["result"]["graph"]["nodes"][0]["properties"], json!({ "lat": 53.5 }));
        assert_eq!(answer["results"]["B"]["result"]["graph"]["nodes"][1]["properties"], json!({ "name": "Sued" }));
        // In the other order the first query's latitude wins: off the earth, so the point is it.
        let answer = public_graph_answer(options, &[("A", second), ("B", first)]);
        assert_eq!(answer["panelOptions"], json!({ "layoutPoint": "pos", "layoutX": "", "layoutY": "" }), "{answer}");
        assert_eq!(
            answer["results"]["A"]["result"]["graph"]["nodes"][1]["properties"],
            json!({ "name": "Sued", "pos": { "$type": "point", "srid": 4326, "x": 11.6, "y": 48.1 } })
        );
        assert_eq!(answer["results"]["B"]["result"]["graph"]["nodes"][0]["properties"], json!({ "name": "Nord" }));

        // The node limit first: the best connected nodes stay, and the place is picked among them.
        let graph = graph_of(
            json!([{ "id": "1", "labels": [], "properties": { "name": "Mitte", "x": 1, "y": 2 } },
                   { "id": "2", "labels": [], "properties": { "name": "Rand", "a": 3, "b": 4 } },
                   { "id": "3", "labels": [], "properties": { "name": "Nachbar", "x": 5, "y": 6 } },
                   { "id": "4", "labels": [], "properties": { "name": "Weit", "a": 7, "b": 8 } }]),
            json!([{ "id": "e", "type": "T", "from": "1", "to": "3", "properties": {} }]),
        );
        let cut = public_graph_answer(
            json!({ "clickDetails": false, "layout": "coordinates", "nodeLimit": 2 }),
            &[("A", graph.clone())],
        );
        assert_eq!(cut["panelOptions"], json!({ "layoutPoint": "", "layoutX": "x", "layoutY": "y" }), "{cut}");
        // Nodes the panel does not draw go out not at all.
        let kept = &cut["results"]["A"]["result"]["graph"];
        assert_eq!(
            kept["nodes"],
            json!([{ "id": "1", "labels": [], "properties": { "name": "Mitte", "x": 1.0, "y": 2.0 } },
                   { "id": "3", "labels": [], "properties": { "name": "Nachbar", "x": 5.0, "y": 6.0 } }]),
            "{cut}"
        );
        assert_eq!(kept["edges"].as_array().unwrap().len(), 1);
        // Without the cut the first pair in the list wins, as on the page.
        let all = public_graph_answer(json!({ "clickDetails": false, "layout": "coordinates" }), &[("A", graph)]);
        assert_eq!(all["panelOptions"], json!({ "layoutPoint": "", "layoutX": "a", "layoutY": "b" }), "{all}");
        assert_eq!(
            all["results"]["A"]["result"]["graph"]["nodes"][1]["properties"],
            json!({ "name": "Rand", "a": 3.0, "b": 4.0 })
        );
        assert_eq!(all["results"]["A"]["result"]["graph"]["nodes"][0]["properties"], json!({ "name": "Mitte" }));
    }

    #[test]
    fn a_path_panel_draws_past_the_default_node_limit() {
        let count = usize::try_from(DEFAULT_NODE_LIMIT).unwrap() + 1;
        let nodes: Vec<Value> =
            (0..count).map(|i| json!({ "id": format!("n{i}"), "labels": [], "properties": {} })).collect();
        let last = format!("n{}", count - 1);
        let mut graph = graph_of(Value::Array(nodes), json!([]));
        graph["graph"]["paths"] = json!([{ "nodes": ["n0"], "edges": [] }, { "nodes": [last], "edges": [] }]);
        let ids = |answer: &Value| -> Vec<String> {
            answer["results"]["A"]["result"]["graph"]["nodes"]
                .as_array()
                .unwrap()
                .iter()
                .map(|n| n["id"].as_str().unwrap().to_string())
                .collect()
        };
        // The path panel draws past the default, and sends only the nodes on its paths.
        let path = public_answer_of("path", json!({ "nodeLimit": 1 }), &[("A", graph.clone())]);
        assert_eq!(ids(&path), ["n0".to_string(), last.clone()]);
        assert_eq!(path["results"]["A"]["result"]["graph"]["paths"].as_array().unwrap().len(), 2);
        // A network panel draws the default at most, and lists no paths.
        let network = public_answer_of("network", json!({}), &[("A", graph)]);
        assert_eq!(ids(&network).len(), count - 1);
        assert!(network["results"]["A"]["result"]["graph"].get("paths").is_none(), "paths of a network panel");
    }

    /// Two results of the same paths: A lists them, B holds an edge of one of them.
    fn path_results() -> (Value, Value) {
        let mut first = graph_of(
            json!([{ "id": "1", "labels": [], "properties": {} }, { "id": "2", "labels": [], "properties": {} },
                   { "id": "3", "labels": [], "properties": {} }, { "id": "9", "labels": [], "properties": {} }]),
            json!([{ "id": "e12", "type": "T", "from": "1", "to": "2", "properties": {} },
                   { "id": "e91", "type": "T", "from": "9", "to": "1", "properties": {} }]),
        );
        first["graph"]["paths"] = json!([
            { "nodes": ["1", "2"], "edges": ["e12"], "values": { "kosten": 3, "geheim": "x" } },
            { "nodes": ["2", "3"], "edges": ["e23"] },
            { "nodes": ["1", "geist"], "edges": ["fremd"] }
        ]);
        first["graph"]["suggested"] = json!([{ "id": "s13", "type": "T", "from": "1", "to": "3", "properties": {} }]);
        let second =
            graph_of(json!([]), json!([{ "id": "e23", "type": "T", "from": "2", "to": "3", "properties": {} }]));
        (first, second)
    }

    #[test]
    fn a_path_panel_sends_what_its_paths_show() {
        let (first, second) = path_results();
        let answer = public_answer_of("path", json!({}), &[("A", first), ("B", second)]);
        let a = &answer["results"]["A"]["result"]["graph"];
        let ids = |graph: &Value, key: &str| -> Vec<Value> {
            graph[key].as_array().map(|list| list.iter().map(|v| v["id"].clone()).collect()).unwrap_or_default()
        };
        // Every path stays, the one over an edge and a node no result holds too: the page shows
        // their bare ids. Node 9 is on no path and its edge on none: neither goes out.
        assert_eq!(a["paths"].as_array().unwrap().len(), 3, "{answer}");
        // The page lists no values computed along a path.
        assert_eq!(a["paths"][0], json!({ "nodes": ["1", "2"], "edges": ["e12"] }), "{answer}");
        assert_eq!(a["paths"][2], json!({ "nodes": ["1", "geist"], "edges": ["fremd"] }));
        assert_eq!(ids(a, "nodes"), vec![json!("1"), json!("2"), json!("3")], "{answer}");
        assert_eq!(ids(a, "edges"), vec![json!("e12")], "{answer}");
        assert_eq!(ids(&answer["results"]["B"]["result"]["graph"], "edges"), vec![json!("e23")]);
        // No panel draws suggested edges.
        assert!(a.get("suggested").is_none(), "{answer}");
    }

    #[test]
    fn a_path_panel_keeps_the_properties_it_shows_whatever_its_stored_options_say() {
        let mut graph = graph_of(
            json!([{ "id": "1", "labels": [], "properties": { "name": "Nord", "ort": "Hamburg" } },
                   { "id": "2", "labels": [], "properties": { "name": "Sued", "ort": "Muenchen" } }]),
            json!([{ "id": "e", "type": "T", "from": "1", "to": "2", "properties": { "kosten": 4, "notiz": "A7" } }]),
        );
        graph["graph"]["paths"] = json!([{ "nodes": ["1", "2"], "edges": ["e"] }]);
        // A path panel has no `clickDetails`; a stored one changes nothing it shows.
        let answer = public_answer_of("path", json!({ "clickDetails": false }), &[("A", graph)]);
        let a = &answer["results"]["A"]["result"]["graph"];
        assert_eq!(a["nodes"][0]["properties"], json!({ "name": "Nord", "ort": "Hamburg" }), "{answer}");
        assert_eq!(a["edges"][0]["properties"], json!({ "kosten": 4, "notiz": "A7" }), "{answer}");
    }

    #[test]
    fn a_path_panel_sends_its_first_fifty_paths_and_counts_the_rest() {
        let count = MAX_SHOWN_PATHS + 2;
        let nodes: Vec<Value> =
            (0..=count).map(|i| json!({ "id": format!("n{i}"), "labels": [], "properties": {} })).collect();
        let mut first = graph_of(Value::Array(nodes), json!([]));
        first["graph"]["paths"] =
            Value::Array((0..count).map(|i| json!({ "nodes": [format!("n{i}")], "edges": [] })).collect());
        let mut second = graph_of(json!([]), json!([]));
        second["graph"]["paths"] = json!([{ "nodes": [format!("n{count}")], "edges": [] }]);
        let answer = public_answer_of("path", json!({}), &[("A", first), ("B", second)]);
        let a = &answer["results"]["A"]["result"]["graph"];
        let paths = a["paths"].as_array().unwrap();
        assert_eq!(paths.len(), count, "the count of all paths holds");
        assert_eq!(paths[MAX_SHOWN_PATHS - 1], json!({ "nodes": [format!("n{}", MAX_SHOWN_PATHS - 1)], "edges": [] }));
        let empty = json!({ "nodes": [], "edges": [] });
        assert_eq!(paths[MAX_SHOWN_PATHS], empty);
        assert_eq!(answer["results"]["B"]["result"]["graph"]["paths"], json!([empty]));
        // Only the nodes of the shown paths go out.
        assert_eq!(a["nodes"].as_array().unwrap().len(), MAX_SHOWN_PATHS);
    }

    #[test]
    fn other_graph_panels_send_no_paths_and_no_suggested_edges() {
        for kind in ["network", "hierarchy"] {
            let (first, second) = path_results();
            let answer = public_answer_of(kind, json!({}), &[("A", first), ("B", second)]);
            let a = &answer["results"]["A"]["result"]["graph"];
            assert!(a.get("paths").is_none() && a.get("suggested").is_none(), "{kind}: {answer}");
            // They draw every node and edge.
            assert_eq!(a["nodes"].as_array().unwrap().len(), 4, "{kind}");
            assert_eq!(a["edges"].as_array().unwrap().len(), 2, "{kind}");
        }
    }

    #[test]
    fn an_edge_repeated_by_id_goes_out_once_in_its_first_place_with_its_last_content() {
        // Across results: in the first result's place, as the page keeps it, with the later type.
        let first = graph_of(
            json!([{ "id": "1", "labels": [], "properties": {} }, { "id": "2", "labels": [], "properties": {} }]),
            json!([{ "id": "e", "type": "ALT", "from": "1", "to": "2", "properties": {} },
                   { "id": "f", "type": "F", "from": "2", "to": "1", "properties": {} }]),
        );
        let second =
            graph_of(json!([]), json!([{ "id": "e", "type": "NEU", "from": "2", "to": "1", "properties": {} }]));
        let answer = public_graph_answer(json!({}), &[("A", first.clone()), ("B", second)]);
        let a = &answer["results"]["A"]["result"]["graph"]["edges"];
        assert_eq!(
            a.as_array().unwrap().iter().map(|e| e["type"].clone()).collect::<Vec<_>>(),
            [json!("NEU"), json!("F")]
        );
        assert_eq!(answer["results"]["B"]["result"]["graph"]["edges"], json!([]), "{answer}");
        // Within one result: once.
        let mut twice = first;
        twice["graph"]["edges"] = json!([
            { "id": "e", "type": "ALT", "from": "1", "to": "2", "properties": {} },
            { "id": "e", "type": "NEU", "from": "2", "to": "1", "properties": {} }
        ]);
        let answer = public_graph_answer(json!({}), &[("A", twice)]);
        assert_eq!(
            answer["results"]["A"]["result"]["graph"]["edges"],
            json!([{ "id": "e", "type": "NEU", "from": "2", "to": "1", "properties": {} }])
        );
    }

    #[test]
    fn equally_connected_nodes_are_drawn_in_the_order_of_the_results() {
        // One edge: its two nodes go first, then the earliest of the rest; the place is picked
        // among them.
        let graph = graph_of(
            json!([{ "id": "1", "labels": [], "properties": { "name": "Eins", "x": 1, "y": 2 } },
                   { "id": "2", "labels": [], "properties": { "name": "Zwei", "x": 3, "y": 4 } },
                   { "id": "3", "labels": [], "properties": { "name": "Drei", "a": 5, "b": 6 } },
                   { "id": "4", "labels": [], "properties": { "name": "Vier", "a": 7, "b": 8 } },
                   { "id": "5", "labels": [], "properties": { "name": "Fuenf", "a": 9, "b": 10 } }]),
            json!([{ "id": "e", "type": "T", "from": "3", "to": "4", "properties": {} }]),
        );
        let answer = public_graph_answer(
            json!({ "clickDetails": false, "layout": "coordinates", "nodeLimit": 3 }),
            &[("A", graph.clone())],
        );
        let nodes = &answer["results"]["A"]["result"]["graph"]["nodes"];
        let ids: Vec<&str> = nodes.as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap()).collect();
        // 3 and 4 carry an edge, so they go first; then the earliest of the rest.
        assert_eq!(ids, ["1", "3", "4"], "{answer}");
        assert_eq!(answer["panelOptions"], json!({ "layoutPoint": "", "layoutX": "a", "layoutY": "b" }));
        assert_eq!(answer["results"]["A"]["result"]["graph"]["edges"].as_array().unwrap().len(), 1);
        let ties = graph_of(
            json!([{ "id": "1", "labels": [], "properties": { "name": "Eins", "x": 1, "y": 2 } },
                   { "id": "2", "labels": [], "properties": { "name": "Zwei", "x": 3, "y": 4 } },
                   { "id": "3", "labels": [], "properties": { "name": "Drei", "a": 5, "b": 6 } },
                   { "id": "4", "labels": [], "properties": { "name": "Vier", "a": 7, "b": 8 } },
                   { "id": "5", "labels": [], "properties": { "name": "Fuenf", "a": 9, "b": 10 } }]),
            json!([]),
        );
        let answer = public_graph_answer(
            json!({ "clickDetails": false, "layout": "coordinates", "nodeLimit": 3 }),
            &[("A", ties.clone())],
        );
        let nodes = &answer["results"]["A"]["result"]["graph"]["nodes"];
        let ids: Vec<&str> = nodes.as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["1", "2", "3"], "{answer}");
        assert_eq!(answer["panelOptions"], json!({ "layoutPoint": "", "layoutX": "x", "layoutY": "y" }));
        // All five drawn: a and b are the more common pair.
        let all = public_graph_answer(json!({ "clickDetails": false, "layout": "coordinates" }), &[("A", ties)]);
        assert_eq!(all["panelOptions"], json!({ "layoutPoint": "", "layoutX": "a", "layoutY": "b" }));
    }

    #[test]
    fn no_pick_goes_out_without_a_placed_node_or_with_details() {
        // An unnamed point, off the earth on every node: no node has a place on the map.
        let graph = graph_of(
            json!([{ "id": "1", "labels": [], "properties": { "name": "Raster", "raster": { "$type": "point", "srid": 7203, "x": 500, "y": 700 } } },
                   { "id": "2", "labels": [], "properties": { "name": "Feld", "raster": { "$type": "point", "srid": 7203, "x": -400, "y": 0 } } }]),
            json!([]),
        );
        let answer = public_graph_answer(json!({ "clickDetails": false, "layout": "map" }), &[("A", graph.clone())]);
        assert!(answer.get("panelOptions").is_none(), "{answer}");
        assert!(!answer.to_string().contains("raster"), "{answer}");
        // With details the page has every property and picks itself: the answer sets nothing.
        for layout in ["coordinates", "map"] {
            let shown = public_graph_answer(json!({ "clickDetails": true, "layout": layout }), &[("A", graph.clone())]);
            assert!(shown.get("panelOptions").is_none(), "{layout}: {shown}");
            assert_eq!(shown["results"]["A"]["result"]["graph"]["nodes"][0]["properties"]["raster"]["x"], 500);
        }
    }

    #[test]
    fn the_pick_goes_with_the_answer_so_a_size_property_does_not_change_it() {
        let graph = graph_of(
            json!([{ "id": "1", "labels": [], "properties": { "name": "Nord", "tiefe": 500, "umsatz": 12, "gewicht": 9, "rest": 1 } },
                   { "id": "2", "labels": [], "properties": { "name": "Sued", "tiefe": 300, "umsatz": 7, "gewicht": 4 } }]),
            json!([]),
        );
        // Without names the coordinates take the first pair most nodes carry: gewicht and tiefe.
        // The size property is a third number: the page must not pick among what is left.
        let answer = public_graph_answer(
            json!({ "clickDetails": false, "layout": "coordinates", "sizeBy": "umsatz" }),
            &[("A", graph)],
        );
        assert_eq!(answer["panelOptions"], json!({ "layoutPoint": "", "layoutX": "gewicht", "layoutY": "tiefe" }));
        assert_eq!(
            answer["results"]["A"]["result"]["graph"]["nodes"][0]["properties"],
            json!({ "name": "Nord", "gewicht": 9.0, "tiefe": 500.0, "umsatz": 12 })
        );
        // Other layouts and panels with details set nothing.
        let grid = public_graph_answer(json!({ "clickDetails": false, "layout": "grid" }), &[]);
        assert!(grid.get("panelOptions").is_none(), "{grid}");
    }

    #[test]
    fn a_point_off_the_earth_has_no_place_on_the_map() {
        let graph = graph_of(
            json!([{ "id": "1", "labels": [], "properties": { "name": "Raster",
                       "pos": { "$type": "point", "srid": 7203, "x": 500, "y": 700 } } },
                   { "id": "2", "labels": [], "properties": { "name": "Nord",
                       "pos": { "$type": "point", "srid": 7203, "x": 9.9, "y": 53.5 } } }]),
            json!([]),
        );
        let nodes = |layout: &str| {
            let answer = public_graph_answer(
                json!({ "clickDetails": false, "layout": layout, "layoutPoint": "pos" }),
                &[("A", graph.clone())],
            );
            answer["results"]["A"]["result"]["graph"]["nodes"].clone()
        };
        let map = nodes("map");
        assert_eq!(map[0]["properties"], json!({ "name": "Raster" }));
        assert_eq!(map[1]["properties"]["pos"]["x"], 9.9);
        // The coordinates draw any point.
        assert_eq!(nodes("coordinates")[0]["properties"]["pos"]["x"], 500.0);
    }

    #[test]
    fn kept_graph_properties_are_scalars_only() {
        let graph = json!({ "shape": "graph", "graph": {
            "nodes": [ { "id": "1", "labels": ["Person"], "properties": {
                "name": { "first": "Ana", "last": "Geheim" },
                "team": { "code": "A", "budget": 100 },
                "score": { "$type": "int64", "value": "9007199254740993", "note": "x" },
                "kennung": { "$type": "objectId", "value": "65f0c1a2b3c4d5e6f7a8b9c0" },
                "rang": { "$type": "decimal", "value": { "secret": "x" } },
                "stand": { "$type": "date", "value": ["2024-01-01", "geheim"] },
                "wert": { "$type": "float", "value": "NaN" },
                "seit": { "$type": "date", "value": "2024-01-01", "zone": "Europe/Berlin" },
                "tags": ["a", "b"],
                "aktiv": true,
                "pos": { "$type": "point", "srid": 4326, "x": 9.9, "y": 53.5, "notiz": "Tor 3" } } } ],
            "edges": [ { "id": "e", "type": "KENNT", "from": "1", "to": "1",
                         "properties": { "since": { "year": 2020, "where": "Berlin" } } } ],
            "schema": { "labels": ["Person"], "edgeTypes": ["KENNT"],
                        "propertyKeys": { "Person": ["name", "team", "score", "kennung", "rang", "stand", "wert", "seit", "tags", "aktiv", "pos"],
                                          "KENNT": ["since"] } } } });
        let p = panel(json!({
            "id": "p", "type": "network", "grid": { "x": 0, "y": 0, "w": 1, "h": 1 },
            "targets": [ { "refId": "A", "datasourceId": "d", "query": {} } ],
            "options": { "clickDetails": false, "caption": "name", "colorProperty": "team", "sizeBy": "score",
                         "timeProperty": "seit", "variableProperty": "tags", "edgeWidthBy": "since",
                         "layout": "map", "layoutPoint": "pos" }
        }));
        let response =
            QueryResponse { panel_options: None, results: BTreeMap::from([("A".into(), ok(graph.clone()))]) };
        let answer = serde_json::to_value(shown(&p, response, 5, Default::default())).unwrap();
        let g = &answer["results"]["A"]["result"]["graph"];
        // Objects and lists go out not at all, typed numbers and times as `{$type, value}`; a point
        // the layout reads comes back in its smallest form even under a name kept for colour.
        assert_eq!(
            g["nodes"][0]["properties"],
            json!({ "score": { "$type": "int64", "value": "9007199254740993" },
                    "seit": { "$type": "date", "value": "2024-01-01" },
                    "pos": { "$type": "point", "srid": 4326, "x": 9.9, "y": 53.5 } })
        );
        assert_eq!(g["edges"][0]["properties"], json!({}));
        // A type the panel does not read, and an object or list inside a typed value, go out not at all.
        let p = panel(json!({
            "id": "p", "type": "network", "grid": { "x": 0, "y": 0, "w": 1, "h": 1 },
            "targets": [ { "refId": "A", "datasourceId": "d", "query": {} } ],
            "options": { "clickDetails": false, "colorProperty": "kennung", "sizeBy": "rang", "timeProperty": "stand",
                         "edgeWidthBy": "wert" }
        }));
        let response =
            QueryResponse { panel_options: None, results: BTreeMap::from([("A".into(), ok(graph.clone()))]) };
        let answer = serde_json::to_value(shown(&p, response, 5, Default::default())).unwrap();
        assert_eq!(answer["results"]["A"]["result"]["graph"]["nodes"][0]["properties"], json!({}), "{answer}");
        // `pos` named for colour too: the point the layout reads, not the whole value.
        let p = panel(json!({
            "id": "p", "type": "network", "grid": { "x": 0, "y": 0, "w": 1, "h": 1 },
            "targets": [ { "refId": "A", "datasourceId": "d", "query": {} } ],
            "options": { "clickDetails": false, "colorProperty": "pos", "layout": "map", "layoutPoint": "pos" }
        }));
        let response = QueryResponse { panel_options: None, results: BTreeMap::from([("A".into(), ok(graph))]) };
        let again = serde_json::to_value(shown(&p, response, 5, Default::default())).unwrap();
        assert_eq!(
            again["results"]["A"]["result"]["graph"]["nodes"][0]["properties"],
            json!({ "pos": { "$type": "point", "srid": 4326, "x": 9.9, "y": 53.5 } })
        );
    }

    /// The properties each node keeps on a public map panel with `options`.
    fn on_public_map(options: Value, nodes: Vec<Value>) -> Vec<Value> {
        let nodes: Vec<Value> = nodes
            .into_iter()
            .enumerate()
            .map(|(at, properties)| json!({ "id": format!("n{at}"), "labels": ["Lager"], "properties": properties }))
            .collect();
        let graph = json!({ "shape": "graph", "graph": {
            "nodes": nodes,
            "edges": [ { "id": "e", "type": "LIEFERT", "from": "n0", "to": "n0", "properties": { "kosten": 3 } } ],
            "schema": { "labels": ["Lager"], "edgeTypes": ["LIEFERT"],
                        "propertyKeys": { "Lager": ["name", "umsatz", "lat", "lon"], "LIEFERT": ["kosten"] } } } });
        let p = panel(json!({
            "id": "p", "type": "map", "grid": { "x": 0, "y": 0, "w": 1, "h": 1 },
            "targets": [ { "refId": "A", "datasourceId": "d", "query": {} } ],
            "options": options
        }));
        let response = QueryResponse { panel_options: None, results: BTreeMap::from([("A".into(), ok(graph))]) };
        let shown = serde_json::to_value(shown(&p, response, 5, Default::default())).unwrap();
        let g = &shown["results"]["A"]["result"]["graph"];
        assert_eq!(g["edges"][0]["properties"], json!({}));
        let keys = g["schema"]["propertyKeys"].to_string();
        assert!(!keys.contains("umsatz") && !keys.contains("kosten"), "{keys}");
        g["nodes"].as_array().unwrap().iter().map(|n| n["properties"].clone()).collect()
    }

    fn geo(lon: f64, lat: f64) -> Value {
        json!({ "type": "Point", "coordinates": [lon, lat] })
    }

    #[test]
    fn a_map_reads_places_as_the_ui_does() {
        assert_eq!(map_point(&json!({ "$type": "point", "srid": 4326, "x": 9.99, "y": 53.55 })), Some((53.55, 9.99)));
        assert_eq!(map_point(&json!({ "$type": "point", "srid": 7203, "x": 9.99, "y": 53.55 })), None);
        assert_eq!(map_point(&json!({ "type": "Point", "coordinates": [9.99, 53.55] })), Some((53.55, 9.99)));
        // Without a list of coordinates a GeoJSON point reads as an object with lat and lon.
        assert_eq!(
            map_point(&json!({ "type": "Point", "coordinates": "9.99 53.55", "lat": 1.5, "lon": 2.5 })),
            Some((1.5, 2.5))
        );
        assert_eq!(map_point(&json!({ "type": "Point", "coordinates": { "0": 9.99 } })), None);
        // A null latitude takes the next name, as `??` does.
        assert_eq!(map_point(&json!({ "latitude": null, "lat": 53.55, "lng": 9.99 })), Some((53.55, 9.99)));
        assert_eq!(map_point(&json!({ "lat": 53.55 })), None, "an object with a latitude alone");
        assert_eq!(map_point(&json!({ "lat": 153.55, "lon": 9.99 })), None, "out of range");
        assert_eq!(map_point(&json!(" point( 9.99  53.55 ) ")), Some((53.55, 9.99)));
        assert_eq!(map_point(&json!("POINT(9.99)")), None);
        assert_eq!(map_point(&json!("POINT(9.99 53.55 7)")), None);
        assert_eq!(map_point(&json!(53.55)), None);
        assert_eq!(map_number(&json!("-53.5")), Some(-53.5));
        assert_eq!(map_number(&json!({ "$type": "int64", "value": "7", "geheim": "x" })), Some(7.0));
        assert_eq!(map_number(&json!("1e3")), None);
        assert_eq!(map_number(&json!("53.")), None);
        assert_eq!(map_geohash(&json!(" u33DB ")), Some("u33DB".into()));
        assert_eq!(map_geohash(&json!("u33db!")), None);
        assert_eq!(map_geohash(&json!("u33dbu33dbu33")), None, "longer than twelve");
        assert_eq!(map_geohash(&json!(123)), Some("123".into()));
        assert_eq!(map_geohash(&json!({ "hash": "u33" })), None);
        assert_eq!(map_property_text(Some(&json!(12.0))), "12");
        assert_eq!(map_property_text(Some(&json!({ "$type": "int64", "value": "42" }))), "42");
        assert_eq!(map_property_text(Some(&json!({ "a": 1 }))), r#"{"a":1}"#);
        assert_eq!(map_property_text(Some(&Value::Null)), "");
    }

    #[test]
    fn a_map_keeps_only_the_place_its_layers_read_in_its_smallest_form() {
        let options = json!({ "layers": [
            { "kind": "points", "place": "coords", "latField": " breite2 ", "lonField": "laenge2" },
            { "kind": "points", "place": "auto" },
            // An areas layer reads rows, never a graph: its fields stay out.
            { "kind": "areas", "keyField": "land", "valueField": "umsatz", "latField": "lat", "lonField": "x" } ] });
        let shown = on_public_map(
            options,
            vec![
                json!({ "name": "Nord", "umsatz": 12_480, "email": "lager@example.de", "lat": 1.0,
                    "standort": { "$type": "point", "srid": 4326, "x": 9.99, "y": 53.55, "z": 4, "geheim": "s" } }),
                json!({ "name": "Ost", "breite2": { "$type": "decimal", "value": "53.5", "geheim": "s" }, "laenge2": "10", "umsatz": 3 }),
                json!({ "name": "Sued", "lat": 48.1, "Lon": 11.6 }),
                json!({ "name": "West", "x": 6.9, "y": 50.9 }),
                json!({ "name": "Kiste", "x": 120 }),
                json!({ "name": "Regal", "lat": 53.5, "y": 2 }),
                json!({ "name": "Halle", "lat": 153.5, "lon": 10.0, "geo": { "lat": 1 } }),
                json!({ "name": "Tor", "ort": { "type": "Point", "coordinates": [7.1, 50.7],
                    "properties": { "geheim": "s" }, "bbox": [0, 0, 1, 1] } }),
            ],
        );
        // The point value places the node, as a bare GeoJSON point; the stray latitude goes.
        assert_eq!(shown[0], json!({ "name": "Nord", "standort": geo(9.99, 53.55) }));
        // The pair the first layer names, as plain numbers.
        assert_eq!(shown[1], json!({ "name": "Ost", "breite2": 53.5, "laenge2": 10.0 }));
        // A latitude with its longitude found by name (case does not matter); x with y.
        assert_eq!(shown[2], json!({ "name": "Sued", "lat": 48.1, "Lon": 11.6 }));
        assert_eq!(shown[3], json!({ "name": "West", "x": 6.9, "y": 50.9 }));
        // An x without its y, a latitude without a longitude (a y does not pair with it).
        assert_eq!(shown[4], json!({ "name": "Kiste" }));
        assert_eq!(shown[5], json!({ "name": "Regal" }));
        // A pair that is no place and an object with a latitude alone.
        assert_eq!(shown[6], json!({ "name": "Halle" }));
        // A GeoJSON point keeps no other member.
        assert_eq!(shown[7], json!({ "name": "Tor", "ort": geo(7.1, 50.7) }));
    }

    #[test]
    fn a_map_without_stored_layers_reads_places_as_one_automatic_points_layer() {
        let node = || json!({ "name": "Nord", "lat": 53.5, "lon": 10.0, "umsatz": 5 });
        let want = json!({ "name": "Nord", "lat": 53.5, "lon": 10.0 });
        for options in [json!({}), json!({ "layers": [] }), json!({ "layers": "points" }), json!({ "layers": [7] })] {
            assert_eq!(on_public_map(options.clone(), vec![node()]), std::slice::from_ref(&want), "{options}");
        }
        // Only areas layers: no layer draws the graph's nodes, so they keep nothing.
        assert_eq!(on_public_map(json!({ "layers": [{ "kind": "areas" }] }), vec![node()]), [json!({})]);
        // A fifth layer is not read.
        let five = json!({ "layers": [{ "kind": "areas" }, { "kind": "areas" }, { "kind": "areas" }, { "kind": "areas" },
                                     { "kind": "points" }] });
        assert_eq!(on_public_map(five, vec![node()]), [json!({})]);
    }

    #[test]
    fn a_map_reads_geohashes_and_never_looks_graph_nodes_up_by_code() {
        let shown = on_public_map(
            json!({ "layers": [{ "kind": "points", "place": "geohash", "geohashField": "zelle2" }] }),
            vec![
                json!({ "name": "A", "zelle2": " u33db ", "lat": 53.5, "lon": 10.0 }),
                json!({ "name": "B", "zelle2": "u33db!" }),
                json!({ "name": "C", "zelle2": { "hash": "u33db", "geheim": "s" } }),
            ],
        );
        assert_eq!(shown, [json!({ "name": "A", "zelle2": "u33db" }), json!({ "name": "B" }), json!({ "name": "C" })]);
        // Automatic: coordinates first, a geohash only when no coordinate key is found at all.
        let shown = on_public_map(
            json!({ "layers": [{ "kind": "points", "place": "auto" }] }),
            vec![
                json!({ "name": "A", "geohash": "u33db", "land": "DE" }),
                json!({ "name": "B", "geohash": "u33db", "lat": 153.5, "lon": 10.0 }),
            ],
        );
        assert_eq!(shown, [json!({ "name": "A", "geohash": "u33db" }), json!({ "name": "B" })]);
        // "lookup" reads a graph node automatically; a code alone places nothing.
        let shown = on_public_map(
            json!({ "layers": [{ "kind": "points", "place": "lookup", "keyField": "land" }] }),
            vec![json!({ "name": "A", "land": "DE" }), json!({ "name": "B", "land": "DE", "lat": 1.0, "lon": 2.0 })],
        );
        assert_eq!(shown, [json!({ "name": "A" }), json!({ "name": "B", "lat": 1.0, "lon": 2.0 })]);
    }

    #[test]
    fn a_map_keeps_each_layers_caption_as_text() {
        let options = json!({ "layers": [
            { "kind": "points", "caption": "kurz" },
            { "kind": "points", "caption": "nummer", "place": "geohash" },
            { "kind": "points", "caption": "fehlt", "place": "geohash" } ] });
        let shown = on_public_map(
            options,
            vec![json!({
            "kurz": { "a": 1 }, "nummer": { "$type": "int64", "value": "42", "geheim": "s" }, "name": "",
            "title": "Chefin", "label": "L", "lat": 1.0, "lon": 2.0 })],
        );
        // Objects become their text; a caption without text falls back to the first usual name
        // with text (here `title`, as `name` is empty); other name properties go.
        assert_eq!(shown, [json!({ "kurz": r#"{"a":1}"#, "nummer": "42", "title": "Chefin", "lat": 1.0, "lon": 2.0 })]);
    }

    #[test]
    fn a_map_survives_hostile_values() {
        let huge = "9".repeat(1 << 20);
        let mut deep = json!("53.5");
        for _ in 0..100 {
            deep = json!({ "$type": "decimal", "value": deep });
        }
        let mut nested = json!({ "lat": 1.0, "lon": 2.0 });
        for _ in 0..100 {
            nested = json!({ "inner": nested });
        }
        let shown = on_public_map(
            json!({}),
            vec![
                json!({ "name": "A", "lat": deep, "lon": 10.0, "notiz": huge.clone(), "tief": nested }),
                json!({ "name": "B", "geo": format!("POINT({huge} 1)"), "ort": format!("POINT(1 {huge}") }),
                json!({ "name": "C", "geohash": huge }),
            ],
        );
        // Too deep a typed number is no number; nothing else of them is kept.
        assert_eq!(shown, [json!({ "name": "A" }), json!({ "name": "B" }), json!({ "name": "C" })]);
    }

    #[test]
    fn captions_follow_the_ui() {
        let props = |v: Value| -> BTreeMap<String, Value> { serde_json::from_value(v).unwrap() };
        let p = props(json!({ "name": "", "title": "Chefin", "label": "x", "nick": null }));
        assert_eq!(caption_of(&p, ""), Some("title"), "the first one with text");
        assert_eq!(caption_of(&p, "nick"), Some("title"), "a named one without text falls back");
        assert_eq!(caption_of(&p, "label"), Some("label"));
        assert_eq!(caption_of(&props(json!({ "gehalt": 1 })), ""), None, "label and id then");
    }

    #[test]
    fn a_step_that_does_not_parse_answers_the_neutral_error() {
        let p = panel(json!({
            "id": "p", "type": "table", "grid": { "x": 0, "y": 0, "w": 1, "h": 1 },
            "targets": [ { "refId": "A", "datasourceId": "d", "query": {} } ],
            "transformations": [ { "id": "s", "type": "keineSolcheStufe" } ]
        }));
        let frame = json!({ "shape": "frame", "frame": { "fields": [ { "name": "geheim", "type": "number", "values": [1] } ] } });
        let response = QueryResponse { panel_options: None, results: BTreeMap::from([("A".into(), ok(frame))]) };
        let shown = serde_json::to_value(shown(&p, response, 5, Default::default())).unwrap();
        assert!(shown["results"]["A"].get("error").is_some(), "{shown}");
        assert!(!shown.to_string().contains("geheim"), "{shown}");
    }

    #[test]
    fn visitor_ranges_round_up_to_whole_minutes() {
        let r = round_range(TimeRange { from: 1_800_000_000_001, to: 1_800_000_030_000 });
        assert_eq!((r.from, r.to), (1_800_000_060_000, 1_800_000_060_000));
        let r = round_range(TimeRange { from: 1_800_000_000_000, to: 1_800_000_120_001 });
        assert_eq!((r.from, r.to), (1_800_000_000_000, 1_800_000_180_000));
    }

    fn set_of(
        prefix: &str,
        label: &str,
        nodes: usize,
        edges: impl Iterator<Item = (String, String)>,
    ) -> crate::shapes::GraphSet {
        crate::shapes::GraphSet {
            nodes: (0..nodes)
                .map(|i| crate::shapes::Node {
                    id: format!("{prefix}{i}"),
                    labels: vec![label.to_string()],
                    properties: BTreeMap::new(),
                })
                .collect(),
            edges: edges
                .enumerate()
                .map(|(j, (from, to))| crate::shapes::Edge {
                    id: format!("{prefix}e{j}"),
                    edge_type: "K".into(),
                    from,
                    to,
                    properties: BTreeMap::new(),
                })
                .collect(),
            ..crate::shapes::GraphSet::default()
        }
    }

    #[test]
    fn only_a_graph_held_once_trimmed_keeps_all_its_nodes_and_the_others_are_cut() {
        let chain = |prefix: &'static str, n: usize| {
            (1..n).map(move |i| (format!("{prefix}{}", i - 1), format!("{prefix}{i}")))
        };
        let large = set_of("L", "Kunde", crate::graph_hold::HOLD_FROM_NODES + 1, std::iter::empty());
        let small = set_of("S", "Klein", 300, chain("S", 300));
        let drawn = held_drawing(&[&large, &small], 100);
        let count = |prefix: &str| drawn.iter().filter(|n| n.id.starts_with(prefix)).count();
        assert_eq!(count("L"), crate::graph_hold::HOLD_FROM_NODES + 1);
        // The overview of the held graph takes one place (one label).
        assert_eq!(count("S"), 99);
        // Its overview takes every place: no node of the other graph goes out, not even one.
        let drawn = held_drawing(&[&large, &small], 1);
        assert_eq!(drawn.iter().filter(|n| n.id.starts_with('S')).count(), 0);
        assert_eq!(drawn.len(), crate::graph_hold::HOLD_FROM_NODES + 1);

        // Large only by edges to nodes no result holds: not held, so cut with the others.
        let dangling = set_of(
            "D",
            "Kunde",
            10,
            (0..=crate::graph_hold::HOLD_FROM_EDGES).map(|j| ("D0".to_string(), format!("X{j}"))),
        );
        let drawn = held_drawing(&[&dangling, &small], 5);
        assert_eq!(drawn.len(), 5);
    }
}
