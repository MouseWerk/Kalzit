//! Converts a Grafana dashboard to a Kalzit dashboard model, with a report per item: converted,
//! approximated (and what changed) or skipped (and why). It reads the classic JSON
//! (`schemaVersion` 6 to 42 with the old `rows` layout below 16 and `gridPos` from 16 on; newer
//! versions with a note), the `{ dashboard, meta }` answer of Grafana's API, the v1 resource
//! (classic JSON in `spec`) and the v2 resource (`elements` and `layout`, read by `v2`).
//! Clean-room: written from the published format only. Nothing runs and nothing is contacted:
//! data sources are mapped by the caller, from a Grafana data source's uid or name to a Kalzit
//! data source and its kind. A skipped panel leaves a small text panel in its place that names
//! what was not imported (docs/guide/grafana-import.md).

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::dashboards::model::{self, MAX_VARIABLE_TEXT_CHARS};
use crate::dashboards::panel_options::{
    MAX_LEGEND_VALUES, MAX_LEGEND_WIDTH, MAX_TOOLTIP_SIZE, MIN_LEGEND_WIDTH, MIN_TOOLTIP_SIZE, is_calc,
};
use crate::dashboards::variables::{ALL, OptionRegex};
use crate::shapes::{AdhocFilter, FilterOperator, MAX_ADHOC_FILTERS};

mod fields;
mod html;
pub mod stored_units;
mod v2;

/// The oldest `schemaVersion` the converter reads, and the newest it knows. Version 42 (Grafana
/// 12.1 and newer) changed nothing the converter reads: the corpus' Grafana 13 export converts
/// like its version 41 form. Newer versions are converted with a note.
pub const MIN_SCHEMA_VERSION: i64 = 6;
pub const MAX_SCHEMA_VERSION: i64 = 42;
/// Height in px of one grid row in the old layout, for converting row heights.
const LEGACY_ROW_PX: f64 = 30.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum ItemStatus {
    Converted,
    Approximated,
    Skipped,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum ItemKind {
    Dashboard,
    Panel,
    Row,
    Query,
    Variable,
    Annotation,
    Link,
}

/// One item of the report: what it was, and what became of it.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ImportItem {
    pub kind: ItemKind,
    /// Names the item in the Grafana dashboard on its own: `panel 4 "CPU"`, `variable host`.
    pub name: String,
    /// The item's title alone (`CPU`, `host`; empty when it has none), for a list that shows the
    /// kind next to it. Absent in reports of an older server.
    #[serde(default)]
    pub title: Option<String>,
    pub status: ItemStatus,
    /// What changed (approximated) or why it was left out (skipped); empty when converted.
    pub notes: Vec<ImportNote>,
}

/// One note of an item: a code the UI words in its language with `params`, and the English text
/// for the command line and for a code the UI does not know yet.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ImportNote {
    /// `legend_format`, `no_mapping`, ...; the UI's key is `provisioning.note.<code>`.
    pub code: String,
    pub params: BTreeMap<String, String>,
    pub text: String,
}

impl ImportNote {
    fn with(mut self, key: &str, value: impl ToString) -> Self {
        // Parameters name what the file holds: short and on one line, whatever it holds.
        self.params.insert(key.into(), truncate(&value.to_string(), 80));
        self
    }
}

/// Reads a note in either form: the current one, or the plain text of an older server.
impl<'de> Deserialize<'de> for ImportNote {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Wire {
            Text(String),
            Note {
                code: String,
                #[serde(default)]
                params: BTreeMap<String, String>,
                text: String,
            },
        }
        Ok(match Wire::deserialize(d)? {
            Wire::Text(text) => Self { code: String::new(), params: BTreeMap::new(), text },
            Wire::Note { code, params, text } => Self { code, params, text },
        })
    }
}

fn note(code: &str, text: impl Into<String>) -> ImportNote {
    ImportNote { code: code.into(), params: BTreeMap::new(), text: truncate(&text.into(), 400) }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ImportCounts {
    pub converted: u32,
    pub approximated: u32,
    pub skipped: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    /// `grafana`.
    pub source: String,
    pub source_version: Option<i64>,
    pub title: String,
    pub items: Vec<ImportItem>,
    pub counts: ImportCounts,
}

/// A Kalzit data source a Grafana one maps to.
#[derive(Clone, Debug)]
pub struct SourceTarget {
    pub id: String,
    pub kind: String,
}

/// The result of a conversion: the model (not saved), its report and the dashboard's `uid` in
/// Grafana (from whichever form the file has), for `/d/<uid>` and for finding an earlier import.
#[derive(Clone, Debug)]
pub struct Conversion {
    pub model: Value,
    pub report: ImportReport,
    pub source_uid: Option<String>,
}

/// Why a file is not converted at all: a code the UI words (`provisioning.import.problem.<code>`)
/// with `params`, and the English text for the command line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConvertError {
    /// `not_object`, `resource_kind`, `schema_too_old`, `no_panels` or `model_check`.
    pub code: &'static str,
    pub params: BTreeMap<String, String>,
    pub text: String,
}

impl ConvertError {
    fn new(code: &'static str, text: impl Into<String>) -> Self {
        Self { code, params: BTreeMap::new(), text: text.into() }
    }

    fn with(mut self, key: &str, value: impl ToString) -> Self {
        self.params.insert(key.into(), truncate(&value.to_string(), 300));
        self
    }
}

impl std::fmt::Display for ConvertError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.text)
    }
}

/// How a conversion words what it adds to the dashboard itself.
#[derive(Clone, Debug)]
pub struct ConvertOptions {
    /// The text of the panel left where a skipped panel was, with `{title}` and `{type}` for the
    /// skipped panel's title and Grafana type (Markdown), in the caller's language.
    pub placeholder: String,
}

/// The placeholder text in English.
pub const PLACEHOLDER_EN: &str =
    "**Not imported:** {type} panel \"{title}\". The import report of this dashboard says why.";
/// The placeholder text in German.
pub const PLACEHOLDER_DE: &str =
    "**Nicht importiert:** Panel \"{title}\" ({type}). Warum, steht im Importbericht dieses Dashboards.";
/// The longest placeholder text a caller may give.
pub const MAX_PLACEHOLDER_CHARS: usize = 500;

impl Default for ConvertOptions {
    fn default() -> Self {
        Self { placeholder: PLACEHOLDER_EN.into() }
    }
}

struct Report {
    items: Vec<ImportItem>,
}

/// An item's name on its own and its title alone (see [`ImportItem`]).
#[derive(Clone)]
struct Named {
    name: String,
    title: String,
}

fn named(name: String, title: impl Into<String>) -> Named {
    Named { name, title: title.into() }
}

impl Report {
    fn add(&mut self, kind: ItemKind, named: Named, notes: Vec<ImportNote>, skipped: bool) {
        let status = if skipped {
            ItemStatus::Skipped
        } else if notes.is_empty() {
            ItemStatus::Converted
        } else {
            ItemStatus::Approximated
        };
        self.items.push(ImportItem { kind, name: named.name, title: Some(named.title), status, notes });
    }
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

fn truncate(s: &str, max: usize) -> String {
    s.chars().filter(|c| !c.is_control()).take(max).collect()
}

/// A data source reference of the dashboard JSON, as the keys a mapping may use.
struct SourceRef {
    keys: Vec<String>,
    /// Empty for the dashboard's default data source.
    label: String,
    /// Grafana's own pseudo sources (mixed, dashboard, the built-in one, expressions).
    special: bool,
    /// Grafana's plugin id when the reference names it (`prometheus`); empty otherwise.
    grafana_type: String,
    /// The variable a `$name` or `${name}` reference names.
    variable: Option<String>,
}

fn source_ref(raw: Option<&Value>, inputs: &BTreeMap<String, String>) -> SourceRef {
    let strip = |s: &str| s.trim_start_matches("${").trim_start_matches('$').trim_end_matches('}').to_string();
    let special_name = |s: &str| {
        matches!(s, "-- Mixed --" | "-- Dashboard --" | "-- Grafana --" | "grafana" | "__expr__" | "-- Expression --")
    };
    // An input of an external export (`${DS_PROM}`) is no variable: the mapping names it.
    let variable_of = |s: &str| (s.starts_with('$') && !inputs.contains_key(&strip(s))).then(|| strip(s));
    match raw {
        None | Some(Value::Null) => SourceRef {
            keys: vec!["default".into()],
            label: String::new(),
            special: false,
            grafana_type: String::new(),
            variable: None,
        },
        Some(Value::String(s)) => {
            let mut keys = vec![s.clone()];
            if s.starts_with('$') {
                let inner = strip(s);
                keys.push(inner.clone());
                if let Some(name) = inputs.get(&inner) {
                    keys.push(name.clone());
                }
            }
            SourceRef {
                label: s.clone(),
                special: special_name(s),
                keys,
                grafana_type: String::new(),
                variable: variable_of(s),
            }
        }
        Some(obj) => {
            let uid = text(obj, "uid").unwrap_or_default();
            let kind = text(obj, "type").unwrap_or_default();
            let mut keys = Vec::new();
            if !uid.is_empty() {
                keys.push(uid.clone());
                if uid.starts_with('$') {
                    let inner = strip(&uid);
                    keys.push(inner.clone());
                    if let Some(name) = inputs.get(&inner) {
                        keys.push(name.clone());
                    }
                }
            }
            if keys.is_empty() {
                keys.push("default".into());
            }
            let special = special_name(&uid) || matches!(kind.as_str(), "datasource" | "grafana" | "__expr__");
            let variable = variable_of(&uid);
            SourceRef {
                label: if uid.is_empty() { kind.clone() } else { uid },
                special,
                keys,
                grafana_type: if kind.starts_with('$') { String::new() } else { kind },
                variable,
            }
        }
    }
}

/// Kinds whose queries are written alike, so a mapping between them is taken with a note.
fn kind_family(kind: &str) -> &str {
    match kind {
        "postgres" | "mysql" | "mssql" | "sqlite" | "clickhouse" => "sql",
        other => other,
    }
}

/// The kind a query's own fields show when its reference does not name one: `expr` for PromQL
/// or LogQL, `rawSql` for SQL, aggregations for Elasticsearch.
fn query_family(t: &Value) -> Option<&'static str> {
    if t.get("rawSql").is_some() {
        Some("sql")
    } else if t.get("bucketAggs").is_some() || t.get("metrics").is_some() {
        Some("elasticsearch")
    } else if t.get("expr").is_some() {
        Some("promql")
    } else {
        None
    }
}

/// Whether a query of `family` (from [`query_family`]) runs on a source of `kind`.
fn family_fits(family: &str, kind: &str) -> bool {
    match family {
        "promql" => matches!(kind, "prometheus" | "loki"),
        f => kind_family(kind) == f,
    }
}

impl SourceRef {
    fn no_mapping(&self) -> ImportNote {
        if self.label.is_empty() {
            note("no_mapping_default", "no mapping for the default data source")
        } else {
            note("no_mapping", format!("no mapping for the data source {}", self.label)).with("source", &self.label)
        }
    }
}

struct Converter<'a> {
    sources: &'a BTreeMap<String, SourceTarget>,
    inputs: BTreeMap<String, String>,
    report: Report,
    /// Variables converted, with whether they take several values.
    variables: BTreeMap<String, bool>,
    /// Converted variables whose value may be a list (multi-value, or with "All"); SQL compares
    /// them with `IN`.
    lists: BTreeSet<String>,
    /// Variables a panel or row of the file repeats over.
    repeated: BTreeSet<String>,
    /// Converted variables that write their value into query text checked (interval, constant
    /// and custom), with their values, for the PromQL and LogQL positions Kalzit allows them in.
    checked_values: BTreeMap<String, Vec<String>>,
    /// Converted data source variables: the Kalzit kind they offer and their default source.
    source_variables: BTreeMap<String, SourceTarget>,
    /// Library panels the file carries (`__elements`), by uid, with their size in bytes.
    library: BTreeMap<String, (Value, usize)>,
    /// Panels converted so far, and the bytes library panels were copied with: a file that
    /// references one large library panel many times would otherwise grow far past its own size.
    panels_seen: usize,
    expanded_bytes: usize,
    /// Panels left out past `MAX_IMPORT_PANELS` or `MAX_EXPANDED_BYTES`.
    panels_left_out: usize,
    /// Constant inputs of an external export (`VAR_SITE`) with the value they stand for.
    constants: BTreeMap<String, String>,
    panel_ids: BTreeSet<String>,
    /// Ad hoc filters the dashboard may still hold: the model allows 20 over all ad hoc variables.
    adhoc_filters_left: usize,
    options: &'a ConvertOptions,
}

/// Macros of Grafana's SQL sources that Kalzit's SQL handling knows (with `()` dropped where it
/// takes none).
const SQL_MACROS: &[&str] = &[
    "__timeFilter",
    "__timeFrom",
    "__timeTo",
    "__interval",
    "__interval_ms",
    "__time",
    "__timeEpoch",
    "__timeGroup",
    "__timeGroupAlias",
    "__unixEpochFilter",
    "__unixEpochNanoFilter",
    "__unixEpochFrom",
    "__unixEpochTo",
    "__unixEpochNanoFrom",
    "__unixEpochNanoTo",
    "__unixEpochGroup",
    "__unixEpochGroupAlias",
];

/// The query language a text with variables is written in, for what a variable format means
/// there (GI-14).
#[derive(Clone, Copy, PartialEq)]
enum Dialect {
    Sql,
    PromQl,
    Other,
}

/// Grafana's old variable syntax `[[name]]` becomes `$name`. A format (`${name:format}`) becomes
/// what Kalzit has for it (GI-14): in SQL `:raw` and `:doublequote` name a column or table, so
/// they become a checked identifier variable (`${name:identifier}`, noted); inside `IN (...)` and
/// for the quoting formats (`:sqlstring`, `:singlequote`) the bound `$name` is the same, since
/// Kalzit binds each value; in PromQL and LogQL `:regex` and `:pipe` in a regex matcher are what
/// Kalzit does with a list there. Every other format is dropped and named in one note.
fn plain_variables_in(query: &str, dialect: Dialect, notes: &mut Vec<ImportNote>) -> String {
    let mut out = String::with_capacity(query.len());
    let mut rest = query;
    while let Some(start) = rest.find("[[") {
        out.push_str(&rest[..start]);
        match rest[start + 2..].find("]]") {
            Some(end) => {
                let inner = &rest[start + 2..start + 2 + end];
                if inner.contains(':') {
                    out.push_str(&format!("${{{inner}}}"));
                } else {
                    out.push('$');
                    out.push_str(inner);
                }
                rest = &rest[start + 2 + end + 2..];
            }
            None => {
                out.push_str(&rest[start..]);
                rest = "";
            }
        }
    }
    out.push_str(rest);
    let mut cleaned = String::with_capacity(out.len());
    let mut rest = out.as_str();
    let mut dropped: BTreeSet<String> = BTreeSet::new();
    let mut identifiers: BTreeSet<String> = BTreeSet::new();
    while let Some(start) = rest.find("${") {
        cleaned.push_str(&rest[..start]);
        match rest[start..].find('}') {
            Some(end) => {
                let inner = &rest[start + 2..start + end];
                match inner.split_once(':') {
                    Some((name, format)) => {
                        let format = format.split(':').next().unwrap_or(format).trim();
                        let lower = cleaned.trim_end().to_ascii_lowercase();
                        let in_list = lower.ends_with("in (") || lower.ends_with("in(");
                        match (dialect, format) {
                            (_, "identifier") => cleaned.push_str(&format!("${{{name}:identifier}}")),
                            (Dialect::Sql, "sqlstring" | "singlequote") => cleaned.push_str(&format!("${name}")),
                            (Dialect::Sql, "raw" | "csv") if in_list => cleaned.push_str(&format!("${name}")),
                            (Dialect::Sql, "raw" | "doublequote") => {
                                identifiers.insert(format!("${{{name}:{format}}}"));
                                cleaned.push_str(&format!("${{{name}:identifier}}"));
                            }
                            (Dialect::PromQl, "regex" | "pipe") if in_regex_string(&cleaned) => {
                                cleaned.push_str(&format!("${name}"))
                            }
                            _ => {
                                dropped.insert(format!(":{format}"));
                                cleaned.push('$');
                                cleaned.push_str(name);
                            }
                        }
                    }
                    None => {
                        cleaned.push('$');
                        cleaned.push_str(inner);
                    }
                }
                rest = &rest[start + end + 1..];
            }
            None => {
                cleaned.push_str(&rest[start..]);
                rest = "";
            }
        }
    }
    cleaned.push_str(rest);
    for reference in identifiers {
        notes.push(
            note(
                "variable_format_identifier",
                format!("{reference} names a column or table, so it became a checked identifier variable"),
            )
            .with("variable", &reference),
        );
    }
    if !dropped.is_empty() {
        let list = dropped.into_iter().collect::<Vec<_>>().join(", ");
        notes.push(
            note(
                "variable_formats",
                format!("the variable formats {list} were dropped; Kalzit binds variable values as parameters"),
            )
            .with("formats", list),
        );
    }
    cleaned
}

/// Grafana's variable syntax in a query of no particular language (see [`plain_variables_in`]).
fn plain_variables(query: &str, notes: &mut Vec<ImportNote>) -> String {
    plain_variables_in(query, Dialect::Other, notes)
}

/// Whether the end of `text` is inside the quoted value of a regex matcher (`=~"`, `!~"`).
fn in_regex_string(text: &str) -> bool {
    let Some(open) = text.rfind('"') else { return false };
    let before = text[..open].trim_end();
    (before.ends_with("=~") || before.ends_with("!~")) && !text[open + 1..].contains('"')
}

/// The variable a quoted piece of SQL holds: `$x` or `${x}` (formats are gone by then), not a
/// macro. Answers the name and the length of the reference.
fn variable_at(text: &str) -> Option<(&str, usize)> {
    let rest = text.strip_prefix('$')?;
    let (inner, braced) = match rest.strip_prefix('{') {
        Some(r) => (r, true),
        None => (rest, false),
    };
    let len = inner.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).unwrap_or(inner.len());
    let name = &inner[..len];
    if name.is_empty() || name.starts_with("__") || name.starts_with(|c: char| c.is_ascii_digit()) {
        return None;
    }
    if braced { inner[len..].starts_with('}').then_some((name, len + 3)) } else { Some((name, len + 1)) }
}

/// Grafana writes variables into SQL as text, so its SQL quotes them (`host = '$host'`); Kalzit
/// binds them as parameters, and inside quotes `$host` would stay the text "$host" (owner
/// decision D6). A literal that is one variable becomes the bare `$x`; a variable inside a longer
/// literal (`'%$x%'`) becomes the engine's concatenation; a double-quoted or backticked
/// identifier that is one variable becomes `${x:identifier}`. Each rewrite adds a note naming the
/// literal. Comments are left alone.
fn quoted_sql_variables(sql: &str, kind: &str, notes: &mut Vec<ImportNote>) -> String {
    let mut out = String::with_capacity(sql.len());
    let mut i = 0;
    let bytes = sql.as_bytes();
    let mut whole = BTreeSet::new();
    let mut parts = BTreeSet::new();
    let mut identifiers = BTreeSet::new();
    let mut prefixed = BTreeSet::new();
    while i < sql.len() {
        let rest = &sql[i..];
        if rest.starts_with("--") {
            let end = rest.find('\n').map_or(sql.len(), |p| i + p);
            out.push_str(&sql[i..end]);
            i = end;
            continue;
        }
        if let Some(body) = rest.strip_prefix("/*") {
            let end = body.find("*/").map_or(sql.len(), |p| i + 2 + p + 2);
            out.push_str(&sql[i..end]);
            i = end;
            continue;
        }
        let c = bytes[i];
        // SQL Server's bracketed name: `[$x]` is a quoted name like `"$x"`; quotes inside a
        // bracketed name (`[it's]`) open no literal.
        if kind == "mssql" && c == b'[' {
            let mut j = i + 1;
            while j < sql.len() && !(bytes[j] == b']' && bytes.get(j + 1) != Some(&b']')) {
                j += if bytes[j] == b']' { 2 } else { 1 };
            }
            let end = (j + 1).min(sql.len());
            let literal = &sql[i..end];
            match literal
                .strip_prefix('[')
                .and_then(|b| b.strip_suffix(']'))
                .and_then(|b| variable_at(b).map(|v| (b, v)))
            {
                Some((body, (name, len))) if len == body.len() => {
                    identifiers.insert(literal.to_string());
                    out.push_str(&format!("${{{name}:identifier}}"));
                }
                _ => out.push_str(literal),
            }
            i = end;
            continue;
        }
        if !matches!(c, b'\'' | b'"' | b'`') {
            let ch = rest.chars().next().expect("on a char boundary");
            out.push(ch);
            i += ch.len_utf8();
            continue;
        }
        // The literal up to its closing quote; a doubled quote stands for one inside it, and in
        // MySQL and ClickHouse text a backslash escapes the next character (`'O\'Neil'`).
        let escapes = backslash_escapes(kind, c);
        let mut j = i + 1;
        let mut closed = None;
        while j < sql.len() {
            if escapes && bytes[j] == b'\\' {
                j += 2;
                continue;
            }
            if bytes[j] == c {
                if bytes.get(j + 1) == Some(&c) {
                    j += 2;
                    continue;
                }
                closed = Some(j);
                break;
            }
            j += 1;
        }
        let Some(end) = closed else {
            out.push_str(rest);
            break;
        };
        let literal = &sql[i..=end];
        let body = &sql[i + 1..end];
        i = end + 1;
        // A literal with a prefix (`N'..'`, `E'..'`, `U&'..'`) reads its content its own way;
        // it stays as it is, and one holding a variable is named in the report.
        if out.ends_with(|ch: char| ch.is_ascii_alphanumeric() || ch == '_' || ch == '&') {
            if (0..body.len()).any(|k| body.is_char_boundary(k) && variable_at(&body[k..]).is_some()) {
                prefixed.insert(format!("{}{literal}", prefix_of(&out)));
            }
            out.push_str(literal);
            continue;
        }
        // MySQL reads double quotes as text; elsewhere they quote names.
        let text_quote = c == b'\'' || (c == b'"' && kind == "mysql");
        if !text_quote {
            match variable_at(body) {
                Some((name, len)) if len == body.len() => {
                    identifiers.insert(literal.to_string());
                    out.push_str(&format!("${{{name}:identifier}}"));
                }
                _ => out.push_str(literal),
            }
            continue;
        }
        // Split the text literal into its text and the variables in it.
        let mut pieces: Vec<(bool, String)> = Vec::new();
        let mut text_part = String::new();
        let mut k = 0;
        while k < body.len() {
            // An escaped character is text, an escaped `$` too.
            if escapes && body.as_bytes()[k] == b'\\' {
                text_part.push('\\');
                k += 1;
                if let Some(ch) = body[k..].chars().next() {
                    text_part.push(ch);
                    k += ch.len_utf8();
                }
                continue;
            }
            if let Some((name, len)) = variable_at(&body[k..]) {
                if !text_part.is_empty() {
                    pieces.push((false, std::mem::take(&mut text_part)));
                }
                pieces.push((true, name.to_string()));
                k += len;
            } else {
                let ch = body[k..].chars().next().expect("on a char boundary");
                text_part.push(ch);
                k += ch.len_utf8();
            }
        }
        if !text_part.is_empty() {
            pieces.push((false, text_part));
        }
        if !pieces.iter().any(|(var, _)| *var) {
            out.push_str(literal);
            continue;
        }
        if let [(true, name)] = pieces.as_slice() {
            whole.insert(literal.to_string());
            out.push('$');
            out.push_str(name);
            continue;
        }
        parts.insert(literal.to_string());
        let q = c as char;
        let items: Vec<String> =
            pieces.into_iter().map(|(var, p)| if var { format!("${p}") } else { format!("{q}{p}{q}") }).collect();
        match kind {
            "mysql" | "clickhouse" => out.push_str(&format!("CONCAT({})", items.join(", "))),
            "mssql" => out.push_str(&format!("({})", items.join(" + "))),
            _ => out.push_str(&format!("({})", items.join(" || "))),
        }
    }
    for literal in whole {
        notes.push(
            note(
                "sql_quoted_variable",
                format!(
                    "the quoted variable {literal} became a bound value; Kalzit binds variables, so they need no quotes"
                ),
            )
            .with("literal", &literal),
        );
    }
    for literal in parts {
        notes.push(
            note(
                "sql_quoted_variable_part",
                format!(
                    "the text {literal} became a concatenation around the bound variable; check that it still matches"
                ),
            )
            .with("literal", &literal),
        );
    }
    for literal in identifiers {
        notes.push(
            note("sql_identifier_variable", format!("the quoted name {literal} became a checked identifier variable"))
                .with("literal", &literal),
        );
    }
    for literal in prefixed {
        notes.push(
            note(
                "sql_prefixed_variable",
                format!(
                    "the variable in {literal} stays as text: Kalzit binds variables, so rewrite it without the quotes"
                ),
            )
            .with("literal", &literal),
        );
    }
    out
}

/// Whether a backslash escapes the next character inside a literal opened by `quote`: in MySQL
/// text (single or double quotes) and ClickHouse text (single quotes).
fn backslash_escapes(kind: &str, quote: u8) -> bool {
    match kind {
        "mysql" => matches!(quote, b'\'' | b'"'),
        "clickhouse" => quote == b'\'',
        _ => false,
    }
}

/// The word right before the end of `sql`: the prefix of a literal such as `N` or `U&`.
fn prefix_of(sql: &str) -> &str {
    let start = sql.rfind(|ch: char| !(ch.is_ascii_alphanumeric() || ch == '_' || ch == '&')).map_or(0, |p| p + 1);
    &sql[start..]
}

/// A variable that may hold several values (multi-value, or one with "All") becomes one bound
/// parameter per value, so `channel = $channel` turns into `channel = $1, $2` and the statement
/// no longer parses. Grafana's repeats hide this, since every copy holds one value. A comparison
/// with such a variable becomes a list test (`IN ($channel)`, `NOT IN` for `<>` and `!=`), which
/// is the same for one value; each rewrite adds a note. Literals and comments are left alone, and
/// so is a variable that is part of a longer expression (`= $x || 'a'`). In SQL Server a select
/// list's `name = $x` names a column, so there `=` at the list's own level stays as it is
/// (a comparison inside a subquery or a function call in the list is still rewritten).
fn list_comparisons(sql: &str, kind: &str, lists: &BTreeSet<String>, notes: &mut Vec<ImportNote>) -> String {
    if lists.is_empty() {
        return sql.to_string();
    }
    let mut out = String::with_capacity(sql.len() + 16);
    let mut rewritten = BTreeSet::new();
    let mut after_comment = false;
    // SQL Server: the select lists being read, each with its end (its top-level FROM) and its
    // parenthesis depth; and the depth here.
    let mut select_lists: Vec<(usize, i32)> = Vec::new();
    let mut depth = 0i32;
    let lower = sql.to_ascii_lowercase();
    let bytes = sql.as_bytes();
    let mut i = 0;
    while i < sql.len() {
        let rest = &sql[i..];
        let skip = if rest.starts_with("--") {
            Some(rest.find('\n').unwrap_or(rest.len()))
        } else if let Some(body) = rest.strip_prefix("/*") {
            Some(body.find("*/").map_or(rest.len(), |p| p + 4))
        } else if matches!(bytes[i], b'\'' | b'"' | b'`') || (kind == "mssql" && bytes[i] == b'[') {
            // SQL Server's bracketed names (`[a = $x]`) end at `]`, a doubled `]]` stands for one.
            let q = if bytes[i] == b'[' { b']' } else { bytes[i] };
            let escapes = backslash_escapes(kind, q);
            let mut j = i + 1;
            while j < sql.len() && !(bytes[j] == q && bytes.get(j + 1) != Some(&q)) {
                j += if bytes[j] == q || (escapes && bytes[j] == b'\\') { 2 } else { 1 };
            }
            Some((j + 1).min(sql.len()) - i)
        } else {
            None
        };
        if kind == "mssql"
            && lower[i..].starts_with("select")
            && (i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_'))
            && !lower[i + 6..].starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
        {
            let end = i + 6 + top_level_from(&lower[i + 6..]).unwrap_or(sql.len() - i - 6);
            select_lists.push((end, depth));
        }
        select_lists.retain(|(end, _)| i < *end);
        let alias_place = select_lists.last().is_some_and(|(_, at)| *at == depth);
        if let Some(n) = skip {
            // An operator before a comment is not this variable's: `-- a =` then `$x`.
            after_comment = !matches!(bytes[i], b'\'' | b'"' | b'`' | b'[');
            out.push_str(&rest[..n]);
            i += n;
            continue;
        }
        if let Some((name, len)) = variable_at(rest)
            && lists.contains(name)
            && !after_comment
        {
            let reference = &rest[..len];
            let after = rest[len..].trim_start();
            let alone = !after.starts_with(['|', '+', '-', '*', '/', '%', '.', ':', '[', '(', '=', '<', '>', '!']);
            let before = out.trim_end();
            let negated = before.ends_with("<>") || before.ends_with("!=");
            let equal =
                !negated && before.ends_with('=') && !before[..before.len() - 1].ends_with(['<', '>', '!', ':', '=']);
            // SQL Server: `name = $x` in the select list's own level is an alias when it starts a
            // list item (after select, distinct, top or a comma); `CASE WHEN a = $x` compares.
            let alias = equal && alias_place && starts_select_item(before[..before.len() - 1].trim_end());
            if alone && (negated || equal) && !alias {
                let keep = before.len() - if negated { 2 } else { 1 };
                out.truncate(keep);
                let trimmed = out.trim_end().len();
                out.truncate(trimmed);
                out.push_str(if negated { " NOT IN (" } else { " IN (" });
                out.push_str(reference);
                out.push(')');
                rewritten.insert(name.to_string());
                i += len;
                continue;
            }
        }
        let ch = rest.chars().next().expect("on a char boundary");
        if !ch.is_whitespace() {
            after_comment = false;
        }
        match ch {
            '(' => depth += 1,
            ')' => depth -= 1,
            _ => {}
        }
        out.push(ch);
        i += ch.len_utf8();
    }
    for name in rewritten {
        notes.push(
            note(
                "sql_list_comparison",
                format!("${name} may hold several values, so its comparison became a list test (IN)"),
            )
            .with("variable", format!("${name}")),
        );
    }
    out
}

/// Whether the SQL Server text `lhs` ends with a name that starts an item of a select list: the
/// name (`label`, `[label]`, `"label"`) follows `select`, `distinct`, `all`, a `top` clause or a
/// comma. Then `name = $x` names a column; anywhere else (`CASE WHEN a = $x`) `=` compares.
fn starts_select_item(lhs: &str) -> bool {
    let lhs = without_trailing_comments(lhs);
    let rest = if let Some(open) = lhs.strip_suffix(']') {
        match open.rfind('[') {
            Some(p) => &lhs[..p],
            None => return false,
        }
    } else if let Some(open) = lhs.strip_suffix('"') {
        match open.rfind('"') {
            Some(p) => &lhs[..p],
            None => return false,
        }
    } else {
        let start =
            lhs.rfind(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '@' || c == '#')).map_or(0, |p| p + 1);
        if start == lhs.len() {
            return false;
        }
        &lhs[..start]
    };
    let lower = without_trailing_comments(rest).to_ascii_lowercase();
    if lower.ends_with(',') {
        return true;
    }
    // The last word of `s` and the text before it.
    fn last_word(s: &str) -> (&str, &str) {
        let s = s.trim_end();
        let start = s.rfind(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).map_or(0, |p| p + 1);
        (&s[..start], &s[start..])
    }
    let (mut before, mut word) = last_word(&lower);
    if matches!(word, "select" | "distinct" | "all") {
        return true;
    }
    // `TOP n`, `TOP (n)`, with `PERCENT` and `WITH TIES` after it.
    if word == "ties" {
        let (b, w) = last_word(before);
        if w != "with" {
            return false;
        }
        (before, word) = last_word(b);
    }
    if word == "percent" {
        (before, word) = last_word(before);
    }
    let before = if word.is_empty() && before.trim_end().ends_with(')') {
        let b = before.trim_end();
        match b.rfind('(') {
            Some(p) => &b[..p],
            None => return false,
        }
    } else if !word.is_empty() && word.bytes().all(|c| c.is_ascii_digit()) {
        before
    } else {
        return false;
    };
    last_word(before).1 == "top"
}

/// `sql` without the comments and white space at its end: `select /* note */` and
/// `a, -- note` followed by a line break end in `select` and `a,`. One pass from the start, so
/// quotes, brackets and block comments hide a `--` (`/* a -- b */ x` ends in `x`).
fn without_trailing_comments(sql: &str) -> &str {
    let bytes = sql.as_bytes();
    // The end of the last character outside comments that is not white space.
    let mut end = 0;
    let mut k = 0;
    while k < bytes.len() {
        match bytes[k] {
            b'-' if bytes.get(k + 1) == Some(&b'-') => {
                k = sql[k..].find('\n').map_or(bytes.len(), |p| k + p + 1);
            }
            b'/' if bytes.get(k + 1) == Some(&b'*') => {
                k = sql[k + 2..].find("*/").map_or(bytes.len(), |p| k + 2 + p + 2);
            }
            q @ (b'\'' | b'"' | b'[') => {
                let close = if q == b'[' { b']' } else { q };
                k = bytes[k + 1..].iter().position(|&c| c == close).map_or(bytes.len(), |p| k + 1 + p + 1);
                end = k;
            }
            c => {
                k += 1;
                if !c.is_ascii_whitespace() {
                    end = k;
                }
            }
        }
    }
    &sql[..end]
}

/// Macros of PromQL and LogQL that Kalzit expands.
const PROMQL_MACROS: &[&str] = &[
    "__interval",
    "__interval_ms",
    "__rate_interval",
    "__range",
    "__range_s",
    "__range_ms",
    "__auto",
    "__timeFrom",
    "__timeTo",
];

/// Whether a value may stand in PromQL or LogQL outside a quoted label value: a duration
/// (`5m`, `1h30m`) or a plain number, the same strict pattern the expander checks
/// (`datasources::prometheus::bare_value`).
fn bare_promql_value(value: &str) -> Option<Bare> {
    crate::datasources::prometheus::bare_value(value)
}

use crate::datasources::prometheus::Bare;

/// Reports what of a PromQL or LogQL expression will not run in Kalzit (owner decision D2):
/// macros Kalzit lacks, and variables outside quoted label values unless they are checked
/// variables (interval, constant, custom) whose every value is a duration or number, outside
/// label matchers. The text stays as it is.
fn promql_notes(expr: &str, checked: &BTreeMap<String, Vec<String>>, notes: &mut Vec<ImportNote>) {
    let mut quote: Option<char> = None;
    let (mut braces, mut squares) = (0i32, 0i32);
    let mut macros = BTreeSet::new();
    let mut variables = BTreeSet::new();
    let mut chars = expr.char_indices().peekable();
    while let Some((i, c)) = chars.next() {
        match quote {
            Some(q) if c == '\\' && q != '`' => {
                chars.next();
                continue;
            }
            Some(q) if c == q => quote = None,
            Some(_) => {}
            None => match c {
                '"' | '\'' | '`' => quote = Some(c),
                '{' => braces += 1,
                '}' => braces -= 1,
                '[' => squares += 1,
                ']' => squares -= 1,
                '#' => {
                    while chars.peek().is_some_and(|(_, c)| *c != '\n') {
                        chars.next();
                    }
                }
                '$' => {
                    let rest = &expr[i + 1..];
                    let inner = rest.strip_prefix('{').unwrap_or(rest);
                    let len = inner.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).unwrap_or(inner.len());
                    let name = &inner[..len];
                    if name.is_empty() || name.starts_with(|c: char| c.is_ascii_digit()) {
                        continue;
                    }
                    if name.starts_with("__") {
                        if !PROMQL_MACROS.contains(&name) {
                            macros.insert(name.to_string());
                        }
                    } else {
                        // The expander's rule: a duration in `[...]` or after `offset`, a number
                        // elsewhere outside label matchers; every value the variable may take.
                        let duration_place = squares > 0 || expr[..i].trim_end().ends_with("offset");
                        let fits = checked.get(name).is_some_and(|values| {
                            !values.is_empty()
                                && values.iter().all(|v| match bare_promql_value(v) {
                                    Some(Bare::Duration) => duration_place,
                                    Some(Bare::Number) => braces == 0 && !duration_place,
                                    None => false,
                                })
                        });
                        if !fits {
                            variables.insert(name.to_string());
                        }
                    }
                }
                _ => {}
            },
        }
    }
    for name in macros {
        notes.push(
            note(
                "promql_macro",
                format!("${name} has no Kalzit counterpart; rewrite that part of the query before it runs"),
            )
            .with("macro", format!("${name}")),
        );
    }
    for name in variables {
        notes.push(
            note(
                "promql_variable_position",
                format!(
                    "${name} stands outside a quoted label value; Kalzit takes it there only from an interval, constant or \
                     custom variable whose values are lengths or numbers"
                ),
            )
            .with("variable", format!("${name}")),
        );
    }
}

/// A Prometheus or Loki target's own options (GI-25): its smallest step (`interval`, Loki's
/// `step`) becomes the query's `minStepMs`; the options in `noted` that change the answer and have
/// no counterpart are named in one note (`format` only when it is not the plain time series).
fn target_options(t: &Value, q: &mut Value, noted: &[&str], notes: &mut Vec<ImportNote>) {
    let step = text(t, "interval").or_else(|| text(t, "step")).filter(|s| !s.starts_with('$'));
    if let Some(step) = step {
        let plain = step.trim_start_matches('>').to_string();
        match model::fixed_duration_ms(&plain).filter(|ms| *ms > 0 && *ms <= model::MAX_MIN_INTERVAL_MS) {
            Some(ms) => q["minStepMs"] = json!(ms),
            None => notes.push(
                note("query_step", format!("the step {step} is not a plain length and was dropped"))
                    .with("step", &step),
            ),
        }
    }
    let mut dropped = Vec::new();
    for key in noted {
        let used = match (*key, t.get(*key)) {
            (_, None | Some(Value::Null) | Some(Value::Bool(false))) => false,
            ("format", Some(f)) => f.as_str().is_some_and(|f| !f.is_empty() && f != "time_series"),
            ("intervalFactor", Some(f)) => f.as_f64().is_some_and(|f| f != 1.0),
            ("resolution", Some(f)) => f.as_f64().is_some_and(|f| f != 1.0),
            _ => true,
        };
        if used {
            dropped.push(*key);
        }
    }
    if !dropped.is_empty() {
        let list = dropped.join(", ");
        notes.push(note("query_options", format!("the query options {list} are not taken over")).with("options", list));
    }
}

fn sql_query(raw: &str, kind: &str, notes: &mut Vec<ImportNote>) -> String {
    let sql = plain_variables_in(raw, Dialect::Sql, notes);
    let mut sql = quoted_sql_variables(&sql, kind, notes);
    for name in ["__timeFrom", "__timeTo"] {
        sql = sql.replace(&format!("${name}()"), &format!("${name}"));
    }
    let mut unknown = BTreeSet::new();
    let mut rest = sql.as_str();
    while let Some(i) = rest.find("$__") {
        let tail = &rest[i + 1..];
        let end = tail.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).unwrap_or(tail.len());
        let name = &tail[..end];
        if !SQL_MACROS.contains(&name) {
            unknown.insert(name.to_string());
        }
        rest = &tail[end..];
    }
    for name in unknown {
        notes.push(
            note(
                "sql_macro",
                format!("${name} has no Kalzit counterpart; rewrite that part of the query before it runs"),
            )
            .with("macro", format!("${name}")),
        );
    }
    sql
}

impl Converter<'_> {
    fn target_of(&self, source: &SourceRef) -> Option<&SourceTarget> {
        source.keys.iter().find_map(|k| self.sources.get(k))
    }

    /// The Kalzit source a reference of a panel query goes to: a converted data source variable
    /// stays a variable (`$name`, owner decision on GI-6), otherwise the mapping. A mapping of
    /// another kind than the reference names (or, without a type, than the query shows) is
    /// refused with a note naming both; one of a kind written alike (two SQL engines) is taken
    /// with a note.
    fn resolve(&self, source: &SourceRef, t: &Value, notes: &mut Vec<ImportNote>) -> Result<SourceTarget, ImportNote> {
        if let Some(name) = &source.variable
            && let Some(v) = self.source_variables.get(name)
        {
            return Ok(SourceTarget { id: format!("${name}"), kind: v.kind.clone() });
        }
        let Some(target) = self.target_of(source).cloned() else { return Err(source.no_mapping()) };
        let wanted = kalzit_kind(&source.grafana_type);
        let from_default = source.keys.first().is_some_and(|k| k == "default");
        match wanted {
            Some(kind) if kind == target.kind => Ok(target),
            Some(kind) if kind_family(kind) == kind_family(&target.kind) => {
                notes.push(
                    note(
                        "source_kind_other",
                        format!("written for {kind}, it runs on a {} source; check the dialect", target.kind),
                    )
                    .with("type", kind)
                    .with("kind", &target.kind),
                );
                Ok(target)
            }
            Some(kind) => Err(note(
                "source_kind_mismatch",
                format!("the query is for {kind}, but {} was mapped to a {} source", source.label, target.kind),
            )
            .with("source", &source.label)
            .with("type", kind)
            .with("kind", &target.kind)),
            None => match query_family(t) {
                Some(family) if !family_fits(family, &target.kind) => {
                    let code = if from_default { "default_kind" } else { "source_kind_mismatch" };
                    Err(note(code, format!("the data source is a {} source; this query is {family}", target.kind))
                        .with("source", &source.label)
                        .with("type", family)
                        .with("kind", &target.kind))
                }
                _ => Ok(target),
            },
        }
    }

    /// One query of a panel, a variable or an annotation in the Kalzit kind's own form, and the
    /// steps it needs to keep Grafana's shape of the answer (a pivot of a long SQL time series).
    fn query(&self, kind: &str, t: &Value, notes: &mut Vec<ImportNote>) -> Result<Value, ImportNote> {
        let no_expression = || note("no_expression", "the query has no expression");
        let builder = || note("query_builder", "built with Grafana's query builder; no query text to take over");
        let raw = |key: &str| text(t, key);
        match kind {
            "prometheus" => {
                let expr = raw("expr").ok_or_else(no_expression)?;
                let expr = plain_variables_in(&expr, Dialect::PromQl, notes);
                promql_notes(&expr, &self.checked_values, notes);
                let mut q = json!({ "expr": expr });
                if t.get("instant").and_then(Value::as_bool) == Some(true)
                    && t.get("range").and_then(Value::as_bool) != Some(true)
                {
                    q["instant"] = json!(true);
                }
                target_options(t, &mut q, &["intervalFactor", "exemplar", "format"], notes);
                Ok(q)
            }
            "loki" => {
                let expr = raw("expr").ok_or_else(no_expression)?;
                let expr = plain_variables_in(&expr, Dialect::PromQl, notes);
                promql_notes(&expr, &self.checked_values, notes);
                let mut q = json!({ "logql": expr });
                if let Some(n) = t.get("maxLines").and_then(Value::as_u64) {
                    q["limit"] = json!(n);
                }
                // Grafana 10+ writes `queryType`, older files `instant`.
                if text(t, "queryType").as_deref() == Some("instant")
                    || (t.get("instant").and_then(Value::as_bool) == Some(true)
                        && t.get("range").and_then(Value::as_bool) != Some(true))
                {
                    q["instant"] = json!(true);
                }
                target_options(t, &mut q, &["resolution", "intervalFactor"], notes);
                Ok(q)
            }
            "postgres" | "mysql" | "mssql" | "sqlite" | "clickhouse" => {
                let sql = raw("rawSql").or_else(|| raw("query")).ok_or_else(|| {
                    note("query_builder_sql", "built with Grafana's query builder; no SQL text to take over")
                })?;
                let sql = sql_query(&sql, kind, notes);
                Ok(json!({ "sql": list_comparisons(&sql, kind, &self.lists, notes) }))
            }
            "elasticsearch" => Ok(es_query(t, notes)),
            "influxdb" => {
                let query = raw("query").ok_or_else(builder)?;
                let query = plain_variables(&query, notes);
                if query.contains("from(bucket") || query.contains("|>") {
                    Ok(json!({ "flux": query }))
                } else if t.get("rawQuery").and_then(Value::as_bool) == Some(false) {
                    Err(builder())
                } else {
                    Ok(json!({ "influxql": query }))
                }
            }
            "tempo" => tempo_query(t, notes),
            "jaeger" => jaeger_query(t),
            other => {
                Err(note("source_kind", format!("queries of Kalzit data sources of type {other} are not converted"))
                    .with("kind", other))
            }
        }
    }

    /// The panel's converted queries, the series name templates (`legendFormat`) of the
    /// Prometheus and Loki ones among them, the reference ids of the queries left out, and the
    /// steps a query needs to keep its shape (placed before the panel's own).
    fn targets(&mut self, panel: &Value, title: &str) -> Targets {
        let panel_source = panel.get("datasource");
        let mut out = Targets::default();
        let mut ref_ids = BTreeSet::new();
        for (i, t) in panel.get("targets").and_then(Value::as_array).into_iter().flatten().enumerate() {
            let ref_id = text(t, "refId").unwrap_or_else(|| ((b'A' + (i % 26) as u8) as char).to_string());
            let name = named(
                format!("query {ref_id} of panel \"{title}\""),
                if title.is_empty() { ref_id.clone() } else { format!("{title} · {ref_id}") },
            );
            let source = source_ref(t.get("datasource").filter(|d| !d.is_null()).or(panel_source), &self.inputs);
            if source.special {
                self.report.add(
                    ItemKind::Query,
                    name,
                    vec![
                        note(
                            "grafana_source",
                            format!("{} is Grafana's own; it has no Kalzit counterpart", source.label),
                        )
                        .with("source", &source.label),
                    ],
                    true,
                );
                out.skipped.push(ref_id);
                continue;
            }
            let mut notes = Vec::new();
            let target = match self.resolve(&source, t, &mut notes) {
                Ok(target) => target,
                Err(why) => {
                    self.report.add(ItemKind::Query, name, vec![why], true);
                    out.skipped.push(ref_id);
                    continue;
                }
            };
            if !ref_ids.insert(ref_id.clone()) || ref_id.chars().count() > 64 {
                self.report.add(
                    ItemKind::Query,
                    name,
                    vec![note("ref_id", "its refId is used twice or too long")],
                    true,
                );
                out.skipped.push(ref_id);
                continue;
            }
            match self.query(&target.kind, t, &mut notes) {
                Ok(query) => {
                    if let Some(step) = time_series_pivot(&target.kind, t, &query, &ref_id, &mut notes) {
                        out.steps.push(step);
                    }
                    let mut q = json!({ "refId": ref_id, "datasourceId": target.id, "query": query });
                    if t.get("hide").and_then(Value::as_bool) == Some(true) {
                        q["hide"] = json!(true);
                    }
                    if matches!(target.kind.as_str(), "prometheus" | "loki")
                        && let Some(legend) = text(t, "legendFormat").filter(|l| l != "__auto")
                    {
                        out.legends.push(legend);
                    }
                    out.queries.push(q);
                    self.report.add(ItemKind::Query, name, notes, false);
                }
                Err(why) => {
                    self.report.add(ItemKind::Query, name, vec![why], true);
                    out.skipped.push(ref_id);
                }
            }
        }
        out
    }

    /// The panel's field options (`fieldConfig`) in Kalzit's form, as far as its type shows them.
    /// `renamed` holds the display names an organize step gives, by own column name.
    fn field_config(
        kind: &str,
        panel: &Value,
        renamed: &BTreeMap<String, String>,
        notes: &mut Vec<ImportNote>,
    ) -> Value {
        let f = fields::Fields { kind, groups: fields::groups(kind) };
        if !f.groups.frame {
            return json!({});
        }
        let config = panel.get("fieldConfig").cloned().unwrap_or(Value::Null);
        let mut defaults = config.get("defaults").map(|d| f.defaults(d, notes)).unwrap_or_default();
        // The heatmap's value axis unit is the unit of its bucket bounds.
        if kind == "heatmap"
            && !defaults.contains_key("unit")
            && let Some(u) = panel.pointer("/options/yAxis/unit").and_then(Value::as_str).filter(|u| !u.is_empty())
            && let Some(u) = fields::unit(u, notes)
        {
            defaults.insert("unit".into(), json!(u));
        }
        // A bar chart coloured by a palette ignores its thresholds in Grafana; here they would
        // colour the bars, so they go unless the colours come from them.
        let color_mode = config.pointer("/defaults/color/mode").and_then(Value::as_str).unwrap_or("");
        if kind == "bar"
            && !color_mode.is_empty()
            && color_mode != "thresholds"
            && !color_mode.starts_with("continuous-")
        {
            defaults.remove("thresholds");
        }
        let raw = config.get("overrides").and_then(Value::as_array).cloned().unwrap_or_default();
        // Grafana's overrides match the new names; Kalzit matches a column's own name.
        let own_names: BTreeMap<String, String> =
            renamed.iter().map(|(own, shown)| (shown.clone(), own.clone())).collect();
        let mut overrides = f.overrides(&raw, &own_names, notes);
        // An organize step's display names become each column's display name, beside what an
        // override already sets for it.
        for (own, shown) in renamed {
            let room = overrides.len() < crate::dashboards::panel_options::MAX_OVERRIDES;
            match overrides.iter_mut().find(|o| o["matcher"] == json!({ "type": "name", "value": own })) {
                Some(o) => {
                    if o["properties"].get("displayName").is_none() {
                        o["properties"]["displayName"] = json!(shown);
                    }
                }
                None if room => overrides.push(json!({
                    "matcher": { "type": "name", "value": own },
                    "properties": { "displayName": shown },
                })),
                None => {}
            }
        }
        let mut out = json!({ "defaults": defaults });
        if !overrides.is_empty() {
            out["overrides"] = json!(overrides);
        }
        out
    }

    /// The first calculation of `reduceOptions.calcs`, as Kalzit's reducer; one without a
    /// counterpart is reported and the panel keeps its default. `pie` is set for the pie chart:
    /// it gives an answer with a text column one slice per row, as Grafana's "all values" does;
    /// `Some(true)` when every query of the panel is SQL answering a table.
    fn reducer(options: &Value, pie: Option<bool>, notes: &mut Vec<ImportNote>) -> Option<&'static str> {
        let reduce = options.get("reduceOptions")?;
        // One value per row and a field pick have no counterpart outside the pie chart: the panel
        // reduces every number column (GI-21).
        if reduce.get("values").and_then(Value::as_bool) == Some(true) {
            match pie {
                None => notes.push(note(
                    "reduce_all_values",
                    "\"all values\" (one per row) is not taken over; the panel shows one calculated value per column",
                )),
                Some(false) => notes.push(note(
                    "reduce_all_values_pie",
                    "\"all values\" gives one slice per row only when the answer has a text column; otherwise one slice per column",
                )),
                Some(true) => {}
            }
        }
        if let Some(fields) = text(reduce, "fields").filter(|f| f != "/.*/") {
            notes.push(
                note(
                    "reduce_fields",
                    format!("the field pick {fields} is not taken over; every number column is used"),
                )
                .with("fields", fields),
            );
        }
        let calc = reduce.get("calcs")?.as_array()?.first()?.as_str()?;
        let reducer = match calc {
            "lastNotNull" | "last" => Some("last"),
            "mean" => Some("mean"),
            "min" => Some("min"),
            "max" => Some("max"),
            "sum" => Some("sum"),
            _ => None,
        };
        if reducer.is_none() {
            notes.push(
                note("reducer", format!("the calculation {calc} has no counterpart; the panel uses its default"))
                    .with("calc", calc),
            );
        }
        reducer
    }

    /// The XY chart's mapping from Grafana's xychart: the first series' X, Y, size and colour
    /// fields (by name, in the older `dims`/`series` form or the matcher form), how points show
    /// and their sizes.
    fn xy_options(panel: &Value, o: &Value, out: &mut Map<String, Value>, notes: &mut Vec<ImportNote>) {
        // A field named as text, as `{ "field": name }` or as a matcher `{ "matcher": { "options": name } }`.
        fn field_ref(v: Option<&Value>) -> Option<String> {
            let v = v?;
            let name = v
                .as_str()
                .or_else(|| v.get("field").and_then(Value::as_str))
                .or_else(|| v.get("matcher").and_then(|m| m.get("options")).and_then(Value::as_str))?;
            let name = name.trim();
            (!name.is_empty()).then(|| truncate(name, 200))
        }
        let series = o.get("series").and_then(Value::as_array).cloned().unwrap_or_default();
        let first = series.first();
        let manual = text(o, "seriesMapping").or_else(|| text(o, "mapping")).as_deref() == Some("manual");
        let x = first.and_then(|f| field_ref(f.get("x")));
        let y = first.and_then(|f| field_ref(f.get("y")));
        let auto_note =
            || note("xy_auto", "the series mapping names no X and Y field; X and Y are chosen automatically");
        if manual {
            if let (Some(x), Some(y)) = (&x, &y) {
                out.insert("mapping".into(), json!("manual"));
                out.insert("x".into(), json!(x));
                out.insert("y".into(), json!(y));
            } else {
                notes.push(auto_note());
            }
            if series.len() > 1 {
                notes.push(
                    note("xy_series", format!("only the first of {} series mappings was taken over", series.len()))
                        .with("count", series.len()),
                );
            }
        } else if o.get("dims").and_then(|d| d.get("x")).and_then(Value::as_str).is_some_and(|x| !x.is_empty()) {
            notes.push(auto_note());
        }
        if let Some(field) = first.and_then(|f| field_ref(f.get("size")).or_else(|| field_ref(f.get("pointSize")))) {
            out.insert("sizeBy".into(), json!(field));
        }
        if let Some(field) = first.and_then(|f| field_ref(f.get("color")).or_else(|| field_ref(f.get("pointColor")))) {
            out.insert("colorBy".into(), json!(field));
        }
        let custom = panel.get("fieldConfig").and_then(|f| f.get("defaults")).and_then(|d| d.get("custom"));
        let point_size = custom.and_then(|c| c.get("pointSize")).or_else(|| first.and_then(|f| f.get("pointSize")));
        let raw = |key: &str| point_size.and_then(|p| p.get(key)).and_then(Value::as_f64).map(f64::round);
        let px = |v: f64| v.clamp(1.0, 40.0) as u32;
        let used: Vec<f64> = match (raw("min"), raw("max"), raw("fixed")) {
            (Some(min), Some(max), _) => {
                out.insert("sizeMin".into(), json!(px(min).min(px(max))));
                out.insert("sizeMax".into(), json!(px(max).max(px(min))));
                vec![min, max]
            }
            (_, _, Some(fixed)) => {
                out.insert("sizeMin".into(), json!(px(fixed)));
                out.insert("sizeMax".into(), json!(px(fixed)));
                vec![fixed]
            }
            _ => Vec::new(),
        };
        if used.iter().any(|v| !(1.0..=40.0).contains(v)) {
            notes.push(note("xy_point_size", "point sizes outside 1 to 40 px were fitted into that range"));
        }
        let show = custom.and_then(|c| text(c, "show")).or_else(|| first.and_then(|f| text(f, "show")));
        match show.as_deref() {
            Some("lines") => {
                out.insert("show".into(), json!("lines"));
            }
            Some("points+lines") => {
                out.insert("show".into(), json!("both"));
            }
            _ => {}
        }
        if let Some(opacity) = custom.and_then(|c| c.get("fillOpacity")).and_then(Value::as_f64) {
            out.insert("pointOpacity".into(), json!(opacity.round().clamp(5.0, 100.0) as u32));
        }
    }

    /// A legend in Kalzit's form: mode, placement, width and, where the panel shows values
    /// (`with_values`), its calculations where Kalzit has them (`panel_options::CALCS`), at most
    /// six; the others are named in a note.
    fn legend(o: &Value, with_values: bool, notes: &mut Vec<ImportNote>) -> Option<Value> {
        let legend = o.get("legend").filter(|l| l.is_object())?;
        let mode = match text(legend, "displayMode").as_deref() {
            Some("table") => "table",
            Some("hidden") => "hidden",
            _ => "list",
        };
        let shown = legend.get("showLegend").and_then(Value::as_bool) != Some(false);
        let placement = if text(legend, "placement").as_deref() == Some("right") { "right" } else { "bottom" };
        let mut out = json!({ "mode": if shown { mode } else { "hidden" }, "placement": placement });
        if let Some(width) = legend
            .get("width")
            .and_then(Value::as_u64)
            .filter(|w| (MIN_LEGEND_WIDTH as u64..=MAX_LEGEND_WIDTH as u64).contains(w))
        {
            out["width"] = json!(width);
        }
        let mut values: Vec<String> = Vec::new();
        let mut unknown: Vec<String> = Vec::new();
        let mut sample = false;
        for calc in legend.get("calcs").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
            let mapped = match calc {
                // Kalzit's "last" and "first" skip gaps; the row-exact ones are "lastRow" and
                // "firstRow".
                "lastNotNull" => Some("last".to_string()),
                "firstNotNull" => Some("first".to_string()),
                "last" => Some("lastRow".to_string()),
                "first" => Some("firstRow".to_string()),
                "diff" => Some("delta".to_string()),
                // Grafana spreads over the population, Kalzit over a sample (n - 1).
                "stdDev" | "variance" => {
                    sample = true;
                    Some(if calc == "stdDev" { "stddev" } else { "variance" }.to_string())
                }
                "diffperc" => Some("deltaPercent".to_string()),
                "distinctCount" => Some("distinct".to_string()),
                // Grafana's "delta" adds up a counter's increases; Kalzit's is last minus first.
                "delta" => None,
                other if is_calc(other) => Some(other.to_string()),
                _ => None,
            };
            match mapped.filter(|_| with_values) {
                Some(m) if !values.contains(&m) => values.push(m),
                Some(_) => {}
                None => unknown.push(calc.to_string()),
            }
        }
        if sample && with_values {
            notes.push(note(
                "legend_sample",
                "standard deviation and variance are calculated over a sample (n - 1) instead of the population",
            ));
        }
        if values.len() > MAX_LEGEND_VALUES {
            notes.push(
                note("legend_calcs_cut", format!("only the first {MAX_LEGEND_VALUES} legend values are kept"))
                    .with("max", MAX_LEGEND_VALUES),
            );
            values.truncate(MAX_LEGEND_VALUES);
        }
        if !unknown.is_empty() {
            let list = unknown.join(", ");
            notes.push(
                note("legend_calcs", format!("the legend values {list} have no counterpart here and were dropped"))
                    .with("calcs", list),
            );
        }
        if !values.is_empty() {
            out["values"] = json!(values);
        }
        Some(out)
    }

    /// A tooltip in Kalzit's form: its mode and, where the panel shows them (`details`, the time
    /// series), sort, hidden zeros and largest size; elsewhere a sort order is reported.
    fn tooltip(o: &Value, details: bool, notes: &mut Vec<ImportNote>) -> Option<Value> {
        let tooltip = o.get("tooltip").filter(|t| t.is_object())?;
        if !details && text(tooltip, "sort").is_some_and(|s| s != "none") {
            notes.push(note("tooltip_sort", "the tooltip's sort order is not taken over"));
        }
        let mode = match text(tooltip, "mode").as_deref() {
            Some("multi") => "all",
            Some("none") => "hidden",
            Some("single") => "single",
            _ => return None,
        };
        let mut out = json!({ "mode": mode });
        if !details {
            return Some(out);
        }
        if let Some(sort) = text(tooltip, "sort").filter(|s| s == "asc" || s == "desc") {
            out["sort"] = json!(sort);
        }
        if tooltip.get("hideZeros").and_then(Value::as_bool) == Some(true) {
            out["hideZeros"] = json!(true);
        }
        for key in ["maxWidth", "maxHeight"] {
            if let Some(size) = tooltip
                .get(key)
                .and_then(Value::as_u64)
                .filter(|s| (MIN_TOOLTIP_SIZE as u64..=MAX_TOOLTIP_SIZE as u64).contains(s))
            {
                out[key] = json!(size);
            }
        }
        Some(out)
    }

    /// The panel's options in Kalzit's form, as far as they have one. `legends` are the series
    /// name templates of its queries.
    fn options(kind: &str, panel: &Value, legends: &[String], notes: &mut Vec<ImportNote>) -> Value {
        let o = panel.get("options").cloned().unwrap_or(Value::Null);
        let mut out = Map::new();
        let pick = |v: Option<&str>, allowed: &[&str]| v.filter(|v| allowed.contains(v)).map(|v| json!(v));
        if matches!(
            kind,
            "timeseries" | "xy" | "trend" | "bar" | "piechart" | "histogram" | "state-timeline" | "status-history"
        ) && let Some(l) = Self::legend(&o, matches!(kind, "timeseries" | "bar"), notes)
        {
            out.insert("legend".into(), l);
        }
        if matches!(
            kind,
            "timeseries"
                | "xy"
                | "trend"
                | "bar"
                | "piechart"
                | "histogram"
                | "heatmap"
                | "state-timeline"
                | "status-history"
        ) && let Some(t) = Self::tooltip(&o, kind == "timeseries", notes)
        {
            out.insert("tooltip".into(), t);
        }
        let mut templates: Vec<&String> = Vec::new();
        for l in legends {
            if !templates.contains(&l) {
                templates.push(l);
            }
        }
        if kind == "timeseries" {
            // One template names every series; with several, the first with a label in it.
            if let Some(first) = templates.iter().find(|t| t.contains("{{")).or(templates.first()) {
                out.insert("seriesName".into(), json!(truncate(first, 200)));
                if templates.len() > 1 {
                    notes.push(
                        note(
                            "legend_format_mixed",
                            format!("its queries name series differently; the template {first} names them all"),
                        )
                        .with("template", first.as_str()),
                    );
                }
            }
        } else if let Some(first) = templates.first() {
            // GI-39: named, so the series can be renamed by hand where the panel shows names.
            notes.push(
                note(
                    "legend_format",
                    format!(
                        "the legend format {first} is only taken over on time series; series keep their label names here"
                    ),
                )
                .with("template", first.as_str()),
            );
        }
        match kind {
            "xy" => Self::xy_options(panel, &o, &mut out, notes),
            "trend" => {
                if let Some(x) = text(&o, "xField") {
                    out.insert("xField".into(), json!(truncate(&x, 200)));
                }
            }
            "stat" => {
                if let Some(r) = Self::reducer(&o, None, notes) {
                    out.insert("reducer".into(), json!(r));
                }
                let color_mode = match o.get("colorMode").and_then(Value::as_str) {
                    Some("background" | "background_solid") => Some("background"),
                    Some(m @ ("none" | "value")) => Some(m),
                    _ => None,
                };
                if let Some(m) = color_mode {
                    out.insert("colorMode".into(), json!(m));
                }
                if let Some(v) = pick(o.get("graphMode").and_then(Value::as_str), &["none", "area"]) {
                    out.insert("graphMode".into(), v);
                }
                let text_mode = match o.get("textMode").and_then(Value::as_str) {
                    Some("value_and_name" | "valueAndName") => Some("valueAndName"),
                    Some(m @ ("auto" | "value" | "name")) => Some(m),
                    Some("none") => {
                        notes.push(note("stat_text_none", "the stat panel without text shows its value"));
                        None
                    }
                    _ => None,
                };
                if let Some(m) = text_mode {
                    out.insert("textMode".into(), json!(m));
                }
            }
            "gauge" => {
                if let Some(r) = Self::reducer(&o, None, notes) {
                    out.insert("reducer".into(), json!(r));
                }
                if let Some(b) = o.get("showThresholdMarkers").and_then(Value::as_bool) {
                    out.insert("showThresholdMarkers".into(), json!(b));
                }
            }
            "bargauge" => {
                if let Some(r) = Self::reducer(&o, None, notes) {
                    out.insert("reducer".into(), json!(r));
                }
                match o.get("displayMode").and_then(Value::as_str) {
                    Some("lcd") => {
                        out.insert("displayMode".into(), json!("lcd"));
                    }
                    Some("gradient") => notes.push(note("gradient", "the gradient display became the basic one")),
                    _ => {}
                }
                if let Some(v) = pick(o.get("orientation").and_then(Value::as_str), &["horizontal", "vertical"]) {
                    out.insert("orientation".into(), v);
                }
                if let Some(v) = pick(o.get("valueMode").and_then(Value::as_str), &["text", "color", "hidden"]) {
                    out.insert("valueDisplay".into(), v);
                }
                if let Some(v) = pick(o.get("namePlacement").and_then(Value::as_str), &["left", "top", "hidden"]) {
                    out.insert("namePlacement".into(), v);
                }
            }
            "piechart" => {
                if let Some(v) = pick(o.get("pieType").and_then(Value::as_str), &["pie", "donut"]) {
                    out.insert("pieType".into(), v);
                }
                // SQL answering a table keeps its rows; series of other sources have no text column.
                let sql_tables = panel["targets"].as_array().is_some_and(|ts| {
                    !ts.is_empty()
                        && ts.iter().all(|t| {
                            t.get("rawSql").and_then(Value::as_str).is_some_and(|q| !q.trim().is_empty())
                                && t.get("format").and_then(Value::as_str) != Some("time_series")
                        })
                });
                if let Some(r) = Self::reducer(&o, Some(sql_tables), notes) {
                    out.insert("reducer".into(), json!(r));
                }
                let mut values: Vec<&str> = Vec::new();
                for v in o.pointer("/legend/values").and_then(Value::as_array).into_iter().flatten() {
                    if let Some(v) = v.as_str().filter(|v| ["value", "percent"].contains(v) && !values.contains(v)) {
                        values.push(v);
                    }
                }
                if !values.is_empty() {
                    out.insert("legendValues".into(), json!(values));
                }
            }
            "bar" => {
                match o.get("showValue").and_then(Value::as_str) {
                    Some("always") => {
                        out.insert("showValues".into(), json!(true));
                    }
                    Some("never") => {
                        out.insert("showValues".into(), json!(false));
                    }
                    _ => {}
                }
                if o.get("orientation").and_then(Value::as_str) == Some("horizontal") {
                    notes.push(note(
                        "bar_orientation",
                        "horizontal bars became upright ones; Kalzit's bar chart has no horizontal form yet",
                    ));
                }
                if o.get("stacking").and_then(Value::as_str).is_some_and(|s| s != "none") {
                    notes.push(note("bar_stacking", "stacked bars became bars side by side"));
                }
            }
            "histogram" => {
                if let Some(n) = o.get("bucketCount").and_then(Value::as_u64) {
                    out.insert("bucketCount".into(), json!(n.clamp(2, 200)));
                }
                if let Some(size) = o.get("bucketSize").and_then(Value::as_f64).filter(|s| *s > 0.0) {
                    out.insert("bucketSize".into(), json!(size));
                }
                if let Some(b) = o.get("combine").and_then(Value::as_bool) {
                    out.insert("combine".into(), json!(b));
                }
            }
            "heatmap" => Self::heatmap(&o, &mut out, notes),
            "table" => {
                if panel.pointer("/fieldConfig/defaults/custom/filterable").and_then(Value::as_bool) == Some(true) {
                    out.insert("columnFilters".into(), json!(true));
                }
                if let Some(footer) = Self::table_footer(&o, notes) {
                    out.insert("footer".into(), footer);
                }
                if o.get("sortBy").and_then(Value::as_array).is_some_and(|s| !s.is_empty()) {
                    notes.push(note("table_sort", "the table's starting sort order is not taken over"));
                }
            }
            "map" => out = geomap_options(&o, panel, notes),
            "text" => {
                let content = o.get("content").or_else(|| panel.get("content")).and_then(Value::as_str).unwrap_or("");
                let mode = o.get("mode").or_else(|| panel.get("mode")).and_then(Value::as_str).unwrap_or("markdown");
                // HTML becomes Markdown (GI-40); a note says when tags had to go.
                let converted;
                let (format, content) = match mode {
                    "markdown" => ("markdown", content),
                    "html" => {
                        let (markdown, dropped) = html::to_markdown(content);
                        if dropped {
                            notes.push(note(
                                "html_text",
                                "the HTML became Markdown; tags without a Markdown form were left out",
                            ));
                        }
                        converted = markdown;
                        ("markdown", converted.as_str())
                    }
                    _ => ("plain", content),
                };
                let mut content: String =
                    content.chars().filter(|c| !c.is_control() || matches!(c, '\n' | '\t')).collect();
                if content.chars().count() > 20_000 {
                    content = content.chars().take(20_000).collect();
                    notes.push(note("text_cut", "the text was cut to 20000 characters").with("max", 20_000));
                }
                out.insert("mode".into(), json!(format));
                out.insert("content".into(), json!(content));
            }
            _ => {}
        }
        Value::Object(out)
    }

    /// A table's footer (`options.footer`): its first calculation, for the fields it names, or
    /// for every number column when it names none. Grafana's names map to Kalzit's; where the
    /// two calculate differently (a counter-aware delta, population against sample spread, a
    /// row count against a count per number column) the footer is kept and a note says so.
    fn table_footer(o: &Value, notes: &mut Vec<ImportNote>) -> Option<Value> {
        let footer = o.get("footer")?;
        if footer.get("show").and_then(Value::as_bool) != Some(true) {
            return None;
        }
        let reducers: Vec<&str> =
            footer.get("reducer").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
        if reducers.len() > 1 {
            notes.push(note("footer_calcs", "the table footer keeps its first calculation only"));
        }
        let approximated = |notes: &mut Vec<ImportNote>, grafana: &str, kalzit: &str| {
            notes.push(
                note(
                    "footer_approximated",
                    format!("the table footer's {grafana} became {kalzit}, which calculates slightly differently"),
                )
                .with("grafana", grafana)
                .with("kalzit", kalzit),
            );
        };
        let calc: String = if footer.get("countRows").and_then(Value::as_bool) == Some(true) {
            // Grafana counts the rows once; Kalzit counts the values of each number column.
            approximated(notes, "countRows", "count");
            "count".into()
        } else {
            match reducers.first().copied() {
                Some("lastNotNull") => "last".into(),
                Some("last") => "lastRow".into(),
                Some("firstNotNull") => "first".into(),
                Some("first") => "firstRow".into(),
                Some("distinctCount") => "distinct".into(),
                Some("diff") => "delta".into(),
                Some("diffperc") => "deltaPercent".into(),
                Some(r @ ("sum" | "mean" | "min" | "max" | "count" | "range" | "median")) => r.into(),
                // Grafana's delta adds up the increases of a counter, across resets.
                Some("delta") => {
                    approximated(notes, "delta", "delta");
                    "delta".into()
                }
                // Grafana's spread is the population one, Kalzit's the sample one (n - 1).
                Some("stdDev") => {
                    approximated(notes, "stdDev", "stddev");
                    "stddev".into()
                }
                Some("variance") => {
                    approximated(notes, "variance", "variance");
                    "variance".into()
                }
                Some(p)
                    if p.strip_prefix('p').is_some_and(|n| {
                        !n.starts_with('0') && n.parse::<u8>().is_ok_and(|n| (1..=99).contains(&n))
                    }) =>
                {
                    p.into()
                }
                _ => {
                    notes
                        .push(note("footer_calc", "the table footer’s calculation has no counterpart and was dropped"));
                    return None;
                }
            }
        };
        let fields: Vec<String> = match footer.get("fields") {
            Some(Value::Array(names)) => names.iter().filter_map(Value::as_str).map(str::to_string).take(100).collect(),
            _ => Vec::new(),
        };
        let mut out = json!({ "show": true, "over": "all", "columns": [] });
        if fields.is_empty() {
            out["numbers"] = json!(calc);
        } else {
            out["columns"] = fields
                .iter()
                .filter(|f| !f.is_empty() && f.chars().count() <= 200 && !f.chars().any(char::is_control))
                .collect::<std::collections::BTreeSet<_>>()
                .into_iter()
                .map(|f| json!({ "column": f, "calc": calc }))
                .collect();
        }
        Some(out)
    }

    /// The heatmap: whether it counts values into buckets or reads buckets, their counts, and
    /// its colour scale.
    fn heatmap(o: &Value, out: &mut Map<String, Value>, notes: &mut Vec<ImportNote>) {
        // Before the `calculate` switch the heatmap counted (`dataFormat: timeseries`) unless it
        // read buckets (`tsbuckets`).
        let calculate = match o.get("calculate").and_then(Value::as_bool) {
            Some(c) => c,
            None => o.get("dataFormat").and_then(Value::as_str) != Some("tsbuckets"),
        };
        out.insert("mode".into(), json!(if calculate { "calculate" } else { "buckets" }));
        if calculate {
            let mut sized = false;
            for (axis, max) in [("xBuckets", 200), ("yBuckets", 100)] {
                let Some(b) = o.pointer(&format!("/calculation/{axis}")) else { continue };
                let value =
                    b.get("value").and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok())));
                match (text(b, "mode").as_deref(), value) {
                    (Some("count") | None, Some(n)) => {
                        out.insert(axis.into(), json!(n.clamp(2, max)));
                    }
                    (Some("size"), Some(_)) => sized = true,
                    _ => {}
                }
                if b.pointer("/scale/type").and_then(Value::as_str).is_some_and(|s| s == "log") {
                    sized = true;
                }
            }
            if sized {
                notes.push(note(
                    "heatmap_buckets",
                    "bucket sizes and log buckets are not taken over; the heatmap uses bucket counts",
                ));
            }
        }
        let color_mode = o.pointer("/color/mode").and_then(Value::as_str);
        if o.pointer("/color/scale").and_then(Value::as_str) == Some("exponential") {
            out.insert("scale".into(), json!("sqrt"));
            let exponent = o.pointer("/color/exponent").and_then(Value::as_f64).unwrap_or(0.5);
            if (exponent - 0.5).abs() > 0.05 {
                notes.push(note("heatmap_scale", "the heatmap's colour scale became the square root one"));
            }
        }
        let scheme = match color_mode {
            Some("opacity") => Some("opacity".to_string()),
            Some("scheme") => text(o.get("color").unwrap_or(&Value::Null), "scheme"),
            _ => None,
        };
        if let Some(scheme) = scheme {
            notes.push(
                note("heatmap_colors", format!("the colours {scheme} became Kalzit's heat colours"))
                    .with("scheme", scheme),
            );
        }
    }

    fn panel_id(&mut self, panel: &Value, index: usize) -> String {
        let base =
            panel.get("id").and_then(Value::as_i64).map_or_else(|| format!("panel-{index}"), |id| format!("p{id}"));
        let mut id = base.clone();
        let mut n = 2;
        while !self.panel_ids.insert(id.clone()) {
            id = format!("{base}-{n}");
            n += 1;
        }
        id
    }

    /// The small text panel left where a skipped panel was (owner decision D7): it names what was
    /// not imported and points to the report.
    fn placeholder(
        &mut self,
        panel: &Value,
        index: usize,
        grid: (i64, i64, i64, i64),
        row_id: Option<&str>,
        title: &str,
        grafana_type: &str,
    ) -> Value {
        let (x, y, w, h) = grid;
        let w = w.clamp(1, 24);
        let x = x.clamp(0, 24 - w);
        let kind = if grafana_type.is_empty() { "?" } else { grafana_type };
        // The title and type are the file's: Markdown in them shows as text.
        let plain = |s: &str| -> String {
            s.chars()
                .filter(|c| !c.is_control())
                .flat_map(|c| {
                    let escape = matches!(c, '\\' | '`' | '*' | '_' | '[' | ']' | '<' | '>' | '#' | '|' | '!');
                    escape.then_some('\\').into_iter().chain(std::iter::once(c))
                })
                .collect()
        };
        let content = self.options.placeholder.replace("{title}", &plain(title)).replace("{type}", &plain(kind));
        let mut out = json!({
            "id": self.panel_id(panel, index),
            "type": "text",
            "title": truncate(title, model::MAX_TITLE_CHARS),
            "grid": { "x": x, "y": y.clamp(0, 10_000), "w": w, "h": h.clamp(1, 200) },
            "targets": [],
            "options": { "mode": "markdown", "content": truncate(&content, 2000) },
            "fieldConfig": {},
        });
        if let Some(row) = row_id {
            out["rowId"] = json!(row);
        }
        out
    }

    /// A panel, a placeholder for a skipped one (`Err`), or `None` when nothing stays in its
    /// place. `grid` is the place already worked out.
    fn panel(
        &mut self,
        panel: &Value,
        index: usize,
        grid: (i64, i64, i64, i64),
        row_id: Option<&str>,
    ) -> Option<Value> {
        // A dashboard holds at most `MAX_IMPORT_PANELS`; the rest is counted, not converted.
        if self.panels_seen >= MAX_IMPORT_PANELS {
            self.panels_left_out += 1;
            return None;
        }
        self.panels_seen += 1;
        let title_text = text(panel, "title").unwrap_or_default();
        let id_text = panel.get("id").map_or_else(|| index.to_string(), ToString::to_string);
        let item_name =
            |title: &str| named(format!("panel {id_text} \"{title}\""), truncate(title, model::MAX_TITLE_CHARS));
        let name = item_name(&title_text);
        let mut notes = Vec::new();
        // A library panel: its model when the file carries it (`__elements` of an export for
        // another instance), as a normal panel with a note (owner decision D3).
        let resolved;
        let panel = match panel.get("libraryPanel") {
            Some(reference) => {
                let uid = text(reference, "uid").unwrap_or_default();
                let lib_name = text(reference, "name").unwrap_or_else(|| uid.clone());
                let size = self.library.get(&uid).map_or(0, |(_, size)| *size);
                if self.expanded_bytes.saturating_add(size) > MAX_EXPANDED_BYTES {
                    self.panels_left_out += 1;
                    return None;
                }
                self.expanded_bytes += size;
                let Some(model) = self.library.get(&uid).map(|(model, _)| model.clone()) else {
                    self.report.add(
                        ItemKind::Panel,
                        name,
                        vec![
                            note(
                                "library_panel",
                                format!("the library panel {lib_name} is not in the file; export the dashboard with \"Export for sharing externally\" to include it"),
                            )
                            .with("name", &lib_name),
                        ],
                        true,
                    );
                    return Some(self.placeholder(panel, index, grid, row_id, &title_text, "library"));
                };
                let mut merged = model;
                for key in ["id", "gridPos", "title", "repeat", "repeatDirection", "maxPerRow"] {
                    if let Some(v) =
                        panel.get(key).filter(|v| key != "title" || v.as_str().is_some_and(|t| !t.is_empty()))
                    {
                        merged[key] = v.clone();
                    }
                }
                if let Some(m) = merged.as_object_mut() {
                    m.remove("libraryPanel");
                }
                notes.push(
                    note("library_panel_converted", format!("the library panel {lib_name} became a normal panel"))
                        .with("name", &lib_name),
                );
                resolved = merged;
                &resolved
            }
            None => panel,
        };
        // A library panel's reference often has no title of its own: the model's names it.
        let title_text = text(panel, "title").unwrap_or(title_text);
        let name = if panel.get("title").is_some() { item_name(&title_text) } else { name };
        let grafana_type = text(panel, "type").unwrap_or_default();
        // The old graph and singlestat keep their display settings elsewhere (GI-22).
        let migrated;
        let panel = if matches!(grafana_type.as_str(), "graph" | "singlestat" | "grafana-singlestat-panel") {
            migrated = old_panel(panel, &mut notes);
            &migrated
        } else {
            panel
        };
        let kind = match grafana_type.as_str() {
            "timeseries" => "timeseries",
            "graph" => {
                notes.push(note("graph_panel", "the old graph panel became a time series"));
                "timeseries"
            }
            "stat" => "stat",
            "singlestat" | "grafana-singlestat-panel" => {
                notes.push(note("singlestat_panel", "the old singlestat panel became a stat panel"));
                "stat"
            }
            "gauge" => "gauge",
            "bargauge" => "bargauge",
            "table" => "table",
            "table-old" => {
                notes
                    .push(note("table_panel", "the old table panel became a table; its column styles are not carried"));
                "table"
            }
            "piechart" => "piechart",
            "grafana-piechart-panel" => {
                notes.push(note("piechart_panel", "the pie chart plugin became the pie chart panel"));
                "piechart"
            }
            "barchart" => "bar",
            "heatmap" => "heatmap",
            "histogram" => "histogram",
            "xychart" => "xy",
            "trend" => "trend",
            "state-timeline" => "state-timeline",
            "status-history" => "status-history",
            "text" => "text",
            "nodeGraph" => {
                notes.push(note("node_graph", "the node graph became a network panel; it needs a graph-shaped result"));
                "network"
            }
            "geomap" => "map",
            "logs" => {
                let o = panel.get("options").cloned().unwrap_or(Value::Null);
                let set: Vec<&str> = ["showTime", "wrapLogMessage", "sortOrder", "dedupStrategy", "prettifyLogMessage"]
                    .into_iter()
                    .filter(|k| o.get(*k).is_some_and(|v| !v.is_null() && v != &json!(false) && v != &json!("none")))
                    .collect();
                if !set.is_empty() {
                    notes.push(
                        note(
                            "logs_options",
                            format!("the logs panel became a documents panel; {} are not carried", set.join(", ")),
                        )
                        .with("options", set.join(", ")),
                    );
                }
                "documents"
            }
            "traces" => "trace",
            other => {
                let why = if other.is_empty() {
                    note("panel_no_type", "the panel has no type")
                } else {
                    note("panel_type", format!("Kalzit has no counterpart of the panel type {other}"))
                        .with("type", other)
                };
                self.report.add(ItemKind::Panel, name, vec![why], true);
                return Some(self.placeholder(panel, index, grid, row_id, &title_text, other));
            }
        };
        let title = truncate(&title_text, model::MAX_TITLE_CHARS);
        let found = if kind == "text" { Targets::default() } else { self.targets(panel, &title) };
        if kind != "text" && found.queries.is_empty() {
            self.report.add(ItemKind::Panel, name, vec![note("no_queries", "no query of it could be converted")], true);
            return Some(self.placeholder(panel, index, grid, row_id, &title_text, &grafana_type));
        }
        // A panel that lost some of its queries shows fewer series than in Grafana (GI-38).
        if !found.skipped.is_empty() {
            let ids = found.skipped.join(", ");
            notes.push(
                note("query_skipped", format!("the queries {ids} were left out; the report says why"))
                    .with("refIds", &ids),
            );
        }
        let (targets, legends) = (found.queries, found.legends);
        let (mut x, y, mut w, mut h) = grid;
        if !(1..=24).contains(&w) || x < 0 || x + w > 24 || !(1..=200).contains(&h) {
            w = w.clamp(1, 24);
            x = x.clamp(0, 24 - w);
            h = h.clamp(1, 200);
            notes.push(note("grid_fitted", "its place was fitted into the 24 columns"));
        }
        let options = Self::options(kind, panel, &legends, &mut notes);
        let ref_ids: Vec<String> = targets.iter().filter_map(|t| t["refId"].as_str().map(str::to_string)).collect();
        let refs: BTreeSet<&str> = ref_ids.iter().map(String::as_str).collect();
        let mut steps: Vec<Value> = Vec::new();
        for (i, mut step) in found.steps.into_iter().enumerate() {
            step["id"] = json!(format!("q{}", i + 1));
            if crate::analysis::check_steps(std::slice::from_ref(&step), &refs, "transformations").is_ok() {
                steps.push(step);
            }
        }
        steps.extend(steps_of(panel, &ref_ids, &mut notes));
        // An organize step taken over renames the fields itself, so overrides match the new names
        // as in Grafana; without it, its names become display names on the fields' own names.
        let renamed = if steps.iter().any(|s| s["type"] == "organize") {
            BTreeMap::new()
        } else {
            let transformations = panel.get("transformations").and_then(Value::as_array).cloned().unwrap_or_default();
            fields::renames(&transformations)
        };
        let field_config = Self::field_config(kind, panel, &renamed, &mut notes);
        let id = self.panel_id(panel, index);
        let mut out = json!({
            "id": id,
            "type": kind,
            "title": title,
            "grid": { "x": x, "y": y.clamp(0, 10_000), "w": w, "h": h },
            "targets": targets,
            "options": options,
            "fieldConfig": field_config,
        });
        if let Some(row) = row_id {
            out["rowId"] = json!(row);
        }
        if !steps.is_empty() {
            out["transformations"] = json!(steps);
        }
        if let Some(d) = text(panel, "description") {
            let d: String = d
                .chars()
                .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
                .take(model::MAX_DESCRIPTION_CHARS)
                .collect();
            if !d.trim().is_empty() {
                out["description"] = json!(d);
            }
        }
        if panel.get("transparent").and_then(Value::as_bool) == Some(true) {
            out["transparent"] = json!(true);
        }
        if let Some(raw) = text(panel, "timeFrom") {
            // `now/d` ("today so far") is `now-0d/d` here; a bare length counts back from now.
            let from = match raw.strip_prefix("now/") {
                Some(unit) => format!("now-0{unit}/{unit}"),
                None if raw.starts_with("now") => raw.clone(),
                None => format!("now-{raw}"),
            };
            if from.starts_with("now-") && from.len() < 30 && model::is_time(&from) {
                out["timeFrom"] = json!(from);
            } else {
                notes.push(
                    note("time_from", format!("the panel time {raw} is not a range back from now and was dropped"))
                        .with("from", &raw),
                );
            }
        }
        if let Some(shift) = text(panel, "timeShift") {
            if model::is_duration(&shift) {
                out["timeShift"] = json!(shift);
            } else {
                notes.push(
                    note("time_shift", format!("the time shift {shift} is not a plain length and was dropped"))
                        .with("shift", &shift),
                );
            }
        }
        // Query options: the points per series, the smallest interval (">30s" reads as "30s"),
        // the cache time (seconds without a unit) and whether the header hides its time note.
        if let Some(points) = panel.get("maxDataPoints").and_then(Value::as_u64)
            && let Ok(points) = u32::try_from(points)
            && (1..=model::MAX_PANEL_DATA_POINTS).contains(&points)
        {
            out["maxDataPoints"] = json!(points);
        }
        if let Some(interval) = text(panel, "interval").filter(|i| !i.starts_with('$')) {
            let plain = interval.trim_start_matches('>').to_string();
            if model::fixed_duration_ms(&plain).is_some_and(|ms| ms <= model::MAX_MIN_INTERVAL_MS) {
                out["minInterval"] = json!(plain);
            } else {
                notes.push(
                    note(
                        "min_interval",
                        format!("the smallest interval {interval} is not a plain length and was dropped"),
                    )
                    .with("interval", &interval),
                );
            }
        }
        if let Some(timeout) = text(panel, "cacheTimeout") {
            let plain =
                if timeout.chars().all(|c| c.is_ascii_digit()) { format!("{timeout}s") } else { timeout.clone() };
            if model::fixed_duration_ms(&plain).is_some_and(|ms| ms <= crate::datasources::cache::MAX_TTL_SECS * 1000) {
                out["cacheTimeout"] = json!(plain);
            }
        }
        if panel.get("hideTimeOverride").and_then(Value::as_bool) == Some(true) {
            out["hideTimeNote"] = json!(true);
        }
        if let Some(repeat) = text(panel, "repeat") {
            if self.variables.get(&repeat) == Some(&true) && row_id.is_none_or(|_| true) {
                let direction =
                    if text(panel, "repeatDirection").as_deref() == Some("v") { "vertical" } else { "horizontal" };
                let mut r = json!({ "variable": repeat, "direction": direction });
                if let Some(n) = panel.get("maxPerRow").and_then(Value::as_u64).filter(|n| (1..=24).contains(n)) {
                    r["maxPerRow"] = json!(n);
                }
                out["repeat"] = r;
            } else {
                notes.push(repeat_dropped(&repeat));
            }
        }
        let mut links = Vec::new();
        let raw_links = panel.get("links").and_then(Value::as_array).cloned().unwrap_or_default();
        if raw_links.len() > 20 {
            notes.push(
                note("panel_links_capped", format!("{} links past the first 20 were left out", raw_links.len() - 20))
                    .with("count", raw_links.len() - 20)
                    .with("max", 20),
            );
        }
        let mut unknown_link_variables = BTreeSet::new();
        for link in raw_links.iter().take(20) {
            let Some(url) = text(link, "url") else { continue };
            let url = relative_dashboard_url(&url);
            // A link without a title shows its address, as in Grafana.
            let title = text(link, "title").unwrap_or_else(|| url.clone());
            if model::check_url("url", &url).is_ok() {
                // Grafana's data link variables name a clicked value; a panel link here sits in
                // the header and fills in only dashboard variables and the time range.
                unknown_link_variables.extend(link_variables(&format!("{title} {url}")));
                links.push(json!({ "title": truncate(&title, 200), "url": url, "newTab": link.get("targetBlank").and_then(Value::as_bool).unwrap_or(false) }));
            } else {
                notes.push(
                    note(
                        "panel_link",
                        format!("the link {title} was dropped: its address is not http, https, mailto or a path"),
                    )
                    .with("title", &title),
                );
            }
        }
        if let Some(n) = untitled_links(&raw_links[..raw_links.len().min(20)]) {
            notes.push(n);
        }
        if !unknown_link_variables.is_empty() {
            notes.push(link_variables_note(&unknown_link_variables));
        }
        if !links.is_empty() {
            out["links"] = json!(links);
        }
        // A panel whose options fail Kalzit's checks keeps the defaults rather than failing.
        if let Err(e) = crate::dashboards::panel_options::check(kind, &out["options"], &out["fieldConfig"]) {
            notes.push(options_default(&e));
            out["options"] = if kind == "text" { json!({ "content": "" }) } else { json!({}) };
            out["fieldConfig"] = json!({});
        }
        self.report.add(ItemKind::Panel, name, notes, false);
        Some(out)
    }

    /// The source a variable's or annotation's query goes to: a data source variable stands for
    /// its default there (those fields take no `$name`), Grafana's own sources say so.
    fn fixed_source(&self, source: &SourceRef) -> Result<SourceTarget, ImportNote> {
        if source.special {
            return Err(note(
                "grafana_source",
                format!("{} is Grafana's own; it has no Kalzit counterpart", source.label),
            )
            .with("source", &source.label));
        }
        if let Some(name) = &source.variable
            && let Some(v) = self.source_variables.get(name)
        {
            return Ok(v.clone());
        }
        self.target_of(source).cloned().ok_or_else(|| source.no_mapping())
    }

    fn variable(&mut self, v: &Value) -> Option<Value> {
        let name = text(v, "name").unwrap_or_default();
        let label = named(format!("variable {name}"), name.clone());
        let kind = text(v, "type").unwrap_or_default();
        let valid = !name.is_empty()
            && name.len() <= 64
            && name.chars().next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
        if !valid {
            self.report.add(
                ItemKind::Variable,
                label,
                vec![note("variable_name", "its name is not a Kalzit variable name (letters, digits, _)")],
                true,
            );
            return None;
        }
        if self.variables.contains_key(&name) {
            self.report.add(ItemKind::Variable, label, vec![note("variable_twice", "the name is used twice")], true);
            return None;
        }
        let mut notes = Vec::new();
        let multi = v.get("multi").and_then(Value::as_bool) == Some(true);
        let query_text = match v.get("query") {
            Some(Value::String(s)) => Some(self.filled_inputs(s)),
            Some(Value::Object(o)) => o.get("query").and_then(Value::as_str).map(String::from),
            _ => None,
        };
        let current =
            v.get("current").and_then(|c| c.get("value")).cloned().filter(|c| !c.is_null() && c.as_str() != Some(""));
        let mut out = json!({ "name": name });
        if let Some(l) = text(v, "label") {
            out["label"] = json!(truncate(&l, 200));
        }
        match kind.as_str() {
            "query" => {
                let source = source_ref(v.get("datasource"), &self.inputs);
                let target = match self.fixed_source(&source) {
                    Ok(target) => target,
                    Err(why) => {
                        self.report.add(ItemKind::Variable, label, vec![why], true);
                        return None;
                    }
                };
                // Grafana 10+ keeps some sources' variable queries as objects (GI-15).
                let object = v.get("query").filter(|q| q.is_object());
                if let Some(obj) = object
                    && (obj.get("find").is_some() || query_text.is_none())
                {
                    match object_variable_query(&target.kind, obj, v) {
                        Ok(query) => {
                            out["type"] = json!("query");
                            out["datasourceId"] = json!(target.id);
                            out["query"] = query;
                            query_options(v, &mut out, &mut notes);
                        }
                        Err(why) => {
                            self.report.add(ItemKind::Variable, label, vec![why], true);
                            return None;
                        }
                    }
                } else {
                    let Some(q) = query_text else {
                        self.report.add(
                            ItemKind::Variable,
                            label,
                            vec![note("variable_no_query", "it has no query")],
                            true,
                        );
                        return None;
                    };
                    let helper = ["label_values(", "label_names(", "metrics(", "query_result("]
                        .iter()
                        .find(|h| q.trim_start().starts_with(**h));
                    // Prometheus sources take the helpers as Kalzit's own helper queries.
                    if helper.is_some() && target.kind == "prometheus" {
                        match prometheus_helper(&plain_variables(&q, &mut notes)) {
                            Ok(query) => {
                                out["type"] = json!("query");
                                out["datasourceId"] = json!(target.id);
                                out["query"] = query;
                                query_options(v, &mut out, &mut notes);
                            }
                            Err(why) => {
                                self.report.add(ItemKind::Variable, label, vec![why], true);
                                return None;
                            }
                        }
                    } else if let Some(helper) = helper {
                        self.report.add(
                            ItemKind::Variable,
                            label,
                            vec![
                                note(
                                    "variable_helper",
                                    format!("Grafana's {helper}) helper has no Kalzit counterpart"),
                                )
                                .with("helper", format!("{helper})")),
                            ],
                            true,
                        );
                        return None;
                    } else {
                        let query = match self.query(
                            &target.kind,
                            &json!({ "expr": q, "rawSql": q, "query": q }),
                            &mut notes,
                        ) {
                            Ok(q) => q,
                            Err(why) => {
                                self.report.add(ItemKind::Variable, label, vec![why], true);
                                return None;
                            }
                        };
                        notes.retain(|n| n.code != "legend_format");
                        out["type"] = json!("query");
                        out["datasourceId"] = json!(target.id);
                        out["query"] = query;
                        query_options(v, &mut out, &mut notes);
                    }
                }
            }
            "custom" if switch_pair(query_text.as_deref(), v).is_some() => {
                let (on, off) = switch_pair(query_text.as_deref(), v).unwrap_or_default();
                let current = current.as_ref().and_then(Value::as_str).filter(|c| *c == on || *c == off);
                notes.push(
                    note("variable_custom_switch", format!("the two values {on} and {off} became a switch"))
                        .with("on", &on)
                        .with("off", &off),
                );
                out["type"] = json!("switch");
                out["current"] = json!(current.unwrap_or(&off));
                out["onValue"] = json!(on);
                out["offValue"] = json!(off);
            }
            "datasource" => match self.datasource_variable(v, multi, &mut notes) {
                Ok(fields) => {
                    if let (Some(kind), Some(id)) = (fields["datasourceKind"].as_str(), fields["current"].as_str()) {
                        self.source_variables
                            .insert(name.clone(), SourceTarget { id: id.to_string(), kind: kind.to_string() });
                    }
                    merge(&mut out, fields)
                }
                Err(why) => {
                    self.report.add(ItemKind::Variable, label, vec![why], true);
                    return None;
                }
            },
            "adhoc" => match self.adhoc_variable(v, &mut notes) {
                Ok(fields) => merge(&mut out, fields),
                Err(why) => {
                    self.report.add(ItemKind::Variable, label, vec![why], true);
                    return None;
                }
            },
            "custom" => {
                let mut options: Vec<Value> = Vec::new();
                if let Some(q) = &query_text {
                    // `a\,b` is one value with a comma in it.
                    for part in split_unescaped(q).iter().map(|p| p.trim()).filter(|p| !p.is_empty()) {
                        match part.split_once(" : ") {
                            Some((label, value)) => {
                                options.push(json!({ "value": value.trim(), "label": label.trim() }))
                            }
                            None => options.push(json!(part)),
                        }
                    }
                }
                out["type"] = json!("custom");
                out["options"] = json!(options);
            }
            "constant" => {
                out["type"] = json!("constant");
                out["current"] = json!(query_text.unwrap_or_default());
            }
            "textbox" => {
                out["type"] = json!("textbox");
                if let Some(q) = &query_text {
                    out["current"] = json!(q);
                }
            }
            "interval" => {
                let options: Vec<String> = query_text
                    .unwrap_or_default()
                    .split(',')
                    .map(str::trim)
                    .filter(|p| !p.is_empty())
                    .map(String::from)
                    .collect();
                if v.get("auto").and_then(Value::as_bool) == Some(true) {
                    notes.push(note("auto_interval", "the automatic interval option is not carried"));
                }
                out["type"] = json!("interval");
                out["options"] = json!(options);
            }
            other => {
                let why = note("variable_type", format!("Kalzit has no counterpart of the variable type {other}"))
                    .with("type", other);
                self.report.add(ItemKind::Variable, label, vec![why], true);
                return None;
            }
        }
        let multi_ok = matches!(out["type"].as_str(), Some("query" | "custom"));
        let include_all = multi_ok && v.get("includeAll").and_then(Value::as_bool) == Some(true);
        // Grafana repeats over a single-value variable with "All" (every value then); Kalzit's
        // repeats need a multi-value variable, so it becomes one and the repeat carries over.
        let for_repeat = !multi && include_all && self.repeated.contains(&name);
        if for_repeat {
            notes.push(
                note(
                    "variable_multi_for_repeat",
                    "it takes several values in Kalzit, so the panels that repeat over it keep repeating",
                )
                .with("variable", &name),
            );
        }
        let multi = multi || for_repeat;
        if multi && multi_ok {
            out["multi"] = json!(true);
        }
        if include_all {
            out["includeAll"] = json!(true);
            match text(v, "allValue") {
                Some(all) if all.chars().count() <= MAX_VARIABLE_TEXT_CHARS && !all.chars().any(char::is_control) => {
                    out["allValue"] = json!(all);
                }
                Some(_) => notes.push(note("all_value_dropped", "the custom value for \"All\" is too long")),
                None => {}
            }
        }
        let allow_custom = multi_ok && v.get("allowCustomValue").and_then(Value::as_bool) == Some(true);
        if allow_custom {
            out["allowCustom"] = json!(true);
        }
        if matches!(out["type"].as_str(), Some("query" | "custom" | "interval"))
            && let Some(c) = current
        {
            let all =
                c.as_str() == Some(ALL) || c.as_array().is_some_and(|a| a.iter().any(|x| x.as_str() == Some(ALL)));
            if all {
                if include_all {
                    out["current"] = json!(ALL);
                }
            } else if let Some(current) = self.checked_current(&out, c, allow_custom, &mut notes) {
                out["current"] = current;
            }
        }
        // Kalzit's variables have no description (GI-29).
        if text(v, "description").is_some() {
            notes.push(note("variable_description", "its description is not taken over"));
        }
        // Hidden in Grafana: the label (1) or the whole variable (2) (owner decision D4).
        match v.get("hide") {
            Some(h) if h.as_i64() == Some(1) || h.as_str() == Some("hideLabel") => out["hide"] = json!("label"),
            Some(h) if h.as_i64() == Some(2) || h.as_str() == Some("hideVariable") => out["hide"] = json!("variable"),
            _ => {}
        }
        // Values the PromQL and LogQL expanders may take outside quoted label values.
        let values: Option<Vec<String>> = match out["type"].as_str() {
            Some("constant") => out["current"].as_str().map(|s| vec![s.to_string()]),
            Some("interval") => Some(option_texts(&out["options"])),
            Some("custom") if !allow_custom => Some(option_texts(&out["options"])),
            _ => None,
        };
        // A list (several values, or "All") never stands outside quotes in PromQL or LogQL.
        let list = multi_ok && (multi || include_all);
        if let Some(values) = values.filter(|_| !list) {
            self.checked_values.insert(name.clone(), values);
        }
        if list {
            self.lists.insert(name.clone());
        }
        self.variables.insert(name, multi && multi_ok);
        self.report.add(ItemKind::Variable, label, notes, false);
        Some(out)
    }

    /// The stored current value when the variable offers it: always for query variables (their
    /// options are read when the dashboard opens) and those that take typed values; for custom
    /// and interval variables only values among their options, else the first option with a
    /// note (GI-37: one invalid value makes the dashboard's queries fail). Grafana's automatic
    /// interval (`$__auto_interval_x`) is never copied.
    fn checked_current(
        &self,
        out: &Value,
        current: Value,
        allow_custom: bool,
        notes: &mut Vec<ImportNote>,
    ) -> Option<Value> {
        let kind = out["type"].as_str().unwrap_or_default();
        if kind == "query" || (kind == "custom" && allow_custom) {
            return Some(current);
        }
        let options = option_texts(&out["options"]);
        let picked: Vec<String> = match &current {
            Value::Array(items) => {
                items.iter().map(|v| v.as_str().map_or_else(|| v.to_string(), String::from)).collect()
            }
            Value::String(s) => vec![s.clone()],
            other => vec![other.to_string()],
        };
        if !picked.is_empty() && picked.iter().all(|p| options.contains(p)) {
            return Some(current);
        }
        let first = options.first()?.clone();
        let auto = picked.iter().any(|p| p.starts_with("$__auto_interval"));
        if !auto {
            let shown = picked.join(",");
            notes.push(
                note(
                    "current_reset",
                    format!("its stored value {shown} is not one of its values; it starts with {first}"),
                )
                .with("value", &shown)
                .with("first", &first),
            );
        }
        Some(if out["multi"] == json!(true) { json!([first]) } else { json!(first) })
    }

    /// A text with the constant inputs of an external export (`${VAR_SITE}`) filled in.
    fn filled_inputs(&self, text: &str) -> String {
        let mut out = text.to_string();
        for (name, value) in &self.constants {
            out = out.replace(&format!("${{{name}}}"), value);
        }
        out
    }

    /// A Grafana `datasource` variable: the kind it offers, the regex on names, and a default
    /// source of that kind among the mapped ones (its current pick when that maps).
    fn datasource_variable(&self, v: &Value, multi: bool, notes: &mut Vec<ImportNote>) -> Result<Value, ImportNote> {
        let plugin = text(v, "query").unwrap_or_default();
        let Some(kind) = kalzit_kind(&plugin) else {
            return Err(note(
                "variable_datasource_kind",
                format!("Kalzit has no data sources of the type {plugin} to pick from"),
            )
            .with("kind", &plugin));
        };
        let picked = v
            .get("current")
            .and_then(|c| c.get("value"))
            .and_then(Value::as_str)
            .map(|s| source_ref(Some(&Value::String(s.to_string())), &self.inputs));
        let default = picked
            .and_then(|r| self.target_of(&r).cloned())
            .filter(|t| t.kind == kind)
            .or_else(|| self.sources.values().find(|t| t.kind == kind).cloned());
        let Some(default) = default else {
            return Err(note(
                "variable_datasource_no_source",
                format!("no mapped data source of the type {kind} can be its default"),
            )
            .with("kind", kind));
        };
        if multi {
            notes.push(note("variable_datasource_multi", "it picks one data source; several at once are not carried"));
        }
        let mut out = json!({ "type": "datasource", "datasourceKind": kind, "current": default.id });
        query_options(&json!({ "regex": v.get("regex").cloned().unwrap_or(Value::Null) }), &mut out, notes);
        Ok(out)
    }

    /// A Grafana `adhoc` variable: the mapped source, if its kind can apply filters, and the
    /// filters it opens with, as far as Kalzit has their comparison.
    fn adhoc_variable(&mut self, v: &Value, notes: &mut Vec<ImportNote>) -> Result<Value, ImportNote> {
        let source = source_ref(v.get("datasource"), &self.inputs);
        let target = self.fixed_source(&source)?;
        let operators = adhoc_operators(&target.kind);
        if operators.is_empty() {
            return Err(note(
                "variable_adhoc_kind",
                format!("data sources of the type {} cannot apply ad hoc filters", target.kind),
            )
            .with("kind", &target.kind));
        }
        let mut filters = Vec::new();
        let mut dropped = 0usize;
        for f in v.get("filters").and_then(Value::as_array).into_iter().flatten() {
            let key = text(f, "key").unwrap_or_default();
            let operator = text(f, "operator").unwrap_or_default();
            let value = match f.get("value") {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Number(n)) => n.to_string(),
                _ => String::new(),
            };
            let candidate: Result<AdhocFilter, _> =
                serde_json::from_value(json!({ "key": key.trim(), "operator": operator, "value": value }));
            // Only comparisons the source applies, in a form the server takes, within the
            // dashboard's 20 over all its ad hoc variables.
            match candidate {
                Ok(filter)
                    if filters.len() < self.adhoc_filters_left
                        && operators.contains(&filter.operator)
                        && crate::shapes::check_filters(std::slice::from_ref(&filter)).is_ok() =>
                {
                    filters.push(filter)
                }
                _ => dropped += 1,
            }
        }
        self.adhoc_filters_left -= filters.len();
        if dropped > 0 {
            notes.push(
                note(
                    "variable_adhoc_filters",
                    format!(
                        "{dropped} filters were left out: a comparison the source does not apply, a form \
                         Kalzit does not take, or more than {MAX_ADHOC_FILTERS} in the dashboard"
                    ),
                )
                .with("count", dropped)
                .with("max", MAX_ADHOC_FILTERS),
            );
        }
        let mut out = json!({ "type": "adhoc", "datasourceId": target.id });
        if !filters.is_empty() {
            out["current"] = json!(filters);
        }
        Ok(out)
    }

    fn annotation(&mut self, a: &Value, index: usize) -> Option<Value> {
        let own_name = text(a, "name");
        // An annotation without a name keeps a numbered one in the model and on the command line;
        // its title stays empty, which the UI words in its language.
        let name = own_name.clone().unwrap_or_else(|| format!("annotation {}", index + 1));
        let label = named(format!("annotation {name}"), own_name.unwrap_or_default());
        if a.get("builtIn").and_then(Value::as_i64) == Some(1) {
            self.report.add(
                ItemKind::Annotation,
                label,
                vec![note("builtin_annotations", "Grafana's built-in annotations stay in Grafana")],
                true,
            );
            return None;
        }
        let source = source_ref(a.get("datasource"), &self.inputs);
        let target = match self.fixed_source(&source) {
            Ok(target) => target,
            Err(why) => {
                self.report.add(ItemKind::Annotation, label, vec![why], true);
                return None;
            }
        };
        let mut notes = Vec::new();
        let raw = a.get("target").cloned().filter(Value::is_object).unwrap_or_else(|| a.clone());
        let mut raw = raw;
        if raw.get("rawSql").is_none()
            && let Some(q) = text(a, "rawQuery")
        {
            raw["rawSql"] = json!(q);
        }
        match self.query(&target.kind, &raw, &mut notes) {
            Ok(query) => {
                let mut out = json!({
                    "id": format!("annotation-{}", index + 1),
                    "name": truncate(&name, 200),
                    "datasourceId": target.id,
                    "query": query,
                    "enabled": a.get("enable").and_then(Value::as_bool).unwrap_or(true),
                });
                // GI-31: the colour as the nearest entry of the chart palette; the options Kalzit's
                // annotation queries have no counterpart of are named.
                match text(a, "iconColor").map(|c| annotation_color(&c)) {
                    Some(Some(color)) => out["color"] = json!(color),
                    Some(None) => notes.push(note(
                        "annotation_color",
                        "its colour has no counterpart in the chart colours; it uses the annotation colour",
                    )),
                    None => {}
                }
                let mut options: Vec<&str> = Vec::new();
                // Prometheus and Loki take the step as their smallest step (`target_options`).
                let step_kept = matches!(target.kind.as_str(), "prometheus" | "loki");
                for key in ["titleFormat", "textFormat", "tagKeys", "step"]
                    .into_iter()
                    .filter(|k| !(step_kept && *k == "step"))
                {
                    if text(a, key).is_some() || raw.get(key).and_then(Value::as_str).is_some_and(|s| !s.is_empty()) {
                        options.push(key);
                    }
                }
                if a.pointer("/filter/ids").and_then(Value::as_array).is_some_and(|ids| !ids.is_empty()) {
                    options.push("filter");
                }
                if a.get("useValueForTime").and_then(Value::as_bool) == Some(true) {
                    options.push("useValueForTime");
                }
                if !options.is_empty() {
                    let list = options.join(", ");
                    notes.push(
                        note("annotation_options", format!("the annotation options {list} are not taken over"))
                            .with("options", list),
                    );
                }
                self.report.add(ItemKind::Annotation, label, notes, false);
                Some(out)
            }
            Err(why) => {
                self.report.add(ItemKind::Annotation, label, vec![why], true);
                None
            }
        }
    }

    fn link(&mut self, l: &Value) -> Option<Value> {
        let title = text(l, "title").unwrap_or_default();
        let label = named(format!("link {title}"), title.clone());
        let new_tab = l.get("targetBlank").and_then(Value::as_bool).unwrap_or(false);
        // Options Kalzit's header links have no counterpart of (GI-32): they open as they are.
        let mut options: Vec<&str> = Vec::new();
        for key in ["keepTime", "includeVars"] {
            if l.get(key).and_then(Value::as_bool) == Some(true) {
                options.push(key);
            }
        }
        if text(l, "tooltip").is_some() {
            options.push("tooltip");
        }
        let option_notes = |mut notes: Vec<ImportNote>| {
            if !options.is_empty() {
                let list = options.join(", ");
                notes.push(
                    note("link_options", format!("the link options {list} are not taken over")).with("options", list),
                );
            }
            notes
        };
        match text(l, "type").as_deref() {
            Some("dashboards") => {
                let tags: Vec<String> = l
                    .get("tags")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .map(String::from)
                    .collect();
                let Some(tag) = tags.first().filter(|t| t.chars().count() <= 50) else {
                    self.report.add(
                        ItemKind::Link,
                        label,
                        vec![note("link_no_tag", "a link to dashboards without a tag")],
                        true,
                    );
                    return None;
                };
                let notes = if tags.len() > 1 {
                    vec![note("link_first_tag", format!("only the first tag ({tag}) is kept")).with("tag", tag)]
                } else {
                    Vec::new()
                };
                self.report.add(ItemKind::Link, label, option_notes(notes), false);
                Some(json!({ "type": "dashboards", "tag": tag, "title": truncate(&title, 200), "newTab": new_tab }))
            }
            Some("link") => {
                let url = relative_dashboard_url(&text(l, "url").unwrap_or_default());
                if model::check_url("url", &url).is_err() {
                    self.report.add(
                        ItemKind::Link,
                        label,
                        vec![note("link_invalid", "it needs an http, https, mailto or path address")],
                        true,
                    );
                    return None;
                }
                let mut notes = Vec::new();
                // A link without a title shows its address, as in Grafana (GI-44).
                let title = if title.is_empty() {
                    notes.push(
                        note("link_untitled", "links without a title show their address as their title (1)")
                            .with("count", 1),
                    );
                    url.clone()
                } else {
                    title
                };
                let variables = link_variables(&format!("{title} {url}"));
                if !variables.is_empty() {
                    notes.push(link_variables_note(&variables));
                }
                self.report.add(ItemKind::Link, label, option_notes(notes), false);
                Some(json!({ "type": "url", "title": truncate(&title, 200), "url": url, "newTab": new_tab }))
            }
            other => {
                self.report.add(
                    ItemKind::Link,
                    label,
                    vec![
                        note("link_type", format!("links of type {} are not converted", other.unwrap_or("none")))
                            .with("type", other.unwrap_or("none")),
                    ],
                    true,
                );
                None
            }
        }
    }
}

/// The old graph and singlestat panels with their display settings moved where the current
/// panels keep them, as Grafana's own panel migration does (GI-22): the unit, decimals, min and
/// max, thresholds with their colours, value and range maps, the calculation, prefix and suffix,
/// and the legend. Settings that stay behind are named in one note. Set values of the current
/// form win.
fn old_panel(panel: &Value, notes: &mut Vec<ImportNote>) -> Value {
    let mut out = panel.clone();
    let grafana_type = text(panel, "type").unwrap_or_default();
    let mut defaults = panel.pointer("/fieldConfig/defaults").cloned().filter(Value::is_object).unwrap_or(json!({}));
    let mut options = panel.get("options").cloned().filter(Value::is_object).unwrap_or(json!({}));
    let set = |target: &mut Value, key: &str, value: Value| {
        if target.get(key).is_none_or(Value::is_null) && !value.is_null() {
            target[key] = value;
        }
    };
    let number = |v: Option<&Value>| -> Value {
        match v.and_then(|v| v.as_f64().or_else(|| v.as_str()?.trim().parse().ok())) {
            Some(n) if n.is_finite() => json!(n),
            _ => Value::Null,
        }
    };
    let mut left_behind: Vec<&str> = Vec::new();
    if grafana_type == "graph" {
        let axis = panel.pointer("/yaxes/0").cloned().unwrap_or(Value::Null);
        // Before `yaxes` (schema 13 and older): `y_formats` and `grid.leftMin`/`leftMax`.
        let format =
            text(&axis, "format").or_else(|| panel.pointer("/y_formats/0").and_then(|f| f.as_str().map(String::from)));
        if let Some(unit) = format.filter(|f| f != "short" && f != "none") {
            set(&mut defaults, "unit", json!(unit));
        }
        set(&mut defaults, "min", number(axis.get("min").or_else(|| panel.pointer("/grid/leftMin"))));
        set(&mut defaults, "max", number(axis.get("max").or_else(|| panel.pointer("/grid/leftMax"))));
        set(&mut defaults, "decimals", number(axis.get("decimals").or_else(|| panel.get("decimals"))));
        if let Some(legend) = panel.get("legend").filter(|l| l.is_object())
            && options.get("legend").is_none()
        {
            let shown = legend.get("show").and_then(Value::as_bool) != Some(false);
            let table = legend.get("alignAsTable").and_then(Value::as_bool) == Some(true);
            let right = legend.get("rightSide").and_then(Value::as_bool) == Some(true);
            let mut calcs = Vec::new();
            if legend.get("values").and_then(Value::as_bool) == Some(true) {
                for (key, calc) in
                    [("current", "lastNotNull"), ("avg", "mean"), ("min", "min"), ("max", "max"), ("total", "sum")]
                {
                    if legend.get(key).and_then(Value::as_bool) == Some(true) {
                        calcs.push(calc);
                    }
                }
            }
            options["legend"] = json!({
                "showLegend": shown,
                "displayMode": if table { "table" } else { "list" },
                "placement": if right { "right" } else { "bottom" },
                "calcs": calcs,
            });
        }
        if let Some(shared) = panel.pointer("/tooltip/shared").and_then(Value::as_bool)
            && options.get("tooltip").is_none()
        {
            options["tooltip"] = json!({ "mode": if shared { "multi" } else { "single" } });
        }
        for key in ["bars", "points", "stack", "percentage", "steppedLine"] {
            if panel.get(key).and_then(Value::as_bool) == Some(true) {
                left_behind.push(key);
            }
        }
        for key in ["seriesOverrides", "thresholds", "aliasColors"] {
            let used = match panel.get(key) {
                Some(Value::Array(a)) => !a.is_empty(),
                Some(Value::Object(o)) => !o.is_empty(),
                _ => false,
            };
            if used {
                left_behind.push(key);
            }
        }
    } else {
        if let Some(unit) = text(panel, "format").filter(|f| f != "none") {
            set(&mut defaults, "unit", json!(unit));
        }
        set(&mut defaults, "decimals", number(panel.get("decimals")));
        // `"50,80"` with three colours: the base colour, then one per threshold. Without its own
        // colours the panel used Grafana's: red, orange, green.
        let mut colors: Vec<String> = panel
            .get("colors")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|c| c.as_str())
            .map(String::from)
            .collect();
        if colors.is_empty() {
            colors = ["rgba(245, 54, 54, 0.9)", "rgba(237, 129, 40, 0.89)", "rgba(50, 172, 45, 0.97)"]
                .map(String::from)
                .to_vec();
        }
        let limits: Vec<f64> = match panel.get("thresholds") {
            Some(Value::String(s)) => s.split(',').filter_map(|p| p.trim().parse().ok()).collect(),
            _ => Vec::new(),
        };
        if !limits.is_empty() && colors.len() > limits.len() && defaults.get("thresholds").is_none() {
            let mut steps = vec![json!({ "color": colors[0], "value": null })];
            for (limit, color) in limits.iter().zip(&colors[1..]) {
                steps.push(json!({ "color": color, "value": limit }));
            }
            defaults["thresholds"] = json!({ "mode": "absolute", "steps": steps });
        }
        let mut maps = Vec::new();
        for m in panel.get("valueMaps").and_then(Value::as_array).into_iter().flatten() {
            if let (Some(value), Some(text_value)) = (m.get("value"), m.get("text")) {
                maps.push(json!({ "type": 1, "value": value, "text": text_value }));
            }
        }
        for m in panel.get("rangeMaps").and_then(Value::as_array).into_iter().flatten() {
            if let Some(text_value) = m.get("text") {
                maps.push(json!({ "type": 2, "from": m.get("from"), "to": m.get("to"), "text": text_value }));
            }
        }
        if !maps.is_empty() && defaults.get("mappings").is_none() {
            defaults["mappings"] = json!(maps);
        }
        let value_name = text(panel, "valueName");
        let calc = match value_name.as_deref() {
            Some("avg") => Some("mean"),
            Some("current") => Some("lastNotNull"),
            Some("total") => Some("sum"),
            Some(c @ ("min" | "max" | "first" | "delta" | "diff" | "range" | "last_time" | "name")) => Some(c),
            _ => None,
        };
        if let Some(calc) = calc
            && options.get("reduceOptions").is_none()
        {
            options["reduceOptions"] = json!({ "calcs": [calc] });
        }
        if panel.get("colorBackground").and_then(Value::as_bool) == Some(true) {
            set(&mut options, "colorMode", json!("background"));
        } else if panel.get("colorValue").and_then(Value::as_bool) == Some(true) {
            set(&mut options, "colorMode", json!("value"));
        }
        if panel.pointer("/sparkline/show").and_then(Value::as_bool) == Some(true) {
            set(&mut options, "graphMode", json!("area"));
        }
        // A suffix without a unit becomes a suffix unit; a prefix has no place.
        if let Some(postfix) = text(panel, "postfix").filter(|p| p.chars().count() <= 20) {
            if defaults.get("unit").is_none() {
                defaults["unit"] = json!(format!("suffix:{postfix}"));
            } else {
                left_behind.push("postfix");
            }
        }
        if text(panel, "prefix").is_some() {
            left_behind.push("prefix");
        }
        if panel.pointer("/gauge/show").and_then(Value::as_bool) == Some(true) {
            left_behind.push("gauge");
        }
    }
    if !left_behind.is_empty() {
        let list = left_behind.join(", ");
        notes.push(
            note("old_panel_options", format!("the old panel's settings {list} are not taken over"))
                .with("options", list),
        );
    }
    out["fieldConfig"] = json!({
        "defaults": defaults,
        "overrides": panel.pointer("/fieldConfig/overrides").cloned().unwrap_or(json!([])),
    });
    out["options"] = options;
    out
}

/// A Grafana annotation colour as an entry of Kalzit's chart palette (1 blue, 2 orange, 3 sky
/// blue, 4 red, 5 green, 6 purple, 7 yellow, 8 gray), for its named colours and their shades;
/// `None` for a free colour.
fn annotation_color(raw: &str) -> Option<u32> {
    let c = raw.trim().to_ascii_lowercase();
    [
        ("light-blue", 3),
        ("super-light-blue", 3),
        ("blue", 1),
        ("orange", 2),
        ("red", 4),
        ("green", 5),
        ("purple", 6),
        ("yellow", 7),
        ("text", 8),
        ("gray", 8),
        ("grey", 8),
    ]
    .iter()
    .find(|(word, _)| c.ends_with(word))
    .map(|(_, n)| *n)
}

/// Grafana's relative address of another dashboard (`d/<uid>/<slug>`) as the path Kalzit
/// resolves for imported dashboards (`/d/<uid>/<slug>`, GI-44).
fn relative_dashboard_url(url: &str) -> String {
    if url.starts_with("d/") { format!("/{url}") } else { url.to_string() }
}

/// Grafana's own variables in a link (`${__value.text}`, `${__url_time_range}`, `$__from`): Kalzit
/// fills in dashboard variables only, so these stay as text (GI-32).
fn link_variables(text: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let mut rest = text;
    while let Some(start) = rest.find('$') {
        let after = &rest[start + 1..];
        let (inner, braced) = match after.strip_prefix('{') {
            Some(r) => (r, true),
            None => (after, false),
        };
        let len = if braced {
            inner.find('}').unwrap_or(inner.len())
        } else {
            inner.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).unwrap_or(inner.len())
        };
        let name = &inner[..len];
        if name.starts_with("__") && name.len() <= 100 {
            out.insert(if braced { format!("${{{name}}}") } else { format!("${name}") });
        }
        rest = &inner[len..];
    }
    out
}

fn link_variables_note(names: &BTreeSet<String>) -> ImportNote {
    let list = names.iter().take(10).cloned().collect::<Vec<_>>().join(", ");
    note(
        "link_variables",
        format!("{list} in its links are Grafana's own and stay as text; Kalzit fills in dashboard variables"),
    )
    .with("variables", list)
}

/// A note for links without a title, which now show their address (GI-44).
fn untitled_links(links: &[Value]) -> Option<ImportNote> {
    let count = links.iter().filter(|l| text(l, "url").is_some() && text(l, "title").is_none()).count();
    (count > 0).then(|| {
        note("link_untitled", format!("links without a title show their address as their title ({count})"))
            .with("count", count)
    })
}

/// Kalzit's map options for a Grafana geomap: marker layers become point layers with their
/// place, size and colour; the base map becomes the bundled outlines; layers Kalzit does not
/// draw yet are named in a note each.
fn geomap_options(o: &Value, panel: &Value, notes: &mut Vec<ImportNote>) -> Map<String, Value> {
    let mut out = Map::new();
    let field = |v: Option<&Value>| {
        v.and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(|s| truncate(s, 100))
    };
    // The base map: Grafana's default and every tile layer draw pictures from a map service.
    notes.push(note("geomap_basemap", "the base map became Kalzit's bundled outlines; map images are not taken over"));
    let ref_ids: Vec<String> = panel
        .get("targets")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .enumerate()
        .map(|(i, t)| text(t, "refId").unwrap_or_else(|| ((b'A' + (i % 26) as u8) as char).to_string()))
        .collect();
    let mut layers = Vec::new();
    for layer in o.get("layers").and_then(Value::as_array).into_iter().flatten() {
        let kind = text(layer, "type").unwrap_or_default();
        if kind != "markers" {
            let why = match kind.as_str() {
                "heatmap" => "the heatmap layer is not taken over yet; Kalzit's density layer follows",
                "route" | "network" => "the route layer is not taken over yet; Kalzit's lines layer follows",
                "geojson" => "the GeoJSON layer is not taken over; own areas from GeoJSON follow",
                _ => "this layer type has no Kalzit counterpart",
            };
            notes.push(note("geomap_layer", format!("layer {kind}: {why}")).with("type", &kind));
            continue;
        }
        if layers.len() == 4 {
            notes.push(
                note("geomap_layers_cut", "a map has at most four layers; the rest were left out").with("max", 4),
            );
            break;
        }
        let mut out_layer = Map::new();
        out_layer.insert("kind".into(), json!("points"));
        let location = layer.get("location").cloned().unwrap_or(Value::Null);
        match text(&location, "mode").as_deref() {
            Some("coords") => {
                out_layer.insert("place".into(), json!("coords"));
                if let Some(lat) = field(location.get("latitude")) {
                    out_layer.insert("latField".into(), json!(lat));
                }
                if let Some(lon) = field(location.get("longitude")) {
                    out_layer.insert("lonField".into(), json!(lon));
                }
            }
            Some("geohash") => {
                out_layer.insert("place".into(), json!("geohash"));
                if let Some(hash) = field(location.get("geohash")) {
                    out_layer.insert("geohashField".into(), json!(hash));
                }
            }
            Some("lookup") => {
                out_layer.insert("place".into(), json!("lookup"));
                if let Some(key) = field(location.get("lookup")) {
                    out_layer.insert("keyField".into(), json!(key));
                }
                let gazetteer = text(&location, "gazetteer").unwrap_or_default();
                if !gazetteer.is_empty() && !gazetteer.contains("countries") {
                    notes.push(
                        note(
                            "geomap_gazetteer",
                            format!("the lookup list {gazetteer} is not built in; Kalzit looks up country codes"),
                        )
                        .with("list", &gazetteer),
                    );
                } else {
                    // Grafana's country list matches names too; Kalzit's codes only (GI-41).
                    notes.push(note(
                        "geomap_lookup_codes",
                        "Kalzit looks up ISO country codes; a field with country names finds no places",
                    ));
                }
            }
            _ => {}
        }
        let style = layer.get("config").and_then(|c| c.get("style"));
        let size = style.and_then(|s| s.get("size"));
        let color_field = field(style.and_then(|s| s.get("color")).and_then(|c| c.get("field")));
        if let Some(by) = field(size.and_then(|s| s.get("field"))).or_else(|| color_field.clone()) {
            out_layer.insert("valueField".into(), json!(by));
        }
        let px = |key: &str| {
            size.and_then(|s| s.get(key)).and_then(Value::as_f64).map(|v| v.round().clamp(2.0, 40.0) as u32)
        };
        if let (Some(from), Some(to)) = (px("min"), px("max")) {
            out_layer.insert("sizeFrom".into(), json!(from.min(to)));
            out_layer.insert("sizeTo".into(), json!(from.max(to)));
        }
        out_layer.insert("color".into(), json!(if color_field.is_some() { "scale" } else { "single" }));
        let filter = layer.get("filterData");
        if filter.and_then(|f| text(f, "id")).as_deref() == Some("byRefId")
            && let Some(ref_id) = filter.and_then(|f| text(f, "options"))
            && let Some(at) = ref_ids.iter().position(|r| *r == ref_id)
        {
            out_layer.insert("result".into(), json!(at + 1));
        }
        layers.push(Value::Object(out_layer));
    }
    if !layers.is_empty() {
        out.insert("layers".into(), Value::Array(layers));
    }
    match o.get("view").and_then(|v| text(v, "id")).as_deref() {
        Some("zero") => {
            out.insert("fit".into(), json!("world"));
        }
        None | Some("fit") => {}
        Some(_) => notes.push(note("geomap_view", "the fixed map view was not taken over; the map fits to the data")),
    }
    if o.get("tooltip").and_then(|t| text(t, "mode")).as_deref() == Some("none") {
        out.insert("tooltip".into(), json!({ "mode": "hidden" }));
    }
    out
}

/// The comparisons the server applies as ad hoc filters for a kind the import converts: label
/// matchers for Prometheus and Loki, everything for Elasticsearch, no patterns for SQL; none for
/// a kind that cannot apply filters (`DataSourcePlugin::adhoc_filters`, ui `operatorsFor`).
fn adhoc_operators(kind: &str) -> &'static [FilterOperator] {
    use FilterOperator::{Equal, Greater, Less, Matches, NotEqual, NotMatches};
    match kind {
        "prometheus" | "loki" => &[Equal, NotEqual, Matches, NotMatches],
        "elasticsearch" => &[Equal, NotEqual, Matches, NotMatches, Less, Greater],
        "postgres" | "mysql" | "sqlite" | "mssql" | "clickhouse" => &[Equal, NotEqual, Less, Greater],
        _ => &[],
    }
}

/// The Kalzit kind of a Grafana data source plugin id, for the kinds the import converts.
fn kalzit_kind(plugin: &str) -> Option<&'static str> {
    Some(match plugin.trim() {
        "prometheus" => "prometheus",
        "loki" => "loki",
        "postgres" | "grafana-postgresql-datasource" => "postgres",
        "mysql" => "mysql",
        "mssql" => "mssql",
        "frser-sqlite-datasource" | "sqlite" => "sqlite",
        "grafana-clickhouse-datasource" | "vertamedia-clickhouse-datasource" | "clickhouse" => "clickhouse",
        // Kalzit's search source speaks to Elasticsearch and OpenSearch alike.
        "elasticsearch" | "grafana-opensearch-datasource" | "opensearch" => "elasticsearch",
        "influxdb" => "influxdb",
        "tempo" => "tempo",
        "jaeger" => "jaeger",
        _ => return None,
    })
}

/// What [`Converter::targets`] found in a panel's queries.
#[derive(Default)]
struct Targets {
    queries: Vec<Value>,
    legends: Vec<String>,
    /// Reference ids of the queries left out.
    skipped: Vec<String>,
    /// Steps the queries need to keep Grafana's shape of their answer.
    steps: Vec<Value>,
}

/// An Elasticsearch query: a metric query over one date histogram (optionally below one terms
/// bucket) becomes a search with those aggregations, which Kalzit answers as a frame; a logs or
/// raw document query stays a document search. What has no counterpart keeps the documents with
/// a note. A Lucene text with variables stays Lucene (only there are they expanded).
fn es_query(t: &Value, notes: &mut Vec<ImportNote>) -> Value {
    let lucene = text(t, "query").unwrap_or_else(|| "*".into());
    let mut q = json!({ "lucene": lucene });
    let time_field = text(t, "timeField");
    if let Some(field) = &time_field {
        q["timeField"] = json!(field);
    }
    let metrics: Vec<Value> = t.get("metrics").and_then(Value::as_array).cloned().unwrap_or_default();
    let buckets: Vec<Value> = t.get("bucketAggs").and_then(Value::as_array).cloned().unwrap_or_default();
    let documents =
        metrics.iter().any(|m| matches!(text(m, "type").as_deref(), Some("logs" | "raw_data" | "raw_document")));
    if documents || (metrics.is_empty() && buckets.is_empty()) {
        return q;
    }
    let dropped =
        || note("aggregations", "metric and bucket aggregations are not carried; the query answers documents");
    if lucene.contains('$') {
        notes.push(dropped().with("reason", "variables"));
        return q;
    }
    // The innermost level: the metrics, by their Grafana id. A pipeline metric (derivative,
    // cumulative sum, serial difference) reads another metric by its id, or the bucket count.
    let mut aggs = Map::new();
    let names: BTreeMap<String, String> = metrics
        .iter()
        .filter_map(|m| {
            let kind = text(m, "type")?;
            let id = text(m, "id").unwrap_or_else(|| kind.clone());
            Some((id.clone(), if kind == "count" { "_count".to_string() } else { format!("{kind}_{id}") }))
        })
        .collect();
    let number = |v: Option<&Value>| v.and_then(|v| v.as_f64().or_else(|| v.as_str()?.trim().parse().ok()));
    for m in metrics.iter().filter(|m| m.get("hide").and_then(Value::as_bool) != Some(true)) {
        let kind = text(m, "type").unwrap_or_default();
        let id = text(m, "id").unwrap_or_else(|| kind.clone());
        let settings = m.get("settings").cloned().unwrap_or(Value::Null);
        let agg = match kind.as_str() {
            "count" => continue,
            "avg" | "sum" | "min" | "max" | "cardinality" | "extended_stats" | "percentiles" => {
                let Some(field) = text(m, "field") else {
                    notes.push(dropped());
                    return q;
                };
                let mut body = json!({ "field": field });
                if kind == "percentiles" {
                    let percents: Vec<f64> = settings
                        .get("percents")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .filter_map(|p| number(Some(p)))
                        .filter(|p| (0.0..=100.0).contains(p))
                        .take(20)
                        .collect();
                    if !percents.is_empty() {
                        body["percents"] = json!(percents);
                    }
                }
                json!({ kind.as_str(): body })
            }
            "derivative" | "cumulative_sum" | "serial_diff" => {
                let Some(path) =
                    text(m, "pipelineAgg").or_else(|| text(m, "field")).and_then(|f| names.get(&f).cloned())
                else {
                    notes.push(dropped());
                    return q;
                };
                let mut body = json!({ "buckets_path": path });
                if kind == "serial_diff"
                    && let Some(lag) = number(settings.get("lag")).filter(|l| *l >= 1.0)
                {
                    body["lag"] = json!(lag as u64);
                }
                json!({ kind.as_str(): body })
            }
            _ => {
                notes.push(dropped().with("type", &kind));
                return q;
            }
        };
        aggs.insert(format!("{kind}_{id}"), agg);
    }
    let mut level = aggs;
    for b in buckets.iter().rev() {
        let kind = text(b, "type").unwrap_or_default();
        let settings = b.get("settings").cloned().unwrap_or(Value::Null);
        let field = text(b, "field");
        let agg = match (kind.as_str(), field) {
            ("date_histogram", field) => {
                let field = field.or_else(|| time_field.clone()).unwrap_or_else(|| "@timestamp".into());
                let interval = text(&settings, "interval").filter(|i| i != "auto" && !i.starts_with('$'));
                let mut h =
                    json!({ "field": field, "fixed_interval": interval.unwrap_or_else(|| "$__interval".into()) });
                if let Some(n) =
                    settings.get("min_doc_count").and_then(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok()))
                {
                    h["min_doc_count"] = json!(n);
                }
                json!({ "date_histogram": h })
            }
            ("terms", Some(field)) => {
                let size =
                    settings.get("size").and_then(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok())).unwrap_or(10);
                json!({ "terms": { "field": field, "size": size.clamp(1, 500) } })
            }
            ("histogram", Some(field)) => {
                let Some(interval) = settings
                    .get("interval")
                    .and_then(|v| v.as_f64().or_else(|| v.as_str()?.trim().parse().ok()))
                    .filter(|i| *i > 0.0)
                else {
                    notes.push(dropped());
                    return q;
                };
                json!({ "histogram": { "field": field, "interval": interval } })
            }
            ("filters", _) => {
                let mut filters = Map::new();
                for f in settings.get("filters").and_then(Value::as_array).into_iter().flatten().take(50) {
                    let query = text(f, "query").unwrap_or_else(|| "*".into());
                    if query.contains('$') {
                        notes.push(dropped().with("reason", "variables"));
                        return q;
                    }
                    let label = text(f, "label").unwrap_or_else(|| query.clone());
                    filters.insert(truncate(&label, 200), json!({ "query_string": { "query": query } }));
                }
                if filters.is_empty() {
                    notes.push(dropped());
                    return q;
                }
                json!({ "filters": { "filters": Value::Object(filters) } })
            }
            _ => {
                notes.push(dropped().with("type", &kind));
                return q;
            }
        };
        let mut agg = agg;
        if !level.is_empty() {
            agg["aggs"] = Value::Object(level);
        }
        let id = text(b, "id").unwrap_or_else(|| kind.clone());
        level = Map::new();
        level.insert(if kind == "date_histogram" { "time".into() } else { field_name(b, &id) }, agg);
    }
    let mut dsl = json!({ "aggs": Value::Object(level) });
    if lucene.trim() != "*" && !lucene.trim().is_empty() {
        dsl["query"] = json!({ "query_string": { "query": lucene } });
    }
    let mut out = json!({ "dsl": dsl });
    if let Some(field) = time_field {
        out["timeField"] = json!(field);
    }
    out
}

/// The column name a terms bucket answers in: its field.
fn field_name(bucket: &Value, id: &str) -> String {
    text(bucket, "field").unwrap_or_else(|| id.to_string())
}

/// A Tempo query: TraceQL keeps its text (`traceql` and `traceqlSearch` queries), a trace id
/// stays one; Grafana's search fields become Kalzit's search; the service map is left out.
fn tempo_query(t: &Value, notes: &mut Vec<ImportNote>) -> Result<Value, ImportNote> {
    let query_type = text(t, "queryType").unwrap_or_else(|| "traceql".into());
    let limit = t.get("limit").and_then(Value::as_u64).map(|n| n.clamp(1, 1000));
    match query_type.as_str() {
        "traceql" | "traceqlSearch" => {
            let Some(query) = text(t, "query") else {
                return Err(note("no_expression", "the query has no expression"));
            };
            if query.chars().all(|c| c.is_ascii_hexdigit()) && (16..=32).contains(&query.len()) {
                return Ok(json!({ "traceId": query }));
            }
            let mut q = json!({ "traceql": plain_variables(&query, notes) });
            if let Some(n) = limit {
                q["limit"] = json!(n);
            }
            Ok(q)
        }
        "nativeSearch" => {
            let mut q = json!({});
            if let Some(s) = text(t, "serviceName") {
                q["service"] = json!(s);
            }
            if let Some(s) = text(t, "spanName") {
                q["operation"] = json!(s);
            }
            if let Some(d) = text(t, "minDuration") {
                q["minDuration"] = json!(d);
            }
            if let Some(d) = text(t, "maxDuration") {
                q["maxDuration"] = json!(d);
            }
            if let Some(n) = limit {
                q["limit"] = json!(n);
            }
            Ok(q)
        }
        other => {
            Err(note("trace_query_type", format!("Tempo's {other} query has no Kalzit counterpart"))
                .with("type", other))
        }
    }
}

/// A Jaeger query: a trace id, or a search by service and operation.
fn jaeger_query(t: &Value) -> Result<Value, ImportNote> {
    if let Some(id) = text(t, "query").filter(|q| q.chars().all(|c| c.is_ascii_hexdigit()))
        && text(t, "queryType").is_none_or(|q| q != "search")
    {
        return Ok(json!({ "traceId": id }));
    }
    let Some(service) = text(t, "service") else {
        return Err(note("trace_no_service", "a Jaeger search needs a service"));
    };
    let mut q = json!({ "service": service });
    if let Some(op) = text(t, "operation").filter(|o| o != "All") {
        q["operation"] = json!(op);
    }
    if let Some(n) = t.get("limit").and_then(Value::as_u64) {
        q["limit"] = json!(n.clamp(1, 1000));
    }
    Ok(q)
}

/// Grafana turns a long SQL answer (`time`, `metric`, `value`) in the time series format into
/// one series per metric; Kalzit's visible Pivot step does the same (GI-13). Only when the SQL
/// names a `metric` column (as a column or an alias) and one other value column; otherwise the
/// table stays a table with a note.
fn time_series_pivot(kind: &str, t: &Value, query: &Value, ref_id: &str, notes: &mut Vec<ImportNote>) -> Option<Value> {
    if kind_family(kind) != "sql" || t.get("format").and_then(Value::as_str) != Some("time_series") {
        return None;
    }
    let sql = query.get("sql").and_then(Value::as_str).unwrap_or_default();
    let names = select_names(sql);
    let time = names.iter().find(|n| n.eq_ignore_ascii_case("time")).cloned();
    let has_metric = names.iter().any(|n| n.eq_ignore_ascii_case("metric"));
    let values: Vec<&String> =
        names.iter().filter(|n| !n.eq_ignore_ascii_case("time") && !n.eq_ignore_ascii_case("metric")).collect();
    match (time, has_metric, values.as_slice()) {
        (Some(time), true, [value]) => {
            notes.push(
                note("time_series_pivot", "the long answer became one series per metric through a Pivot step")
                    .with("refId", ref_id),
            );
            Some(
                json!({ "type": "pivot", "frame": ref_id, "row": time, "column": "metric", "value": value, "op": "last" }),
            )
        }
        (_, true, _) => {
            notes.push(note(
                "time_series_format",
                "Grafana's time series format is not carried; the query answers a table",
            ));
            None
        }
        // A wide answer (a time column and value columns) already is one series per column.
        _ => None,
    }
}

/// The names a SQL `SELECT` list gives its columns: the alias after `AS`, else a bare column
/// name; `$__timeGroupAlias(...)` and `$__timeGroup(..) AS` name the column `time`. Best effort:
/// an expression without an alias gives no name.
fn select_names(sql: &str) -> Vec<String> {
    let lower = sql.to_ascii_lowercase();
    let Some(start) = lower.find("select") else { return Vec::new() };
    let body = &sql[start + 6..];
    let lower_body = &lower[start + 6..];
    let end = top_level_from(lower_body).unwrap_or(body.len());
    let list = &body[..end];
    let mut names = Vec::new();
    let mut depth = 0i32;
    let mut part = String::new();
    let mut parts = Vec::new();
    for c in list.chars() {
        match c {
            '(' => depth += 1,
            ')' => depth -= 1,
            ',' if depth == 0 => {
                parts.push(std::mem::take(&mut part));
                continue;
            }
            _ => {}
        }
        part.push(c);
    }
    parts.push(part);
    for p in parts {
        let p = p.trim();
        let lp = p.to_ascii_lowercase();
        if lp.contains("$__timegroupalias") || lp.contains("$__unixepochgroupalias") {
            names.push("time".to_string());
            continue;
        }
        let name = match lp.rfind(" as ") {
            Some(at) => p[at + 4..].trim(),
            None => p.rsplit('.').next().unwrap_or(p).trim(),
        };
        let name = name.trim_matches(|c| c == '"' || c == '`' || c == '[' || c == ']');
        if !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            names.push(name.to_string());
        }
    }
    names
}

/// The index of the `from` that ends a select list, outside parentheses, quotes (`'..'`, `".."`,
/// `` `..` ``, `[..]`) and comments; or of the `)` that closes the parenthesis the list stands in
/// (a subquery without FROM).
fn top_level_from(lower: &str) -> Option<usize> {
    let mut depth = 0i32;
    let bytes = lower.as_bytes();
    let mut i = 0;
    while i < lower.len() {
        let rest = &lower[i..];
        let closing = match bytes[i] {
            b'\'' => Some('\''),
            b'"' => Some('"'),
            b'`' => Some('`'),
            b'[' => Some(']'),
            _ => None,
        };
        if let Some(close) = closing {
            // A doubled quote inside is read as two literals side by side, which skips the same.
            i += 1 + rest[1..].find(close).map_or(rest.len() - 1, |p| p + 1);
            continue;
        }
        if rest.starts_with("--") {
            i += rest.find('\n').unwrap_or(rest.len());
            continue;
        }
        if let Some(body) = rest.strip_prefix("/*") {
            i += body.find("*/").map_or(rest.len(), |p| p + 4);
            continue;
        }
        match bytes[i] {
            b'(' => depth += 1,
            b')' => {
                depth -= 1;
                if depth < 0 {
                    return Some(i);
                }
            }
            b'f' if depth == 0
                && rest.starts_with("from")
                && (i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_'))
                && !rest[4..].starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_') =>
            {
                return Some(i);
            }
            _ => {}
        }
        i += rest.chars().next().map_or(1, char::len_utf8);
    }
    None
}

/// The parts of a Grafana list between commas not escaped with a backslash, with `\,` read as
/// a comma.
fn split_unescaped(list: &str) -> Vec<String> {
    let mut parts = vec![String::new()];
    let mut chars = list.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' if chars.peek() == Some(&',') => {
                chars.next();
                parts.last_mut().expect("one part at least").push(',');
            }
            ',' => parts.push(String::new()),
            c => parts.last_mut().expect("one part at least").push(c),
        }
    }
    parts
}

/// The values of converted options (`["a", {"value": "b", "label": "B"}]`) as text.
fn option_texts(options: &Value) -> Vec<String> {
    options
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|o| match o {
            Value::String(s) => Some(s.clone()),
            Value::Object(m) => m.get("value").and_then(Value::as_str).map(String::from),
            _ => None,
        })
        .collect()
}

/// Copies the fields of `from` into `out`.
fn merge(out: &mut Value, from: Value) {
    if let (Some(out), Value::Object(from)) = (out.as_object_mut(), from) {
        out.extend(from);
    }
}

/// A custom variable of exactly two values that read as on and off (`true,false`, `on,off`,
/// `yes,no`, `1,0`, `enabled,disabled`, in either order), offering neither several values, "All"
/// nor typed ones: the switch's on and off values.
fn switch_pair(query: Option<&str>, v: &Value) -> Option<(String, String)> {
    let flag = |key: &str| v.get(key).and_then(Value::as_bool) == Some(true);
    if flag("multi") || flag("includeAll") || flag("allowCustomValue") {
        return None;
    }
    let parts: Vec<&str> = query?.split(',').map(str::trim).filter(|p| !p.is_empty()).collect();
    let [a, b] = parts.as_slice() else { return None };
    if a.contains(" : ") || b.contains(" : ") {
        return None;
    }
    const PAIRS: &[(&str, &str)] =
        &[("true", "false"), ("on", "off"), ("yes", "no"), ("1", "0"), ("enabled", "disabled")];
    PAIRS.iter().find_map(|(on, off)| {
        if a.eq_ignore_ascii_case(on) && b.eq_ignore_ascii_case(off) {
            Some((a.to_string(), b.to_string()))
        } else if b.eq_ignore_ascii_case(on) && a.eq_ignore_ascii_case(off) {
            Some((b.to_string(), a.to_string()))
        } else {
            None
        }
    })
}

/// The index of the `)` that closes the `(` at `open`, skipping quoted text; `None` if none.
fn closing_paren(text: &str, open: usize) -> Option<usize> {
    let mut depth = 0i32;
    let mut quote: Option<char> = None;
    let mut escaped = false;
    for (i, c) in text.char_indices().skip_while(|(i, _)| *i < open) {
        match quote {
            Some(_) if escaped => escaped = false,
            Some(_) if c == '\\' => escaped = true,
            Some(q) if c == q => quote = None,
            Some(_) => {}
            None => match c {
                '"' | '\'' | '`' => quote = Some(c),
                '(' | '{' | '[' => depth += 1,
                ')' | '}' | ']' => {
                    depth -= 1;
                    if depth == 0 {
                        return (c == ')').then_some(i);
                    }
                }
                _ => {}
            },
        }
    }
    None
}

/// The last comma outside brackets and quotes, which ends `label_values(selector, label)`.
fn last_top_comma(text: &str) -> Option<usize> {
    let mut depth = 0i32;
    let mut quote: Option<char> = None;
    let mut escaped = false;
    let mut found = None;
    for (i, c) in text.char_indices() {
        match quote {
            Some(_) if escaped => escaped = false,
            Some(_) if c == '\\' => escaped = true,
            Some(q) if c == q => quote = None,
            Some(_) => {}
            None => match c {
                '"' | '\'' | '`' => quote = Some(c),
                '(' | '{' | '[' => depth += 1,
                ')' | '}' | ']' => depth -= 1,
                ',' if depth == 0 => found = Some(i),
                _ => {}
            },
        }
    }
    found
}

/// A series selector as metric and label filter: `up{env="prod"}`, `{job="x"}` or `up`.
fn selector_parts(selector: &str) -> Option<(Option<String>, Option<String>)> {
    let selector = selector.trim();
    if selector.is_empty() {
        return Some((None, None));
    }
    let is_metric = |m: &str| {
        let mut chars = m.chars();
        chars.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_' || c == ':')
            && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == ':')
    };
    match selector.find('{') {
        None => is_metric(selector).then(|| (Some(selector.to_string()), None)),
        Some(open) => {
            let metric = selector[..open].trim();
            let close = closing_paren_brace(selector, open)?;
            if close != selector.len() - 1 || (!metric.is_empty() && !is_metric(metric)) {
                return None;
            }
            let filter = selector[open + 1..close].trim();
            Some(((!metric.is_empty()).then(|| metric.to_string()), (!filter.is_empty()).then(|| filter.to_string())))
        }
    }
}

/// The index of the `}` closing the `{` at `open`, skipping quoted text.
fn closing_paren_brace(text: &str, open: usize) -> Option<usize> {
    let mut quote: Option<char> = None;
    let mut escaped = false;
    for (i, c) in text.char_indices().skip_while(|(i, _)| *i <= open) {
        match quote {
            Some(_) if escaped => escaped = false,
            Some(_) if c == '\\' => escaped = true,
            Some(q) if c == q => quote = None,
            Some(_) => {}
            None if matches!(c, '"' | '\'' | '`') => quote = Some(c),
            None if c == '{' => return None,
            None if c == '}' => return Some(i),
            None => {}
        }
    }
    None
}

/// Grafana's Prometheus variable helpers as Kalzit's helper queries (docs/api/datasources.md,
/// "Prometheus helpers"): `label_values([selector,] label)`, `label_names([selector])`,
/// `metrics([regex])`, `query_result(expr)`.
fn prometheus_helper(q: &str) -> Result<Value, ImportNote> {
    let q = q.trim();
    let unparsed = || {
        note("variable_helper_unparsed", format!("the helper {q} could not be read and was left out"))
            .with("query", truncate(q, 200))
    };
    let open = q.find('(').ok_or_else(unparsed)?;
    let close = closing_paren(q, open).ok_or_else(unparsed)?;
    if !q[close + 1..].trim().is_empty() {
        return Err(unparsed());
    }
    let name = q[..open].trim();
    let inner = q[open + 1..close].trim();
    let with_selector = |mut out: Value, selector: &str| -> Result<Value, ImportNote> {
        let (metric, filter) = selector_parts(selector).ok_or_else(unparsed)?;
        if let Some(m) = metric {
            out["metric"] = json!(m);
        }
        if let Some(f) = filter {
            out["filter"] = json!(f);
        }
        Ok(out)
    };
    match name {
        "label_values" => {
            let (selector, label) = match last_top_comma(inner) {
                Some(at) => (&inner[..at], inner[at + 1..].trim()),
                None => ("", inner),
            };
            let label_ok = label.chars().next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
                && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
            if !label_ok {
                return Err(unparsed());
            }
            with_selector(json!({ "helper": "labelValues", "label": label }), selector)
        }
        "label_names" => with_selector(json!({ "helper": "labelNames" }), inner),
        "metrics" => {
            let mut out = json!({ "helper": "metrics" });
            if !inner.is_empty() {
                out["regex"] = json!(inner);
            }
            Ok(out)
        }
        "query_result" if !inner.is_empty() => Ok(json!({ "helper": "queryResult", "expr": inner })),
        _ => Err(unparsed()),
    }
}

/// A variable query Grafana keeps as an object (GI-15): Elasticsearch's terms lookup becomes a
/// terms aggregation, whose first column is the values; other objects (Loki's label lookups,
/// Tempo's) have no Kalzit helper and are named by their definition.
fn object_variable_query(kind: &str, obj: &Value, v: &Value) -> Result<Value, ImportNote> {
    let definition = truncate(&text(v, "definition").unwrap_or_default(), 200);
    if kind == "elasticsearch"
        && text(obj, "find").as_deref() == Some("terms")
        && let Some(field) = text(obj, "field")
    {
        let lucene = text(obj, "query").filter(|q| q != "*");
        if lucene.as_deref().is_some_and(|q| q.contains('$')) {
            return Err(note(
                "variable_query_object",
                format!("its query ({definition}) filters by a variable, which an aggregation does not take"),
            )
            .with("definition", &definition)
            .with("kind", kind));
        }
        let size = obj.get("size").and_then(Value::as_u64).unwrap_or(500).clamp(1, 1000);
        let mut dsl = json!({ "aggs": { "values": { "terms": { "field": field, "size": size } } } });
        if let Some(q) = lucene {
            dsl["query"] = json!({ "query_string": { "query": q } });
        }
        return Ok(json!({ "dsl": dsl }));
    }
    Err(note(
        "variable_query_object",
        format!("its query ({definition}) is a lookup Kalzit's {kind} source has no helper for"),
    )
    .with("definition", &definition)
    .with("kind", kind))
}

/// Grafana's regex, sort and refresh of a query variable, as Kalzit's (`dashboards::model`).
fn query_options(v: &Value, out: &mut Value, notes: &mut Vec<ImportNote>) {
    if let Some(regex) = text(v, "regex") {
        let fits = regex.chars().count() <= MAX_VARIABLE_TEXT_CHARS && !regex.chars().any(char::is_control);
        match OptionRegex::parse(&regex) {
            Ok(_) if fits => out["regex"] = json!(regex),
            Ok(_) => notes.push(
                note(
                    "variable_regex_too_long",
                    format!(
                        "the regex filter is longer than {MAX_VARIABLE_TEXT_CHARS} characters or holds control \
                         characters and is left out"
                    ),
                )
                .with("max", MAX_VARIABLE_TEXT_CHARS),
            ),
            Err(e) => notes
                .push(note("variable_regex_invalid", format!("the regex filter is left out: {e}")).with("detail", e)),
        }
    }
    let sort = match v.get("sort").and_then(Value::as_i64) {
        Some(1) => Some("alphabetical"),
        Some(2) => Some("alphabeticalDesc"),
        Some(3) => Some("numerical"),
        Some(4) => Some("numericalDesc"),
        Some(5) => Some("caseInsensitive"),
        Some(6) => Some("caseInsensitiveDesc"),
        Some(n @ (7 | 8)) => {
            notes.push(note("variable_sort_natural", "natural sort became sort by name"));
            Some(if n == 7 { "alphabetical" } else { "alphabeticalDesc" })
        }
        _ => None,
    };
    if let Some(sort) = sort {
        out["sort"] = json!(sort);
    }
    match v.get("refresh").and_then(Value::as_i64) {
        Some(1) => out["refresh"] = json!("load"),
        Some(2) => out["refresh"] = json!("timeRange"),
        _ => {}
    }
}

/// Grafana's calculation names and Kalzit's; the others have no counterpart.
fn reducer(name: &str) -> Option<String> {
    Some(match name {
        "lastNotNull" => "last".into(),
        "last" => "lastRow".into(),
        "firstNotNull" => "first".into(),
        "first" => "firstRow".into(),
        "mean" | "sum" | "min" | "max" | "count" | "median" | "variance" => name.into(),
        "stdDev" => "stddev".into(),
        // Grafana's percentiles are p1 to p99.
        p => crate::analysis::Agg::parse(p).filter(|a| matches!(a, crate::analysis::Agg::Percentile(_)))?.name(),
    })
}

/// A note for a Grafana calculation that became a Kalzit one that differs in a detail.
fn reducer_note(name: &str) -> Option<ImportNote> {
    match name {
        "last" | "first" => Some(
            note(
                "step_reducer_row",
                format!("{name} became the cell of the {name} row, which may be empty; first and last value skip empty cells"),
            )
            .with("reducer", name),
        ),
        "stdDev" | "variance" => Some(
            note(
                "step_reducer_sample",
                format!("Grafana computes {name} over all values (population); Kalzit uses the sample (n - 1)"),
            )
            .with("reducer", name),
        ),
        _ => None,
    }
}

/// A Grafana name pattern as Kalzit reads it. As in Grafana (`stringToJsRegex`), the form
/// `/body/flags` is found anywhere and loses its slashes, while a pattern without them must match
/// the whole name: `cpu` becomes `^cpu$` (and `a|b` becomes `^a|b$`, as Grafana reads it). Flags
/// change what matches and have no counterpart, so a pattern with them is not taken over.
fn name_pattern(raw: &str) -> Result<String, String> {
    if let Some(rest) = raw.strip_prefix('/')
        && let Some(end) = rest.rfind('/')
    {
        let (body, flags) = (&rest[..end], &rest[end + 1..]);
        if !flags.chars().all(|c| c == 'g') {
            return Err(flags.to_string());
        }
        return Ok(body.to_string());
    }
    Ok(format!("^{raw}$"))
}

/// A pattern for a note: at most 80 characters, cut with an ellipsis.
fn short_pattern(pattern: &str) -> String {
    if pattern.chars().count() <= 80 {
        return pattern.to_string();
    }
    let mut short: String = pattern.chars().take(79).collect();
    short.push('\u{2026}');
    short
}

/// Whether a Grafana date format uses only the parts Kalzit reads (`YYYY`, `MM`, `DD`, `HH`,
/// `mm`, `ss`, `SSS`) besides characters that stand for themselves.
fn plain_time_format(format: &str) -> bool {
    let mut rest = format.to_string();
    for token in ["YYYY", "SSS", "MM", "DD", "HH", "mm", "ss"] {
        rest = rest.replace(token, "");
    }
    !rest.chars().any(|c| c.is_ascii_alphabetic())
}

/// A Grafana value condition (`filterByValue`) as a Kalzit row condition.
fn row_condition(filter: &Value, notes: &mut Vec<ImportNote>) -> Option<Value> {
    let field = text(filter, "fieldName")?;
    let config = filter.get("config")?;
    let matcher = text(config, "id").unwrap_or_default();
    let options = config.get("options").cloned().unwrap_or(json!({}));
    let scalar = |key: &str| options.get(key).filter(|v| v.is_number() || v.is_string() || v.is_boolean()).cloned();
    let op = match matcher.as_str() {
        "isNull" => return Some(json!({ "field": field, "op": "empty" })),
        "isNotNull" => return Some(json!({ "field": field, "op": "notEmpty" })),
        "equal" => "eq",
        "notEqual" => "ne",
        "greater" => "gt",
        "greaterOrEqual" => "gte",
        "lower" => "lt",
        "lowerOrEqual" => "lte",
        "regex" => "matches",
        "range" => {
            if let (Some(from), Some(to)) = (scalar("from"), scalar("to"))
                && !from.is_boolean()
                && !to.is_boolean()
            {
                return Some(json!({ "field": field, "op": "between", "value": from, "to": to }));
            }
            ""
        }
        _ => "",
    };
    let value = scalar("value");
    match (op, value) {
        ("matches", Some(Value::String(p))) => {
            if crate::analysis::table::field_pattern(&p).is_err() {
                let short = short_pattern(&p);
                notes.push(
                    note(
                        "step_condition_pattern",
                        format!(
                            "the condition on {field} with the pattern {short} is no regular expression Kalzit can read and was left out"
                        ),
                    )
                    .with("field", &field)
                    .with("pattern", &short),
                );
                return None;
            }
            Some(json!({ "field": field, "op": op, "value": p }))
        }
        ("matches", _) | ("", _) | (_, None) => {
            notes.push(
                note("step_matcher", format!("the condition {matcher} on {field} has no counterpart and was left out"))
                    .with("matcher", &matcher)
                    .with("field", &field),
            );
            None
        }
        (op, Some(v)) => Some(json!({ "field": field, "op": op, "value": v })),
    }
}

/// A field of a calculation, as Kalzit's expression language names it: a number stays a
/// number, a name goes in brackets (`]` doubled).
fn expression_operand(raw: &str) -> String {
    if raw.trim().parse::<f64>().is_ok_and(f64::is_finite) {
        raw.trim().to_string()
    } else {
        format!("[{}]", raw.replace(']', "]]"))
    }
}

/// Grafana's `calculateField` as a Calculate step: the binary mode (`left op right`) and the
/// row reductions Kalzit's expressions have (sum, mean, min, max over the fields it names).
fn calculate_step(o: &Value, frame: &str, notes: &mut Vec<ImportNote>) -> Option<Value> {
    let mode = text(o, "mode").unwrap_or_else(|| "reduceRow".into());
    let (expression, default_name) = match mode.as_str() {
        "binary" => {
            let b = o.get("binary").cloned().unwrap_or(Value::Null);
            let left = match b.get("left") {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Number(n)) => n.to_string(),
                // Grafana 11 and newer: `{ "matcher": { "options": name } }` or `{ "fixed": "2" }`.
                Some(Value::Object(m)) => m
                    .get("fixed")
                    .and_then(Value::as_str)
                    .or_else(|| m.get("matcher").and_then(|x| x.get("options")).and_then(Value::as_str))?
                    .to_string(),
                _ => return None,
            };
            let right = match b.get("right") {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Number(n)) => n.to_string(),
                Some(Value::Object(m)) => m
                    .get("fixed")
                    .and_then(Value::as_str)
                    .or_else(|| m.get("matcher").and_then(|x| x.get("options")).and_then(Value::as_str))?
                    .to_string(),
                _ => return None,
            };
            let op = text(&b, "operator").unwrap_or_else(|| "+".into());
            if !matches!(op.as_str(), "+" | "-" | "*" | "/" | "%" | "^") {
                return None;
            }
            (
                format!("{} {op} {}", expression_operand(&left), expression_operand(&right)),
                format!("{left} {op} {right}"),
            )
        }
        "reduceRow" => {
            let r = o.get("reduce").cloned().unwrap_or(Value::Null);
            let include: Vec<String> = r
                .get("include")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|v| v.as_str().map(String::from))
                .collect();
            let reducer = text(&r, "reducer").unwrap_or_else(|| "sum".into());
            if include.is_empty() {
                notes.push(
                    note("step_calculate_fields", "the row calculation names no fields; Kalzit needs them named")
                        .with("reducer", &reducer),
                );
                return None;
            }
            let fields: Vec<String> = include.iter().map(|f| expression_operand(f)).collect();
            let expression = match reducer.as_str() {
                "sum" => fields.join(" + "),
                "mean" => format!("({}) / {}", fields.join(" + "), fields.len()),
                "min" | "max" if fields.len() > 1 => format!("{reducer}({})", fields.join(", ")),
                "min" | "max" => fields[0].clone(),
                other => {
                    notes.push(
                        note("step_reducer", format!("the calculation {other} has no counterpart and was left out"))
                            .with("reducer", other),
                    );
                    return None;
                }
            };
            notes.push(note(
                "step_calculate_empty",
                "the row calculation became an expression: an empty cell makes the result empty, where Grafana skips it",
            ));
            (expression, reducer)
        }
        other => {
            notes.push(
                note(
                    "step_calculate_mode",
                    format!("the calculation mode {other} has no Kalzit step and was left out"),
                )
                .with("mode", other),
            );
            return None;
        }
    };
    if o.get("replaceFields").and_then(Value::as_bool) == Some(true) {
        notes.push(note("step_replace_fields", "the other fields are kept next to the calculated one"));
    }
    let name = text(o, "alias").unwrap_or(default_name);
    Some(json!({ "type": "calculate", "frame": frame, "name": truncate(&name, 200), "expression": expression }))
}

/// Grafana's `groupBy` as a Group step: the fields it groups by, and each aggregation under
/// Grafana's column name (`amount (sum)`).
fn group_step(o: &Value, frame: &str, notes: &mut Vec<ImportNote>) -> Option<Value> {
    let mut by = Vec::new();
    let mut aggregations = Vec::new();
    for (field, spec) in o.get("fields").and_then(Value::as_object).into_iter().flatten() {
        match text(spec, "operation").as_deref() {
            Some("groupby") => by.push(json!(field)),
            Some("aggregate") => {
                for calc in
                    spec.get("aggregations").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str)
                {
                    match reducer(calc) {
                        Some(op) => {
                            notes.extend(reducer_note(calc));
                            aggregations.push(json!({ "field": field, "op": op, "name": format!("{field} ({calc})") }));
                        }
                        None => notes.push(
                            note("step_reducer", format!("the calculation {calc} has no counterpart and was left out"))
                                .with("reducer", calc),
                        ),
                    }
                }
            }
            _ => {}
        }
    }
    (!by.is_empty() || !aggregations.is_empty())
        .then(|| json!({ "type": "group", "frame": frame, "by": by, "aggregations": aggregations }))
}

/// The panel's Grafana transformations as Kalzit steps, each checked as a panel checks its steps;
/// what has no counterpart is left out with a note. Steps that work on one table work on the
/// first query until a step put the queries together.
fn steps_of(panel: &Value, ref_ids: &[String], notes: &mut Vec<ImportNote>) -> Vec<Value> {
    let Some(first) = ref_ids.first() else { return Vec::new() };
    let refs: BTreeSet<&str> = ref_ids.iter().map(String::as_str).collect();
    let mut out = Vec::new();
    let mut combined = ref_ids.len() == 1;
    let list = panel.get("transformations").and_then(Value::as_array).into_iter().flatten();
    for (i, tr) in list.take(crate::analysis::MAX_STEPS).enumerate() {
        let kind = text(tr, "id").unwrap_or_default();
        let o = tr.get("options").cloned().unwrap_or(json!({}));
        let names = |v: Option<&Value>| -> Vec<String> {
            v.and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|n| n.as_str().map(str::to_string))
                .take(crate::analysis::MAX_FIELD_LIST)
                .collect()
        };
        let mut per_frame = true;
        let step = match kind.as_str() {
            "organize" => {
                let hide: Vec<String> = o
                    .get("excludeByName")
                    .and_then(Value::as_object)
                    .into_iter()
                    .flatten()
                    .filter(|(_, v)| v.as_bool() == Some(true))
                    .map(|(k, _)| k.clone())
                    .collect();
                let mut indexed: Vec<(i64, String)> = o
                    .get("indexByName")
                    .and_then(Value::as_object)
                    .into_iter()
                    .flatten()
                    .filter_map(|(k, v)| v.as_i64().map(|n| (n, k.clone())))
                    .collect();
                indexed.sort();
                let rename: Map<String, Value> = o
                    .get("renameByName")
                    .and_then(Value::as_object)
                    .into_iter()
                    .flatten()
                    .filter(|(_, v)| v.as_str().is_some_and(|s| !s.is_empty()))
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect();
                let mut step = json!({ "type": "organize", "frame": first });
                if !indexed.is_empty() {
                    step["order"] = json!(indexed.into_iter().map(|(_, k)| k).collect::<Vec<_>>());
                }
                if !hide.is_empty() {
                    step["hide"] = json!(hide);
                }
                if !rename.is_empty() {
                    step["rename"] = Value::Object(rename);
                }
                Some(step)
            }
            "filterFieldsByName" => {
                let (mode, spec) = match (o.get("include"), o.get("exclude")) {
                    (Some(spec), _) => ("keep", spec),
                    (None, Some(spec)) => ("drop", spec),
                    (None, None) => ("keep", &Value::Null),
                };
                let mut step = json!({ "type": "filterFields", "frame": first, "mode": mode });
                let list = names(spec.get("names"));
                if !list.is_empty() {
                    step["names"] = json!(list);
                }
                if let Some(p) = text(spec, "pattern").filter(|p| !p.is_empty()) {
                    match name_pattern(&p) {
                        Ok(body) if crate::analysis::table::field_pattern(&body).is_err() => {
                            let short = short_pattern(&p);
                            notes.push(
                                note(
                                    "step_pattern",
                                    format!("the pattern {short} is no regular expression Kalzit can read; the step was left out"),
                                )
                                .with("pattern", &short),
                            );
                            continue;
                        }
                        Ok(body) if !body.is_empty() => step["pattern"] = json!(body),
                        Ok(_) => {}
                        Err(flags) => {
                            notes.push(
                                note(
                                    "step_pattern_flags",
                                    format!("the pattern {p} uses the flags {flags}, which Kalzit does not read; the step was left out"),
                                )
                                .with("pattern", &p)
                                .with("flags", &flags),
                            );
                            continue;
                        }
                    }
                }
                if o.get("byVariable").and_then(Value::as_bool) == Some(true) {
                    let variable = o.pointer("/include/variable").and_then(Value::as_str).unwrap_or("?");
                    notes.push(
                        note(
                            "step_by_variable",
                            format!("{kind} was driven by the variable {variable}; Kalzit steps take fixed names"),
                        )
                        .with("kind", &kind)
                        .with("variable", variable),
                    );
                    continue;
                }
                Some(step)
            }
            "filterByValue" => {
                let conditions: Vec<Value> = o
                    .get("filters")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .take(crate::analysis::MAX_CONDITIONS)
                    .filter_map(|f| row_condition(f, notes))
                    .collect();
                let mode = if text(&o, "type").as_deref() == Some("exclude") { "drop" } else { "keep" };
                let match_ = if text(&o, "match").as_deref() == Some("all") { "all" } else { "any" };
                Some(json!({ "type": "filterRows", "frame": first, "mode": mode, "match": match_,
                             "conditions": conditions }))
            }
            "limit" => {
                if let Some(Value::String(variable)) = o.get("limitField") {
                    notes.push(
                        note(
                            "step_by_variable",
                            format!("{kind} was driven by the variable {variable}; Kalzit steps take fixed numbers"),
                        )
                        .with("kind", &kind)
                        .with("variable", variable),
                    );
                    continue;
                }
                let count = o.get("limitField").and_then(Value::as_u64).unwrap_or(10);
                let count = count.clamp(1, u64::from(crate::analysis::MAX_LIMIT));
                Some(json!({ "type": "limit", "frame": first, "count": count }))
            }
            "convertFieldType" => {
                let mut seen = BTreeSet::new();
                let mut conversions = Vec::new();
                for c in o.get("conversions").and_then(Value::as_array).into_iter().flatten() {
                    let Some(field) = text(c, "targetField").filter(|f| !f.is_empty()) else { continue };
                    let destination = text(c, "destinationType").unwrap_or_default();
                    let to = match destination.as_str() {
                        "number" => "number",
                        "string" => "string",
                        "time" => "time",
                        "boolean" => "bool",
                        _ => {
                            notes.push(
                                note(
                                    "step_conversion",
                                    format!(
                                        "the conversion of {field} to {destination} has no counterpart and was left out"
                                    ),
                                )
                                .with("field", &field)
                                .with("type", &destination),
                            );
                            continue;
                        }
                    };
                    if !seen.insert(field.clone()) {
                        continue;
                    }
                    let mut conversion = json!({ "field": field, "to": to });
                    if let Some(format) = text(c, "dateFormat").filter(|f| !f.is_empty() && to == "time") {
                        if plain_time_format(&format) {
                            conversion["format"] = json!(format);
                        } else {
                            notes.push(
                                note(
                                    "step_time_format",
                                    format!("the time format {format} uses parts Kalzit does not read; ISO 8601 is read instead"),
                                )
                                .with("format", &format),
                            );
                        }
                    }
                    conversions.push(conversion);
                }
                Some(json!({ "type": "convert", "frame": first, "conversions": conversions }))
            }
            "reduce" => {
                let mut calculations: Vec<String> = Vec::new();
                for r in names(o.get("reducers")) {
                    match reducer(&r) {
                        Some(c) if !calculations.contains(&c) => {
                            notes.extend(reducer_note(&r));
                            calculations.push(c);
                        }
                        Some(_) => {}
                        None => notes.push(
                            note("step_reducer", format!("the calculation {r} has no counterpart and was left out"))
                                .with("reducer", &r),
                        ),
                    }
                }
                let mode = if text(&o, "mode").as_deref() == Some("reduceFields") { "columns" } else { "rows" };
                Some(json!({ "type": "reduceSeries", "frame": first, "mode": mode, "calculations": calculations }))
            }
            "calculateField" => calculate_step(&o, first, notes),
            "sortBy" => {
                let by: Vec<Value> = o
                    .get("sort")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|s| {
                        let field = text(s, "field")?;
                        Some(json!({ "field": field, "desc": s.get("desc").and_then(Value::as_bool).unwrap_or(false) }))
                    })
                    .collect();
                (!by.is_empty()).then(|| json!({ "type": "sort", "frame": first, "by": by }))
            }
            "groupBy" => group_step(&o, first, notes),
            // Joins put the queries together: each further query is joined onto the first.
            "joinByField" if !combined => {
                let on = match text(&o, "byField") {
                    Some(field) => json!({ "by": "key", "leftField": field, "rightField": field }),
                    None => json!({ "by": "time" }),
                };
                let mode = match text(&o, "mode").as_deref() {
                    Some("inner") => "inner",
                    Some("outerTabular") => {
                        notes.push(note("step_join_tabular", "the tabular outer join became an outer join"));
                        "outer"
                    }
                    _ => "outer",
                };
                for (n, right) in ref_ids.iter().skip(1).enumerate() {
                    let mut step = json!({ "type": "join", "left": first, "right": right, "on": on, "mode": mode,
                                           "id": format!("g{}-{}", i + 1, n + 1) });
                    if tr.get("disabled").and_then(Value::as_bool) == Some(true) {
                        step["disabled"] = json!(true);
                    }
                    if crate::analysis::check_steps(std::slice::from_ref(&step), &refs, "transformations").is_ok() {
                        out.push(step);
                    }
                }
                combined = true;
                continue;
            }
            // One query, or the queries already are one table: nothing to join.
            "joinByField" => continue,
            "merge" if !combined => {
                per_frame = false;
                notes.push(note(
                    "step_merge",
                    "merge became stack tables: rows with equal values are not combined into one",
                ));
                Some(json!({ "type": "stack", "frames": ref_ids }))
            }
            // One query, or the queries already are one table: nothing to merge.
            "merge" => continue,
            "seriesToRows" => {
                per_frame = false;
                // Once the queries are one table, only the first is left to read.
                let frames: Vec<&str> =
                    if combined { vec![first.as_str()] } else { ref_ids.iter().map(String::as_str).collect() };
                Some(json!({ "type": "seriesToRows", "frames": frames }))
            }
            _ => {
                notes.push(
                    note("step_dropped", format!("Grafana's {kind} has no Kalzit step and was left out"))
                        .with("kind", &kind),
                );
                continue;
            }
        };
        let Some(mut step) = step else {
            notes.push(
                note("step_empty", format!("Grafana's {kind} had nothing Kalzit could take over and was left out"))
                    .with("kind", &kind),
            );
            continue;
        };
        step["id"] = json!(format!("g{}", i + 1));
        if tr.get("disabled").and_then(Value::as_bool) == Some(true) {
            step["disabled"] = json!(true);
        }
        if crate::analysis::check_steps(std::slice::from_ref(&step), &refs, "transformations").is_err() {
            notes.push(
                note("step_empty", format!("Grafana's {kind} had nothing Kalzit could take over and was left out"))
                    .with("kind", &kind),
            );
            continue;
        }
        if per_frame && !combined {
            notes.push(
                note("step_first_query", format!("{kind} works on query {first} only"))
                    .with("kind", &kind)
                    .with("refId", first),
            );
        }
        if !per_frame {
            combined = true;
        }
        out.push(step);
    }
    out
}

/// A panel's options that fail Kalzit's checks: the option the check names (`options.lineWidth`)
/// goes along on its own, so the UI's sentence holds no English; the check's text stays the detail.
fn options_default(detail: &str) -> ImportNote {
    let field: String = detail
        .split_whitespace()
        .next()
        .filter(|w| w.starts_with("options.") || w.starts_with("fieldConfig."))
        .map(|w| w.trim_end_matches([':', ',', ';']).to_string())
        .unwrap_or_default();
    let text = format!("options fell back to the defaults ({detail})");
    if field.is_empty() {
        note("options_default", text).with("detail", detail)
    } else {
        note("options_default_field", text).with("field", field).with("detail", detail)
    }
}

/// Panels an import converts at most: as many as a dashboard holds (`model::MAX_PANELS`).
pub(super) const MAX_IMPORT_PANELS: usize = model::MAX_PANELS;
/// Bytes an import may copy library panels and v2 elements with, across all their uses; a
/// dashboard holds at most `model::MAX_MODEL_BYTES`, so more could never be saved.
pub(super) const MAX_EXPANDED_BYTES: usize = 4 * model::MAX_MODEL_BYTES;

/// Panels left out past the import's caps (`MAX_IMPORT_PANELS`, `MAX_EXPANDED_BYTES`).
pub(super) fn panels_capped(count: usize) -> ImportNote {
    note(
        "panels_capped",
        format!("{count} panels past the first {MAX_IMPORT_PANELS}, or past the size a dashboard holds, were left out"),
    )
    .with("count", count)
    .with("max", MAX_IMPORT_PANELS)
}

/// A panel's or row's repeat over a variable that does not take several values.
fn repeat_dropped(repeat: &str) -> ImportNote {
    note(
        "repeat_dropped",
        format!("the repeat over {repeat} was dropped: that variable does not take several values here"),
    )
    .with("variable", repeat)
}

/// A Grafana time (`now-6h`, an ISO time or Unix milliseconds as text) in Kalzit's form.
fn time(raw: Option<&str>, fallback: &str) -> (String, bool) {
    let Some(raw) = raw.map(str::trim).filter(|r| !r.is_empty()) else { return (fallback.into(), true) };
    if raw.starts_with("now") {
        return (raw.to_string(), false);
    }
    if let Ok(ms) = raw.parse::<i64>()
        && let Some(t) = chrono::DateTime::from_timestamp_millis(ms)
    {
        return (t.to_rfc3339_opts(chrono::SecondsFormat::Secs, true), false);
    }
    if chrono::DateTime::parse_from_rfc3339(raw).is_ok() {
        return (raw.to_string(), false);
    }
    (fallback.into(), true)
}

/// Seconds of a Grafana length (`30s`, `5m`, `1h`, `1d`).
fn seconds(raw: &str) -> Option<u32> {
    let raw = raw.trim();
    let digits = raw.chars().take_while(char::is_ascii_digit).count();
    let n: u32 = raw[..digits].parse().ok()?;
    let factor = match &raw[digits..] {
        "s" => 1,
        "m" => 60,
        "h" => 3600,
        "d" => 86_400,
        _ => return None,
    };
    n.checked_mul(factor)
}

/// The dashboard JSON inside whichever form the file has, the dashboard's Grafana uid, and the
/// dashboard notes reading it gave: the classic JSON, the `{ dashboard, meta }` answer of
/// Grafana's API, the v1 resource (classic JSON in `spec`) and the v2 resource.
fn dashboard_of(input: &Value) -> Result<(Value, Option<String>, Vec<ImportNote>), ConvertError> {
    if !input.is_object() {
        return Err(ConvertError::new("not_object", "the file is not a Grafana dashboard (expected a JSON object)"));
    }
    let uid_of = |v: &Value| text(v, "uid");
    if let (Some(api), Some(spec)) = (text(input, "apiVersion"), input.get("spec").filter(|s| s.is_object())) {
        let kind = text(input, "kind").unwrap_or_default();
        if kind != "Dashboard" {
            return Err(ConvertError::new(
                "resource_kind",
                format!("the file is a Grafana {kind} resource, not a dashboard"),
            )
            .with("kind", &kind));
        }
        let uid = input.pointer("/metadata/name").and_then(Value::as_str).map(String::from).or_else(|| uid_of(spec));
        let v2 = api.contains("/v2") || spec.get("elements").is_some();
        if v2 {
            let (dash, notes) = v2::to_classic(spec);
            return Ok((dash, uid, notes));
        }
        return Ok((spec.clone(), uid, Vec::new()));
    }
    let dash = input.get("dashboard").filter(|d| d.is_object() && input.get("panels").is_none()).unwrap_or(input);
    // A bare v2 spec, copied from the resource without its envelope.
    if dash.get("elements").is_some() && dash.get("layout").is_some() {
        let (out, notes) = v2::to_classic(dash);
        return Ok((out, uid_of(dash), notes));
    }
    Ok((dash.clone(), uid_of(dash), Vec::new()))
}

/// The place of a panel in the `gridPos` layout; a panel without one gets Grafana's default
/// size (12 by 8). Numbers are clamped to `0..=MAX_GRID_READ`, so sums over them cannot overflow.
fn grid_pos(p: &Value, key: &str) -> i64 {
    let fallback = match key {
        "w" => 12,
        "h" => 8,
        _ => 0,
    };
    match p.get("gridPos") {
        Some(g) if g.is_object() => g.get(key).and_then(Value::as_i64).unwrap_or(0).clamp(0, MAX_GRID_READ),
        _ => fallback,
    }
}

/// The largest grid number read from a file; Kalzit's grid ends well before (y at 10,000).
const MAX_GRID_READ: i64 = 100_000;

/// Grafana's old `[[name]]` syntax in a title, as `$name`.
fn plain_title(title: &str) -> String {
    let mut ignored = Vec::new();
    if title.contains("[[") { plain_variables(title, &mut ignored) } else { title.to_string() }
}

/// A data source a Grafana file names, by the key a mapping takes (GI-34), as the import page's
/// mapping step lists it (`ui/src/features/provisioning/grafana.ts`, `readGrafana`).
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSource {
    /// The uid, the name, `${DS_X}` or `default`.
    pub key: String,
    /// How the file names it: an input's label, else the key; empty for the default source.
    pub label: String,
    /// Grafana's plugin id, when the file says.
    pub grafana_type: String,
    /// The Kalzit kind of that plugin, when the import converts it.
    pub kind: Option<String>,
    /// Panels, variables and annotations that use it.
    pub uses: u32,
}

/// The data sources a Grafana file names, in the order they first appear; data source variables
/// are left out (their panels follow the pick), the source such a variable starts with is not.
pub fn file_sources(input: &Value) -> Result<Vec<FileSource>, ConvertError> {
    let (dash, _, _) = dashboard_of(input)?;
    let mut inputs = BTreeMap::new();
    for i in input.get("__inputs").or_else(|| dash.get("__inputs")).and_then(Value::as_array).into_iter().flatten() {
        if let (Some(name), Some(label)) = (text(i, "name"), text(i, "label").or_else(|| text(i, "pluginName")))
            && text(i, "type").as_deref() != Some("constant")
        {
            inputs.insert(name, label);
        }
    }
    let mut library = BTreeMap::new();
    match input.get("__elements").or_else(|| dash.get("__elements")) {
        Some(Value::Object(m)) => {
            for (k, e) in m {
                if let Some(model) = e.get("model").filter(|m| m.is_object()) {
                    library.insert(text(e, "uid").unwrap_or_else(|| k.clone()), model.clone());
                }
            }
        }
        Some(Value::Array(list)) => {
            for e in list {
                if let (Some(uid), Some(model)) = (text(e, "uid"), e.get("model").filter(|m| m.is_object())) {
                    library.insert(uid, model.clone());
                }
            }
        }
        _ => {}
    }
    let source_variables: BTreeSet<String> = dash
        .pointer("/templating/list")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|v| text(v, "type").as_deref() == Some("datasource"))
        .filter_map(|v| text(v, "name"))
        .collect();
    let mut out: Vec<FileSource> = Vec::new();
    let mut use_ref = |raw: Option<&Value>| {
        let r = source_ref(raw.filter(|v| !v.is_null()), &inputs);
        if r.special || r.variable.as_ref().is_some_and(|v| source_variables.contains(v)) {
            return;
        }
        let key = r.keys[0].clone();
        // An export's input (`${DS_PROM}`) shows by its label.
        let input = key.trim_start_matches("${").trim_start_matches('$').trim_end_matches('}');
        let label = match inputs.get(input) {
            Some(l) if key.starts_with('$') => l.clone(),
            _ if key == "default" => String::new(),
            _ => r.label,
        };
        match out.iter_mut().find(|s| s.key == key) {
            Some(s) => {
                s.uses += 1;
                if s.grafana_type.is_empty() {
                    s.grafana_type = r.grafana_type.clone();
                    s.kind = kalzit_kind(&r.grafana_type).map(String::from);
                }
            }
            None => out.push(FileSource {
                key,
                label,
                kind: kalzit_kind(&r.grafana_type).map(String::from),
                grafana_type: r.grafana_type,
                uses: 1,
            }),
        }
    };
    let grid = dash.get("panels").and_then(Value::as_array).into_iter().flatten();
    let old_rows = dash.get("rows").and_then(Value::as_array).into_iter().flatten();
    let mut panels: Vec<Value> = Vec::new();
    for p in grid {
        if text(p, "type").as_deref() == Some("row") {
            panels.extend(p.get("panels").and_then(Value::as_array).into_iter().flatten().cloned());
        } else {
            panels.push(p.clone());
        }
    }
    for r in old_rows {
        panels.extend(r.get("panels").and_then(Value::as_array).into_iter().flatten().cloned());
    }
    for panel in panels.iter().take(MAX_IMPORT_PANELS) {
        let panel =
            panel.get("libraryPanel").and_then(|l| text(l, "uid")).and_then(|uid| library.get(&uid)).unwrap_or(panel);
        if text(panel, "type").as_deref() == Some("text") || panel.get("libraryPanel").is_some() {
            continue;
        }
        let targets = panel.get("targets").and_then(Value::as_array).cloned().unwrap_or_default();
        let mut own = BTreeSet::new();
        for t in &targets {
            let raw = t.get("datasource").filter(|d| !d.is_null()).or(panel.get("datasource"));
            let key = source_ref(raw.filter(|v| !v.is_null()), &inputs).keys[0].clone();
            if own.insert(key) {
                use_ref(raw);
            }
        }
        if targets.is_empty() && panel.get("datasource").is_some() {
            use_ref(panel.get("datasource"));
        }
    }
    for v in dash.pointer("/templating/list").and_then(Value::as_array).into_iter().flatten() {
        match text(v, "type").as_deref() {
            Some("query" | "adhoc") => use_ref(v.get("datasource")),
            Some("datasource") => {
                if let Some(current) =
                    v.pointer("/current/value").and_then(Value::as_str).filter(|c| !c.starts_with('$'))
                {
                    use_ref(Some(&json!({ "uid": current, "type": text(v, "query").unwrap_or_default() })));
                }
            }
            _ => {}
        }
    }
    for a in dash.pointer("/annotations/list").and_then(Value::as_array).into_iter().flatten() {
        if a.get("builtIn").and_then(Value::as_i64) != Some(1) && text(a, "type").as_deref() != Some("dashboard") {
            use_ref(a.get("datasource"));
        }
    }
    Ok(out)
}

/// Converts a Grafana dashboard in English (see [`convert_with`]).
pub fn convert(input: &Value, sources: &BTreeMap<String, SourceTarget>) -> Result<Conversion, ConvertError> {
    convert_with(input, sources, &ConvertOptions::default())
}

/// Converts a Grafana dashboard file (see [`dashboard_of`] for the forms). `sources` maps a
/// Grafana data source's uid or name (or `${DS_X}` input, or `default` for panels without one)
/// to a Kalzit data source.
pub fn convert_with(
    input: &Value,
    sources: &BTreeMap<String, SourceTarget>,
    options: &ConvertOptions,
) -> Result<Conversion, ConvertError> {
    let (dash_value, source_uid, form_notes) = dashboard_of(input)?;
    let dash = &dash_value;
    let version = dash.get("schemaVersion").and_then(Value::as_i64);
    let mut dashboard_notes = form_notes;
    if let Some(v) = version {
        if v < MIN_SCHEMA_VERSION {
            return Err(ConvertError::new(
                "schema_too_old",
                format!("schemaVersion {v} is too old; the import reads {MIN_SCHEMA_VERSION} and newer"),
            )
            .with("version", v)
            .with("min", MIN_SCHEMA_VERSION));
        }
        if v > MAX_SCHEMA_VERSION {
            dashboard_notes.push(
                note(
                    "schema_newer",
                    format!(
                        "schemaVersion {v} is newer than the import knows ({MAX_SCHEMA_VERSION}); check the report"
                    ),
                )
                .with("version", v)
                .with("max", MAX_SCHEMA_VERSION),
            );
        }
    }
    if dash.get("panels").is_none() && dash.get("rows").is_none() {
        return Err(ConvertError::new("no_panels", "the JSON has neither panels nor rows; is it a Grafana dashboard?"));
    }
    let mut inputs = BTreeMap::new();
    let mut constants = BTreeMap::new();
    for i in input.get("__inputs").or_else(|| dash.get("__inputs")).and_then(Value::as_array).into_iter().flatten() {
        let Some(name) = text(i, "name") else { continue };
        if text(i, "type").as_deref() == Some("constant") {
            if let Some(value) = i.get("value").and_then(Value::as_str) {
                constants.insert(name, value.to_string());
            }
        } else if let Some(label) = text(i, "label").or_else(|| text(i, "pluginName")) {
            inputs.insert(name, label);
        }
    }
    // Library panels of an export for another instance: `__elements` by uid, kind 1 is a panel.
    let mut library = BTreeMap::new();
    let elements = input.get("__elements").or_else(|| dash.get("__elements"));
    let entries: Vec<(String, Value)> = match elements {
        Some(Value::Object(m)) => m.iter().map(|(k, v)| (k.clone(), v.clone())).collect(),
        Some(Value::Array(list)) => list.iter().filter_map(|v| Some((text(v, "uid")?, v.clone()))).collect(),
        _ => Vec::new(),
    };
    for (key, element) in entries {
        if element.get("kind").and_then(Value::as_i64).is_none_or(|k| k == 1)
            && let Some(model) = element.get("model").filter(|m| m.is_object())
        {
            let size = serde_json::to_string(model).map_or(usize::MAX, |s| s.len());
            library.insert(text(&element, "uid").unwrap_or(key), (model.clone(), size));
        }
    }
    // What the panels and rows repeat over, rows' own panels included, in the old row layout
    // (`rows[].repeat`, `rows[].panels[].repeat`) as in the grid.
    let mut repeated = BTreeSet::new();
    let grid = dash.get("panels").and_then(Value::as_array).into_iter().flatten();
    let old_rows = dash.get("rows").and_then(Value::as_array).into_iter().flatten();
    for p in grid.chain(old_rows) {
        let nested = p.get("panels").and_then(Value::as_array).into_iter().flatten();
        for q in std::iter::once(p).chain(nested) {
            if let Some(r) = text(q, "repeat") {
                repeated.insert(r);
            }
        }
    }
    let mut c = Converter {
        sources,
        inputs,
        report: Report { items: Vec::new() },
        variables: BTreeMap::new(),
        lists: BTreeSet::new(),
        repeated,
        checked_values: BTreeMap::new(),
        source_variables: BTreeMap::new(),
        library,
        constants,
        panel_ids: BTreeSet::new(),
        panels_seen: 0,
        expanded_bytes: 0,
        panels_left_out: 0,
        adhoc_filters_left: MAX_ADHOC_FILTERS,
        options,
    };
    let title_raw = text(dash, "title").unwrap_or_else(|| "Imported dashboard".into());
    let title = truncate(&title_raw, model::MAX_TITLE_CHARS);

    let mut variables = Vec::new();
    let list: Vec<&Value> =
        dash.get("templating").and_then(|t| t.get("list")).and_then(Value::as_array).into_iter().flatten().collect();
    for v in list.iter().take(100) {
        if let Some(v) = c.variable(v) {
            variables.push(v);
        }
    }
    if list.len() > 100 {
        dashboard_notes.push(
            note("variables_capped", format!("{} variables past the first 100 were left out", list.len() - 100))
                .with("count", list.len() - 100),
        );
    }

    let mut panels: Vec<Value> = Vec::new();
    let mut rows: Vec<Value> = Vec::new();
    let mut clones = 0usize;
    if let Some(list) = dash.get("panels").and_then(Value::as_array) {
        // gridPos layout: a row panel starts a row; the panels after it (or inside it, collapsed)
        // belong to it, placed from its top.
        let pos = grid_pos;
        let mut sorted: Vec<&Value> = list.iter().collect();
        sorted.sort_by_key(|p| (pos(p, "y"), pos(p, "x")));
        // Copies a repeat made and the file kept (Grafana before 10, provisioned files): Kalzit
        // repeats the panel or row itself, so a copy whose source is in the file stays out.
        let ids: BTreeSet<i64> = list
            .iter()
            .flat_map(|p| std::iter::once(p).chain(p.get("panels").and_then(Value::as_array).into_iter().flatten()))
            .filter_map(|p| p.get("id").and_then(Value::as_i64))
            .collect();
        let is_clone =
            |p: &Value| p.get("repeatPanelId").and_then(Value::as_i64).is_some_and(|source| ids.contains(&source));
        let mut current_row: Option<(String, i64)> = None;
        let mut in_clone_row = false;
        let mut index = 0;
        for p in sorted {
            index += 1;
            if text(p, "type").as_deref() == Some("row") {
                if is_clone(p) {
                    clones += 1 + p.get("panels").and_then(Value::as_array).map_or(0, Vec::len);
                    in_clone_row = true;
                    continue;
                }
                in_clone_row = false;
                let id = format!("row-{}", p.get("id").map_or(index.to_string(), ToString::to_string));
                let row_title = plain_title(&text(p, "title").unwrap_or_default());
                let mut row = json!({ "id": id, "title": truncate(&row_title, 200), "collapsed": p.get("collapsed").and_then(Value::as_bool).unwrap_or(false) });
                let mut notes = Vec::new();
                if let Some(repeat) = text(p, "repeat") {
                    if c.variables.get(&repeat) == Some(&true) {
                        row["repeat"] = json!({ "variable": repeat });
                    } else {
                        notes.push(repeat_dropped(&repeat));
                    }
                }
                c.report.add(ItemKind::Row, named(format!("row \"{row_title}\""), row_title.clone()), notes, false);
                rows.push(row);
                let top = pos(p, "y");
                current_row = Some((id.clone(), top));
                for inner in p.get("panels").and_then(Value::as_array).into_iter().flatten() {
                    index += 1;
                    if is_clone(inner) {
                        clones += 1;
                        continue;
                    }
                    let grid = (pos(inner, "x"), (pos(inner, "y") - top - 1).max(0), pos(inner, "w"), pos(inner, "h"));
                    if let Some(panel) = c.panel(inner, index, grid, Some(&id)) {
                        panels.push(panel);
                    }
                }
                continue;
            }
            // The panels after a left-out repeated row belong to that copy.
            if in_clone_row || is_clone(p) {
                clones += 1;
                continue;
            }
            let (row_id, offset) = match &current_row {
                Some((id, top)) => (Some(id.as_str()), top + 1),
                None => (None, 0),
            };
            let y = if p.get("gridPos").is_some_and(Value::is_object) {
                pos(p, "y") - offset
            } else {
                // Without a place: below everything placed so far.
                panels
                    .iter()
                    .map(|q| q["grid"]["y"].as_i64().unwrap_or(0) + q["grid"]["h"].as_i64().unwrap_or(0))
                    .max()
                    .unwrap_or(0)
            };
            let grid = (pos(p, "x"), y.max(0), pos(p, "w"), pos(p, "h"));
            let row_id = row_id.map(String::from);
            if let Some(panel) = c.panel(p, index, grid, row_id.as_deref()) {
                panels.push(panel);
            }
        }
    } else if let Some(list) = dash.get("rows").and_then(Value::as_array) {
        // The old layout: rows of panels with a width in twelfths (`span`) and a row height in px.
        dashboard_notes.push(note("row_layout", "the old row layout was laid out on the 24-column grid"));
        let mut index = 0;
        for (r, row) in list.iter().enumerate() {
            let height_px = match row.get("height") {
                Some(Value::String(s)) => s.trim_end_matches("px").trim().parse::<f64>().unwrap_or(250.0),
                Some(Value::Number(n)) => n.as_f64().unwrap_or(250.0),
                _ => 250.0,
            };
            let h = ((height_px / LEGACY_ROW_PX).ceil() as i64).clamp(1, 200);
            let row_title = plain_title(&text(row, "title").unwrap_or_default());
            let shown = row.get("showTitle").and_then(Value::as_bool).unwrap_or(false) || list.len() > 1;
            let row_id = shown.then(|| format!("row-{}", r + 1));
            // A row repeats as in the grid layout (GI-24); one without its own row line cannot.
            let repeat = text(row, "repeat");
            let row_id = row_id.or_else(|| repeat.as_ref().map(|_| format!("row-{}", r + 1)));
            if let Some(id) = &row_id {
                let mut out_row = json!({ "id": id, "title": truncate(&row_title, 200), "collapsed": row.get("collapse").and_then(Value::as_bool).unwrap_or(false) });
                let mut notes = Vec::new();
                if let Some(repeat) = &repeat {
                    if c.variables.get(repeat) == Some(&true) {
                        out_row["repeat"] = json!({ "variable": repeat });
                    } else {
                        notes.push(repeat_dropped(repeat));
                    }
                }
                rows.push(out_row);
                c.report.add(ItemKind::Row, named(format!("row \"{row_title}\""), row_title.clone()), notes, false);
            }
            let (mut x, mut y) = (0i64, 0i64);
            let mut line_h = h;
            for p in row.get("panels").and_then(Value::as_array).into_iter().flatten() {
                index += 1;
                let span = p.get("span").and_then(Value::as_f64).unwrap_or(12.0);
                let w = ((span * 2.0).round() as i64).clamp(1, 24);
                // A panel's own height (px) overrides its row's (GI-24).
                let own_h = match p.get("height") {
                    Some(Value::String(s)) => s.trim_end_matches("px").trim().parse::<f64>().ok(),
                    Some(Value::Number(n)) => n.as_f64(),
                    _ => None,
                }
                .filter(|px| px.is_finite() && *px > 0.0)
                .map_or(h, |px| ((px / LEGACY_ROW_PX).ceil() as i64).clamp(1, 200));
                if x + w > 24 {
                    x = 0;
                    y += line_h;
                    line_h = h;
                }
                line_h = line_h.max(own_h);
                if let Some(panel) = c.panel(p, index, (x, y, w, own_h), row_id.as_deref()) {
                    panels.push(panel);
                }
                x += w;
            }
        }
    }
    if c.panels_left_out > 0 {
        dashboard_notes.push(panels_capped(c.panels_left_out));
    }
    if clones > 0 {
        dashboard_notes.push(
            note("repeat_copies", format!("{clones} repeated copies were left out; Kalzit repeats them itself"))
                .with("count", clones),
        );
    }
    // Titles keep Grafana's old `[[name]]` syntax nowhere: Kalzit writes `$name`.
    for p in &mut panels {
        if let Some(t) = p["title"].as_str().filter(|t| t.contains("[[")).map(plain_title) {
            p["title"] = json!(truncate(&t, model::MAX_TITLE_CHARS));
        }
    }

    let mut annotations = Vec::new();
    for (i, a) in
        dash.get("annotations").and_then(|a| a.get("list")).and_then(Value::as_array).into_iter().flatten().enumerate()
    {
        if annotations.len() >= 20 {
            let name = text(a, "name").unwrap_or_else(|| format!("annotation {}", i + 1));
            c.report.add(
                ItemKind::Annotation,
                named(format!("annotation {name}"), text(a, "name").unwrap_or_default()),
                vec![note("annotations_capped", "a dashboard holds at most 20 annotation queries").with("max", 20)],
                true,
            );
        } else if let Some(a) = c.annotation(a, i) {
            annotations.push(a);
        }
    }
    let mut links = Vec::new();
    let raw_links = dash.get("links").and_then(Value::as_array).cloned().unwrap_or_default();
    for l in raw_links.iter().take(50) {
        if let Some(l) = c.link(l) {
            links.push(l);
        }
    }
    // Links past the 50 a dashboard keeps are named (GI-18).
    for l in raw_links.iter().skip(50) {
        let title = text(l, "title").unwrap_or_default();
        c.report.add(
            ItemKind::Link,
            named(format!("link {title}"), title.clone()),
            vec![note("links_capped", "a dashboard holds at most 50 links").with("max", 50)],
            true,
        );
    }

    let time_obj = dash.get("time").cloned().unwrap_or(Value::Null);
    let (from, from_guessed) = time(time_obj.get("from").and_then(Value::as_str), "now-6h");
    let (to, to_guessed) = time(time_obj.get("to").and_then(Value::as_str), "now");
    if from_guessed || to_guessed {
        dashboard_notes.push(note("time_range", "the time range could not be read and is the last 6 hours"));
    }
    let mut out = json!({
        "schemaVersion": model::SCHEMA_VERSION,
        "title": title,
        "timeRange": { "from": from, "to": to },
        "variables": variables,
        "panels": panels,
        "rows": rows,
        "annotations": annotations,
        "links": links,
    });
    let mut tags: Vec<String> = Vec::new();
    for tag in dash.get("tags").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
        let tag = tag.trim();
        if !tag.is_empty()
            && tag.chars().count() <= 50
            && !tags.iter().any(|t| t.eq_ignore_ascii_case(tag))
            && tags.len() < 20
        {
            tags.push(tag.to_string());
        }
    }
    out["tags"] = json!(tags);
    if let Some(r) = text(dash, "refresh") {
        match seconds(&r).filter(|s| (5..=86_400).contains(s)) {
            Some(s) => out["refreshSeconds"] = json!(s),
            None => dashboard_notes.push(
                note("refresh", format!("the refresh {r} is outside 5 seconds to a day and was dropped"))
                    .with("refresh", &r),
            ),
        }
    }
    match text(dash, "timezone").as_deref() {
        None | Some("") => {}
        Some("browser") => out["timeZone"] = json!("browser"),
        Some("utc") => out["timeZone"] = json!("UTC"),
        Some(zone) if zone.parse::<chrono_tz::Tz>().is_ok() => out["timeZone"] = json!(zone),
        Some(zone) => dashboard_notes
            .push(note("time_zone", format!("the time zone {zone} is not known and was dropped")).with("zone", zone)),
    }
    if let Some(day) = text(dash, "weekStart").filter(|d| ["monday", "sunday", "saturday"].contains(&d.as_str())) {
        out["weekStart"] = json!(day);
    }
    if let Some(month) = dash.get("fiscalYearStartMonth").and_then(Value::as_u64).filter(|m| (1..=11).contains(m)) {
        out["fiscalYearStartMonth"] = json!(month + 1);
    }
    let picker = dash.get("timepicker").cloned().unwrap_or(Value::Null);
    if let Some(delay) = text(&picker, "nowDelay") {
        if model::is_duration(&delay) && delay.ends_with(['s', 'm', 'h', 'd']) {
            out["nowDelay"] = json!(delay);
        } else {
            dashboard_notes.push(note("now_delay", format!("the now delay {delay} was dropped")).with("delay", &delay));
        }
    }
    let mut intervals: Vec<u32> = picker
        .get("refresh_intervals")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter_map(seconds)
        .filter(|s| (5..=86_400).contains(s))
        .collect();
    intervals.sort_unstable();
    intervals.dedup();
    intervals.truncate(20);
    if !intervals.is_empty() {
        out["refreshIntervals"] = json!(intervals);
    }
    match dash.get("graphTooltip").and_then(Value::as_i64) {
        Some(1) => out["sharedCursor"] = json!("crosshair"),
        Some(2) => out["sharedCursor"] = json!("tooltip"),
        // The old layout's shared cursor.
        _ if dash.get("sharedCrosshair").and_then(Value::as_bool) == Some(true) => {
            out["sharedCursor"] = json!("crosshair")
        }
        _ => {}
    }
    c.report.items.insert(
        0,
        ImportItem {
            kind: ItemKind::Dashboard,
            name: format!("dashboard \"{title_raw}\""),
            title: Some(title.clone()),
            status: if dashboard_notes.is_empty() { ItemStatus::Converted } else { ItemStatus::Approximated },
            notes: dashboard_notes,
        },
    );

    // The result goes through the same checks as every save. A failure here is Kalzit's, not the
    // file's: the converter made something the model refuses.
    let model_check = |detail: String| {
        ConvertError::new("model_check", format!("the converted dashboard does not pass Kalzit's checks: {detail}"))
            .with("detail", detail)
    };
    let parsed = model::parse(out).map_err(|e| model_check(e.to_string()))?;
    model::check_panel_options(&parsed, None).map_err(|(panel, e)| model_check(format!("panel {panel}: {e}")))?;
    let model = serde_json::to_value(&parsed).map_err(|e| model_check(e.to_string()))?;
    let mut counts = ImportCounts::default();
    for item in &c.report.items {
        match item.status {
            ItemStatus::Converted => counts.converted += 1,
            ItemStatus::Approximated => counts.approximated += 1,
            ItemStatus::Skipped => counts.skipped += 1,
        }
    }
    Ok(Conversion {
        model,
        report: ImportReport {
            source: "grafana".into(),
            source_version: version,
            title: title_raw,
            items: c.report.items,
            counts,
        },
        source_uid: source_uid.filter(|u| !u.trim().is_empty()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sources() -> BTreeMap<String, SourceTarget> {
        let mut m = BTreeMap::new();
        m.insert("prom-uid".into(), SourceTarget { id: "ds-prom".into(), kind: "prometheus".into() });
        m.insert("Postgres".into(), SourceTarget { id: "ds-pg".into(), kind: "postgres".into() });
        m.insert("DS_PROMETHEUS".into(), SourceTarget { id: "ds-prom".into(), kind: "prometheus".into() });
        m
    }

    #[test]
    fn comparisons_with_list_variables_become_list_tests() {
        let lists: BTreeSet<String> = ["channel".to_string(), "region".to_string()].into();
        let run = |sql: &str| {
            let mut notes = Vec::new();
            let out = list_comparisons(sql, "postgres", &lists, &mut notes);
            (out, notes.into_iter().map(|n| n.params["variable"].clone()).collect::<Vec<_>>())
        };
        assert_eq!(
            run("SELECT count(*) FROM orders WHERE channel = $channel AND $__timeFilter(created_at)"),
            (
                "SELECT count(*) FROM orders WHERE channel IN ($channel) AND $__timeFilter(created_at)".into(),
                vec!["$channel".to_string()]
            )
        );
        assert_eq!(
            run("WHERE region<>${region} OR channel != $channel").0,
            "WHERE region NOT IN (${region}) OR channel NOT IN ($channel)"
        );
        // Single values, other operators, longer expressions, literals and comments stay.
        for same in [
            "WHERE host = $host",
            "WHERE n >= $region",
            "WHERE channel IN ($channel)",
            "WHERE c = $channel || 'x'",
            "WHERE c = '$channel' -- c = $channel",
            "WHERE c = /* = $channel */ 1",
            // An operator in a comment before the variable is not its comparison.
            "SELECT 1 -- a =\n$channel",
            "WHERE c = /* x */ $channel",
        ] {
            assert_eq!(run(same), (same.to_string(), Vec::<String>::new()), "{same}");
        }
    }

    /// The repeated stat "Orders via $channel" of the corpus: Grafana repeats it once per
    /// channel, so `channel = $channel` saw one value there. Imported, the variable keeps its
    /// repeat and the comparison takes a list, so the statement passes the read-only check with
    /// "All" picked as well as with one value.
    /// The old row layout repeats too: a row's `repeat` and a row panel's `repeat` make a
    /// single-value variable with "All" take several values, and its comparisons a list.
    #[test]
    fn old_layout_rows_and_their_panels_count_as_repeats() {
        let custom = |name: &str, all: bool| json!({ "name": name, "type": "custom", "query": "web,shop", "includeAll": all, "multi": false });
        let panel = |id: i64, var: &str, repeat: Option<&str>| {
            let mut p = json!({ "id": id, "type": "stat", "title": format!("Orders {var}"), "span": 6,
                "datasource": "Postgres",
                "targets": [{ "refId": "A", "rawSql": format!("SELECT count(*) FROM orders WHERE c = ${var}") }] });
            if let Some(r) = repeat {
                p["repeat"] = json!(r);
            }
            p
        };
        let input = json!({
            "schemaVersion": 14, "title": "Old rows",
            "templating": { "list": [custom("channel", true), custom("region", true), custom("plain", false)] },
            "rows": [
                { "title": "Per channel", "repeat": "channel", "panels": [panel(1, "channel", None)] },
                { "title": "Regions", "panels": [panel(2, "region", Some("region")), panel(3, "plain", None)] }
            ]
        });
        let c = convert(&input, &sources()).unwrap();
        let variables = c.model["variables"].as_array().unwrap();
        let multi = |name: &str| variables.iter().find(|v| v["name"] == name).unwrap()["multi"].clone();
        assert_eq!((multi("channel"), multi("region"), multi("plain")), (json!(true), json!(true), Value::Null));
        let sql = |title: &str| {
            let p = c.model["panels"].as_array().unwrap().iter().find(|p| p["title"] == title).unwrap();
            p["targets"][0]["query"]["sql"].as_str().unwrap().to_string()
        };
        assert_eq!(sql("Orders channel"), "SELECT count(*) FROM orders WHERE c IN ($channel)");
        assert_eq!(sql("Orders region"), "SELECT count(*) FROM orders WHERE c IN ($region)");
        assert_eq!(sql("Orders plain"), "SELECT count(*) FROM orders WHERE c = $plain");
    }

    #[test]
    fn a_repeated_panel_over_a_variable_with_all_still_runs() {
        let input: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/grafana/corpus/rows-repeats.json")).unwrap();
        let mut sources = BTreeMap::new();
        sources.insert("shop-pg".into(), SourceTarget { id: "ds-pg".into(), kind: "postgres".into() });
        sources.insert("prom".into(), SourceTarget { id: "ds-prom".into(), kind: "prometheus".into() });
        let c = convert(&input, &sources).unwrap();
        let channel = c.model["variables"].as_array().unwrap().iter().find(|v| v["name"] == "channel").unwrap();
        assert_eq!((channel["multi"].clone(), channel["includeAll"].clone()), (json!(true), json!(true)), "{channel}");
        let panel = c.model["panels"].as_array().unwrap().iter().find(|p| p["title"] == "Orders via $channel").unwrap();
        assert_eq!(panel["repeat"]["variable"], "channel", "{panel}");
        let sql = panel["targets"][0]["query"]["sql"].as_str().unwrap();
        assert_eq!(sql, "SELECT count(*) FROM orders WHERE channel IN ($channel) AND $__timeFilter(created_at)");
        for value in [json!(["web", "shop", "phone"]), json!("web")] {
            let variables: BTreeMap<String, Value> = [("channel".to_string(), value.clone())].into();
            let ctx = crate::datasources::sql::Context {
                range: crate::shapes::TimeRange { from: 0, to: 1 },
                interval_ms: 1,
                variables: &variables,
                identifiers: None,
                identifier_variables: None,
                filters: &[],
                column_types: None,
            };
            let prepared = crate::datasources::sql::prepare(sql, crate::datasources::sql::Engine::Postgres, &ctx);
            assert!(prepared.is_ok(), "{value}: {:?}", prepared.err().map(|e| e.reason));
        }
        // The region panel compares a quoted multi-value variable; it takes a list too.
        let region = c.model["panels"].as_array().unwrap().iter().find(|p| p["title"] == "Revenue in $region").unwrap();
        assert!(region["targets"][0]["query"]["sql"].as_str().unwrap().contains("region IN ($region)"), "{region}");
    }

    #[test]
    fn prefixed_literals_stay_as_they_are_with_a_note() {
        for (sql, kind, literal) in [
            ("WHERE h = N'$host'", "mssql", "N'$host'"),
            ("WHERE h = E'%${host}%'", "postgres", "E'%${host}%'"),
            ("WHERE h = U&'$host'", "postgres", "U&'$host'"),
        ] {
            let mut notes = Vec::new();
            assert_eq!(quoted_sql_variables(sql, kind, &mut notes), sql);
            assert_eq!(notes.len(), 1, "{sql}: {notes:?}");
            assert_eq!(
                (notes[0].code.as_str(), notes[0].params["literal"].as_str()),
                ("sql_prefixed_variable", literal)
            );
        }
        // Without a variable a prefixed literal is simply kept.
        let mut notes = Vec::new();
        assert_eq!(quoted_sql_variables("WHERE h = N'web'", "mssql", &mut notes), "WHERE h = N'web'");
        assert!(notes.is_empty());
    }

    /// The report says "converted" only where the run-time expander takes the value.
    #[test]
    fn promql_notes_follow_the_expanders_places() {
        let checked: BTreeMap<String, Vec<String>> =
            [("win".to_string(), vec!["5m".to_string()]), ("n".to_string(), vec!["5".to_string()])].into();
        let flagged = |expr: &str| {
            let mut notes = Vec::new();
            promql_notes(expr, &checked, &mut notes);
            notes.iter().any(|n| n.code == "promql_variable_position")
        };
        for fine in ["rate(up[$win])", "up offset $win", "topk($n, up)", "up > $n", "up{job=\"$n\"}"] {
            assert!(!flagged(fine), "{fine}");
        }
        for fails in ["topk($win, up)", "rate(up[$n])", "up offset $n", "up{job=$n}", "rate(up[$other])"] {
            assert!(flagged(fails), "{fails}");
        }
        // A custom variable with several values or "All" is a list and never fits outside quotes.
        let dash = json!({
            "schemaVersion": 39,
            "templating": { "list": [
                { "name": "win", "type": "custom", "query": "5m,10m", "multi": true },
                { "name": "one", "type": "custom", "query": "5m,10m" }
            ] },
            "panels": [{ "id": 1, "type": "timeseries", "title": "a", "gridPos": { "x": 0, "y": 0, "w": 12, "h": 8 },
                "datasource": { "uid": "prom-uid", "type": "prometheus" },
                "targets": [{ "refId": "A", "expr": "rate(up[$win]) + rate(up[$one])" }] }]
        });
        let c = convert(&dash, &sources()).unwrap();
        let notes = &item(&c.report, "query A of panel").notes;
        let named: Vec<&str> = notes
            .iter()
            .filter(|n| n.code == "promql_variable_position")
            .flat_map(|n| n.params.values().map(String::as_str))
            .collect();
        assert!(
            named.iter().any(|v| v.contains("win")) && !named.iter().any(|v| v.contains("one")),
            "{:#?}",
            c.report.items
        );
    }

    /// A v2 file whose layout names one large element many times, or holds huge grid numbers,
    /// converts within the caps with a note instead of growing past them or overflowing.
    #[test]
    fn hostile_v2_layouts_stay_within_the_caps() {
        let big = "x".repeat(200_000);
        let items: Vec<Value> = (0..2000)
            .map(|i| json!({ "kind": "GridLayoutItem", "spec": { "x": 0, "y": i, "width": 12, "height": 8, "element": { "kind": "ElementReference", "name": "p" } } }))
            .collect();
        let spec = json!({
            "title": "Hostile",
            "elements": { "p": { "kind": "Panel", "spec": { "id": 1, "title": "p", "description": big,
                "vizConfig": { "group": "text", "spec": { "options": {} } } } } },
            "layout": { "kind": "GridLayout", "spec": { "items": items } }
        });
        let (dash, notes) = v2::to_classic(&spec);
        let placed = dash["panels"].as_array().unwrap().len();
        assert!(placed * 200_000 <= MAX_EXPANDED_BYTES + 200_000 && placed <= MAX_IMPORT_PANELS, "{placed}");
        let capped = notes.iter().find(|n| n.code == "panels_capped").expect("a cap note");
        assert_eq!(capped.params["count"], (2000 - placed).to_string());

        let huge = json!({
            "title": "Huge",
            "elements": { "p": { "kind": "Panel", "spec": { "id": i64::MAX, "title": "p", "vizConfig": { "group": "text" } } } },
            "layout": { "kind": "RowsLayout", "spec": { "rows": [
                { "kind": "RowsLayoutRow", "spec": { "title": "r", "layout": { "kind": "GridLayout", "spec": { "items": [
                    { "kind": "GridLayoutItem", "spec": { "x": i64::MAX, "y": i64::MAX, "width": i64::MAX, "height": i64::MIN,
                      "element": { "kind": "ElementReference", "name": "p" } } }
                ] } } } }
            ] } }
        });
        let (dash, _) = v2::to_classic(&huge);
        let p = &dash["panels"][1]["gridPos"];
        assert!(p["y"].as_i64().unwrap() <= 10_001 && p["x"].as_i64().unwrap() <= 10_000, "{p}");
        // The whole conversion runs through without overflowing (debug builds panic on one).
        let _ = convert(
            &json!({ "apiVersion": "dashboard.grafana.app/v2beta1", "kind": "Dashboard", "spec": huge }),
            &sources(),
        );
    }

    /// Many references to one large library panel stop at the byte cap with a note. The bulk
    /// sits in a field the converter drops, so only the copying would have grown.
    #[test]
    fn library_panels_are_copied_within_the_caps() {
        let model =
            json!({ "type": "text", "title": "Lib", "options": { "content": "hi" }, "junk": "x".repeat(300_000) });
        let size = serde_json::to_string(&model).unwrap().len();
        let refs: Vec<Value> = (0..100)
            .map(|i| json!({ "id": i, "gridPos": { "x": 0, "y": i * 8, "w": 12, "h": 8 }, "libraryPanel": { "uid": "lib", "name": "Lib" } }))
            .collect();
        let dash = json!({
            "schemaVersion": 39,
            "title": "Library",
            "__elements": { "lib": { "uid": "lib", "kind": 1, "model": model } },
            "panels": refs
        });
        let c = convert(&dash, &sources()).unwrap_or_else(|e| panic!("{}", e.text));
        let kept = c.model["panels"].as_array().unwrap().len();
        assert_eq!(kept, MAX_EXPANDED_BYTES / size, "{kept}");
        let capped = item(&c.report, "Library").notes.iter().find(|n| n.code == "panels_capped").cloned();
        assert_eq!(capped.map(|n| n.params["count"].clone()), Some((100 - kept).to_string()));
    }

    fn item<'a>(r: &'a ImportReport, name: &str) -> &'a ImportItem {
        r.items.iter().find(|i| i.name.contains(name)).unwrap_or_else(|| panic!("no item {name}: {:#?}", r.items))
    }

    #[test]
    fn transformations_become_steps_and_the_rest_is_reported() {
        let dash = json!({
            "schemaVersion": 39,
            "title": "Steps",
            "panels": [{
                "id": 1, "type": "table", "title": "T", "gridPos": { "x": 0, "y": 0, "w": 12, "h": 8 },
                "datasource": { "uid": "Postgres" },
                "targets": [{ "refId": "A", "rawSql": "select 1" }, { "refId": "B", "rawSql": "select 2" }],
                "transformations": [
                    { "id": "merge", "options": {} },
                    { "id": "organize", "options": {
                        "excludeByName": { "secret": true, "kept": false },
                        "indexByName": { "b": 1, "a": 0 },
                        "renameByName": { "a": "Alpha", "b": "" } } },
                    { "id": "filterFieldsByName", "options": { "include": { "names": ["Alpha"], "pattern": "/^c/" } } },
                    { "id": "filterFieldsByName", "options": { "include": { "pattern": "/^c/i" } } },
                    { "id": "filterByValue", "options": { "type": "exclude", "match": "all", "filters": [
                        { "fieldName": "Alpha", "config": { "id": "greater", "options": { "value": 5 } } },
                        { "fieldName": "Alpha", "config": { "id": "range", "options": { "from": 1, "to": 9 } } },
                        { "fieldName": "c", "config": { "id": "isNull", "options": {} } },
                        { "fieldName": "c", "config": { "id": "substring", "options": { "value": "x" } } } ] } },
                    { "id": "limit", "options": { "limitField": 20 }, "disabled": true },
                    { "id": "convertFieldType", "options": { "conversions": [
                        { "targetField": "t", "destinationType": "time", "dateFormat": "DD.MM.YYYY" },
                        { "targetField": "u", "destinationType": "time", "dateFormat": "MMM Do" },
                        { "targetField": "e", "destinationType": "enum" } ] } },
                    { "id": "reduce", "options": { "mode": "reduceFields", "reducers": ["lastNotNull", "p95", "mean", "last", "stdDev", "range"] } },
                    { "id": "seriesToRows", "options": {} },
                    { "id": "extractFields", "options": {} }
                ]
            }]
        });
        let out = convert(&dash, &sources()).unwrap();
        let panel = &out.model["panels"][0];
        let steps = panel["transformations"].as_array().unwrap();
        let types: Vec<&str> = steps.iter().map(|s| s["type"].as_str().unwrap()).collect();
        assert_eq!(
            types,
            ["stack", "organize", "filterFields", "filterRows", "limit", "convert", "reduceSeries", "seriesToRows"]
        );
        assert_eq!(steps[0]["frames"], json!(["A", "B"]));
        assert_eq!(steps[1]["order"], json!(["a", "b"]));
        assert_eq!(steps[1]["hide"], json!(["secret"]));
        assert_eq!(steps[1]["rename"], json!({ "a": "Alpha" }));
        assert_eq!(
            steps[2],
            json!({ "id": "g3", "type": "filterFields", "frame": "A", "mode": "keep",
                                     "names": ["Alpha"], "pattern": "^c" })
        );
        assert_eq!(steps[3]["mode"], "drop");
        assert_eq!(steps[3]["match"], "all");
        assert_eq!(
            steps[3]["conditions"],
            json!([{ "field": "Alpha", "op": "gt", "value": 5 },
                   { "field": "Alpha", "op": "between", "value": 1, "to": 9 },
                   { "field": "c", "op": "empty" }])
        );
        assert_eq!(steps[4]["disabled"], true);
        assert_eq!(
            steps[5]["conversions"],
            json!([{ "field": "t", "to": "time", "format": "DD.MM.YYYY" },
                                                   { "field": "u", "to": "time" }])
        );
        assert_eq!(steps[6]["calculations"], json!(["last", "p95", "mean", "lastRow", "stddev"]));
        assert_eq!(steps[6]["mode"], "columns");
        let codes: Vec<&str> = item(&out.report, "panel 1 \"T\"").notes.iter().map(|n| n.code.as_str()).collect();
        for code in [
            "step_merge",
            "step_matcher",
            "step_time_format",
            "step_conversion",
            "step_reducer",
            "step_dropped",
            "step_reducer_row",
            "step_reducer_sample",
            "step_pattern_flags",
        ] {
            assert!(codes.contains(&code), "{code}: {codes:?}");
        }
        // After the merge every step works on the one table left.
        assert!(!codes.contains(&"step_first_query"), "{codes:?}");
        // The converted dashboard passes the model's checks, steps included.
        crate::dashboards::model::parse(out.model.clone()).unwrap();
        // In order, every step reads only queries no earlier step used up.
        let mut alive: BTreeSet<String> = ["A".to_string(), "B".to_string()].into();
        for raw in steps {
            let step = crate::analysis::parse_step(raw).unwrap();
            let frames = step.kind.frames();
            assert!(frames.iter().all(|f| alive.contains(*f)), "{raw} reads a used-up query");
            if matches!(
                step.kind,
                crate::analysis::StepKind::Stack { .. } | crate::analysis::StepKind::SeriesToRows { .. }
            ) {
                for f in &frames[1..] {
                    alive.remove(*f);
                }
            }
        }
        assert_eq!(steps[7]["frames"], json!(["A"]));
    }

    #[test]
    fn name_patterns_match_as_in_grafana_and_bad_regexes_cost_only_their_condition() {
        let panel = |transformations: Value| {
            let dash = json!({
                "schemaVersion": 39, "title": "P",
                "panels": [{
                    "id": 1, "type": "table", "title": "T", "gridPos": { "x": 0, "y": 0, "w": 12, "h": 8 },
                    "datasource": { "uid": "Postgres" },
                    "targets": [{ "refId": "A", "rawSql": "select 1" }],
                    "transformations": transformations
                }]
            });
            let out = convert(&dash, &sources()).unwrap();
            let steps = out.model["panels"][0]["transformations"].as_array().cloned().unwrap_or_default();
            let notes = item(&out.report, "panel 1 \"T\"").notes.clone();
            (steps, notes)
        };
        // A pattern without slashes matches the whole name, the slash form anywhere.
        let (steps, _) = panel(json!([
            { "id": "filterFieldsByName", "options": { "include": { "pattern": "cpu" } } },
            { "id": "filterFieldsByName", "options": { "include": { "pattern": "/cpu/" } } }
        ]));
        assert_eq!(steps[0]["pattern"], "^cpu$");
        assert_eq!(steps[1]["pattern"], "cpu");
        let frame: crate::shapes::Frame = serde_json::from_value(json!({ "fields": [
            { "name": "cpu", "type": "number", "values": [1] },
            { "name": "cpu_user", "type": "number", "values": [2] } ] }))
        .unwrap();
        let kept = |pattern: &str| {
            let out =
                crate::analysis::table::filter_fields(&frame, crate::analysis::KeepDrop::Keep, &[], Some(pattern))
                    .unwrap();
            out.fields().iter().map(|f| f.name.clone()).collect::<Vec<_>>()
        };
        assert_eq!(kept(steps[0]["pattern"].as_str().unwrap()), ["cpu"]);
        assert_eq!(kept(steps[1]["pattern"].as_str().unwrap()), ["cpu", "cpu_user"]);
        // A name pattern Kalzit cannot read leaves the step out and names the pattern.
        let (steps, notes) = panel(json!([
            { "id": "filterFieldsByName", "options": { "include": { "pattern": "/\\d+/" } } }
        ]));
        assert!(steps.is_empty());
        assert!(notes.iter().any(|n| n.code == "step_pattern" && n.params["pattern"] == "/\\d+/"), "{notes:?}");
        // A condition with an unreadable regex goes alone; the step goes when none is left.
        let long = format!("(a|b)+{}", "x".repeat(100));
        let (steps, notes) = panel(json!([
            { "id": "filterByValue", "options": { "type": "include", "match": "any", "filters": [
                { "fieldName": "a", "config": { "id": "regex", "options": { "value": "\\d+" } } },
                { "fieldName": "a", "config": { "id": "regex", "options": { "value": long } } },
                { "fieldName": "a", "config": { "id": "regex", "options": { "value": "^x" } } } ] } },
            { "id": "filterByValue", "options": { "type": "include", "match": "any", "filters": [
                { "fieldName": "a", "config": { "id": "regex", "options": { "value": "(a|aa)+" } } } ] } }
        ]));
        assert_eq!(steps.len(), 1);
        assert_eq!(steps[0]["conditions"], json!([{ "field": "a", "op": "matches", "value": "^x" }]));
        let bad: Vec<&str> =
            notes.iter().filter(|n| n.code == "step_condition_pattern").map(|n| n.params["pattern"].as_str()).collect();
        assert_eq!(bad.len(), 3, "{notes:?}");
        assert_eq!(bad[0], "\\d+");
        assert_eq!(bad[1].chars().count(), 80);
        assert!(bad[1].ends_with('\u{2026}'));
        assert!(notes.iter().any(|n| n.code == "step_empty"), "{notes:?}");
    }

    #[test]
    fn quoted_sql_variables_become_bound_values_in_each_dialect() {
        let run = |sql: &str, kind: &str| {
            let mut notes = Vec::new();
            let out = quoted_sql_variables(sql, kind, &mut notes);
            (out, notes.into_iter().map(|n| n.code).collect::<Vec<_>>())
        };
        assert_eq!(
            run("WHERE host = '$host'", "postgres"),
            ("WHERE host = $host".into(), vec!["sql_quoted_variable".into()])
        );
        assert_eq!(run("WHERE h LIKE '%${host}%'", "postgres").0, "WHERE h LIKE ('%' || $host || '%')");
        assert_eq!(run("WHERE h LIKE '%$host'", "mysql").0, "WHERE h LIKE CONCAT('%', $host)");
        assert_eq!(run("WHERE h LIKE '$host%'", "mssql").0, "WHERE h LIKE ($host + '%')");
        // A doubled quote is text, an unquoted variable and a macro stay as they are.
        assert_eq!(run("WHERE a = 'it''s' AND b = $b AND $__timeFilter(t)", "postgres").1, Vec::<String>::new());
        // In MySQL double quotes hold text; elsewhere they hold a name.
        assert_eq!(run("SELECT \"$col\" FROM t", "postgres").0, "SELECT ${col:identifier} FROM t");
        assert_eq!(run("WHERE a = \"$v\"", "mysql").0, "WHERE a = $v");
        // SQL Server: a bracketed name that is one variable is an identifier variable, and a
        // quote inside a bracketed name opens no literal.
        assert_eq!(run("SELECT [$col] FROM t", "mssql").0, "SELECT ${col:identifier} FROM t");
        assert_eq!(run("SELECT [it's] FROM t WHERE h = '$host'", "mssql").0, "SELECT [it's] FROM t WHERE h = $host");
    }

    /// In MySQL and ClickHouse text a backslash escapes the next character, so `\'` does not end
    /// the literal: the variable after it is found in its own literal, not inside the first one.
    #[test]
    fn backslash_escapes_stay_inside_mysql_and_clickhouse_literals() {
        let lists: BTreeSet<String> = ["host".to_string()].into();
        for kind in ["mysql", "clickhouse"] {
            let mut notes = Vec::new();
            let sql = "WHERE name LIKE 'O\\'Neil%' AND host = '$host'";
            let quoted = quoted_sql_variables(sql, kind, &mut notes);
            assert_eq!(quoted, "WHERE name LIKE 'O\\'Neil%' AND host = $host", "{kind}");
            let codes: Vec<_> = notes.iter().map(|n| (n.code.as_str(), n.params["literal"].as_str())).collect();
            assert_eq!(codes, [("sql_quoted_variable", "'$host'")], "{kind}");
            let listed = list_comparisons(&quoted, kind, &lists, &mut notes);
            assert_eq!(listed, "WHERE name LIKE 'O\\'Neil%' AND host IN ($host)", "{kind}");
            // An escaped quote or `$` inside a literal around a variable stays text.
            let mut notes = Vec::new();
            assert_eq!(
                quoted_sql_variables("WHERE a LIKE 'O\\'$host\\$x'", kind, &mut notes),
                "WHERE a LIKE CONCAT('O\\'', $host, '\\$x')",
                "{kind}"
            );
            // A variable inside an escaped literal is not compared: `'a\' = $host'` is one text.
            assert_eq!(
                list_comparisons("WHERE a = 'x\\' = $host'", kind, &lists, &mut Vec::new()),
                "WHERE a = 'x\\' = $host'"
            );
        }
        // Elsewhere a backslash is a plain character and the quote ends the literal.
        let mut notes = Vec::new();
        assert_eq!(
            quoted_sql_variables("WHERE a = 'x\\' AND h = '$host'", "postgres", &mut notes),
            "WHERE a = 'x\\' AND h = $host"
        );
    }

    /// SQL Server reads `name = $x` in a select list as a column alias, so only comparisons after
    /// the list's top-level FROM become list tests.
    #[test]
    fn mssql_select_list_aliases_stay_as_they_are() {
        let lists: BTreeSet<String> = ["channel".to_string()].into();
        let run = |sql: &str, kind: &str| list_comparisons(sql, kind, &lists, &mut Vec::new());
        assert_eq!(
            run("SELECT label = $channel, n = count(*) FROM t WHERE c = $channel", "mssql"),
            "SELECT label = $channel, n = count(*) FROM t WHERE c IN ($channel)"
        );
        assert_eq!(run("SELECT label = $channel FROM t", "mssql"), "SELECT label = $channel FROM t");
        // A subquery's own select list stays too; the outer comparison does not.
        assert_eq!(
            run("SELECT a FROM t WHERE b IN (SELECT x = $channel FROM u) AND c = $channel", "mssql"),
            "SELECT a FROM t WHERE b IN (SELECT x = $channel FROM u) AND c IN ($channel)"
        );
        // A `from` in a literal, a bracketed name or a comment does not end the list.
        for same in [
            "SELECT 'from' AS k, label = $channel FROM t",
            "SELECT [from] = 1, label = $channel FROM t",
            "SELECT /* from */ label = $channel -- from\n FROM t",
        ] {
            assert_eq!(run(same, "mssql"), same, "{same}");
        }
        // A comparison inside a scalar subquery or a call in the list is one.
        assert_eq!(
            run("SELECT (SELECT max(v) FROM u WHERE c = $channel) AS m FROM t", "mssql"),
            "SELECT (SELECT max(v) FROM u WHERE c IN ($channel)) AS m FROM t"
        );
        assert_eq!(
            run("SELECT n = sum(CASE WHEN c = $channel THEN 1 END) FROM t", "mssql"),
            "SELECT n = sum(CASE WHEN c IN ($channel) THEN 1 END) FROM t"
        );
        // A subquery without FROM ends at its parenthesis.
        assert_eq!(
            run("SELECT a FROM t WHERE b = (SELECT 1) AND c = $channel", "mssql"),
            "SELECT a FROM t WHERE b = (SELECT 1) AND c IN ($channel)"
        );
        // Other engines read `=` in a select list as a comparison.
        assert_eq!(run("SELECT label = $channel FROM t", "postgres"), "SELECT label IN ($channel) FROM t");
        // N7: `=` names a column only where a list item starts (after select, distinct, top or a
        // comma); a CASE at the list's own level compares.
        assert_eq!(
            run("SELECT CASE WHEN c = $channel THEN 1 ELSE 0 END AS hit FROM t", "mssql"),
            "SELECT CASE WHEN c IN ($channel) THEN 1 ELSE 0 END AS hit FROM t"
        );
        for same in [
            "SELECT /* note */ label = $channel FROM t",
            "SELECT a, -- note\n label = $channel FROM t",
            "SELECT a, /* x */ -- y\n /* z */ label /* w */ = $channel FROM t",
            "SELECT a, 'x--y' AS b, label = $channel FROM t",
            "SELECT /* a -- b */ x, label = $channel FROM t",
            "SELECT /* a\n -- b */ x, label = $channel FROM t",
            "SELECT [a--b], label = $channel FROM t",
            "SELECT DISTINCT label = $channel FROM t",
            "SELECT TOP 10 label = $channel FROM t",
            "SELECT TOP (5) PERCENT WITH TIES [label] = $channel FROM t",
            "SELECT a, \"label\" = $channel FROM t",
        ] {
            assert_eq!(run(same, "mssql"), same, "{same}");
        }
        // N8: a bracketed name is skipped like a literal, `]]` inside it included.
        for same in ["SELECT [a = $channel] FROM t", "SELECT [x]]y = $channel] FROM t"] {
            assert_eq!(run(same, "mssql"), same, "{same}");
        }
        assert_eq!(
            run("SELECT [it's] FROM t WHERE c = $channel", "mssql"),
            "SELECT [it's] FROM t WHERE c IN ($channel)"
        );
    }

    #[test]
    fn plain_variables_take_kalzit_syntax() {
        let mut notes = Vec::new();
        assert_eq!(plain_variables("a [[host]] b ${env} c", &mut notes), "a $host b $env c");
        assert!(notes.is_empty());
        assert_eq!(plain_variables("x ${host:csv}", &mut notes), "x $host");
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].params["formats"], ":csv");
        // GI-14: formats become what Kalzit has for them.
        let mut notes = Vec::new();
        let sql = plain_variables_in(
            "SELECT ${col:raw} FROM t WHERE a IN (${ids:csv}) AND b = ${b:sqlstring} AND c IN ([[d:raw]]) ORDER BY ${o:doublequote}",
            Dialect::Sql,
            &mut notes,
        );
        assert_eq!(
            sql,
            "SELECT ${col:identifier} FROM t WHERE a IN ($ids) AND b = $b AND c IN ($d) ORDER BY ${o:identifier}"
        );
        let codes: Vec<&str> = notes.iter().map(|n| n.code.as_str()).collect();
        assert_eq!(codes, ["variable_format_identifier", "variable_format_identifier"], "{notes:?}");
        let mut notes = Vec::new();
        let promql = plain_variables_in(
            "up{job=~\"${job:regex}\", pod=~\"${pod:pipe}\"} + on() ${n:json}",
            Dialect::PromQl,
            &mut notes,
        );
        assert_eq!(promql, "up{job=~\"$job\", pod=~\"$pod\"} + on() $n");
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].params["formats"], ":json");
        let mut notes = Vec::new();
        assert_eq!(
            sql_query("WHERE $__timeFilter(t) AND t < $__timeTo()", "postgres", &mut notes),
            "WHERE $__timeFilter(t) AND t < $__timeTo"
        );
        assert!(notes.is_empty());
        // The time macros Grafana's SQL sources know run unchanged.
        let grouped = "SELECT $__timeGroupAlias(t, $__interval, 0), $__unixEpochGroup(u, '1m') FROM x                        WHERE $__unixEpochFilter(u) AND $__unixEpochNanoFrom() < n AND $__time(t) IS NOT NULL";
        assert_eq!(sql_query(grouped, "postgres", &mut notes), grouped);
        assert!(notes.is_empty(), "{notes:?}");
        sql_query("SELECT $__unknownMacro(t)", "postgres", &mut notes);
        assert_eq!(notes[0].code, "sql_macro");
        assert_eq!(notes[0].params["macro"], "$__unknownMacro");
        assert!(notes[0].text.contains("$__unknownMacro"), "{notes:?}");
    }

    #[test]
    fn variable_options_come_along_or_say_why_not() {
        let input = json!({
            "schemaVersion": 39, "title": "Vars", "panels": [],
            "templating": { "list": [
                { "name": "job", "type": "query", "datasource": { "type": "prometheus", "uid": "prom-uid" },
                  "query": { "query": "up" }, "regex": "/(?<text>.+/", "sort": 7, "includeAll": true,
                  "current": { "value": "$__all" }, "allowCustomValue": true },
                { "name": "level", "type": "textbox", "query": "x", "includeAll": true }
            ] }
        });
        let c = convert(&input, &sources()).unwrap();
        let job = &c.model["variables"][0];
        assert!(job.get("regex").is_none());
        assert_eq!((job["sort"].clone(), job["includeAll"].clone()), (json!("alphabetical"), json!(true)));
        assert_eq!((job["current"].clone(), job["allowCustom"].clone()), (json!("$__all"), json!(true)));
        assert!(job.get("allValue").is_none());
        let codes: Vec<&str> = item(&c.report, "variable job").notes.iter().map(|n| n.code.as_str()).collect();
        assert_eq!(codes, ["variable_regex_invalid", "variable_sort_natural"]);
        assert!(!item(&c.report, "variable job").notes[0].params["detail"].is_empty());
        // A regex Kalzit could run but not store: its own code, with the limit the UI names.
        let mut notes = Vec::new();
        let mut out = json!({});
        query_options(&json!({ "regex": "a".repeat(MAX_VARIABLE_TEXT_CHARS + 1) }), &mut out, &mut notes);
        assert!(out.get("regex").is_none());
        assert_eq!(notes[0].code, "variable_regex_too_long");
        assert_eq!(notes[0].params["max"], MAX_VARIABLE_TEXT_CHARS.to_string());
        // "All" belongs only to variables with a list of values.
        assert!(c.model["variables"][1].get("includeAll").is_none());
        model::parse(c.model.clone()).unwrap();
    }

    #[test]
    fn prometheus_helpers_become_helper_queries() {
        assert_eq!(
            prometheus_helper("label_values(up{env=\"$env\", job=~\"a,b\"}, instance)").unwrap(),
            json!({ "helper": "labelValues", "label": "instance", "metric": "up", "filter": "env=\"$env\", job=~\"a,b\"" })
        );
        assert_eq!(prometheus_helper("label_values(job)").unwrap(), json!({ "helper": "labelValues", "label": "job" }));
        assert_eq!(
            prometheus_helper("label_values({job=\"x\"}, pod)").unwrap(),
            json!({ "helper": "labelValues", "label": "pod", "filter": "job=\"x\"" })
        );
        assert_eq!(prometheus_helper("label_names()").unwrap(), json!({ "helper": "labelNames" }));
        assert_eq!(prometheus_helper("label_names(up)").unwrap(), json!({ "helper": "labelNames", "metric": "up" }));
        assert_eq!(prometheus_helper("metrics(node_.*)").unwrap(), json!({ "helper": "metrics", "regex": "node_.*" }));
        assert_eq!(prometheus_helper("metrics()").unwrap(), json!({ "helper": "metrics" }));
        assert_eq!(
            prometheus_helper("query_result(topk(5, sum by (job) (rate(x[5m]))))").unwrap(),
            json!({ "helper": "queryResult", "expr": "topk(5, sum by (job) (rate(x[5m])))" })
        );
        for bad in [
            "label_values(up, a b)",
            "label_values(rate(up[5m]), job)",
            "query_result()",
            "label_values(up",
            "metrics(x) y",
        ] {
            assert_eq!(prometheus_helper(bad).unwrap_err().code, "variable_helper_unparsed", "{bad}");
        }
    }

    /// Helpers, data source variables, ad hoc filters and two-valued custom variables convert,
    /// and every variable made passes the model's checks.
    #[test]
    fn new_variable_kinds_come_along_or_say_why_not() {
        let input = json!({
            "schemaVersion": 39, "title": "Kinds", "panels": [],
            "templating": { "list": [
                { "name": "job", "type": "query", "datasource": { "type": "prometheus", "uid": "prom-uid" },
                  "query": { "query": "label_values(up{env=\"${env}\"}, job)" }, "sort": 1, "refresh": 2 },
                { "name": "pgv", "type": "query", "datasource": { "type": "postgres", "uid": "Postgres" },
                  "query": "label_values(x)" },
                { "name": "src", "type": "datasource", "query": "prometheus", "regex": "/prod/",
                  "current": { "value": "DS_PROMETHEUS" } },
                { "name": "nosrc", "type": "datasource", "query": "loki" },
                { "name": "odd", "type": "datasource", "query": "grafana-x-datasource" },
                { "name": "filters", "type": "adhoc", "datasource": { "type": "prometheus", "uid": "prom-uid" },
                  "filters": [ { "key": "env", "operator": "=", "value": "prod" },
                               { "key": "pod", "operator": "=|", "value": "a" },
                               { "key": "", "operator": "=", "value": "x" } ] },
                { "name": "flag", "type": "custom", "query": "false, true", "current": { "value": "true" } },
                { "name": "pick", "type": "custom", "query": "true, false", "multi": true }
            ] }
        });
        let c = convert(&input, &sources()).unwrap();
        let vars = c.model["variables"].as_array().unwrap();
        let of = |name: &str| vars.iter().find(|v| v["name"] == name).cloned();
        assert_eq!(
            of("job").unwrap(),
            json!({ "name": "job", "type": "query", "datasourceId": "ds-prom", "sort": "alphabetical",
                    "refresh": "timeRange",
                    "query": { "helper": "labelValues", "label": "job", "metric": "up", "filter": "env=\"$env\"" } })
        );
        assert!(of("pgv").is_none());
        assert_eq!(item(&c.report, "variable pgv").notes[0].code, "variable_helper");
        assert_eq!(
            of("src").unwrap(),
            json!({ "name": "src", "type": "datasource", "datasourceKind": "prometheus", "current": "ds-prom",
                    "regex": "/prod/" })
        );
        assert_eq!(item(&c.report, "variable nosrc").notes[0].code, "variable_datasource_no_source");
        assert_eq!(item(&c.report, "variable odd").notes[0].code, "variable_datasource_kind");
        assert_eq!(
            of("filters").unwrap(),
            json!({ "name": "filters", "type": "adhoc", "datasourceId": "ds-prom",
                    "current": [{ "key": "env", "operator": "=", "value": "prod" }] })
        );
        let filters = item(&c.report, "variable filters");
        assert_eq!(
            (filters.notes[0].code.as_str(), filters.notes[0].params["count"].as_str()),
            ("variable_adhoc_filters", "2")
        );
        assert_eq!(
            of("flag").unwrap(),
            json!({ "name": "flag", "type": "switch", "onValue": "true", "offValue": "false", "current": "true" })
        );
        assert_eq!(item(&c.report, "variable flag").notes[0].code, "variable_custom_switch");
        assert_eq!(of("pick").unwrap()["type"], "custom");
        model::parse(c.model.clone()).unwrap();
    }

    /// The dashboard holds at most 20 filters over all its ad hoc variables, and each keeps only
    /// the comparisons its source applies; what is left out is counted in the note.
    #[test]
    fn ad_hoc_filters_keep_the_limit_and_their_comparisons() {
        let filters = |n: usize, op: &str| -> Vec<Value> {
            (0..n).map(|i| json!({ "key": format!("k{i}"), "operator": op, "value": "v" })).collect()
        };
        let all = |extra: Vec<Value>| -> Vec<Value> {
            ["=", "!=", "=~", "!~", "<", ">"]
                .iter()
                .map(|op| json!({ "key": "k", "operator": op, "value": "1" }))
                .chain(extra)
                .collect()
        };
        let mut sources = sources();
        sources.insert("es".into(), SourceTarget { id: "ds-es".into(), kind: "elasticsearch".into() });
        let input = json!({
            "schemaVersion": 39, "title": "Filters", "panels": [],
            "templating": { "list": [
                { "name": "a", "type": "adhoc", "datasource": { "type": "prometheus", "uid": "prom-uid" },
                  "filters": filters(12, "=") },
                { "name": "b", "type": "adhoc", "datasource": { "type": "prometheus", "uid": "prom-uid" },
                  "filters": filters(10, "!=") }
            ] }
        });
        let c = convert(&input, &sources).unwrap();
        let count = |name: &str| {
            c.model["variables"].as_array().unwrap().iter().find(|v| v["name"] == name).unwrap()["current"]
                .as_array()
                .map_or(0, Vec::len)
        };
        assert_eq!((count("a"), count("b")), (12, 8));
        let b = item(&c.report, "variable b");
        assert_eq!((b.notes[0].code.as_str(), b.notes[0].params["count"].as_str()), ("variable_adhoc_filters", "2"));
        model::parse(c.model.clone()).unwrap();

        let ops = |kind_uid: &str, kind: &str| -> Vec<String> {
            let input = json!({
                "schemaVersion": 39, "title": "Ops", "panels": [],
                "templating": { "list": [
                    { "name": "f", "type": "adhoc", "datasource": { "type": kind, "uid": kind_uid }, "filters": all(vec![]) }
                ] }
            });
            let c = convert(&input, &sources).unwrap();
            model::parse(c.model.clone()).unwrap();
            c.model["variables"][0]["current"]
                .as_array()
                .unwrap()
                .iter()
                .map(|f| f["operator"].as_str().unwrap().to_string())
                .collect()
        };
        assert_eq!(ops("prom-uid", "prometheus"), ["=", "!=", "=~", "!~"]);
        assert_eq!(ops("Postgres", "postgres"), ["=", "!=", "<", ">"]);
        assert_eq!(ops("es", "elasticsearch"), ["=", "!=", "=~", "!~", "<", ">"]);
    }

    #[test]
    fn newer_forms_are_read_and_unknown_ones_refused_with_a_code() {
        let none = BTreeMap::new();
        // A bare v2 spec and a newer schema convert; the newer schema says so in the report.
        assert!(convert(&json!({ "title": "v2", "elements": {}, "layout": {} }), &none).is_ok());
        let newer = convert(&json!({ "schemaVersion": 99, "panels": [] }), &none).unwrap();
        let notes = &newer.report.items[0].notes;
        assert!(notes.iter().any(|n| n.code == "schema_newer" && n.params["version"] == "99"), "{notes:?}");
        // A v1 resource is the classic JSON in `spec`.
        let v1 = json!({ "apiVersion": "dashboard.grafana.app/v1beta1", "kind": "Dashboard",
                         "metadata": { "name": "abc" }, "spec": { "title": "R", "schemaVersion": 41, "panels": [] } });
        assert_eq!(convert(&v1, &none).unwrap().source_uid.as_deref(), Some("abc"));
        let folder = json!({ "apiVersion": "folder.grafana.app/v1", "kind": "Folder", "spec": { "title": "F" } });
        let err = convert(&folder, &none).unwrap_err();
        assert_eq!((err.code, err.params["kind"].as_str()), ("resource_kind", "Folder"));
        assert_eq!(convert(&json!({ "title": "x" }), &none).unwrap_err().code, "no_panels");
        assert_eq!(convert(&json!([1]), &none).unwrap_err().code, "not_object");
        let old = convert(&json!({ "schemaVersion": 3, "panels": [] }), &none).unwrap_err();
        assert_eq!(old.code, "schema_too_old");
    }

    /// GI-21: a pie keeps "all values" without a note only where its SQL answers a table; a pie on
    /// series says when it gives one slice per row; other panels say they reduce per column.
    #[test]
    fn all_values_on_a_pie_is_noted_unless_sql_tables_give_the_rows() {
        let sources = sources();
        let codes = |kind: &str, uid: &str, target: Value| -> Vec<String> {
            let input = json!({ "schemaVersion": 39, "panels": [{
                "id": 1, "type": kind, "title": "P", "gridPos": { "x": 0, "y": 0, "w": 6, "h": 4 },
                "datasource": { "uid": uid }, "targets": [target],
                "options": { "reduceOptions": { "values": true, "calcs": ["lastNotNull"] } } }] });
            let c = convert(&input, &sources).unwrap();
            let item = c.report.items.iter().find(|i| i.name.contains("panel 1")).unwrap();
            item.notes.iter().map(|n| n.code.clone()).filter(|c| c.starts_with("reduce")).collect()
        };
        let sql = json!({ "refId": "A", "format": "table", "rawSql": "SELECT channel, count(*) FROM o GROUP BY 1" });
        let prom = json!({ "refId": "A", "expr": "sum by (job) (up)" });
        assert!(codes("piechart", "Postgres", sql.clone()).is_empty());
        let series = json!({ "refId": "A", "format": "time_series", "rawSql": "SELECT t, v FROM m" });
        assert_eq!(codes("piechart", "Postgres", series), ["reduce_all_values_pie"]);
        assert_eq!(codes("piechart", "prom-uid", prom), ["reduce_all_values_pie"]);
        assert_eq!(codes("stat", "Postgres", sql), ["reduce_all_values"]);
    }

    #[test]
    fn rows_place_their_panels_from_their_top() {
        let input = json!({
            "schemaVersion": 39, "title": "Rows",
            "panels": [
                { "id": 1, "type": "stat", "title": "Top", "gridPos": { "x": 0, "y": 0, "w": 6, "h": 4 },
                  "datasource": { "type": "prometheus", "uid": "prom-uid" }, "targets": [{ "refId": "A", "expr": "up" }] },
                { "id": 2, "type": "row", "title": "Details", "collapsed": false, "gridPos": { "x": 0, "y": 4, "w": 24, "h": 1 } },
                { "id": 3, "type": "timeseries", "title": "In row", "gridPos": { "x": 0, "y": 5, "w": 30, "h": 8 },
                  "datasource": { "type": "prometheus", "uid": "prom-uid" }, "targets": [{ "refId": "A", "expr": "rate(x[5m])" }] },
                { "id": 4, "type": "row", "title": "Closed", "collapsed": true, "gridPos": { "x": 0, "y": 13, "w": 24, "h": 1 },
                  "panels": [
                    { "id": 5, "type": "text", "title": "Note", "gridPos": { "x": 0, "y": 16, "w": 12, "h": 3 },
                      "options": { "mode": "markdown", "content": "# Hi" } }
                  ] }
            ]
        });
        let c = convert(&input, &sources()).unwrap();
        let panels = c.model["panels"].as_array().unwrap();
        assert_eq!(panels.len(), 3);
        assert!(panels[0].get("rowId").is_none());
        assert_eq!(panels[1]["rowId"], "row-2");
        assert_eq!(panels[1]["grid"], json!({ "x": 0, "y": 0, "w": 24, "h": 8 }));
        assert_eq!(panels[2]["rowId"], "row-4");
        assert_eq!(panels[2]["grid"]["y"], 2);
        assert_eq!(c.model["rows"][1]["collapsed"], true);
        assert_eq!(item(&c.report, "panel 3 \"In row\"").status, ItemStatus::Approximated);
    }

    #[test]
    fn geomaps_become_maps_with_their_marker_layers() {
        let input = json!({
            "schemaVersion": 39, "title": "Sites",
            "panels": [
                { "id": 7, "type": "geomap", "title": "Umsatz je Stadt", "gridPos": { "x": 0, "y": 0, "w": 12, "h": 9 },
                  "datasource": { "type": "postgres", "uid": "Postgres" },
                  "targets": [{ "refId": "A", "rawSql": "SELECT 1" }, { "refId": "B", "rawSql": "SELECT 2" }],
                  "options": {
                    "view": { "id": "coords", "lat": 51, "lon": 10, "zoom": 5 },
                    "basemap": { "type": "default", "name": "Basemap" },
                    "tooltip": { "mode": "none" },
                    "layers": [
                      { "type": "markers", "name": "Cities",
                        "location": { "mode": "coords", "latitude": "lat", "longitude": "lon" },
                        "config": { "style": { "size": { "field": "umsatz", "min": 1, "max": 99 },
                                               "color": { "fixed": "green" } } },
                        "filterData": { "id": "byRefId", "options": "B" } },
                      { "type": "markers", "name": "Lands",
                        "location": { "mode": "lookup", "lookup": "land", "gazetteer": "public/gazetteer/usa-states.json" },
                        "config": { "style": { "color": { "field": "umsatz" } } } },
                      { "type": "heatmap", "name": "Heat" },
                      { "type": "route", "name": "Ways" }
                    ]
                  } }
            ]
        });
        let c = convert(&input, &sources()).unwrap();
        let panel = &c.model["panels"][0];
        assert_eq!(panel["type"], "map");
        assert_eq!(
            panel["options"],
            json!({
                "layers": [
                    { "kind": "points", "place": "coords", "latField": "lat", "lonField": "lon",
                      "valueField": "umsatz", "sizeFrom": 2, "sizeTo": 40, "color": "single", "result": 2 },
                    { "kind": "points", "place": "lookup", "keyField": "land", "valueField": "umsatz",
                      "color": "scale" },
                ],
                "tooltip": { "mode": "hidden" },
            })
        );
        let it = item(&c.report, "panel 7 \"Umsatz je Stadt\"");
        assert_eq!(it.status, ItemStatus::Approximated);
        let codes: Vec<&str> = it.notes.iter().map(|n| n.code.as_str()).collect();
        assert_eq!(
            codes,
            ["geomap_basemap", "geomap_gazetteer", "geomap_layer", "geomap_layer", "geomap_view"],
            "{:#?}",
            it.notes
        );
        assert_eq!(it.notes[2].params["type"], "heatmap");
        assert!(crate::dashboards::panel_options::check("map", &panel["options"], &panel["fieldConfig"]).is_ok());
    }

    #[test]
    fn xy_charts_and_trends_keep_their_fields() {
        let target = json!([{ "refId": "A", "expr": "up" }]);
        let ds = json!({ "type": "prometheus", "uid": "prom-uid" });
        let input = json!({
            "schemaVersion": 39, "title": "Shapes",
            "panels": [
                { "id": 1, "type": "xychart", "title": "Matchers", "gridPos": { "x": 0, "y": 0, "w": 12, "h": 8 },
                  "datasource": ds, "targets": target,
                  "fieldConfig": { "defaults": { "custom": { "show": "points+lines", "pointSize": { "min": 2, "max": 60 }, "fillOpacity": 40 } } },
                  "options": { "mapping": "manual", "legend": { "displayMode": "list", "placement": "right" },
                    "series": [
                      { "x": { "matcher": { "id": "byName", "options": "basket" } },
                        "y": { "matcher": { "id": "byName", "options": "days" } },
                        "size": { "matcher": { "id": "byName", "options": "orders" } },
                        "color": { "matcher": { "id": "byName", "options": "score" } } },
                      { "x": { "matcher": { "id": "byName", "options": "a" } }, "y": { "matcher": { "id": "byName", "options": "b" } } }
                    ] } },
                { "id": 2, "type": "xychart", "title": "Older", "gridPos": { "x": 12, "y": 0, "w": 12, "h": 8 },
                  "datasource": ds, "targets": target,
                  "options": { "seriesMapping": "auto", "dims": { "x": "basket" }, "series": [{ "pointColor": { "field": "region" } }] } },
                { "id": 3, "type": "trend", "title": "Retention", "gridPos": { "x": 0, "y": 8, "w": 24, "h": 8 },
                  "datasource": ds, "targets": target,
                  "options": { "xField": "age_days", "tooltip": { "mode": "multi" } } }
            ]
        });
        let c = convert(&input, &sources()).unwrap();
        let panels = c.model["panels"].as_array().unwrap();
        assert_eq!(panels[0]["type"], "xy");
        let o = &panels[0]["options"];
        assert_eq!(o["mapping"], "manual");
        assert_eq!((o["x"].as_str(), o["y"].as_str()), (Some("basket"), Some("days")));
        assert_eq!((o["sizeBy"].as_str(), o["colorBy"].as_str()), (Some("orders"), Some("score")));
        assert_eq!((o["sizeMin"].as_u64(), o["sizeMax"].as_u64()), (Some(2), Some(40)));
        assert_eq!(o["show"], "both");
        assert_eq!(o["pointOpacity"], 40);
        assert_eq!(o["legend"]["placement"], "right");
        let matchers = item(&c.report, "panel 1 \"Matchers\"");
        assert_eq!(matchers.notes[0].code, "xy_series");
        assert_eq!(matchers.notes[0].params["count"], "2");
        // 60 px became 40: said in the report.
        assert_eq!(matchers.notes[1].code, "xy_point_size");
        assert_eq!(matchers.status, ItemStatus::Approximated);
        let older = &panels[1]["options"];
        assert!(older.get("mapping").is_none(), "{older}");
        assert_eq!(older["colorBy"], "region");
        assert_eq!(item(&c.report, "panel 2 \"Older\"").notes[0].code, "xy_auto");
        assert_eq!(panels[2]["type"], "trend");
        assert_eq!(panels[2]["options"]["xField"], "age_days");
        assert_eq!(panels[2]["options"]["tooltip"]["mode"], "all");
        assert_eq!(item(&c.report, "panel 3 \"Retention\"").status, ItemStatus::Converted);
    }

    #[test]
    fn axes_legend_values_tooltips_and_panel_texts_are_carried() {
        let input = json!({
            "schemaVersion": 39, "title": "Axes",
            "panels": [
                { "id": 1, "type": "timeseries", "title": "Revenue", "gridPos": { "x": 0, "y": 0, "w": 12, "h": 8 },
                  "description": "Per host.", "transparent": true,
                  "datasource": { "type": "prometheus", "uid": "prom-uid" }, "targets": [{ "refId": "A", "expr": "up" }],
                  "options": {
                    "legend": { "displayMode": "table", "placement": "right", "showLegend": true, "width": 250,
                                "calcs": ["lastNotNull", "last", "sum", "stdDev", "diff", "delta", "allValues"] },
                    "tooltip": { "mode": "multi", "sort": "desc", "hideZeros": true, "maxWidth": 320, "maxHeight": 50 }
                  },
                  "fieldConfig": { "defaults": { "custom": {
                    "axisPlacement": "right", "axisLabel": "Umsatz", "axisWidth": 64, "axisGridShow": false,
                    "axisColorMode": "series", "axisBorderShow": true, "axisCenteredZero": true,
                    "axisSoftMin": 0, "axisSoftMax": 100,
                    "scaleDistribution": { "type": "symlog", "log": 2, "linearThreshold": 10 }
                  } }, "overrides": [] } },
                { "id": 2, "type": "barchart", "title": "Bars", "gridPos": { "x": 12, "y": 0, "w": 12, "h": 8 },
                  "datasource": { "type": "prometheus", "uid": "prom-uid" }, "targets": [{ "refId": "A", "expr": "up" }],
                  "options": { "legend": { "displayMode": "list", "placement": "bottom", "calcs": ["sum"] } },
                  "fieldConfig": { "defaults": { "custom": { "scaleDistribution": { "type": "log", "log": 10 } } } } }
            ]
        });
        let c = convert(&input, &sources()).unwrap();
        let panels = c.model["panels"].as_array().unwrap();
        let ts = &panels[0];
        assert_eq!(ts["description"], "Per host.");
        assert_eq!(ts["transparent"], true);
        assert_eq!(
            ts["options"]["legend"],
            json!({ "mode": "table", "placement": "right", "width": 250,
                    "values": ["last", "lastRow", "sum", "stddev", "delta"] })
        );
        assert_eq!(
            ts["options"]["tooltip"],
            json!({ "mode": "all", "sort": "desc", "hideZeros": true, "maxWidth": 320 })
        );
        assert_eq!(
            ts["fieldConfig"]["defaults"],
            json!({ "axisPlacement": "right", "axisLabel": "Umsatz", "axisWidth": 64, "axisGrid": "off",
                    "axisColor": "series", "axisLine": true, "axisCenteredZero": true, "axisSoftMin": 0.0,
                    "axisSoftMax": 100.0, "axisScale": "symlog", "axisLogBase": 2 })
        );
        let notes: Vec<_> = item(&c.report, "panel 1 \"Revenue\"").notes.iter().map(|n| n.code.clone()).collect();
        assert!(notes.contains(&"legend_calcs".to_string()), "{notes:?}");
        assert!(notes.contains(&"axis_symlog".to_string()), "{notes:?}");
        assert!(notes.contains(&"legend_sample".to_string()), "{notes:?}");
        let legend_note =
            item(&c.report, "panel 1 \"Revenue\"").notes.iter().find(|n| n.code == "legend_calcs").unwrap();
        assert_eq!(legend_note.params["calcs"], "delta, allValues");
        assert_eq!(panels[1]["options"]["legend"]["values"], json!(["sum"]));
        assert_eq!(panels[1]["fieldConfig"]["defaults"]["axisScale"], "log");
        // What was carried passes Kalzit's own checks, so no option fell back to the defaults.
        assert!(!notes.iter().any(|n| n.starts_with("options_default")), "{notes:?}");
    }

    #[test]
    fn query_options_and_table_footers_are_carried() {
        let prom = json!({ "type": "prometheus", "uid": "prom-uid" });
        let input = json!({
            "schemaVersion": 39, "title": "Options",
            "panels": [
                { "id": 1, "type": "table", "title": "Totals", "gridPos": { "x": 0, "y": 0, "w": 12, "h": 8 },
                  "datasource": prom, "targets": [{ "refId": "A", "expr": "up" }],
                  "maxDataPoints": 500, "interval": ">30s", "cacheTimeout": "60", "hideTimeOverride": true,
                  "options": { "footer": { "show": true, "reducer": ["sum", "mean"], "fields": "" } } },
                { "id": 2, "type": "table", "title": "Named", "gridPos": { "x": 12, "y": 0, "w": 12, "h": 8 },
                  "datasource": prom, "targets": [{ "refId": "A", "expr": "up" }],
                  "maxDataPoints": 0, "interval": "1w",
                  "options": { "footer": { "show": true, "reducer": ["lastNotNull"], "fields": ["Value", "Value"] } } }
            ]
        });
        let c = convert(&input, &sources()).unwrap();
        let totals = &c.model["panels"][0];
        assert_eq!(totals["maxDataPoints"], 500);
        assert_eq!(totals["minInterval"], "30s");
        assert_eq!(totals["cacheTimeout"], "60s");
        assert_eq!(totals["hideTimeNote"], true);
        assert_eq!(
            totals["options"]["footer"],
            json!({ "show": true, "over": "all", "columns": [], "numbers": "sum" })
        );
        let codes: Vec<_> = item(&c.report, "panel 1 \"Totals\"").notes.iter().map(|n| n.code.clone()).collect();
        assert!(codes.contains(&"footer_calcs".to_string()), "{codes:?}");
        let named = &c.model["panels"][1];
        assert!(named.get("maxDataPoints").is_none() && named.get("minInterval").is_none());
        assert_eq!(named["options"]["footer"]["columns"], json!([{ "column": "Value", "calc": "last" }]));
        let codes: Vec<_> = item(&c.report, "panel 2 \"Named\"").notes.iter().map(|n| n.code.clone()).collect();
        assert!(codes.contains(&"min_interval".to_string()), "{codes:?}");
    }

    #[test]
    fn table_footer_calculations_map_and_say_where_they_differ() {
        let footer_of = |footer: Value| {
            let input = json!({
                "schemaVersion": 39, "title": "Footer",
                "panels": [{ "id": 1, "type": "table", "title": "T", "gridPos": { "x": 0, "y": 0, "w": 12, "h": 8 },
                  "datasource": { "type": "prometheus", "uid": "prom-uid" }, "targets": [{ "refId": "A", "expr": "up" }],
                  "options": { "footer": footer } }]
            });
            let c = convert(&input, &sources()).unwrap();
            let notes: Vec<(String, Option<String>)> = item(&c.report, "panel 1 \"T\"")
                .notes
                .iter()
                .map(|n| (n.code.clone(), n.params.get("grafana").cloned()))
                .collect();
            (c.model["panels"][0]["options"].get("footer").cloned(), notes)
        };
        let calc = |footer: &Option<Value>| footer.as_ref().map(|f| f["numbers"].clone());
        let approximated = |notes: &[(String, Option<String>)], grafana: &str| {
            notes.iter().any(|(code, g)| code == "footer_approximated" && g.as_deref() == Some(grafana))
        };
        // Same calculation under another name: no note.
        for (grafana, kalzit) in
            [("diff", "delta"), ("diffperc", "deltaPercent"), ("p95", "p95"), ("lastNotNull", "last")]
        {
            let (footer, notes) = footer_of(json!({ "show": true, "reducer": [grafana] }));
            assert_eq!(calc(&footer), Some(json!(kalzit)), "{grafana}");
            assert!(!notes.iter().any(|(code, _)| code.starts_with("footer")), "{grafana}: {notes:?}");
        }
        // Calculated differently: kept, with a note.
        for (grafana, kalzit) in [("delta", "delta"), ("stdDev", "stddev"), ("variance", "variance")] {
            let (footer, notes) = footer_of(json!({ "show": true, "reducer": [grafana] }));
            assert_eq!(calc(&footer), Some(json!(kalzit)), "{grafana}");
            assert!(approximated(&notes, grafana), "{grafana}: {notes:?}");
        }
        let (footer, notes) = footer_of(json!({ "show": true, "reducer": ["sum"], "countRows": true }));
        assert_eq!(calc(&footer), Some(json!("count")));
        assert!(approximated(&notes, "countRows"), "{notes:?}");
        // No counterpart, or out of range: dropped with a note.
        for grafana in ["allValues", "p0", "p100", "p05"] {
            let (footer, notes) = footer_of(json!({ "show": true, "reducer": [grafana] }));
            assert!(footer.is_none(), "{grafana}");
            assert!(notes.iter().any(|(code, _)| code == "footer_calc"), "{grafana}: {notes:?}");
        }
        // Off: nothing.
        assert!(footer_of(json!({ "show": false, "reducer": ["sum"] })).0.is_none());
    }

    #[test]
    fn items_carry_their_title_and_notes_their_code() {
        let input = json!({
            "schemaVersion": 39, "title": "Codes",
            "annotations": { "list": [{ "datasource": { "type": "prometheus", "uid": "elsewhere" } }] }, "timezone": "Mars/Base", "time": { "from": "now-1h", "to": "now" },
            "panels": [
                { "id": 1, "type": "row", "title": "Details", "gridPos": { "x": 0, "y": 0, "w": 24, "h": 1 } },
                { "id": 2, "type": "worldmap", "title": "Sites", "gridPos": { "x": 0, "y": 1, "w": 6, "h": 4 } },
                { "id": 3, "type": "stat", "title": "Up", "gridPos": { "x": 6, "y": 1, "w": 6, "h": 4 },
                  "datasource": { "type": "prometheus", "uid": "elsewhere" }, "targets": [{ "refId": "B", "expr": "up" }] }
            ]
        });
        let c = convert(&input, &sources()).unwrap();
        let dashboard = item(&c.report, "dashboard \"Codes\"");
        assert_eq!(dashboard.title.as_deref(), Some("Codes"));
        assert_eq!(dashboard.notes[0].code, "time_zone");
        assert_eq!(dashboard.notes[0].params["zone"], "Mars/Base");
        assert_eq!(item(&c.report, "row \"Details\"").title.as_deref(), Some("Details"));
        let sites = item(&c.report, "panel 2 \"Sites\"");
        assert_eq!(sites.title.as_deref(), Some("Sites"));
        assert_eq!(sites.notes[0].code, "panel_type");
        assert_eq!(sites.notes[0].params["type"], "worldmap");
        let annotation = item(&c.report, "annotation annotation 1");
        assert_eq!(annotation.title.as_deref(), Some(""));
        assert_eq!(c.model["annotations"].as_array().map_or(0, Vec::len), 0);
        let query = item(&c.report, "query B of panel \"Up\"");
        assert_eq!(query.title.as_deref(), Some("Up · B"));
        assert_eq!(query.notes[0].code, "no_mapping");
        assert_eq!(query.notes[0].params["source"], "elsewhere");
        let note = options_default("options.lineWidth must be 1 to 3");
        assert_eq!(note.code, "options_default_field");
        assert_eq!(note.params["field"], "options.lineWidth");
        assert!(note.text.contains("must be 1 to 3"), "{note:?}");
        assert_eq!(options_default("invalid type: string").code, "options_default");
        // Reports stored by an older server: plain notes and no title.
        let old: ImportItem = serde_json::from_value(
            json!({ "kind": "panel", "name": "panel 1 \"A\"", "status": "skipped", "notes": ["why"] }),
        )
        .unwrap();
        assert_eq!(old.title, None);
        assert_eq!(old.notes, vec![super::note("", "why")]);
    }
}
