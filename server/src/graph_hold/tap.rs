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
}

/// The tap of one streamed request: its caps and one `RefTap` per query (`refId`).
pub struct StreamTap {
    pub caps: Caps,
    refs: Mutex<HashMap<String, Arc<RefTap>>>,
}

impl StreamTap {
    pub fn new(caps: Caps) -> Arc<Self> {
        Arc::new(Self { caps, refs: Mutex::default() })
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
    salvage: Mutex<Option<GraphSet>>,
}

impl RefTap {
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

    /// Keeps what an unfinished builder read; the last one wins.
    pub fn put_salvage(&self, graph: GraphSet) {
        *self.salvage.lock_or_recover() = Some(graph);
    }

    /// What was read before the read ended early, once.
    pub fn take_salvage(&self) -> Option<GraphSet> {
        self.salvage.lock_or_recover().take()
    }
}

/// Runs `f` as a streamed request with `tap`.
pub async fn run<F: Future>(tap: Arc<StreamTap>, f: F) -> F::Output {
    STREAM.scope(tap, f).await
}

/// Runs one query of a streamed request with its own `RefTap`; outside a stream just `f`.
pub async fn for_ref<F: Future>(ref_id: &str, f: F) -> F::Output {
    match STREAM.try_with(Arc::clone) {
        Ok(stream) => CURRENT.scope(stream.ref_tap(ref_id), f).await,
        Err(_) => f.await,
    }
}

/// The caps of the stream this runs in, if any.
pub fn active() -> Option<Caps> {
    STREAM.try_with(|s| s.caps).ok()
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
        for_ref("A", async { assert!(current().is_none()) }).await;
        let caps = Caps { max_nodes: 10, max_edges: 20, max_bytes: 30 };
        let tap = StreamTap::new(caps);
        run(tap.clone(), async {
            assert_eq!(active(), Some(caps));
            for_ref("A", async {
                current().unwrap().node_added(&["Kunde".into()]);
                current().unwrap().edge_added();
            })
            .await;
            for_ref("B", async { current().unwrap().node_added(&[]) }).await;
        })
        .await;
        let refs = tap.refs();
        assert_eq!(refs.len(), 2);
        assert_eq!(refs[0].1.counts(), (1, 1));
        assert_eq!(refs[0].1.labels()["Kunde"], 1);
        assert_eq!(refs[1].1.labels()[super::super::groups::NO_LABEL], 1);
    }
}
