//! A held result's view frozen for a snapshot (board Graph087, frame 16; decision D19): what the
//! canvas draws, not the whole result. The overview of its groups and bundles, the nodes of the
//! open groups and the pulled-out nodes, with the edges each opening drew, in the native `graph`
//! shape: `nodes` and `edges` hold what is drawn, and `frozen` says how it was drawn, so a reader
//! sees the same groups. Closed groups stay closed: their nodes are not in the snapshot.
//!
//! The answers are the ones the canvas asks the server for (`groups::summary` and
//! `groups::open`: one per open group, one per pair of open groups a bundle joins for the edges
//! between them, and one for the pulled-out nodes with the open groups' nodes beside them), each
//! kept as positions into `nodes` and `edges`.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::groups::{self, DRAW_MAX_EDGES, GraphSummary, Grouped, Level, OpenRequest, Partition, Partitions, View};
use super::{Held, Origin, Owner};
use crate::dashboards::graph_filters::GraphFilters;
use crate::error::{ApiError, ApiResult};
use crate::shapes::{Edge, GraphSet, Node, Notice, NoticeSeverity};

/// Open groups and pulled-out nodes one view may freeze.
pub const MAX_OPEN: usize = groups::MAX_EXPAND;
pub const MAX_PULLED: usize = groups::MAX_IDS;

/// What a canvas draws of a held result, as the browser keeps it (`HeldState` in
/// `ui/src/panels/graph/held/heldView.ts`).
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FrozenView {
    #[serde(default)]
    pub levels: Vec<Level>,
    /// Groups drawn by their next level.
    #[serde(default)]
    pub expand: Vec<String>,
    /// Groups whose nodes are drawn.
    #[serde(default)]
    pub open: Vec<OpenView>,
    /// Nodes pulled out of closed groups.
    #[serde(default)]
    pub pulled: Vec<PulledView>,
    /// The edges free for the pulled-out nodes and the nodes beside them, when the last one was
    /// pulled out (the canvas's edge budget for that answer).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pulled_edges: Option<usize>,
    /// The held result the canvas draws the view of: its community and component levels keep
    /// the partitions worked out on it (`Parts`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenView {
    pub group: String,
    /// The places the group was opened within.
    pub max: usize,
    /// Its best connected nodes, not all.
    #[serde(default)]
    pub partial: bool,
    /// The edges still free when it was opened; what is beyond is left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edges: Option<usize>,
}

/// A node pulled out of a closed group. The browser sends its path too; the server does not
/// keep it but works the path out from the result (`Grouped::path_of`).
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PulledView {
    pub id: String,
    #[serde(default)]
    pub path: Vec<String>,
}

impl FrozenView {
    /// Refuses a view larger than the canvas could ask for.
    pub fn check(&self) -> ApiResult<()> {
        let too_many = |field: &'static str, max: usize| {
            ApiError::validation(format!("{field}: at most {max}")).with_field(field).because("graph.level_invalid")
        };
        if self.levels.len() > groups::MAX_LEVELS {
            return Err(too_many("levels", groups::MAX_LEVELS));
        }
        if self.expand.len() > groups::MAX_EXPAND {
            return Err(too_many("expand", groups::MAX_EXPAND));
        }
        if self.open.len() > MAX_OPEN {
            return Err(too_many("open", MAX_OPEN));
        }
        if self.pulled.len() > MAX_PULLED {
            return Err(too_many("pulled", MAX_PULLED));
        }
        Ok(())
    }

    /// Refuses a view that draws more nodes than the panel's `limit` places: the places its open
    /// groups were opened within and its pulled-out nodes.
    pub fn check_places(&self, limit: usize) -> ApiResult<()> {
        let places = self.open.iter().fold(self.pulled.len(), |sum, o| sum.saturating_add(o.max));
        if places > limit {
            return Err(ApiError::validation(format!("the view draws {places} nodes, the panel at most {limit}"))
                .with_field("graphViews")
                .because("graph.draw_budget")
                .param("nodes", places)
                .param("max", limit));
        }
        Ok(())
    }

    /// Refuses levels other than the panel's own for a view that may go public: by label, or the
    /// levels saved with the panel (`groupLevels`, `saved`), as a public link's visitors see them
    /// (`routes::sharing::visitor_levels`). Any other level's captions would show the values of a
    /// property the panel does not show (D2, D18).
    pub fn check_visitor_levels(&self, saved: &[Level]) -> ApiResult<()> {
        let by_label = self.levels.len() <= 1 && self.levels.iter().all(|l| *l == Level::Label);
        if by_label || (!saved.is_empty() && self.levels == saved) {
            return Ok(());
        }
        Err(ApiError::validation("a public snapshot keeps the groups as the panel shows them")
            .with_field("graphViews")
            .because("graph.level_invalid"))
    }
}

/// When a freeze gives up: its time is up or its request went away (as `analysis::steps::Control`
/// for a panel's steps).
#[derive(Clone)]
pub struct Stop {
    deadline: Instant,
    secs: u64,
    cancelled: Arc<AtomicBool>,
}

impl Stop {
    pub fn new(secs: u64, cancelled: Arc<AtomicBool>) -> Self {
        Self { deadline: Instant::now() + Duration::from_secs(secs), secs, cancelled }
    }

    /// No limit (tests).
    #[cfg(test)]
    pub fn never() -> Self {
        Self::new(3_600, Arc::new(AtomicBool::new(false)))
    }

    /// A stop whose time is `left` of `secs` (tests).
    #[cfg(test)]
    pub fn with_left(secs: u64, left: Duration, cancelled: bool) -> Self {
        Self { deadline: Instant::now() + left, secs, cancelled: Arc::new(AtomicBool::new(cancelled)) }
    }

    pub fn check(&self) -> ApiResult<()> {
        if self.is_cancelled() || Instant::now() >= self.deadline {
            return Err(timed_out(self.secs));
        }
        Ok(())
    }

    /// Whether the request went away (not only the time ran out).
    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Relaxed)
    }

    /// The whole time this stop allows.
    pub fn total(&self) -> Duration {
        Duration::from_secs(self.secs)
    }

    /// The time still left.
    pub fn left(&self) -> Duration {
        self.deadline.saturating_duration_since(Instant::now())
    }

    /// The same stop, ending `by` earlier: work that may be given up ends before what waits on
    /// it gives up.
    pub fn sooner(&self, by: Duration) -> Self {
        let deadline = self.deadline.checked_sub(by).unwrap_or(self.deadline);
        Self { deadline, secs: self.secs, cancelled: self.cancelled.clone() }
    }
}

/// `query_timeout`: freezing took longer than queries may.
pub fn timed_out(secs: u64) -> ApiError {
    ApiError::new(axum::http::StatusCode::GATEWAY_TIMEOUT, "query_timeout", "the snapshot took too long")
        .because("query.timeout")
        .param("seconds", secs)
}

/// One answer of the canvas, by positions into the frozen graph's nodes and edges.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrozenAnswer {
    /// The open group; absent for the edges between two open groups and the pulled-out nodes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    /// The two open groups whose edges between them this answer holds (the bundled arcs).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub between: Option<[String; 2]>,
    pub nodes: Vec<u32>,
    pub edges: Vec<u32>,
    pub nodes_of: usize,
    pub edges_of: usize,
    pub missing: usize,
    /// With the panel's dimming filters: the positions of the nodes and edges drawn pale.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub faded_nodes: Vec<u32>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub faded_edges: Vec<u32>,
}

/// A frozen view: the graph to store, and what each open group adds to it.
pub struct Frozen {
    pub graph: Value,
    /// Per open group: its id, its caption and the bytes its nodes and edges take in `graph`
    /// alone (shared ones not counted), with the edges between it and the other open groups,
    /// largest first.
    pub groups: Vec<(String, String, usize)>,
}

/// The partitions a view's community and component levels draw with: the ones worked out on
/// the held result the canvas draws (`FrozenView::result`), or why there are none.
#[derive(Default)]
pub enum Parts {
    /// Nothing was looked up: the view has no such level, or its held result is not known.
    #[default]
    None,
    /// The held result and its kept partitions by the level's place.
    Kept { held: Arc<Held>, parts: Partitions },
    /// The creator may not have these levels worked out (`graph.level_forbidden`).
    Forbidden,
}

/// What a view draws with besides its levels: the panel's stored filters (D2: a snapshot holds
/// only what the panel shows) and the partitions of its community and component levels.
#[derive(Default)]
pub struct Drawn {
    pub filters: Option<GraphFilters>,
    pub parts: Parts,
    /// The panel hides nodes by a filter a held result does not take (`groups::held_part`): the
    /// view keeps nothing of the result, as leaving the filter out would show what the panel
    /// hides (D2), and says why (`FILTERS_UNSUPPORTED`).
    pub filters_refused: bool,
}

/// Why a view was frozen by label instead of its own levels: the code of the notice the frozen
/// graph carries (board Graph087, frame 28, "Ehrlichkeit").
pub const BY_LABEL_GONE: &str = "graph.snapshot_levels_gone";
pub const BY_LABEL_FORBIDDEN: &str = "graph.snapshot_levels_forbidden";
pub const BY_LABEL_UNSUITABLE: &str = "graph.snapshot_levels_unsuitable";
/// Why a view keeps nothing of its result: the panel hides nodes by a lifetime or a time read
/// from other values, which a held result does not take.
pub const FILTERS_UNSUPPORTED: &str = "graph.snapshot_filters_unsupported";

fn by_label_notice(code: &str) -> Notice {
    let text = match code {
        BY_LABEL_GONE => "the snapshot shows the groups by label: their communities or components were not at hand",
        BY_LABEL_FORBIDDEN => {
            "the snapshot shows the groups by label: communities and components need query rights on the data source"
        }
        FILTERS_UNSUPPORTED => {
            "the snapshot keeps nothing of this graph: the panel hides nodes by a lifetime or a time read from \
             other values, which a large result does not take"
        }
        _ => "the snapshot shows the groups by label: the result does not divide by the view's levels",
    };
    Notice { severity: NoticeSeverity::Info, code: code.to_string(), params: None, text: text.to_string() }
}

/// Freezes `view` of `graph` (complete as `complete` says), as `Freezer::new` divides it.
pub fn freeze(graph: GraphSet, complete: bool, view: &FrozenView, drawn: Drawn, stop: &Stop) -> ApiResult<Frozen> {
    Freezer::new(graph, complete, view, drawn)?.freeze(stop)
}

/// A held result divided once by a view's levels, to freeze the view and the same view with one
/// open group closed (to confirm which group makes a snapshot fit, frame 16).
pub struct Freezer {
    held: Held,
    g: Grouped,
    view: FrozenView,
    summary: GraphSummary,
    filters: Option<GraphFilters>,
    /// Why the view was frozen by label or keeps nothing, if it was.
    notice: Option<Notice>,
}

impl Freezer {
    /// Divides `graph` by `view`'s levels with the panel's filters and the kept partitions of
    /// `drawn`. A view whose community or component levels have no partition, or whose levels the
    /// result cannot divide by, falls back to the overview by label with its label groups open
    /// and its pulled-out nodes, and says why (`Freezer::notice`).
    pub fn new(graph: GraphSet, complete: bool, view: &FrozenView, drawn: Drawn) -> ApiResult<Self> {
        let owner = Owner::Person { org_id: String::new(), user_id: String::new() };
        let origin = Origin::Free { sources: Vec::new() };
        let Drawn { filters, parts, filters_refused } = drawn;
        if filters_refused {
            // Nothing of the result: not its nodes, groups or counts.
            let held = Held::new(String::new(), String::new(), owner, origin, GraphSet::default(), complete, 0);
            let empty = FrozenView::default();
            let g =
                Grouped::of(&held, View { levels: &[], filters: None, partitions: None }, &groups::Work::unbounded())?;
            let summary = groups::summary_in(&held, &g, &[], groups::no_partitions())?;
            let notice = Some(by_label_notice(FILTERS_UNSUPPORTED));
            return Ok(Self { held, g, view: empty, summary, filters: None, notice });
        }
        let held = Held::new(String::new(), String::new(), owner, origin, graph, complete, 0);
        // The partitions of the view's levels, read again for this result by node id, before
        // anything is divided: a level without one is known here, not from an error.
        let mut missing = None;
        let mut partitions = Partitions::new();
        for (at, _) in view.levels.iter().enumerate().filter(|(_, l)| l.is_partition()) {
            match &parts {
                Parts::Kept { held: from, parts } if parts.contains_key(&at) => {
                    partitions.insert(at, Arc::new(partition_for(&held, from, &parts[&at])));
                }
                Parts::Forbidden => missing = Some(BY_LABEL_FORBIDDEN),
                _ => missing = missing.or(Some(BY_LABEL_GONE)),
            }
        }
        let ask = |v: &FrozenView| -> ApiResult<(Grouped, GraphSummary)> {
            let view = View { levels: &v.levels, filters: filters.as_ref(), partitions: Some(&partitions) };
            let g = Grouped::of(&held, view, &groups::Work::unbounded())?;
            let summary = groups::summary_in(&held, &g, &v.expand, &partitions)?;
            Ok((g, summary))
        };
        let (view, (g, summary), notice) = match missing {
            Some(code) => (by_label(view), ask(&by_label(view))?, Some(by_label_notice(code))),
            None => match ask(view) {
                Ok(done) => (view.clone(), done, None),
                // The filters are the panel's: when they fail, the view by label fails too.
                Err(_) => (by_label(view), ask(&by_label(view))?, Some(by_label_notice(BY_LABEL_UNSUITABLE))),
            },
        };
        Ok(Self { held, g, view, summary, filters, notice })
    }

    /// Why the view was frozen by label instead of its own levels, or keeps nothing, if it was.
    pub fn notice(&self) -> Option<&Notice> {
        self.notice.as_ref()
    }

    /// The view frozen.
    pub fn freeze(&self, stop: &Stop) -> ApiResult<Frozen> {
        stop.check()?;
        self.freeze_view(self.view.clone(), stop)
    }

    fn freeze_view(&self, view: FrozenView, stop: &Stop) -> ApiResult<Frozen> {
        let with = With { filters: self.filters.as_ref(), notice: self.notice.as_ref() };
        freeze_held(&self.held, &self.g, view, self.summary.clone(), with, stop)
    }

    /// The view frozen with the open group `group` closed: the other groups' shares of the edges
    /// between them grow, so this is what closing it really saves.
    pub fn without(&self, group: &str, stop: &Stop) -> ApiResult<Frozen> {
        stop.check()?;
        let mut view = self.view.clone();
        view.open.retain(|o| o.group != group);
        self.freeze_view(view, stop)
    }
}

/// `view` by label: its label groups open (a label group's id has one step) and its pulled-out
/// nodes, as the canvas shows a public view (`graphViewsOf` in `ui/src/features/sharing`).
fn by_label(view: &FrozenView) -> FrozenView {
    FrozenView {
        levels: Vec::new(),
        expand: Vec::new(),
        open: view.open.iter().filter(|o| !o.group.contains('/')).cloned().collect(),
        pulled: view.pulled.clone(),
        pulled_edges: view.pulled_edges,
        result: None,
    }
}

/// `part` of the result `from`, for `held` (the same query read again for the snapshot): each
/// node keeps its community by id; a node `from` did not hold has none at this level.
fn partition_for(held: &Held, from: &Held, part: &Partition) -> Partition {
    let rank = held
        .graph
        .nodes
        .iter()
        .map(|n| from.index.by_id.get(&n.id).and_then(|at| part.rank.get(*at as usize)).copied().unwrap_or(u32::MAX))
        .collect();
    Partition { rank, count: part.count, ran_in: part.ran_in, reason: part.reason.clone() }
}

/// The panel's filters each answer keeps to and the notice the frozen graph adds.
struct With<'a> {
    filters: Option<&'a GraphFilters>,
    notice: Option<&'a Notice>,
}

fn freeze_held(
    held: &Held,
    g: &Grouped,
    mut view: FrozenView,
    summary: GraphSummary,
    with: With<'_>,
    stop: &Stop,
) -> ApiResult<Frozen> {
    // Only drawn groups open, once each, as the canvas lets go of the others (`prune`).
    let drawn: HashMap<&str, &str> = summary.groups.iter().map(|g| (g.id.as_str(), g.caption.as_str())).collect();
    let mut seen = HashSet::new();
    view.open.retain(|o| drawn.contains_key(o.group.as_str()) && seen.insert(o.group.clone()));
    // A pulled-out node keeps the path the result gives it, not the one the browser sent; one
    // the result does not hold is left out.
    let mut seen = HashSet::new();
    view.pulled = std::mem::take(&mut view.pulled)
        .into_iter()
        .filter(|p| seen.insert(p.id.clone()))
        .filter_map(|p| g.path_of(held, &p.id).map(|path| PulledView { id: p.id, path: path.to_vec() }))
        .collect();
    let pulled: Vec<String> = view.pulled.iter().map(|p| p.id.clone()).collect();
    let pulled_ids: HashSet<&str> = pulled.iter().map(String::as_str).collect();
    let mut out = Out::default();
    let mut answers = Vec::new();
    let mut sizes = Vec::new();
    for o in &mut view.open {
        stop.check()?;
        let mut req = OpenRequest {
            levels: view.levels.clone(),
            filters: with.filters.cloned(),
            group: Some(o.group.clone()),
            ids: Vec::new(),
            max_nodes: Some(o.max),
            max_edges: o.edges,
            partial: o.partial,
            between: Vec::new(),
        };
        let opened = match groups::open_in(held, g, &req) {
            Ok(opened) => opened,
            // The result was read again for the snapshot and the group grew: its best connected.
            Err(e) if e.reason.as_ref().is_some_and(|r| r.code == "graph.draw_budget") => {
                req.partial = true;
                o.partial = true;
                groups::open_in(held, g, &req)?
            }
            Err(e) => return Err(e),
        };
        let before = out.bytes;
        let answer = out.add(Some(o.group.clone()), &opened);
        let caption = drawn.get(o.group.as_str()).copied().unwrap_or_default();
        sizes.push((o.group.clone(), caption.to_string(), out.bytes - before));
        answers.push(answer);
    }
    // The edges between two open groups a bundle joins, as the canvas asks for them (frame 11).
    // Closing either group drops them, so their bytes count for both.
    for ([first, second], max_edges) in between_pairs(&summary, &view.open) {
        stop.check()?;
        let req = OpenRequest {
            levels: view.levels.clone(),
            filters: with.filters.cloned(),
            group: None,
            ids: Vec::new(),
            max_nodes: Some(0),
            max_edges: Some(max_edges),
            partial: false,
            between: vec![first.clone(), second.clone()],
        };
        let mut opened = groups::open_in(held, g, &req)?;
        // Within the pair's edges, as the canvas draws them: only edges whose ends are drawn (an
        // open group's node or a pulled-out one, which the canvas draws before the pairs), so a
        // group opened in part brings no edge to a node the snapshot does not hold.
        opened.edges.truncate(max_edges);
        let drawn_end = |id: &String| out.node_at.contains_key(id) || pulled_ids.contains(id.as_str());
        opened.edges.retain(|e| drawn_end(&e.from) && drawn_end(&e.to));
        let before = out.bytes;
        let mut answer = out.add(None, &opened);
        let bytes = out.bytes - before;
        for size in sizes.iter_mut().filter(|s| s.0 == first || s.0 == second) {
            size.2 += bytes;
        }
        answer.between = Some([first, second]);
        answers.push(answer);
    }
    // The pulled-out nodes with the open groups' nodes beside them, so the edges between them are
    // drawn too (as the canvas asks: `besidePulled` in `HeldGraphPanel.tsx`).
    if !pulled.is_empty() {
        let mine: HashSet<&str> = pulled.iter().map(String::as_str).collect();
        let mut ids = pulled.clone();
        let mut beside = HashSet::new();
        for node in &out.nodes {
            if ids.len() >= MAX_PULLED {
                break;
            }
            if !mine.contains(node.id.as_str()) && beside.insert(node.id.as_str()) {
                ids.push(node.id.clone());
            }
        }
        let req = OpenRequest {
            levels: view.levels.clone(),
            filters: with.filters.cloned(),
            group: None,
            max_nodes: Some(ids.len()),
            ids,
            max_edges: view.pulled_edges,
            partial: false,
            between: Vec::new(),
        };
        stop.check()?;
        let opened = groups::open_in(held, g, &req)?;
        answers.push(out.add(None, &opened));
    }
    sizes.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.0.cmp(&b.0)));
    let set = GraphSet {
        nodes: out.nodes,
        edges: out.edges,
        schema: held.graph.schema.clone(),
        truncated: held.graph.truncated.clone(),
        notices: notices_with(held.graph.notices.clone(), with.notice),
        ..GraphSet::default()
    };
    let mut graph = serde_json::to_value(&set).map_err(|e| ApiError::internal("snapshot", e))?;
    graph["frozen"] = json!({
        "levels": view.levels,
        "expand": view.expand,
        "open": view.open,
        "pulled": view.pulled,
        "pulledEdges": view.pulled_edges,
        "summary": summary,
        "answers": answers,
        "complete": held.complete,
    });
    Ok(Frozen { graph, groups: sizes })
}

/// The pairs of open groups a bundle joins, each with the edges it may draw: the canvas's
/// `betweenPairs` (`ui/src/panels/graph/held/heldView.ts`). A later group shares the edges it had
/// free, less its own inner edges, evenly with the earlier groups it is joined to.
fn between_pairs(summary: &GraphSummary, open: &[OpenView]) -> Vec<([String; 2], usize)> {
    if open.len() < 2 {
        return Vec::new();
    }
    let joined: HashSet<(&str, &str)> = summary
        .bundles
        .iter()
        .flat_map(|b| [(b.from.as_str(), b.to.as_str()), (b.to.as_str(), b.from.as_str())])
        .collect();
    let mut out = Vec::new();
    for (i, later) in open.iter().enumerate() {
        let earlier: Vec<&OpenView> =
            open[..i].iter().filter(|o| joined.contains(&(o.group.as_str(), later.group.as_str()))).collect();
        if earlier.is_empty() {
            continue;
        }
        let free = later.edges.unwrap_or(DRAW_MAX_EDGES);
        let inner = summary.groups.iter().find(|g| g.id == later.group).map_or(0, |g| g.inner_edges);
        let share = (free - inner.min(free)) / earlier.len();
        for o in earlier {
            out.push(([o.group.clone(), later.group.clone()], share));
        }
    }
    out
}

/// The nodes and edges of all answers, each once, with the bytes they take.
#[derive(Default)]
struct Out {
    nodes: Vec<Node>,
    edges: Vec<Edge>,
    node_at: HashMap<String, u32>,
    edge_at: HashMap<(String, String, String), u32>,
    bytes: usize,
}

impl Out {
    fn add(&mut self, group: Option<String>, opened: &groups::Opened<'_>) -> FrozenAnswer {
        let faded: HashSet<&str> = opened.faded_nodes.iter().copied().collect();
        let faded_edges: HashSet<&str> = opened.faded_edges.iter().copied().collect();
        let (mut faded_nodes, mut faded_edge_at) = (Vec::new(), Vec::new());
        let mut nodes = Vec::with_capacity(opened.nodes.len());
        for node in &opened.nodes {
            let at = match self.node_at.get(&node.id) {
                Some(at) => *at,
                None => {
                    let at = u32::try_from(self.nodes.len()).unwrap_or(u32::MAX);
                    self.bytes += serde_json::to_vec(node).map_or(0, |b| b.len() + 1);
                    self.node_at.insert(node.id.clone(), at);
                    self.nodes.push((*node).clone());
                    at
                }
            };
            if faded.contains(node.id.as_str()) {
                faded_nodes.push(at);
            }
            nodes.push(at);
        }
        let mut edges = Vec::with_capacity(opened.edges.len());
        for edge in &opened.edges {
            let key = (edge.id.clone(), edge.from.clone(), edge.to.clone());
            let at = match self.edge_at.get(&key) {
                Some(at) => *at,
                None => {
                    let at = u32::try_from(self.edges.len()).unwrap_or(u32::MAX);
                    self.bytes += serde_json::to_vec(edge).map_or(0, |b| b.len() + 1);
                    self.edge_at.insert(key, at);
                    self.edges.push((*edge).clone());
                    at
                }
            };
            if faded_edges.contains(edge.id.as_str()) {
                faded_edge_at.push(at);
            }
            edges.push(at);
        }
        FrozenAnswer {
            group,
            between: None,
            nodes,
            edges,
            nodes_of: opened.nodes_of,
            edges_of: opened.edges_of,
            missing: opened.missing,
            faded_nodes,
            faded_edges: faded_edge_at,
        }
    }
}

/// The result's notices with `extra` after them.
fn notices_with(notices: Option<Vec<Notice>>, extra: Option<&Notice>) -> Option<Vec<Notice>> {
    match extra {
        None => notices,
        Some(extra) => {
            let mut all = notices.unwrap_or_default();
            all.push(extra.clone());
            Some(all)
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;

    fn node(id: usize, label: &str) -> Node {
        Node {
            id: format!("n{id}"),
            labels: vec![label.to_string()],
            properties: BTreeMap::from([("name".to_string(), json!(format!("{label} {id}")))]),
        }
    }

    fn edge(id: usize, from: usize, to: usize) -> Edge {
        Edge {
            id: format!("e{id}"),
            edge_type: "KAUFT".into(),
            from: format!("n{from}"),
            to: format!("n{to}"),
            properties: BTreeMap::new(),
        }
    }

    /// 60 Kunde and 40 Produkt nodes; each Kunde buys one Produkt; Produkt nodes link in a chain.
    fn graph() -> GraphSet {
        let mut nodes: Vec<Node> = (0..60).map(|i| node(i, "Kunde")).collect();
        nodes.extend((60..100).map(|i| node(i, "Produkt")));
        let mut edges: Vec<Edge> = (0..60).map(|i| edge(i, i, 60 + i % 40)).collect();
        edges.extend((60..99).map(|i| edge(i, i, i + 1)));
        GraphSet { nodes, edges, ..GraphSet::default() }
    }

    #[test]
    fn a_closed_view_keeps_only_the_overview() {
        let frozen = freeze(graph(), true, &FrozenView::default(), Drawn::default(), &Stop::never()).unwrap();
        assert_eq!(frozen.graph["nodes"].as_array().unwrap().len(), 0);
        assert_eq!(frozen.graph["edges"].as_array().unwrap().len(), 0);
        let groups = frozen.graph["frozen"]["summary"]["groups"].as_array().unwrap();
        assert_eq!(groups.len(), 2);
        assert_eq!(frozen.graph["frozen"]["summary"]["totals"]["nodes"], 100);
        assert!(frozen.groups.is_empty());
    }

    #[test]
    fn open_groups_and_pulled_nodes_are_kept_with_the_edges_their_openings_drew() {
        let view = FrozenView {
            open: vec![OpenView { group: "g:Produkt".into(), max: 100, partial: false, edges: None }],
            pulled: vec![PulledView { id: "n3".into(), path: vec!["g:Kunde".into()] }],
            ..FrozenView::default()
        };
        let frozen = freeze(graph(), true, &view, Drawn::default(), &Stop::never()).unwrap();
        let nodes = frozen.graph["nodes"].as_array().unwrap();
        // The 40 Produkt nodes and Kunde 3, nothing else of Kunde.
        assert_eq!(nodes.len(), 41);
        assert!(nodes.iter().any(|n| n["id"] == "n3"));
        assert!(!nodes.iter().any(|n| n["id"] == "n4"));
        let answers = frozen.graph["frozen"]["answers"].as_array().unwrap();
        assert_eq!(answers.len(), 2);
        assert_eq!(answers[0]["group"], "g:Produkt");
        // The group alone: its 40 nodes and the chain between them.
        assert_eq!(answers[0]["nodes"].as_array().unwrap().len(), 40);
        assert_eq!(answers[0]["edges"].as_array().unwrap().len(), 39);
        // Kunde 3 with the open group's nodes beside it: the chain and Kunde 3's purchase.
        assert!(answers[1].get("group").is_none());
        assert_eq!(answers[1]["nodes"].as_array().unwrap().len(), 41);
        assert_eq!(answers[1]["edges"].as_array().unwrap().len(), 40);
        assert_eq!(frozen.groups.len(), 1);
        assert_eq!(frozen.groups[0].0, "g:Produkt");
        assert_eq!(frozen.groups[0].1, "Produkt");
        assert!(frozen.groups[0].2 > 0);
    }

    #[test]
    fn groups_the_overview_does_not_draw_are_left_out_and_a_grown_group_keeps_its_best() {
        let view = FrozenView {
            open: vec![
                OpenView { group: "g:Lieferant".into(), max: 10, partial: false, edges: None },
                OpenView { group: "g:Kunde".into(), max: 10, partial: false, edges: None },
            ],
            ..FrozenView::default()
        };
        let frozen = freeze(graph(), true, &view, Drawn::default(), &Stop::never()).unwrap();
        let open = frozen.graph["frozen"]["open"].as_array().unwrap();
        assert_eq!(open.len(), 1);
        assert_eq!(open[0]["partial"], true);
        assert_eq!(frozen.graph["nodes"].as_array().unwrap().len(), 10);
    }

    #[test]
    fn levels_the_result_cannot_divide_by_fall_back_to_labels() {
        let view = FrozenView {
            levels: vec![Level::Property { key: "name".into(), label: Some("Kunde".into()), unit: None }],
            open: vec![OpenView { group: "g:Kunde".into(), max: 100, partial: false, edges: None }],
            ..FrozenView::default()
        };
        let frozen = freeze(graph(), true, &view, Drawn::default(), &Stop::never()).unwrap();
        assert_eq!(frozen.graph["frozen"]["levels"], json!([]));
        // By label, its label group stays open, and the snapshot says why it shows labels.
        assert_eq!(frozen.graph["frozen"]["open"][0]["group"], "g:Kunde");
        assert_eq!(frozen.graph["notices"][0]["code"], BY_LABEL_UNSUITABLE);
    }

    /// The result the canvas drew, with its community level worked out: even nodes in the first
    /// community, odd ones in the second. The snapshot reads its nodes again in another order.
    fn kept() -> (FrozenView, Drawn) {
        let owner = Owner::Person { org_id: "o".into(), user_id: "u".into() };
        let origin = Origin::Panel { dashboard_id: "d".into(), panel_id: "g1".into() };
        let held = Held::new("r_1".into(), "A".into(), owner, origin, graph(), true, 0);
        let rank: Vec<u32> =
            held.graph.nodes.iter().map(|n| u32::from(n.id[1..].parse::<u32>().unwrap() % 2 == 1)).collect();
        let part = Partition { rank, count: 2, ran_in: crate::shapes::RanIn::Server, reason: None };
        let view = FrozenView {
            levels: vec![Level::Community { algorithm: groups::Detection::Louvain, label: None }],
            open: vec![OpenView { group: "g:c=1".into(), max: 100, partial: false, edges: None }],
            pulled: vec![PulledView { id: "n1".into(), path: vec!["g:c=2".into()] }],
            result: Some("r_1".into()),
            ..FrozenView::default()
        };
        let parts = Partitions::from([(0, Arc::new(part))]);
        (view, Drawn { parts: Parts::Kept { held: Arc::new(held), parts }, ..Drawn::default() })
    }

    fn reversed() -> GraphSet {
        let mut g = graph();
        g.nodes.reverse();
        g
    }

    #[test]
    fn a_community_view_keeps_its_groups_open_groups_and_pulled_nodes() {
        let (view, drawn) = kept();
        let frozen = freeze(reversed(), true, &view, drawn, &Stop::never()).unwrap();
        let f = &frozen.graph["frozen"];
        assert_eq!(f["levels"][0]["by"], "community", "{f}");
        let groups: Vec<&str> =
            f["summary"]["groups"].as_array().unwrap().iter().map(|g| g["id"].as_str().unwrap()).collect();
        assert_eq!(groups, ["g:c=1", "g:c=2"]);
        assert_eq!(f["open"][0]["group"], "g:c=1");
        assert_eq!(f["pulled"][0]["id"], "n1");
        // The 50 even nodes of the open community and the one pulled out of the other.
        let nodes = frozen.graph["nodes"].as_array().unwrap();
        assert_eq!(nodes.len(), 51);
        let odd = |n: &Value| n["id"].as_str().unwrap()[1..].parse::<u32>().unwrap() % 2 == 1;
        assert_eq!(nodes.iter().filter(|n| odd(n)).map(|n| n["id"].clone()).collect::<Vec<_>>(), [json!("n1")]);
        assert!(frozen.graph.get("notices").is_none_or(Value::is_null), "{}", frozen.graph["notices"]);
    }

    #[test]
    fn a_community_view_without_its_partition_falls_back_to_labels_and_says_why() {
        let (view, _) = kept();
        let forbidden = Drawn { parts: Parts::Forbidden, ..Drawn::default() };
        for (drawn, code) in [(Drawn::default(), BY_LABEL_GONE), (forbidden, BY_LABEL_FORBIDDEN)] {
            let freezer = Freezer::new(graph(), true, &view, drawn).unwrap();
            assert_eq!(freezer.notice().map(|n| n.code.as_str()), Some(code));
            let frozen = freezer.freeze(&Stop::never()).unwrap();
            assert_eq!(frozen.graph["frozen"]["levels"], json!([]));
            assert_eq!(frozen.graph["frozen"]["summary"]["groups"].as_array().unwrap().len(), 2);
            // The pulled-out node stays; the community is no group by label.
            assert_eq!(frozen.graph["frozen"]["open"], json!([]));
            assert_eq!(frozen.graph["nodes"].as_array().unwrap().len(), 1);
            assert_eq!(frozen.graph["notices"][0]["code"], code);
        }
    }

    fn only_kunde_0(mode: &str) -> GraphFilters {
        serde_json::from_value(
            json!({ "mode": mode, "filters": [{ "id": "f", "target": { "kind": "node", "label": "Kunde" },
            "property": "name", "keepMissing": false, "condition": { "kind": "values", "values": ["Kunde 0"] } }] }),
        )
        .unwrap()
    }

    #[test]
    fn the_panels_filters_keep_hidden_nodes_out_and_mark_dimmed_ones() {
        let view = FrozenView {
            open: vec![OpenView { group: "g:Kunde".into(), max: 100, partial: false, edges: None }],
            pulled: vec![PulledView { id: "n2".into(), path: Vec::new() }],
            ..FrozenView::default()
        };
        // Hidden: only Kunde 0 of the open group; the pulled-out Kunde 2 is hidden too.
        let hide = Drawn { filters: Some(only_kunde_0("hide")), ..Drawn::default() };
        let frozen = freeze(graph(), true, &view, hide, &Stop::never()).unwrap();
        let ids: Vec<&str> =
            frozen.graph["nodes"].as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["n0"]);
        let kunde =
            frozen.graph["frozen"]["summary"]["groups"].as_array().unwrap().iter().find(|g| g["id"] == "g:Kunde");
        assert_eq!(kunde.unwrap()["nodes"], 1);
        // Dimmed: all of them, the others pale.
        let dim = Drawn { filters: Some(only_kunde_0("dim")), ..Drawn::default() };
        let frozen = freeze(graph(), true, &view, dim, &Stop::never()).unwrap();
        assert_eq!(frozen.graph["nodes"].as_array().unwrap().len(), 60);
        let answer = &frozen.graph["frozen"]["answers"][0];
        assert_eq!(answer["fadedNodes"].as_array().unwrap().len(), 59, "{answer:.300}");
    }

    #[test]
    fn views_larger_than_the_canvas_asks_for_are_refused() {
        let view = FrozenView {
            pulled: (0..=MAX_PULLED).map(|i| PulledView { id: format!("n{i}"), path: Vec::new() }).collect(),
            ..FrozenView::default()
        };
        assert!(view.check().is_err());
        assert!(FrozenView::default().check().is_ok());
    }

    #[test]
    fn pulled_nodes_keep_the_path_the_result_gives_them_and_unknown_ones_are_left_out() {
        let view = FrozenView {
            pulled: vec![
                PulledView { id: "n3".into(), path: vec!["<b>anything</b>".into(), "g:Produkt".into()] },
                PulledView { id: "nope".into(), path: vec!["g:Kunde".into()] },
            ],
            ..FrozenView::default()
        };
        let frozen = freeze(graph(), true, &view, Drawn::default(), &Stop::never()).unwrap();
        assert_eq!(frozen.graph["frozen"]["pulled"], json!([{ "id": "n3", "path": ["g:Kunde"] }]));
    }

    #[test]
    fn the_pulled_out_nodes_keep_to_the_edges_free_for_them() {
        let view = FrozenView {
            open: vec![OpenView { group: "g:Produkt".into(), max: 100, partial: false, edges: None }],
            pulled: vec![PulledView { id: "n3".into(), path: Vec::new() }],
            pulled_edges: Some(5),
            ..FrozenView::default()
        };
        let frozen = freeze(graph(), true, &view, Drawn::default(), &Stop::never()).unwrap();
        let answers = frozen.graph["frozen"]["answers"].as_array().unwrap();
        assert_eq!(answers[1]["edges"].as_array().unwrap().len(), 5);
        assert_eq!(answers[1]["edgesOf"], 40);
        assert_eq!(frozen.graph["frozen"]["pulledEdges"], 5);
    }

    #[test]
    fn the_edges_between_two_open_groups_are_kept_as_the_canvas_asks_for_them() {
        let both = |produkt_edges: Option<usize>| FrozenView {
            open: vec![
                OpenView { group: "g:Kunde".into(), max: 60, partial: false, edges: None },
                OpenView { group: "g:Produkt".into(), max: 40, partial: false, edges: produkt_edges },
            ],
            ..FrozenView::default()
        };
        let frozen = freeze(graph(), true, &both(None), Drawn::default(), &Stop::never()).unwrap();
        let answers = frozen.graph["frozen"]["answers"].as_array().unwrap();
        assert_eq!(answers.len(), 3);
        // The pair after the groups: the 60 purchases between them, no nodes.
        assert!(answers[2].get("group").is_none());
        assert_eq!(answers[2]["between"], json!(["g:Kunde", "g:Produkt"]));
        assert_eq!(answers[2]["nodes"], json!([]));
        assert_eq!(answers[2]["edges"].as_array().unwrap().len(), 60);
        assert_eq!(answers[2]["edgesOf"], 60);
        // Every edge of the result is drawn once: 39 in the chain, 60 between.
        assert_eq!(frozen.graph["edges"].as_array().unwrap().len(), 99);
        // Closing either group drops the edges between them: both count them.
        let kunde = frozen.groups.iter().find(|g| g.0 == "g:Kunde").unwrap().2;
        let kunde_only = FrozenView { open: vec![both(None).open[0].clone()], ..FrozenView::default() };
        let without = freeze(graph(), true, &kunde_only, Drawn::default(), &Stop::never()).unwrap();
        assert!(kunde > without.groups[0].2);
        // The later group's free edges, less its own 39, are what the pair may draw.
        let tight = freeze(graph(), true, &both(Some(45)), Drawn::default(), &Stop::never()).unwrap();
        let pair = &tight.graph["frozen"]["answers"][2];
        assert_eq!(pair["edges"].as_array().unwrap().len(), 6);
        assert_eq!(pair["edgesOf"], 60);
        // One open group asks for no pair; groups no bundle joins neither.
        assert_eq!(without.graph["frozen"]["answers"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn a_group_opened_in_part_brings_no_edge_to_a_node_the_snapshot_does_not_hold() {
        let view = FrozenView {
            open: vec![
                OpenView { group: "g:Kunde".into(), max: 10, partial: true, edges: None },
                OpenView { group: "g:Produkt".into(), max: 40, partial: false, edges: None },
            ],
            ..FrozenView::default()
        };
        let frozen = freeze(graph(), true, &view, Drawn::default(), &Stop::never()).unwrap();
        let nodes = frozen.graph["nodes"].as_array().unwrap();
        let edges = frozen.graph["edges"].as_array().unwrap();
        let ids: HashSet<&str> = nodes.iter().map(|n| n["id"].as_str().unwrap()).collect();
        for edge in edges {
            assert!(
                ids.contains(edge["from"].as_str().unwrap()) && ids.contains(edge["to"].as_str().unwrap()),
                "{edge}"
            );
        }
        // The 10 Kunde nodes drawn each bring their one purchase; the other 50 stay out.
        let answers = frozen.graph["frozen"]["answers"].as_array().unwrap();
        let pair = &answers[2];
        assert_eq!(pair["between"], json!(["g:Kunde", "g:Produkt"]));
        assert_eq!(pair["edges"].as_array().unwrap().len(), 10);
        assert_eq!(nodes.len(), 50);
        assert_eq!(edges.len(), 39 + 10);
        // Kunde's bytes: its nodes and the edges kept between it and Produkt, nothing dropped.
        let bytes = |list: &Value, of: &[Value]| -> usize {
            list.as_array()
                .unwrap()
                .iter()
                .map(|at| serde_json::to_vec(&of[at.as_u64().unwrap() as usize]).unwrap().len() + 1)
                .sum()
        };
        let kunde = bytes(&answers[0]["nodes"], nodes) + bytes(&pair["edges"], edges);
        assert_eq!(frozen.groups.iter().find(|g| g.0 == "g:Kunde").unwrap().2, kunde);
    }

    #[test]
    fn a_pair_keeps_its_edge_to_a_node_pulled_out_of_a_group_opened_in_part() {
        let open = vec![
            OpenView { group: "g:Kunde".into(), max: 10, partial: true, edges: None },
            OpenView { group: "g:Produkt".into(), max: 40, partial: false, edges: None },
        ];
        let first = FrozenView { open: open.clone(), ..FrozenView::default() };
        let first = freeze(graph(), true, &first, Drawn::default(), &Stop::never()).unwrap();
        let drawn: HashSet<String> =
            first.graph["nodes"].as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap().to_string()).collect();
        // A Kunde the partly open group does not draw, pulled out: its purchase joins it to Produkt.
        let id = (0..60).map(|i| format!("n{i}")).find(|id| !drawn.contains(id)).unwrap();
        let i: usize = id[1..].parse().unwrap();
        let view =
            FrozenView { open, pulled: vec![PulledView { id: id.clone(), path: Vec::new() }], ..FrozenView::default() };
        let frozen = freeze(graph(), true, &view, Drawn::default(), &Stop::never()).unwrap();
        let nodes = frozen.graph["nodes"].as_array().unwrap();
        let edges = frozen.graph["edges"].as_array().unwrap();
        let pair = &frozen.graph["frozen"]["answers"][2];
        assert_eq!(pair["between"], json!(["g:Kunde", "g:Produkt"]));
        // The 10 drawn Kunde and the pulled one each bring their purchase.
        assert_eq!(pair["edges"].as_array().unwrap().len(), 11);
        let purchase = format!("e{i}");
        assert!(
            pair["edges"]
                .as_array()
                .unwrap()
                .iter()
                .any(|at| edges[at.as_u64().unwrap() as usize]["id"] == purchase.as_str())
        );
        let ids: HashSet<&str> = nodes.iter().map(|n| n["id"].as_str().unwrap()).collect();
        assert!(ids.contains(id.as_str()));
        for edge in edges {
            assert!(
                ids.contains(edge["from"].as_str().unwrap()) && ids.contains(edge["to"].as_str().unwrap()),
                "{edge}"
            );
        }
    }

    #[test]
    fn between_pairs_share_the_later_groups_free_edges_as_the_canvas_does() {
        let owner = Owner::Person { org_id: String::new(), user_id: String::new() };
        let origin = Origin::Free { sources: Vec::new() };
        let held = Held::new(String::new(), String::new(), owner, origin, graph(), true, 0);
        let view = View { levels: &[], filters: None, partitions: None };
        let g = Grouped::of(&held, view, &groups::Work::unbounded()).unwrap();
        let summary = groups::summary_in(&held, &g, &[], groups::no_partitions()).unwrap();
        let open = |group: &str, edges: Option<usize>| OpenView { group: group.into(), max: 9, partial: true, edges };
        assert!(between_pairs(&summary, &[open("g:Kunde", None)]).is_empty());
        assert_eq!(
            between_pairs(&summary, &[open("g:Produkt", None), open("g:Kunde", Some(1_000))]),
            vec![(["g:Produkt".to_string(), "g:Kunde".to_string()], 1_000)]
        );
        let apart = GraphSummary { bundles: Vec::new(), ..summary };
        assert!(between_pairs(&apart, &[open("g:Kunde", None), open("g:Produkt", None)]).is_empty());
    }

    #[test]
    fn a_freeze_stops_when_its_request_went_away() {
        let view = FrozenView {
            open: vec![OpenView { group: "g:Produkt".into(), max: 100, partial: false, edges: None }],
            ..FrozenView::default()
        };
        let stop = Stop::new(60, Arc::new(AtomicBool::new(true)));
        let refused = freeze(graph(), true, &view, Drawn::default(), &stop).err().unwrap();
        assert_eq!(refused.code, "query_timeout");
    }

    #[test]
    fn a_view_draws_at_most_the_panels_places_and_a_public_one_groups_by_label() {
        let view = FrozenView {
            open: vec![OpenView { group: "g:Produkt".into(), max: 90, partial: false, edges: None }],
            pulled: (0..11).map(|i| PulledView { id: format!("n{i}"), path: Vec::new() }).collect(),
            ..FrozenView::default()
        };
        assert!(view.check_places(101).is_ok());
        let refused = view.check_places(100).err().unwrap();
        assert_eq!(refused.status, axum::http::StatusCode::UNPROCESSABLE_ENTITY);
        assert!(FrozenView::default().check_visitor_levels(&[]).is_ok());
        assert!(FrozenView { levels: vec![Level::Label], ..FrozenView::default() }.check_visitor_levels(&[]).is_ok());
        let by_name = FrozenView {
            levels: vec![Level::Label, Level::Property { key: "name".into(), label: None, unit: None }],
            ..FrozenView::default()
        };
        assert!(by_name.check_visitor_levels(&[]).is_err());
        // The levels saved with the panel are what visitors see: a view grouped by them stays,
        // one grouped otherwise is refused.
        assert!(by_name.check_visitor_levels(&by_name.levels.clone()).is_ok());
        let by_land = vec![Level::Label, Level::Property { key: "land".into(), label: None, unit: None }];
        assert!(by_name.check_visitor_levels(&by_land).is_err());
    }
}
