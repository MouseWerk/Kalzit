//! Explorations ("Erkundungen", board Graph084, frames 11 to 17 and 22 to 24; docs/api/explorations.md):
//! the state of the graph explorer kept as a saved analysis of its own kind. The analysis holds the
//! query and its visualization (filters and time bar included) as any analysis does; `exploration`
//! adds the explorer's steps, the key per label each node is found again by, and the view: where
//! nodes were placed, which were pinned, selected or hidden, and the camera.
//!
//! An exploration names nodes by a key, not by the database's internal id: per label one property
//! (`keys`), or the internal id when the label has none (with a warning in the UI). `nodes` lists
//! every node the steps and the view name, with its id at the time of the save and its key value;
//! opening the exploration finds them again by that value. Each step is a fixed, read-only query
//! Kalzit writes itself (`step_query`): the node travels as a bound parameter, the label and key as
//! quoted names, so whoever may read the exploration runs its steps as they run its stored query,
//! without a query right of their own. Saving steps needs `datasources:query` on the source.
//!
//! How many explorations an organization keeps, how many steps and bytes one holds, and how many
//! notes of how many characters are admin settings (`graph.max_explorations` and the others below);
//! an organization may only lower them (`Limits::load`).

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::app::AppState;
use crate::error::{ApiError, ApiResult};

/// Settings (server, and an organization's lower value), with their defaults (decision 18).
pub const SETTING_MAX_EXPLORATIONS: &str = "graph.max_explorations";
pub const SETTING_MAX_STEPS: &str = "graph.max_exploration_steps";
pub const SETTING_MAX_BYTES: &str = "graph.max_exploration_bytes";
pub const SETTING_MAX_NOTES: &str = "graph.max_notes";
pub const SETTING_MAX_NOTE_CHARS: &str = "graph.max_note_chars";
pub const DEFAULT_MAX_EXPLORATIONS: u64 = 2_000;
pub const DEFAULT_MAX_STEPS: u64 = 50;
pub const DEFAULT_MAX_BYTES: u64 = 2_000_000;
pub const DEFAULT_MAX_NOTES: u64 = 500;
pub const DEFAULT_MAX_NOTE_CHARS: u64 = 2_000;
/// A public link to an exploration runs its steps again at most this often (board frame 23,
/// "Öffentliche Erkundung: Schritte neu frühestens nach"); visitors in between get the last answer.
pub const SETTING_PUBLIC_REFRESH_SECS: &str = "graph.public_exploration_refresh_secs";
pub const DEFAULT_PUBLIC_REFRESH_SECS: u64 = 300;
pub const MIN_PUBLIC_REFRESH_SECS: u64 = 30;
pub const MAX_PUBLIC_REFRESH_SECS: u64 = 86_400;
/// The largest values the settings take.
pub const MAX_EXPLORATIONS_CEILING: u64 = 1_000_000;
pub const MAX_STEPS_CEILING: u64 = 1_000;
pub const MAX_BYTES_CEILING: u64 = 64_000_000;
pub const MAX_NOTES_CEILING: u64 = 100_000;
pub const MAX_NOTE_CHARS_CEILING: u64 = 100_000;

/// Nodes one exploration names at most, whatever its size in bytes.
pub const MAX_NODES: usize = 20_000;
/// Labels with a key.
pub const MAX_KEYS: usize = 1_000;
/// A node id, a label, a key property or a caption.
pub const MAX_TEXT_CHARS: usize = 512;
/// The most neighbours one step loads, as the explorer (`MAX_EXPAND_LIMIT` in the UI).
pub const MAX_STEP_LIMIT: u32 = 200;
/// The furthest one step skips ("load more").
pub const MAX_STEP_SKIP: u32 = 100_000;
/// Edge types one step follows.
pub const MAX_STEP_TYPES: usize = 100;
/// The largest coordinate kept, either way from zero (as a panel's view state).
pub const MAX_COORDINATE: f64 = 1.0e9;
/// The source kinds the explorer works with: Cypher over Bolt.
pub const KINDS: &[&str] = &["neo4j", "memgraph"];

/// The explorer's part of a saved analysis.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Exploration {
    /// The data source the steps ask; one of the analysis's own query sources.
    pub datasource_id: String,
    /// Per label, the property its nodes are found again by; `null`: the internal id.
    #[serde(default)]
    pub keys: BTreeMap<String, Option<String>>,
    /// Every node the steps and the view name.
    #[serde(default)]
    pub nodes: Vec<NodeRef>,
    #[serde(default)]
    pub steps: Vec<Step>,
    #[serde(default)]
    pub view: View,
}

/// A node as the exploration names it: its id at the save, its label, and the value of the label's
/// key (absent when the key is the internal id, which `id` then is).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NodeRef {
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caption: Option<String>,
}

/// Which edges a step follows.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    #[default]
    Both,
    Out,
    In,
}

/// One step of the explorer: neighbours of `node` (an id of `nodes`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Step {
    pub node: String,
    pub limit: u32,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub skip: u32,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub types: Vec<String>,
    #[serde(default)]
    pub direction: Direction,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Position {
    pub id: String,
    pub x: f64,
    pub y: f64,
}

/// An edge by its ends and type: edge ids change with the nodes'.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EdgeRef {
    pub from: String,
    pub to: String,
    #[serde(rename = "type")]
    pub edge_type: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Camera {
    pub x: f64,
    pub y: f64,
    pub ratio: f64,
}

/// Where the explorer left the drawing. Ids are those of `nodes`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct View {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub positions: Vec<Position>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pinned: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub selected: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hidden: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hidden_edges: Vec<EdgeRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub camera: Option<Camera>,
}

impl View {
    /// The bounds of a view kept with a snapshot, whose ids are those of the graph it froze.
    pub fn check_bounds(&self) -> Result<(), String> {
        let lists =
            [self.positions.len(), self.pinned.len(), self.selected.len(), self.hidden.len(), self.hidden_edges.len()];
        if lists.iter().any(|n| *n > MAX_NODES) {
            return Err(format!("view takes at most {MAX_NODES} entries per list"));
        }
        let ids = self.positions.iter().map(|p| p.id.as_str()).chain(self.pinned.iter().map(String::as_str));
        let ids = ids.chain(self.selected.iter().map(String::as_str)).chain(self.hidden.iter().map(String::as_str));
        for id in ids {
            text("view", id)?;
        }
        for e in &self.hidden_edges {
            text("view.hiddenEdges.from", &e.from)?;
            text("view.hiddenEdges.to", &e.to)?;
            text("view.hiddenEdges.type", &e.edge_type)?;
        }
        let within = |c: f64| c.is_finite() && c.abs() <= MAX_COORDINATE;
        if !self.positions.iter().all(|p| within(p.x) && within(p.y)) {
            return Err("view.positions takes coordinates within 1e9 of zero".into());
        }
        if let Some(c) = &self.camera
            && !camera_within(c)
        {
            return Err("view.camera takes finite coordinates and a positive ratio".into());
        }
        Ok(())
    }
}

/// A camera Kalzit keeps: coordinates within 1e9 of zero and a ratio above 0, at most 1e6.
fn camera_within(c: &Camera) -> bool {
    let within = |v: f64| v.is_finite() && v.abs() <= MAX_COORDINATE;
    within(c.x) && within(c.y) && c.ratio.is_finite() && c.ratio > 0.0 && c.ratio <= 1.0e6
}

/// The limits in effect for an organization.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub max_explorations: u64,
    pub max_exploration_steps: u64,
    pub max_exploration_bytes: u64,
    pub max_notes: u64,
    pub max_note_chars: u64,
    /// How often a public link runs the exploration again at most (server-wide).
    pub public_exploration_refresh_secs: u64,
}

impl Limits {
    /// The server's limits, or the organization's where it set a lower one (a higher one counts
    /// as the server's).
    pub async fn load(state: &AppState, org_id: &str) -> ApiResult<Self> {
        let get = |key: &'static str, default: u64, ceiling: u64| async move {
            let server = crate::settings::get(state, key).await?.as_u64().unwrap_or(default).clamp(1, ceiling);
            let own = crate::settings::get_org(state, org_id, key).await?.as_u64();
            Ok::<u64, ApiError>(own.map_or(server, |own| own.clamp(1, server)))
        };
        Ok(Self {
            max_explorations: get(SETTING_MAX_EXPLORATIONS, DEFAULT_MAX_EXPLORATIONS, MAX_EXPLORATIONS_CEILING).await?,
            max_exploration_steps: get(SETTING_MAX_STEPS, DEFAULT_MAX_STEPS, MAX_STEPS_CEILING).await?,
            max_exploration_bytes: get(SETTING_MAX_BYTES, DEFAULT_MAX_BYTES, MAX_BYTES_CEILING).await?,
            max_notes: get(SETTING_MAX_NOTES, DEFAULT_MAX_NOTES, MAX_NOTES_CEILING).await?,
            max_note_chars: get(SETTING_MAX_NOTE_CHARS, DEFAULT_MAX_NOTE_CHARS, MAX_NOTE_CHARS_CEILING).await?,
            public_exploration_refresh_secs: crate::settings::get(state, SETTING_PUBLIC_REFRESH_SECS)
                .await?
                .as_u64()
                .unwrap_or(DEFAULT_PUBLIC_REFRESH_SECS)
                .clamp(MIN_PUBLIC_REFRESH_SECS, MAX_PUBLIC_REFRESH_SECS),
        })
    }
}

fn text(at: &str, value: &str) -> Result<(), String> {
    if value.is_empty() || value.chars().count() > MAX_TEXT_CHARS || value.chars().any(char::is_control) {
        return Err(format!("{at} takes 1 to {MAX_TEXT_CHARS} characters without control characters"));
    }
    Ok(())
}

/// A key value the step query can bind: text, a whole or decimal number, true or false, or an
/// `int64` the source sent as `{"$type": "int64", "value": "..."}`.
pub fn key_value(value: &Value) -> Option<Value> {
    match value {
        Value::String(s) if s.chars().count() <= MAX_TEXT_CHARS => Some(value.clone()),
        Value::Number(_) | Value::Bool(_) => Some(value.clone()),
        Value::Object(o) if o.get("$type").and_then(Value::as_str) == Some("int64") => {
            o.get("value").and_then(Value::as_str).and_then(|v| v.parse::<i64>().ok()).map(Value::from)
        }
        _ => None,
    }
}

impl Exploration {
    /// The node an id of `nodes` names.
    pub fn node(&self, id: &str) -> Option<&NodeRef> {
        self.nodes.iter().find(|n| n.id == id)
    }

    /// What each step runs (`step_query`): the source, the step's limit, skip, types and
    /// direction, its node's label, the label's key and the node's value. A node without a key is
    /// found by its id; with a key the id only decides whether ids are numbers. Equal inputs run
    /// equal queries, so a save that keeps them needs no right to query the source.
    pub fn step_inputs(&self) -> Vec<Value> {
        self.steps
            .iter()
            .map(|s| {
                let node = self.node(&s.node);
                let key = node.and_then(|n| self.keys.get(&n.label).cloned().flatten());
                let id = node.map(|n| {
                    if key.is_some() {
                        Value::Bool(n.id.chars().all(|c| c.is_ascii_digit()))
                    } else {
                        Value::String(n.id.clone())
                    }
                });
                serde_json::json!({
                    "source": self.datasource_id,
                    "limit": s.limit,
                    "skip": s.skip,
                    "types": s.types,
                    "direction": s.direction,
                    "label": node.map(|n| &n.label),
                    "key": key,
                    "value": node.and_then(|n| n.value.as_ref()),
                    "id": id,
                })
            })
            .collect()
    }

    /// Checks the exploration's shape against the fixed bounds and the organization's step
    /// limit. Its size is checked by the caller on the whole stored text (`check_size`).
    pub fn check(&self, max_steps: u64) -> Result<(), String> {
        text("model.exploration.datasourceId", &self.datasource_id)?;
        if self.keys.len() > MAX_KEYS {
            return Err(format!("model.exploration.keys takes at most {MAX_KEYS} labels"));
        }
        for (label, key) in &self.keys {
            text("model.exploration.keys", label)?;
            if let Some(key) = key {
                text(&format!("model.exploration.keys.{label}"), key)?;
            }
        }
        if self.nodes.len() > MAX_NODES {
            return Err(format!("model.exploration.nodes takes at most {MAX_NODES} nodes"));
        }
        let mut ids = BTreeSet::new();
        for (i, n) in self.nodes.iter().enumerate() {
            let at = format!("model.exploration.nodes[{i}]");
            text(&format!("{at}.id"), &n.id)?;
            text(&format!("{at}.label"), &n.label)?;
            if let Some(caption) = &n.caption
                && (caption.chars().count() > MAX_TEXT_CHARS || caption.chars().any(char::is_control))
            {
                return Err(format!("{at}.caption takes at most {MAX_TEXT_CHARS} characters"));
            }
            if !ids.insert(n.id.as_str()) {
                return Err(format!("{at}.id names a node twice"));
            }
            match (self.keys.get(&n.label), &n.value) {
                (None, _) => return Err(format!("{at}.label has no entry in model.exploration.keys")),
                (Some(Some(_)), None) => return Err(format!("{at}.value is missing: its label has a key")),
                (Some(Some(_)), Some(v)) if key_value(v).is_none() => {
                    return Err(format!("{at}.value must be text, a number, true or false"));
                }
                (Some(None), Some(_)) => return Err(format!("{at}.value must be left out: its label has no key")),
                _ => {}
            }
        }
        if self.steps.len() as u64 > max_steps {
            return Err(format!("model.exploration.steps takes at most {max_steps} steps"));
        }
        for (i, s) in self.steps.iter().enumerate() {
            let at = format!("model.exploration.steps[{i}]");
            if !ids.contains(s.node.as_str()) {
                return Err(format!("{at}.node is not in model.exploration.nodes"));
            }
            if !(1..=MAX_STEP_LIMIT).contains(&s.limit) {
                return Err(format!("{at}.limit is 1 to {MAX_STEP_LIMIT}"));
            }
            if s.skip > MAX_STEP_SKIP {
                return Err(format!("{at}.skip is at most {MAX_STEP_SKIP}"));
            }
            if s.types.len() > MAX_STEP_TYPES {
                return Err(format!("{at}.types takes at most {MAX_STEP_TYPES} edge types"));
            }
            for t in &s.types {
                text(&format!("{at}.types"), t)?;
            }
        }
        let v = &self.view;
        let known = |name: &str, list: &[String]| -> Result<(), String> {
            let mut seen = BTreeSet::new();
            for id in list {
                if !ids.contains(id.as_str()) {
                    return Err(format!("model.exploration.view.{name} names a node that is not in nodes"));
                }
                if !seen.insert(id) {
                    return Err(format!("model.exploration.view.{name} names each node once"));
                }
            }
            Ok(())
        };
        known("pinned", &v.pinned)?;
        known("selected", &v.selected)?;
        known("hidden", &v.hidden)?;
        known("positions", &v.positions.iter().map(|p| p.id.clone()).collect::<Vec<_>>())?;
        let within = |c: f64| c.is_finite() && c.abs() <= MAX_COORDINATE;
        if !v.positions.iter().all(|p| within(p.x) && within(p.y)) {
            return Err("model.exploration.view.positions takes coordinates within 1e9 of zero".into());
        }
        for e in &v.hidden_edges {
            if !ids.contains(e.from.as_str()) || !ids.contains(e.to.as_str()) {
                return Err("model.exploration.view.hiddenEdges names a node that is not in nodes".into());
            }
            text("model.exploration.view.hiddenEdges.type", &e.edge_type)?;
        }
        if v.hidden_edges.len() > MAX_NODES {
            return Err(format!("model.exploration.view.hiddenEdges takes at most {MAX_NODES} edges"));
        }
        if let Some(c) = &v.camera
            && !camera_within(c)
        {
            return Err("model.exploration.view.camera takes finite coordinates and a positive ratio".into());
        }
        Ok(())
    }
}

/// `422` on `model` when the stored text of an exploration is larger than the organization allows.
pub fn check_size(text: &str, max_bytes: u64) -> ApiResult<()> {
    if text.len() as u64 > max_bytes {
        return Err(ApiError::validation(format!("the exploration takes at most {max_bytes} bytes"))
            .with_field("model")
            .because("exploration.too_large")
            .param("max", max_bytes));
    }
    Ok(())
}

/// A name in Cypher text: in backticks, a backtick doubled.
fn quoted(name: &str) -> String {
    format!("`{}`", name.replace('`', "``"))
}

/// The variable a step's node key value travels in, and the one with its edge types.
pub const VALUE_VARIABLE: &str = "kzExplorationNode";
pub const TYPES_VARIABLE: &str = "kzExplorationTypes";

/// The queries of one step: `find` counts the nodes the key matches (one is found, none is
/// missing, more are ambiguous), `expand` loads the neighbours as the explorer does, `count` how
/// many there are in all. `expand` and `count` take the node only when the key matches exactly
/// one, so an ambiguous key loads nothing. The node's value is a bound parameter; label, key and
/// nothing else from the model are quoted names.
pub struct StepQueries {
    pub find: String,
    pub expand: String,
    pub count: String,
}

pub fn step_query(kind: &str, node: &NodeRef, key: Option<&str>, step: &Step) -> StepQueries {
    let label = quoted(&node.label);
    let condition = match key {
        Some(key) => format!("n.{} = ${VALUE_VARIABLE}", quoted(key)),
        // The internal id, as the explorer names nodes (`adapter.ts`): Memgraph's and Bolt 4.4's
        // numbers, else Neo4j 5's element id.
        None if kind == "memgraph" || node.id.chars().all(|c| c.is_ascii_digit()) => {
            format!("id(n) = toInteger(${VALUE_VARIABLE})")
        }
        None => format!("elementId(n) = ${VALUE_VARIABLE}"),
    };
    let numeric = |v: &str| {
        if kind == "memgraph" || node.id.chars().all(|c| c.is_ascii_digit()) {
            format!("id({v})")
        } else {
            format!("elementId({v})")
        }
    };
    let degree = |v: &str| if kind == "memgraph" { format!("degree({v})") } else { format!("COUNT {{ ({v})--() }}") };
    let pattern = |r: &str| match step.direction {
        Direction::Out => format!("(n)-[{r}]->(m)"),
        Direction::In => format!("(n)<-[{r}]-(m)"),
        Direction::Both => format!("(n)-[{r}]-(m)"),
    };
    let types = |r: &str| {
        if step.types.is_empty() { String::new() } else { format!(" WHERE type({r}) IN ${TYPES_VARIABLE}") }
    };
    let found = format!("MATCH (n:{label}) WHERE {condition}");
    let only_one = "WITH collect(n) AS found WITH CASE WHEN size(found) = 1 THEN found[0] END AS n WHERE n IS NOT NULL";
    StepQueries {
        find: format!("{found} RETURN count(n) AS found"),
        expand: [
            found.clone(),
            only_one.to_string(),
            format!("MATCH {}{}", pattern("e"), types("e")),
            format!(
                "WITH DISTINCT n, m ORDER BY {} DESC, {} SKIP {} LIMIT {}",
                degree("m"),
                numeric("m"),
                step.skip,
                step.limit
            ),
            format!("MATCH {}{}", pattern("r"), types("r")),
            "RETURN n, r, m".to_string(),
        ]
        .join("\n"),
        count: [
            found,
            only_one.to_string(),
            format!("MATCH {}{}", pattern("e"), types("e")),
            "RETURN count(DISTINCT m) AS total".to_string(),
        ]
        .join("\n"),
    }
}

/// The value the step's node is found by: the key value, or the internal id.
pub fn node_value(node: &NodeRef, key: Option<&str>) -> Value {
    match (key, &node.value) {
        (Some(_), Some(v)) => key_value(v).unwrap_or(Value::Null),
        _ => Value::String(node.id.clone()),
    }
}

/// A note's text: trimmed of nothing (line breaks are allowed), not blank, at most `max_chars`
/// characters, without control characters other than line breaks and tabs.
pub fn check_note(text: &str, max_chars: u64) -> ApiResult<()> {
    let chars = text.chars().count() as u64;
    if text.trim().is_empty() {
        return Err(ApiError::validation("a note needs text").with_field("text").because("exploration.note_empty"));
    }
    if chars > max_chars {
        return Err(ApiError::validation(format!("a note takes at most {max_chars} characters"))
            .with_field("text")
            .because("exploration.note_too_long")
            .param("max", max_chars));
    }
    if text.chars().any(|c| c.is_control() && c != '\n' && c != '\t' && c != '\r') {
        return Err(ApiError::validation("a note takes no control characters").with_field("text"));
    }
    Ok(())
}

/// `skip` is left out while nothing is skipped, as the UI keeps it.
fn is_zero(n: &u32) -> bool {
    *n == 0
}

/// The node of `graph` that a label, its key (`None`: the internal id) and the key's value (the
/// id without a key) name: the only one, or none when no node or more than one has it.
pub fn find_node<'g>(
    graph: &'g crate::shapes::GraphSet,
    label: &str,
    key: Option<&str>,
    value: &Value,
) -> Option<&'g crate::shapes::Node> {
    let wanted = key_value(value);
    let mut found = graph.nodes.iter().filter(|n| n.labels.iter().any(|l| l == label)).filter(|n| match key {
        None => value.as_str() == Some(n.id.as_str()),
        Some(k) => wanted.is_some() && n.properties.get(k).and_then(key_value) == wanted,
    });
    let first = found.next()?;
    found.next().is_none().then_some(first)
}

impl Exploration {
    /// Per node of `nodes`, the id it has in `graph` now, found by its label's key; nodes found
    /// no more (or not uniquely) are left out.
    pub fn ids_in(&self, graph: &crate::shapes::GraphSet) -> BTreeMap<String, String> {
        self.nodes
            .iter()
            .filter_map(|node| {
                let key = self.keys.get(&node.label).cloned().flatten();
                let value = node_value(node, key.as_deref());
                find_node(graph, &node.label, key.as_deref(), &value).map(|n| (node.id.clone(), n.id.clone()))
            })
            .collect()
    }
}

impl View {
    /// The view with its node ids put through `ids` (stored id to id in the graph drawn): what
    /// names a node not in `ids` is left out. The selection stays behind: it belongs to whoever
    /// looks.
    pub fn moved(&self, ids: &BTreeMap<String, String>) -> View {
        let id = |old: &String| ids.get(old).cloned();
        View {
            positions: self
                .positions
                .iter()
                .filter_map(|p| Some(Position { id: id(&p.id)?, x: p.x, y: p.y }))
                .collect(),
            pinned: self.pinned.iter().filter_map(id).collect(),
            selected: Vec::new(),
            hidden: self.hidden.iter().filter_map(id).collect(),
            hidden_edges: self
                .hidden_edges
                .iter()
                .filter_map(|e| Some(EdgeRef { from: id(&e.from)?, to: id(&e.to)?, edge_type: e.edge_type.clone() }))
                .collect(),
            camera: self.camera.clone(),
        }
    }

    /// The view without what names a node outside `kept` (the nodes a public answer holds).
    pub fn within(&self, kept: &BTreeSet<String>) -> View {
        let ids: BTreeMap<String, String> = kept.iter().map(|id| (id.clone(), id.clone())).collect();
        self.moved(&ids)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn exploration(value: Value) -> Exploration {
        serde_json::from_value(value).unwrap()
    }

    fn sample() -> Value {
        json!({
            "datasourceId": "ds",
            "keys": { "Kunde": "kundennr", "Lieferant": null },
            "nodes": [
                { "id": "4:a:1", "label": "Kunde", "value": "K-1003", "caption": "Anna Weber" },
                { "id": "4:a:7", "label": "Lieferant", "caption": "Südvertrieb KG" }
            ],
            "steps": [{ "node": "4:a:1", "limit": 25, "types": ["KAUFT"], "direction": "out" }],
            "view": {
                "positions": [{ "id": "4:a:1", "x": 1.5, "y": -2.0 }],
                "pinned": ["4:a:1"],
                "hiddenEdges": [{ "from": "4:a:1", "to": "4:a:7", "type": "LIEFERT" }],
                "camera": { "x": 0.5, "y": 0.5, "ratio": 1.0 }
            }
        })
    }

    #[test]
    fn an_exploration_reads_and_writes_as_the_ui_keeps_it() {
        let e = exploration(sample());
        assert_eq!(e.check(50), Ok(()));
        assert_eq!(serde_json::to_value(&e).unwrap(), sample());
    }

    #[test]
    fn every_node_named_is_listed_with_its_key() {
        let mut v = sample();
        v["steps"][0]["node"] = json!("other");
        assert!(exploration(v).check(50).unwrap_err().contains("steps[0].node"));
        let mut v = sample();
        v["view"]["selected"] = json!(["other"]);
        assert!(exploration(v).check(50).unwrap_err().contains("view.selected"));
        let mut v = sample();
        v["nodes"][0]["value"] = Value::Null;
        assert!(exploration(v).check(50).is_err(), "a key value must be a scalar");
        let mut v = sample();
        v["nodes"][1]["value"] = json!("x");
        assert!(exploration(v).check(50).unwrap_err().contains("no key"));
        let mut v = sample();
        v["nodes"][0]["label"] = json!("Produkt");
        assert!(exploration(v).check(50).unwrap_err().contains("keys"));
    }

    #[test]
    fn steps_are_bounded() {
        let mut v = sample();
        v["steps"] = json!(vec![json!({ "node": "4:a:1", "limit": 5 }); 3]);
        assert!(exploration(v.clone()).check(3).is_ok());
        assert!(exploration(v).check(2).unwrap_err().contains("at most 2 steps"));
        let mut v = sample();
        v["steps"][0]["limit"] = json!(201);
        assert!(exploration(v).check(50).is_err());
    }

    #[test]
    fn key_values_are_scalars_and_int64_turns_into_a_number() {
        assert_eq!(key_value(&json!("K-1")), Some(json!("K-1")));
        assert_eq!(key_value(&json!(7)), Some(json!(7)));
        assert_eq!(
            key_value(&json!({ "$type": "int64", "value": "9007199254740993" })),
            Some(json!(9007199254740993_i64))
        );
        assert_eq!(key_value(&json!({ "$type": "date", "value": "2026-01-01" })), None);
        assert_eq!(key_value(&json!([1])), None);
    }

    #[test]
    fn step_queries_quote_names_and_bind_the_node() {
        let e = exploration(sample());
        let q = step_query("neo4j", &e.nodes[0], Some("kunden`nr"), &e.steps[0]);
        assert!(q.find.starts_with("MATCH (n:`Kunde`) WHERE n.`kunden``nr` = $kzExplorationNode"));
        assert!(q.expand.contains("MATCH (n)-[e]->(m) WHERE type(e) IN $kzExplorationTypes"));
        assert!(q.expand.contains("SKIP 0 LIMIT 25"));
        assert!(q.expand.contains("COUNT { (m)--() } DESC, elementId(m)"));
        assert!(q.expand.contains("size(found) = 1"), "an ambiguous key loads nothing");
        assert!(q.count.ends_with("RETURN count(DISTINCT m) AS total"));
        let q = step_query(
            "memgraph",
            &e.nodes[1],
            None,
            &Step { node: e.nodes[1].id.clone(), limit: 3, skip: 6, types: vec![], direction: Direction::Both },
        );
        assert!(q.find.contains("id(n) = toInteger($kzExplorationNode)"));
        assert!(q.expand.contains("degree(m) DESC, id(m) SKIP 6 LIMIT 3"));
        assert!(!q.expand.contains("kzExplorationTypes"));
        assert_eq!(node_value(&e.nodes[1], None), json!("4:a:7"));
        assert_eq!(node_value(&e.nodes[0], Some("kundennr")), json!("K-1003"));
    }

    #[test]
    fn notes_are_text_within_the_limit() {
        assert!(check_note("Vor dem Gespräch prüfen.\nZweite Zeile", 2000).is_ok());
        assert_eq!(check_note("   ", 2000).unwrap_err().reason.unwrap().code, "exploration.note_empty");
        assert_eq!(check_note(&"x".repeat(11), 10).unwrap_err().reason.unwrap().code, "exploration.note_too_long");
        assert!(check_note("a\u{7}", 10).is_err());
    }

    #[test]
    fn a_snapshot_view_is_bounded_like_an_exploration_view() {
        let view = |v: Value| serde_json::from_value::<View>(v).unwrap().check_bounds();
        assert!(
            view(json!({ "hiddenEdges": [{ "from": "1", "to": "2", "type": "KAUFT" }],
                         "camera": { "x": 0.5, "y": 0.5, "ratio": 1.5 } }))
            .is_ok()
        );
        assert!(view(json!({ "hiddenEdges": [{ "from": "1", "to": "2", "type": "" }] })).is_err());
        assert!(view(json!({ "hiddenEdges": [{ "from": "1\u{0}", "to": "2", "type": "KAUFT" }] })).is_err());
        assert!(view(json!({ "camera": { "x": 0.0, "y": 0.0, "ratio": 0.0 } })).is_err());
        assert!(view(json!({ "camera": { "x": 2.0e9, "y": 0.0, "ratio": 1.0 } })).is_err());
    }

    #[test]
    fn steps_run_the_same_while_their_node_keeps_label_key_and_value() {
        let e = exploration(sample());
        let mut moved = sample();
        moved["nodes"][0]["id"] = json!("4:b:1");
        moved["steps"][0]["node"] = json!("4:b:1");
        assert_eq!(e.step_inputs(), exploration(moved).step_inputs());
        let mut other = sample();
        other["nodes"][0]["value"] = json!("K-9999");
        assert_ne!(e.step_inputs(), exploration(other).step_inputs());
        let mut by_id = sample();
        by_id["steps"][0]["node"] = json!("4:a:7");
        assert_ne!(e.step_inputs(), exploration(by_id).step_inputs());
    }
}
