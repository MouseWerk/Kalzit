//! Zabbix, read through its JSON-RPC API: the history of items as time series, in the `frame`
//! shape. This is the light first step of the full Zabbix source of M11 (docs/PLAN.md), which adds
//! problems, events, hosts and maps on the same client (`rpc`).
//!
//! Read-only by construction: the client sends only the reading methods it allows
//! (`rpc::READ_METHODS`: `apiinfo.version`, `item.get`, `history.get`) and refuses any other name
//! before a request leaves the server; the query form has no method field at all. Give the API
//! token a user role with read access only.

pub mod rpc;

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use serde::Deserialize;
use serde_json::{Value, json};

use super::frame::{Column, FrameBuilder};
use super::{
    Connection, DataSourcePlugin, Detail, FieldError, Health, Kind, SettingField, SettingType, SourceError,
    SourceQuery, SourceSchema,
};
use crate::shapes::{FieldType, NoticeSeverity, QueryResult, Shape};

const SETTINGS: &[SettingField] = &[
    SettingField::new("url", "datasources.settings.zabbixUrl", SettingType::String).target().required(),
    SettingField::new("apiToken", "datasources.settings.token", SettingType::String).secret(),
    SettingField::new("caCert", "datasources.settings.caCert", SettingType::Text).target(),
    super::tls::SKIP_VERIFY_FIELD,
];
/// Item lists and health answers are small; this keeps a misbehaving server from filling memory.
const MAX_SMALL_RESPONSE: usize = 16 * 1024 * 1024;
/// Items one query reads; more are cut off with a notice.
pub const MAX_ITEMS: usize = 100;
/// Item keys the schema lists for completion.
const MAX_SCHEMA_KEYS: usize = 10_000;
/// Integers above this lose digits in JavaScript.
const MAX_SAFE_INT: u64 = (1 << 53) - 1;
/// The highest history type (`4`, text); `5` (binary) is not read.
const MAX_HISTORY: u8 = 4;

pub fn kind() -> Kind {
    Kind { name: "Zabbix", hint_key: "datasources.kinds.zabbix.hint", settings: SETTINGS, plugin: Arc::new(Zabbix) }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Settings {
    url: String,
    ca_cert: Option<String>,
    tls_skip_verify: Option<bool>,
}

/// `{"itemid": "23296"}` or `{"key": "system.cpu.load[all,avg1]", "host": "web-01"}`, with an
/// optional history type (`0` float, `1` character, `2` log, `3` unsigned, `4` text; default: the
/// item's own) and `latest` for only the newest value of each item.
#[derive(Deserialize, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ZabbixQuery {
    #[serde(default)]
    pub itemid: Option<String>,
    #[serde(default)]
    pub key: Option<String>,
    #[serde(default)]
    pub host: Option<String>,
    #[serde(default)]
    pub history: Option<u8>,
    #[serde(default)]
    pub latest: bool,
}

/// A query with its variables replaced: which items, and how to read them.
#[derive(Debug, PartialEq)]
pub struct Prepared {
    pub items: ItemFilter,
    pub host: Option<String>,
    pub history: Option<u8>,
    pub latest: bool,
}

#[derive(Debug, PartialEq)]
pub enum ItemFilter {
    Ids(Vec<String>),
    Keys(Vec<String>),
}

pub struct Zabbix;

async fn client(conn: &Connection) -> Result<Arc<rpc::Client>, SourceError> {
    conn.shared(|| async {
        let s: Settings = conn.settings_as()?;
        rpc::Client::open(conn, &s.url, s.ca_cert, s.tls_skip_verify == Some(true))
    })
    .await
}

#[async_trait::async_trait]
impl DataSourcePlugin for Zabbix {
    fn kind(&self) -> &'static str {
        "zabbix"
    }

    fn shapes(&self) -> &'static [Shape] {
        &[Shape::Frame]
    }

    fn check_settings(&self, settings: &Value) -> Result<(), FieldError> {
        let s = Settings::deserialize(settings)
            .map_err(|e| FieldError::new("settings", "settings.invalid", e.to_string()).with("detail", e))?;
        rpc::endpoint(&s.url).map_err(|d| FieldError { field: "url", detail: d.with("field", "url") })?;
        super::check_pem("caCert", s.ca_cert.as_deref())?;
        Ok(())
    }

    /// The version (`apiinfo.version`, without the token), then one item read with the token, so
    /// a refused token fails the test.
    async fn health(&self, conn: &Connection) -> Health {
        let check = async {
            let c = client(conn).await?;
            let version = c.call("apiinfo.version", json!([]), MAX_SMALL_RESPONSE, None).await?;
            let version = version.as_str().ok_or_else(rpc::not_zabbix)?.to_string();
            c.call("item.get", json!({ "output": ["itemid"], "limit": 1 }), MAX_SMALL_RESPONSE, None).await?;
            Ok::<_, SourceError>(version)
        };
        match check.await {
            Ok(version) => Health::connected("Zabbix", &version, false),
            Err(e) => Health::failed(&e),
        }
    }

    /// The item keys the token may read, for completion.
    async fn schema(&self, conn: &Connection) -> Result<SourceSchema, SourceError> {
        let c = client(conn).await?;
        let items = c
            .call("item.get", json!({ "output": ["key_"], "limit": MAX_SCHEMA_KEYS }), MAX_SMALL_RESPONSE, None)
            .await?;
        let keys: BTreeSet<String> =
            items.as_array().into_iter().flatten().filter_map(|i| i["key_"].as_str().map(String::from)).collect();
        Ok(SourceSchema::Metrics { metrics: keys.into_iter().collect(), labels: Vec::new() })
    }

    async fn query(&self, conn: &Connection, req: SourceQuery) -> Result<QueryResult, SourceError> {
        let q: ZabbixQuery = req.parse()?;
        let prepared = prepare(&q, &req)?;
        let c = client(conn).await?;
        let timeout = req.limits.timeout;
        match tokio::time::timeout(timeout, run(&c, &prepared, &req)).await {
            Ok(result) => result,
            Err(_) => Err(SourceError::Timeout(timeout.as_secs())),
        }
    }
}

/// Checks the query and puts the variables in.
pub fn prepare(q: &ZabbixQuery, req: &SourceQuery) -> Result<Prepared, SourceError> {
    let filled = |text: &Option<String>| -> Result<Vec<String>, SourceError> {
        match text.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
            Some(t) => expand(t, req),
            None => Ok(Vec::new()),
        }
    };
    let ids = filled(&q.itemid)?;
    let keys = filled(&q.key)?;
    let items = match (ids.is_empty(), keys.is_empty()) {
        (false, true) => {
            if let Some(bad) = ids.iter().find(|id| id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit())) {
                return Err(SourceError::rejected(
                    "zabbix.itemid_invalid",
                    format!("an item ID is a number, not {bad}"),
                )
                .with("value", bad));
            }
            ItemFilter::Ids(ids)
        }
        (true, false) => ItemFilter::Keys(keys),
        (true, true) => {
            return Err(SourceError::rejected("zabbix.no_item", "enter an item key or an item ID"));
        }
        (false, false) => {
            return Err(SourceError::rejected("zabbix.item_ambiguous", "enter an item key or an item ID, not both"));
        }
    };
    let hosts = filled(&q.host)?;
    if hosts.len() > 1 {
        return Err(SourceError::rejected("zabbix.host_list", "the host takes one name, not a list"));
    }
    if let Some(h) = q.history.filter(|h| *h > MAX_HISTORY) {
        return Err(SourceError::rejected(
            "zabbix.history_invalid",
            format!("the history type is 0 to {MAX_HISTORY}, not {h}"),
        )
        .with("value", h));
    }
    Ok(Prepared { items, host: hosts.into_iter().next(), history: q.history, latest: q.latest })
}

/// The text with `$name` and `${name}` replaced by the variable's value. A field that is one
/// variable alone may take a list (several items); inside other text a variable takes one value.
fn expand(text: &str, req: &SourceQuery) -> Result<Vec<String>, SourceError> {
    let whole = text
        .strip_prefix("${")
        .and_then(|t| t.strip_suffix('}'))
        .or_else(|| text.strip_prefix('$'))
        .filter(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'));
    if let Some(name) = whole {
        return Ok(values(name, req)?.into_iter().map(|v| v.trim().to_string()).filter(|v| !v.is_empty()).collect());
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('$') {
        out.push_str(&rest[..at]);
        let after = &rest[at + 1..];
        let (name, used) = match after.strip_prefix('{') {
            Some(inner) => match inner.find('}') {
                Some(close) => (&inner[..close], close + 2),
                None => ("", 0),
            },
            None => {
                let len = after.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).unwrap_or(after.len());
                (&after[..len], len)
            }
        };
        // `$` that starts no name stays as written (item keys may hold one, as in `vfs.fs.size[$1]`).
        if name.is_empty() || name.starts_with(|c: char| c.is_ascii_digit()) {
            out.push('$');
            rest = after;
            continue;
        }
        let mut v = values(name, req)?;
        if v.len() != 1 {
            return Err(SourceError::rejected(
                "zabbix.variable_list",
                format!("variable {name} holds a list; inside other text it may hold only one value"),
            )
            .with("name", name));
        }
        out.push_str(&v.remove(0));
        rest = &after[used..];
    }
    out.push_str(rest);
    Ok(vec![out])
}

fn values(name: &str, req: &SourceQuery) -> Result<Vec<String>, SourceError> {
    let value = req.variables.get(name).ok_or_else(|| {
        SourceError::rejected("zabbix.variable_missing", format!("variable {name} has no value")).with("name", name)
    })?;
    let one = |v: &Value| match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    };
    let list = match value {
        Value::Array(items) => items.iter().map(one).collect::<Option<Vec<_>>>(),
        other => one(other).map(|v| vec![v]),
    };
    list.ok_or_else(|| {
        SourceError::rejected(
            "zabbix.variable_type",
            format!("variable {name} must be text, a number or a list of them"),
        )
        .with("name", name)
    })
}

/// An item as `item.get` answers it.
#[derive(Deserialize, Debug, Clone)]
pub struct Item {
    pub itemid: String,
    #[serde(default)]
    pub name: String,
    #[serde(default, rename = "key_")]
    pub key: String,
    #[serde(default)]
    pub value_type: String,
    #[serde(default)]
    pub units: String,
    #[serde(default)]
    pub hosts: Vec<ItemHost>,
}

#[derive(Deserialize, Debug, Clone)]
pub struct ItemHost {
    #[serde(default)]
    pub host: String,
}

/// The `item.get` parameters of a query.
pub fn item_params(p: &Prepared) -> Value {
    let mut params = json!({
        "output": ["itemid", "name", "key_", "value_type", "units"],
        "selectHosts": ["host"],
        "webitems": true,
        "sortfield": "name",
        "limit": MAX_ITEMS + 1,
    });
    match &p.items {
        ItemFilter::Ids(ids) => params["itemids"] = json!(ids),
        ItemFilter::Keys(keys) => params["filter"] = json!({ "key_": keys }),
    }
    if let Some(host) = &p.host {
        params["host"] = json!(host);
    }
    params
}

/// The `history.get` parameters for items of one history type.
pub fn history_params(history: u8, itemids: &[&str], req: &SourceQuery, latest: bool) -> Value {
    if latest {
        return json!({
            "output": "extend",
            "history": history,
            "itemids": itemids,
            "sortfield": "clock",
            "sortorder": "DESC",
            "limit": 1,
        });
    }
    json!({
        "output": "extend",
        "history": history,
        "itemids": itemids,
        "time_from": req.range.from.div_euclid(1000),
        "time_till": (req.range.to + 999).div_euclid(1000),
        "sortfield": "clock",
        "sortorder": "ASC",
        // One more than the frame takes, so a cut is noticed.
        "limit": req.limits.max_rows + 1,
    })
}

async fn run(c: &rpc::Client, p: &Prepared, req: &SourceQuery) -> Result<QueryResult, SourceError> {
    let item_params = item_params(p);
    let mut executed = vec![format!("item.get {item_params}")];
    let found = c.call("item.get", item_params, MAX_SMALL_RESPONSE, None).await?;
    let mut items: Vec<Item> = serde_json::from_value(found).map_err(|_| rpc::not_zabbix())?;
    let capped = items.len() > MAX_ITEMS;
    items.truncate(MAX_ITEMS);
    let mut skipped = Vec::new();
    let mut by_type: BTreeMap<u8, Vec<&str>> = BTreeMap::new();
    for item in &items {
        match p.history.or_else(|| item.value_type.parse().ok().filter(|t| *t <= MAX_HISTORY)) {
            Some(t) => by_type.entry(t).or_default().push(&item.itemid),
            None => skipped.push(item.itemid.clone()),
        }
    }
    let mut charge = req.limits.budget.charge();
    let mut rows: Vec<Value> = Vec::new();
    let mut cut = false;
    for (history, ids) in &by_type {
        let calls: Vec<Vec<&str>> = if p.latest { ids.iter().map(|id| vec![*id]).collect() } else { vec![ids.clone()] };
        for ids in calls {
            let params = history_params(*history, &ids, req, p.latest);
            executed.push(format!("history.get {params}"));
            let max = req.limits.budget.remaining();
            let answer = c.call("history.get", params, max, Some(&mut charge)).await?;
            match answer {
                Value::Array(list) => {
                    cut |= !p.latest && list.len() > req.limits.max_rows;
                    rows.extend(list);
                }
                _ => return Err(rpc::not_zabbix()),
            }
        }
    }
    let mut frame = to_frame(&items, &by_type, rows, req);
    frame.executed_query(executed.join("\n"));
    if cut {
        let max = req.limits.max_rows;
        frame.mark_truncated(
            Detail::new("frame.row_limit", format!("only the first {max} rows are shown (row limit)"))
                .with("rows", max),
        );
    }
    if items.is_empty() {
        frame.notice(NoticeSeverity::Info, Detail::new("zabbix.no_items", "no item matched the query"));
    }
    if capped {
        frame.notice(
            NoticeSeverity::Warning,
            Detail::new("zabbix.items_capped", format!("only the first {MAX_ITEMS} items are read"))
                .with("items", MAX_ITEMS),
        );
    }
    if !skipped.is_empty() {
        frame.notice(
            NoticeSeverity::Info,
            Detail::new("zabbix.binary_skipped", "items of the binary type are not read")
                .with("items", skipped.join(", ")),
        );
    }
    drop(charge);
    Ok(QueryResult::Frame { frame: frame.finish() })
}

/// Unix milliseconds of a history row: `clock` seconds plus `ns`.
fn time_of(row: &Value) -> Option<i64> {
    let text = |v: &Value| v.as_str().map(String::from).or_else(|| v.as_i64().map(|n| n.to_string()));
    let clock: i64 = text(&row["clock"])?.parse().ok()?;
    let ns: i64 = text(&row["ns"]).and_then(|n| n.parse().ok()).unwrap_or(0);
    clock.checked_mul(1000)?.checked_add(ns / 1_000_000)
}

/// The history as one wide frame: a time field and one value field per item, named by the item,
/// with host, key and item ID as labels and the unit when the item has one. Numbers (`0`, `3`) are
/// numbers, unsigned integers beyond 2^53 make the field `int64` text and beyond 2^63 - 1 plain
/// `string` text (an int64 field cannot hold them); the other types are text.
/// The row limit counts points: rows times items.
fn to_frame(items: &[Item], by_type: &BTreeMap<u8, Vec<&str>>, rows: Vec<Value>, req: &SourceQuery) -> FrameBuilder {
    let type_of: BTreeMap<&str, u8> = by_type.iter().flat_map(|(t, ids)| ids.iter().map(move |id| (*id, *t))).collect();
    let read: Vec<&Item> = items.iter().filter(|i| type_of.contains_key(i.itemid.as_str())).collect();
    let mut points: Vec<BTreeMap<i64, Value>> = vec![BTreeMap::new(); read.len()];
    let at: BTreeMap<&str, usize> = read.iter().enumerate().map(|(n, i)| (i.itemid.as_str(), n)).collect();
    // 0: numbers, 1: int64 text, 2: string text; the largest value of the field decides.
    let mut wide = vec![0u8; read.len()];
    let mut times = BTreeSet::new();
    for row in rows {
        let Some(id) = row["itemid"].as_str() else { continue };
        let (Some(&n), Some(t)) = (at.get(id), time_of(&row)) else { continue };
        let raw = row["value"].as_str().map(String::from).unwrap_or_else(|| row["value"].to_string());
        let value = match type_of[id] {
            0 => raw.trim().parse::<f64>().map_or(Value::Null, super::graph::float_value),
            3 => match raw.trim().parse::<u64>() {
                Ok(u) => {
                    let need = if i64::try_from(u).is_err() { 2 } else { u8::from(u > MAX_SAFE_INT) };
                    wide[n] = wide[n].max(need);
                    json!(u)
                }
                Err(_) => Value::Null,
            },
            _ => Value::String(raw),
        };
        times.insert(t);
        points[n].insert(t, value);
    }
    let mut columns = vec![Column::new("time", Some(FieldType::Time))];
    for (n, item) in read.iter().enumerate() {
        let field_type = match type_of[item.itemid.as_str()] {
            0 => FieldType::Number,
            3 if wide[n] == 2 => FieldType::String,
            3 if wide[n] == 1 => FieldType::Int64,
            3 => FieldType::Number,
            _ => FieldType::String,
        };
        let name = if item.name.is_empty() { item.key.clone() } else { item.name.clone() };
        let mut column = Column::new(name, Some(field_type));
        let mut labels = BTreeMap::new();
        if let Some(h) = item.hosts.first().filter(|h| !h.host.is_empty()) {
            labels.insert("host".to_string(), h.host.clone());
        }
        labels.insert("key".to_string(), item.key.clone());
        labels.insert("itemid".to_string(), item.itemid.clone());
        if !item.units.is_empty() {
            labels.insert("unit".to_string(), item.units.clone());
        }
        column.labels = Some(labels);
        columns.push(column);
        if wide[n] > 0 {
            for v in points[n].values_mut() {
                if let Value::Number(num) = v {
                    *v = Value::String(num.to_string());
                }
            }
        }
    }
    let max_rows = (req.limits.max_rows / read.len().max(1)).max(1);
    let mut frame = FrameBuilder::new(columns, max_rows, req.limits.budget.clone());
    for t in times {
        let mut row = vec![json!(t)];
        row.extend(points.iter().map(|p| p.get(&t).cloned().unwrap_or(Value::Null)));
        if !frame.push_row(row) {
            break;
        }
    }
    frame
}

#[cfg(test)]
mod tests;
