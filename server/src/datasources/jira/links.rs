//! Issue links as a graph (board Jira, frame 7, D8 and D11): the issues of the JQL are nodes with
//! their type as label and the chosen fields as properties; links are directed edges named as
//! Jira names them (`blocks`), parents and subtasks a kind of edge of their own. Neighbours the
//! JQL does not match come with what Jira carries in the link (key, summary, status, priority,
//! type), at no further request, marked `outside` and left out on request.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Value, json};

use super::api::Run;
use super::{DEFAULT_FIELDS, JiraField, JiraQuery, Shared, cell, column_type, count, label, search};
use crate::datasources::graph::{GraphBuilder, GraphLimits};
use crate::datasources::{Detail, SourceError, SourceQuery};
use crate::shapes::{Edge, GraphSet, Node, NoticeSeverity};

/// Issues read from the JQL for a graph, by default and at most (D11).
pub const MAX_LINK_ISSUES: usize = 500;
/// Nodes in a graph, neighbours included (D11).
pub const MAX_LINK_NODES: usize = 2_000;
/// Edges in a graph: every issue may carry many links.
pub const MAX_LINK_EDGES: usize = 10_000;

/// The edge type of a parent to its child (subtask or the issue below an epic).
pub const PARENT_EDGE: &str = "parent of";

/// The fields a graph reads besides the chosen ones.
const LINK_FIELDS: [&str; 5] = ["issuetype", "issuelinks", "parent", "subtasks", "summary"];
/// What Jira carries of an issue at the other end of a link.
const NEIGHBOUR_FIELDS: [&str; 3] = ["summary", "status", "priority"];

/// The graph's issue limit: the query's own, else 500, never above 500.
pub fn link_limit(q: &JiraQuery) -> Result<usize, SourceError> {
    match q.limit {
        None => Ok(MAX_LINK_ISSUES),
        Some(n) if (1..=MAX_LINK_ISSUES as u64).contains(&n) => Ok(n as usize),
        Some(n) => Err(SourceError::rejected(
            "jira.limit_range",
            format!("a graph reads 1 to {MAX_LINK_ISSUES} issues, not {n}"),
        )
        .with("max", MAX_LINK_ISSUES)),
    }
}

/// An issue as a node: its type as label, `key`, the fields by their Jira names and `outside`.
fn node(issue: &Value, wanted: &[String], by_id: &BTreeMap<&str, &JiraField>, outside: bool) -> Option<Node> {
    let key = issue["key"].as_str()?.to_string();
    let fields = &issue["fields"];
    let ty = fields["issuetype"]["name"].as_str().filter(|t| !t.is_empty()).unwrap_or("Issue");
    let mut properties = BTreeMap::from([("key".to_string(), json!(key)), ("outside".to_string(), json!(outside))]);
    for id in wanted {
        if outside && !fields.as_object().is_some_and(|o| o.contains_key(id)) {
            continue;
        }
        let f = by_id.get(id.as_str()).copied();
        let name = f.map_or(id.clone(), |f| f.name.clone());
        properties.insert(name, cell(column_type(f, id), &fields[id]));
    }
    Some(Node { id: key, labels: vec![ty.to_string()], properties })
}

/// The issue at the other end of a link or of a parent relation, as a neighbour node.
fn neighbour(issue: &Value, by_id: &BTreeMap<&str, &JiraField>) -> Option<Node> {
    let wanted: Vec<String> = NEIGHBOUR_FIELDS.iter().map(|f| f.to_string()).collect();
    node(issue, &wanted, by_id, true)
}

fn labels_of(issue: &Value) -> Vec<String> {
    vec![issue["fields"]["issuetype"]["name"].as_str().filter(|t| !t.is_empty()).unwrap_or("Issue").to_string()]
}

/// An edge of a link between two issues, from the outward end (`A blocks B`).
fn link_edge(link: &Value, this: &str) -> Option<(Edge, Value)> {
    let ty = &link["type"];
    let outward = ty["outward"].as_str().filter(|t| !t.is_empty()).or(ty["name"].as_str())?.to_string();
    let (from, to, other) = if let Some(o) = link.get("outwardIssue").filter(|o| o.is_object()) {
        (this.to_string(), o["key"].as_str()?.to_string(), o.clone())
    } else {
        let i = link.get("inwardIssue").filter(|i| i.is_object())?;
        (i["key"].as_str()?.to_string(), this.to_string(), i.clone())
    };
    let id = link["id"].as_str().map_or_else(|| format!("{from}>{outward}>{to}"), |i| format!("link-{i}"));
    let properties = BTreeMap::from([
        ("kind".to_string(), json!("link")),
        ("name".to_string(), json!(label(&ty["name"]))),
        ("outward".to_string(), json!(outward)),
        ("inward".to_string(), json!(label(&ty["inward"]))),
    ]);
    Some((Edge { id, edge_type: outward, from, to, properties }, other))
}

/// The edge from a parent to its child.
fn parent_edge(parent: &str, child: &str) -> Edge {
    Edge {
        id: format!("parent-{child}"),
        edge_type: PARENT_EDGE.to_string(),
        from: parent.to_string(),
        to: child.to_string(),
        properties: BTreeMap::from([("kind".to_string(), json!("hierarchy"))]),
    }
}

/// The graph of the JQL's issues and their links.
pub async fn links(
    s: &Shared,
    q: &JiraQuery,
    req: &SourceQuery,
    text: &str,
    run: &Run<'_>,
) -> Result<GraphSet, SourceError> {
    let max = link_limit(q)?;
    let with_links = q.link_edges.unwrap_or(true);
    let with_hierarchy = q.hierarchy.unwrap_or(true);
    let with_outside = q.neighbours.unwrap_or(true);
    let wanted: Vec<String> = if q.fields.is_empty() {
        DEFAULT_FIELDS.iter().map(|f| f.to_string()).collect()
    } else {
        q.fields.iter().map(|f| f.trim().to_string()).filter(|f| !f.is_empty() && f != "key").collect()
    };
    if let Some(bad) =
        wanted.iter().find(|f| !f.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.')))
    {
        return Err(SourceError::rejected("jira.field_invalid", format!("{bad} is no field id")).with("field", bad));
    }
    let mut asked: Vec<String> = wanted.clone();
    for f in LINK_FIELDS {
        if !asked.iter().any(|a| a == f) {
            asked.push(f.to_string());
        }
    }
    // The fields and the first page at the same time.
    let (known, (found, more, total)) = tokio::try_join!(s.fields(run), search(s, text, &asked, max, run))?;
    let by_id: BTreeMap<&str, &JiraField> = known.iter().map(|f| (f.id.as_str(), f)).collect();

    let limits = GraphLimits {
        max_nodes: MAX_LINK_NODES.min(req.limits.max_rows.max(1)),
        max_edges: MAX_LINK_EDGES.min(req.limits.max_rows.max(1)),
        budget: req.limits.budget.clone(),
    };
    let mut graph = GraphBuilder::new(limits);
    let matched: BTreeSet<String> = found.iter().filter_map(|i| i["key"].as_str().map(str::to_string)).collect();
    for issue in &found {
        if let Some(n) = node(issue, &wanted, &by_id, false)
            && !graph.add_node(n)
        {
            break;
        }
    }
    let mut outside: BTreeSet<String> = BTreeSet::new();
    let mut edges = 0usize;
    // Adds an edge whose other end may lie outside the JQL; false when the graph is full.
    let mut add = |graph: &mut GraphBuilder, edge: Edge, other: &Value| -> bool {
        let other_key =
            if edge.from == other["key"].as_str().unwrap_or_default() { edge.from.clone() } else { edge.to.clone() };
        if !matched.contains(&other_key) {
            if !with_outside {
                return true;
            }
            if !graph.has_node(&other_key) {
                let Some(n) = neighbour(other, &by_id) else { return true };
                if !graph.add_node(n) {
                    return false;
                }
                outside.insert(other_key.clone());
            }
        }
        let (from_labels, to_labels) =
            if edge.from == other_key { (labels_of(other), Vec::new()) } else { (Vec::new(), labels_of(other)) };
        if !graph.add_edge(edge, &from_labels, &to_labels) {
            return false;
        }
        edges += 1;
        true
    };
    'issues: for issue in &found {
        let Some(this) = issue["key"].as_str() else { continue };
        let fields = &issue["fields"];
        if with_links {
            for link in fields["issuelinks"].as_array().into_iter().flatten() {
                if let Some((edge, other)) = link_edge(link, this)
                    && !add(&mut graph, edge, &other)
                {
                    break 'issues;
                }
            }
        }
        if with_hierarchy {
            if let Some(parent) = fields.get("parent").filter(|p| p.is_object())
                && let Some(key) = parent["key"].as_str()
                && !add(&mut graph, parent_edge(key, this), parent)
            {
                break 'issues;
            }
            for sub in fields["subtasks"].as_array().into_iter().flatten() {
                if let Some(key) = sub["key"].as_str()
                    && !add(&mut graph, parent_edge(this, key), sub)
                {
                    break 'issues;
                }
            }
        }
    }
    if more {
        let total = match total {
            Some(t) => Some(t),
            None => count(s, text, run).await.ok(),
        };
        let mut d = Detail::new(
            "jira.link_issue_limit",
            match total {
                Some(t) => format!("the graph holds the first {max} of about {t} issues; filter more narrowly"),
                None => format!("the graph holds the first {max} issues; filter more narrowly"),
            },
        )
        .with("limit", max)
        .with("max", MAX_LINK_ISSUES);
        if let Some(t) = total {
            d = d.with("total", t);
        }
        graph.notice(NoticeSeverity::Warning, d);
    }
    if found.is_empty() {
        graph.notice(NoticeSeverity::Info, Detail::new("jira.no_issues", "the JQL is valid but matches no issue"));
    } else if edges == 0 && (with_links || with_hierarchy) {
        graph.notice(
            NoticeSeverity::Info,
            Detail::new(
                "jira.no_links",
                format!("{} issues match, none is linked to another; as issues you see them as a table", found.len()),
            )
            .with("issues", found.len()),
        );
    }
    if !outside.is_empty() {
        graph.notice(
            NoticeSeverity::Info,
            Detail::new(
                "jira.outside_nodes",
                format!(
                    "{} nodes lie outside the JQL; they carry what Jira tells about them in the link and outside = true",
                    outside.len()
                ),
            )
            .with("count", outside.len()),
        );
    }
    Ok(graph.finish())
}
