//! What a streamed graph query reads while it reads (board Graph087, frame 18, "Im Server"): the
//! readers of the graph kinds fill `datasources::graph::GraphBuilder` as always, and the builder
//! reports to the tap of the stream it runs in. The tap counts nodes, edges and nodes per label
//! for the progress lines, gives the builder the hold limits instead of the source's answer limits,
//! and keeps what was read when the read ends early: a closed request or the source's timeout
//! drops the reader, and the builder hands its nodes and edges to the tap on the way out
//! (decision D6).
//!
//! Both are task-locals: `run` sets the stream's tap around the whole run of a request, and
//! `for_ref` (in `datasources::execute`) the tap of one query of it, so several queries of one
//! request each count apart. Outside a stream nothing changes.

use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use crate::datasources::frame::Loan;
use crate::locks::MutexExt;
use crate::shapes::GraphSet;

tokio::task_local! {
    static STREAM: Arc<StreamTap>;
    static CURRENT: Arc<RefTap>;
}

/// What one streamed graph query may read and hold: the hold limits (`HoldLimits`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Caps {
    pub max_nodes: usize,
    pub max_edges: usize,
    pub max_bytes: usize,
    /// The memory all held and reading results of the server may take (`HoldLimits`).
    pub server_bytes: usize,
}

/// What the graph builders of one query of a stream may read: rows past the server's row limit,
/// from the memory for held results (`DatasourceRegistry::graph_read`).
#[derive(Clone, Debug)]
pub struct GraphRead {
    pub max_rows: usize,
    pub budget: crate::datasources::frame::ResponseBudget,
}

/// The tap of one streamed request: its caps and one `RefTap` per query (`refId`).
pub struct StreamTap {
    pub caps: Caps,
    refs: Mutex<HashMap<String, Arc<RefTap>>>,
    /// The memory of the held result the stream replaces, lent to its reads (`HeldResults::lend`).
    loan: Option<Arc<Loan>>,
}

impl StreamTap {
    pub fn new(caps: Caps) -> Arc<Self> {
        Self::lent(caps, None)
    }

    /// A tap whose reads may draw on `loan` once the server's memory has nothing left.
    pub fn lent(caps: Caps, loan: Option<Arc<Loan>>) -> Arc<Self> {
        Arc::new(Self { caps, refs: Mutex::default(), loan })
    }

    /// The tap of `ref_id`, made on first use.
    pub fn ref_tap(&self, ref_id: &str) -> Arc<RefTap> {
        self.refs.lock_or_recover().entry(ref_id.to_string()).or_default().clone()
    }

    /// The queries that started reading so far, by `refId`.
    pub fn refs(&self) -> Vec<(String, Arc<RefTap>)> {
        let mut refs: Vec<_> = self.refs.lock_or_recover().iter().map(|(k, v)| (k.clone(), v.clone())).collect();
        refs.sort_by(|a, b| a.0.cmp(&b.0));
        refs
    }
}

/// The counts of one query while it reads, and what it read when it ended early.
#[derive(Default)]
pub struct RefTap {
    nodes: AtomicUsize,
    edges: AtomicUsize,
    labels: Mutex<BTreeMap<String, usize>>,
    /// What unfinished builders read, one entry per builder (`builder_id`).
    salvage: Mutex<Vec<(u64, GraphSet)>>,
    /// What its graph builders may read; `None` for a query of a kind without graphs.
    read: Mutex<Option<GraphRead>>,
}

/// A new id for a graph builder, so its salvage replaces only its own.
pub fn builder_id() -> u64 {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

impl RefTap {
    /// What the graph builders of this query may read.
    pub fn graph_read(&self) -> Option<GraphRead> {
        self.read.lock_or_recover().clone()
    }

    /// Drops what the query's builders may read, once it ended: its budget gives back what the
    /// builders drew (`ResponseBudget`), before its answer is held and takes its bytes.
    pub fn clear_read(&self) {
        self.read.lock_or_recover().take();
    }

    /// A new node with these labels (counted under its first label, as the groups count it).
    pub fn node_added(&self, labels: &[String]) {
        self.nodes.fetch_add(1, Ordering::Relaxed);
        let label = labels.first().map_or(super::groups::NO_LABEL, String::as_str);
        *self.labels.lock_or_recover().entry(label.to_string()).or_default() += 1;
    }

    pub fn edge_added(&self) {
        self.edges.fetch_add(1, Ordering::Relaxed);
    }

    /// Nodes and edges read so far.
    pub fn counts(&self) -> (usize, usize) {
        (self.nodes.load(Ordering::Relaxed), self.edges.load(Ordering::Relaxed))
    }

    /// Nodes read so far by their first label.
    pub fn labels(&self) -> BTreeMap<String, usize> {
        self.labels.lock_or_recover().clone()
    }

    /// Keeps what the unfinished builder `builder` read, in place of what it left before.
    pub fn put_salvage(&self, builder: u64, graph: GraphSet) {
        let mut salvage = self.salvage.lock_or_recover();
        salvage.retain(|(b, _)| *b != builder);
        salvage.push((builder, graph));
    }

    /// What was read before the read ended early, once: of several builders (a reader that
    /// builds more than one graph) the one that read the most, the first on a tie.
    pub fn take_salvage(&self) -> Option<GraphSet> {
        let all = std::mem::take(&mut *self.salvage.lock_or_recover());
        let mut best: Option<(u64, GraphSet)> = None;
        for (builder, graph) in all {
            let size = |g: &GraphSet| g.nodes.len() + g.edges.len();
            let better = match &best {
                None => true,
                Some((b, g)) => size(&graph) > size(g) || (size(&graph) == size(g) && builder < *b),
            };
            if better {
                best = Some((builder, graph));
            }
        }
        best.map(|(_, g)| g)
    }
}

/// Runs `f` as a streamed request with `tap`.
pub async fn run<F: Future>(tap: Arc<StreamTap>, f: F) -> F::Output {
    STREAM.scope(tap, f).await
}

/// Runs one query of a streamed request with its own `RefTap` and what its graph builders may
/// read; outside a stream just `f`.
pub async fn for_ref<F: Future>(ref_id: &str, read: Option<GraphRead>, f: F) -> F::Output {
    match STREAM.try_with(Arc::clone) {
        Ok(stream) => {
            let tap = stream.ref_tap(ref_id);
            *tap.read.lock_or_recover() = read;
            CURRENT.scope(tap, f).await
        }
        Err(_) => f.await,
    }
}

/// The caps of the stream this runs in, if any.
pub fn active() -> Option<Caps> {
    STREAM.try_with(|s| s.caps).ok()
}

/// The loan of the stream this runs in, if it replaces a held result.
pub fn loan() -> Option<Arc<Loan>> {
    STREAM.try_with(|s| s.loan.clone()).ok().flatten()
}

/// The tap of the query this runs in, if it is part of a stream.
pub fn current() -> Option<Arc<RefTap>> {
    CURRENT.try_with(Arc::clone).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_a_stream_has_a_tap_and_each_query_counts_apart() {
        assert!(active().is_none() && current().is_none());
        for_ref("A", None, async { assert!(current().is_none()) }).await;
        let caps = Caps { max_nodes: 10, max_edges: 20, max_bytes: 30, server_bytes: 40 };
        let tap = StreamTap::new(caps);
        run(tap.clone(), async {
            assert_eq!(active(), Some(caps));
            for_ref("A", None, async {
                current().unwrap().node_added(&["Kunde".into()]);
                current().unwrap().edge_added();
            })
            .await;
            for_ref("B", None, async { current().unwrap().node_added(&[]) }).await;
        })
        .await;
        let refs = tap.refs();
        assert_eq!(refs.len(), 2);
        assert_eq!(refs[0].1.counts(), (1, 1));
        assert_eq!(refs[0].1.labels()["Kunde"], 1);
        assert_eq!(refs[1].1.labels()[super::super::groups::NO_LABEL], 1);
    }

    #[test]
    fn each_builder_keeps_its_own_salvage_and_the_largest_is_taken() {
        let graph = |n: usize| GraphSet {
            nodes: (0..n)
                .map(|i| crate::shapes::Node { id: i.to_string(), labels: vec![], properties: Default::default() })
                .collect(),
            ..GraphSet::default()
        };
        let rt = RefTap::default();
        rt.put_salvage(1, graph(5));
        rt.put_salvage(2, graph(3));
        rt.put_salvage(1, graph(2));
        assert_eq!(rt.take_salvage().unwrap().nodes.len(), 3, "builder 1 replaced its own, builder 2 read more");
        assert!(rt.take_salvage().is_none());
    }
}
