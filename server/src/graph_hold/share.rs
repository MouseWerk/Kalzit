//! One held result for several panels (board Graph087, frame 15: "Mehrere Panels mit derselben
//! Abfrage und denselben Variablen teilen sich ein gehaltenes Ergebnis").
//!
//! Panels of one dashboard that run the same stored queries with the same values and range, read
//! by the same person in the same run of the dashboard (the page's `share` token, which a refresh
//! changes), share one read and one held result. The first panel reads; a panel that asks while
//! that read is under way follows its counts and gets the same held results once it ends; a
//! panel that asks later gets them at once. When the read does not end with every query held
//! (an error, a small answer that went whole, a cancel), the others read for themselves: each
//! follower then reads on its own, at the same time, without electing a new leader among them.
//!
//! The key is a hash of the person, the organization, the dashboard, the token and what decides
//! the answer: the panel's stored queries, steps and query options, and the request's range,
//! values and limits. Each panel that shares a result is added to it (`Held::views`), so the
//! right to read it is that of any of those panels (`routes::graph_results::owned`).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::sync::watch;

use super::tap::StreamTap;
use crate::locks::MutexExt;

/// How a shared read ended: the ids it holds, one per query, or none to share.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Done {
    Reading,
    Held(Vec<String>),
    Nothing,
}

/// What a panel finds under its key.
pub enum Found {
    /// A read under way: its counts, and how it ends.
    Reading { tap: Arc<StreamTap>, done: watch::Receiver<Done> },
    /// The results of a read that ended, one per query.
    Held(Vec<String>),
}

enum Entry {
    Reading { tap: Arc<StreamTap>, done: watch::Receiver<Done>, seq: u64 },
    Held(Vec<String>),
}

/// Shared reads by key: under way, or ended with their held results.
#[derive(Default)]
pub struct Shares {
    inner: Mutex<(HashMap<String, Entry>, u64)>,
}

/// Keys kept at most; beyond them the oldest ended ones go (they only save a read).
const MAX_KEYS: usize = 10_000;

/// The key of a panel's read: a hash of everything that decides its answer and who reads it.
pub fn key(parts: &impl Serialize) -> String {
    let bytes = serde_json::to_vec(parts).unwrap_or_default();
    hex::encode(Sha256::digest(&bytes))
}

impl Shares {
    /// What is under `key`.
    pub fn find(&self, key: &str) -> Option<Found> {
        let inner = self.inner.lock_or_recover();
        match inner.0.get(key)? {
            Entry::Reading { tap, done, .. } => Some(Found::Reading { tap: tap.clone(), done: done.clone() }),
            Entry::Held(ids) => Some(Found::Held(ids.clone())),
        }
    }

    /// Starts a shared read under `key` with the stream's `tap`; the leader ends it.
    pub fn begin(self: &Arc<Self>, key: String, tap: Arc<StreamTap>) -> Leader {
        let (tx, rx) = watch::channel(Done::Reading);
        let mut inner = self.inner.lock_or_recover();
        inner.1 += 1;
        let seq = inner.1;
        if inner.0.len() >= MAX_KEYS {
            // The ended ones go first; reads under way stay.
            let ended: Vec<String> =
                inner.0.iter().filter(|(_, e)| matches!(e, Entry::Held(_))).map(|(k, _)| k.clone()).collect();
            for k in ended {
                inner.0.remove(&k);
            }
        }
        inner.0.insert(key.clone(), Entry::Reading { tap, done: rx, seq });
        Leader { shares: self.clone(), key, seq, tx: Some(tx) }
    }

    /// Forgets `key` (its results are gone).
    pub fn forget(&self, key: &str) {
        self.inner.lock_or_recover().0.remove(key);
    }

    /// Forgets the ended reads none of whose results `held` still has.
    pub fn retain_held(&self, held: impl Fn(&str) -> bool) {
        self.inner.lock_or_recover().0.retain(|_, e| match e {
            Entry::Reading { .. } => true,
            Entry::Held(ids) => ids.iter().all(|id| held(id)),
        });
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.inner.lock_or_recover().0.len()
    }
}

/// The read that others follow. Dropped without `finish` (the run failed or was cancelled), it
/// tells them there is nothing to share.
pub struct Leader {
    shares: Arc<Shares>,
    key: String,
    seq: u64,
    tx: Option<watch::Sender<Done>>,
}

impl Leader {
    /// Ends the shared read: with the ids of its held results when every query was held, else
    /// with nothing (the followers read for themselves).
    pub fn finish(mut self, held: Option<Vec<String>>) {
        self.end(held);
    }

    fn end(&mut self, held: Option<Vec<String>>) {
        let Some(tx) = self.tx.take() else { return };
        {
            let mut inner = self.shares.inner.lock_or_recover();
            let ours = matches!(inner.0.get(&self.key), Some(Entry::Reading { seq, .. }) if *seq == self.seq);
            if ours {
                match &held {
                    Some(ids) => {
                        inner.0.insert(self.key.clone(), Entry::Held(ids.clone()));
                    }
                    None => {
                        inner.0.remove(&self.key);
                    }
                }
            }
        }
        let _ = tx.send(held.map_or(Done::Nothing, Done::Held));
    }
}

impl Drop for Leader {
    fn drop(&mut self) {
        self.end(None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::graph_hold::tap::Caps;

    fn tap() -> Arc<StreamTap> {
        StreamTap::new(Caps { max_nodes: 1, max_edges: 1, max_bytes: 1, server_bytes: 1 })
    }

    #[tokio::test]
    async fn followers_see_the_read_and_then_its_results() {
        let shares = Arc::new(Shares::default());
        let leader = shares.begin("k".into(), tap());
        let Some(Found::Reading { mut done, .. }) = shares.find("k") else { panic!("a read under way") };
        assert_eq!(*done.borrow(), Done::Reading);
        leader.finish(Some(vec!["r_1".into()]));
        done.changed().await.unwrap();
        assert_eq!(*done.borrow(), Done::Held(vec!["r_1".into()]));
        assert!(matches!(shares.find("k"), Some(Found::Held(ids)) if ids == ["r_1"]));
        shares.retain_held(|id| id != "r_1");
        assert!(shares.find("k").is_none(), "results that are gone are not shared");
    }

    #[tokio::test]
    async fn a_read_that_ends_without_results_shares_nothing() {
        let shares = Arc::new(Shares::default());
        let leader = shares.begin("k".into(), tap());
        let Some(Found::Reading { mut done, .. }) = shares.find("k") else { panic!() };
        drop(leader);
        done.changed().await.unwrap();
        assert_eq!(*done.borrow(), Done::Nothing);
        assert_eq!(shares.len(), 0);
    }

    #[test]
    fn a_newer_read_under_the_same_key_is_not_ended_by_an_older_one() {
        let shares = Arc::new(Shares::default());
        let old = shares.begin("k".into(), tap());
        let new = shares.begin("k".into(), tap());
        drop(old);
        assert!(matches!(shares.find("k"), Some(Found::Reading { .. })));
        new.finish(Some(vec!["r_2".into()]));
        assert!(matches!(shares.find("k"), Some(Found::Held(_))));
    }
}
