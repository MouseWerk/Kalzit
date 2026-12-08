//! Jira as the source of annotation queries (board Jira, frame 11, D21): the versions of a
//! project and the issues of a JQL, each row read through a mapping that stands in the query
//! and can be changed: which field is the time and the end, the text as a template, the tags.
//! The answer is a table in the form every annotation query reads (`time`, `timeEnd`, `text`,
//! `tags`), plus the key or name and the address in Jira; nothing is converted on the way.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::api::{Endpoint, MAX_SMALL_RESPONSE, Run};
use super::{JiraField, JiraQuery, MAX_ISSUES, Shared, cell, column_type, label, parse_date, search};
use crate::datasources::frame::{Column, FrameBuilder};
use crate::datasources::{Detail, SourceError, SourceQuery};
use crate::shapes::{FieldType, NoticeSeverity};

/// Annotations per query by default (board frame 11: "Höchstens 200 Anmerkungen").
pub const DEFAULT_MARKS: usize = 200;
const DAY_MS: i64 = 86_400_000;

/// Which versions become annotations.
#[derive(Deserialize, Serialize, Default, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum VersionChoice {
    /// Released versions with a release date.
    #[default]
    Released,
    /// Every version with a date, released or not.
    All,
}

/// How a row becomes an annotation. Every part has a default per result kind (the template).
#[derive(Deserialize, Serialize, Default, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Mapping {
    /// The field of the time: `releaseDate` or `startDate` for versions, a date field for issues.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time: Option<String>,
    /// The field that ends a span; empty for a point.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<String>,
    /// Issues: a span without its end yet runs until now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open_until_now: Option<bool>,
    /// The text, with `{field}` for a field's value.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// The tags, each a word or a `{field}`; a list field gives one tag per value.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
}

/// The mapping of the template "versions (releases)".
pub fn version_defaults() -> Mapping {
    Mapping {
        time: Some("releaseDate".into()),
        end: None,
        open_until_now: None,
        text: Some("{name}: {description}".into()),
        tags: Some(vec!["release".into(), "{project}".into()]),
    }
}

/// The mapping of the template "issues by JQL".
pub fn event_defaults() -> Mapping {
    Mapping {
        time: Some("created".into()),
        end: Some("resolutiondate".into()),
        open_until_now: Some(true),
        text: Some("{key} {summary}".into()),
        tags: Some(vec!["{labels}".into(), "{priority}".into()]),
    }
}

/// The query's mapping with the template's defaults where it names nothing.
fn merged(own: Option<&Mapping>, defaults: Mapping) -> Mapping {
    let Some(own) = own else { return defaults };
    Mapping {
        time: own.time.clone().filter(|t| !t.trim().is_empty()).or(defaults.time),
        end: match &own.end {
            Some(e) if e.trim().is_empty() => None,
            Some(e) => Some(e.clone()),
            None if own.time.is_some() => None,
            None => defaults.end,
        },
        open_until_now: own.open_until_now.or(defaults.open_until_now),
        text: own.text.clone().or(defaults.text),
        tags: own.tags.clone().or(defaults.tags),
    }
}

fn field_id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 100 && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

fn bad_field(id: &str) -> SourceError {
    SourceError::rejected("jira.mapping_field", format!("{id} is no field id")).with("field", id)
}

/// The `{field}` names of a template, in order.
pub fn placeholders(template: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        let after = &rest[open + 1..];
        match after.find('}') {
            Some(close) if field_id_ok(&after[..close]) => {
                out.push(after[..close].to_string());
                rest = &after[close + 1..];
            }
            _ => rest = after,
        }
    }
    out
}

/// A template with its placeholders filled by `value`; unknown ones read as empty.
pub fn fill(template: &str, value: &dyn Fn(&str) -> Option<String>) -> String {
    let mut out = String::new();
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        let after = &rest[open + 1..];
        match after.find('}') {
            Some(close) if field_id_ok(&after[..close]) => {
                out.push_str(&value(&after[..close]).unwrap_or_default());
                rest = &after[close + 1..];
            }
            _ => {
                out.push('{');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    // A template like "{name}: {description}" leaves no dangling separator when a part is empty.
    out.trim().trim_end_matches([':', '-', '·', ',']).trim().to_string()
}

/// The tags of one row: words as they are, `{field}` as its values (one per list entry).
fn tags_of(templates: &[String], values: &dyn Fn(&str) -> Vec<String>) -> Vec<Value> {
    let mut out: Vec<String> = Vec::new();
    for t in templates {
        let found = placeholders(t);
        let new: Vec<String> = if found.len() == 1 && t.trim() == format!("{{{}}}", found[0]) {
            values(&found[0])
        } else {
            vec![fill(t, &|f| Some(values(f).join(", ")))]
        };
        for tag in new {
            let tag = tag.trim().to_string();
            if !tag.is_empty() && !out.contains(&tag) {
                out.push(tag);
            }
        }
    }
    out.into_iter().map(Value::String).collect()
}

fn mark_columns(time_type: FieldType, extra: [&str; 2]) -> Vec<Column> {
    vec![
        Column::new("time", Some(time_type)),
        Column::new("timeEnd", Some(FieldType::Time)),
        Column::new("text", Some(FieldType::String)),
        Column::new("tags", Some(FieldType::Json)),
        Column::new(extra[0], Some(FieldType::String)),
        Column::new(extra[1], Some(FieldType::String)),
    ]
}

fn mark_limit(q: &JiraQuery) -> Result<usize, SourceError> {
    match q.limit {
        None => Ok(DEFAULT_MARKS),
        Some(n) if (1..=MAX_ISSUES as u64).contains(&n) => Ok(n as usize),
        Some(n) => Err(SourceError::rejected("jira.limit_range", format!("the limit is 1 to {MAX_ISSUES}, not {n}"))
            .with("max", MAX_ISSUES)),
    }
}

/// The versions of a project in the time range, one annotation each (a point on its date).
pub async fn versions(
    s: &Shared,
    q: &JiraQuery,
    req: &SourceQuery,
    run: &mut Run<'_>,
) -> Result<FrameBuilder, SourceError> {
    let project = q.project.as_deref().map(str::trim).unwrap_or_default();
    if project.is_empty() {
        return Err(SourceError::rejected("jira.project_missing", "choose the project whose versions to show"));
    }
    let max = mark_limit(q)?;
    let m = merged(q.mapping.as_ref(), version_defaults());
    let time = m.time.clone().unwrap_or_else(|| "releaseDate".into());
    for f in std::iter::once(&time).chain(m.end.iter()) {
        if !matches!(f.as_str(), "releaseDate" | "startDate") {
            return Err(SourceError::rejected(
                "jira.mapping_field",
                format!("a version's time is releaseDate or startDate, not {f}"),
            )
            .with("field", f));
        }
    }
    let list = s.api.get(&Endpoint::Versions { project: project.to_string() }, None, MAX_SMALL_RESPONSE, run).await?;
    let list = list.as_array().cloned().ok_or_else(super::api::not_jira)?;
    let mut frame = FrameBuilder::new(mark_columns(FieldType::Date, ["name", "link"]), max, req.limits.budget.clone());
    let site = s.api.site().clone();
    let (from, to) = (req.range.from - DAY_MS, req.range.to + DAY_MS);
    let mut rows = Vec::new();
    for v in &list {
        if q.versions == VersionChoice::Released && v["released"].as_bool() != Some(true) {
            continue;
        }
        let Some(at) = v[time.as_str()].as_str().and_then(parse_date) else { continue };
        if at < from || at > to {
            continue;
        }
        let end = m.end.as_deref().and_then(|e| v[e].as_str()).and_then(parse_date).filter(|e| *e > at);
        let value = |f: &str| -> Option<String> {
            match f {
                "project" => Some(project.to_string()),
                _ => Some(label(&v[f])).filter(|t| !t.is_empty()),
            }
        };
        let text = fill(m.text.as_deref().unwrap_or("{name}"), &value);
        let tags = tags_of(m.tags.as_deref().unwrap_or_default(), &|f| value(f).into_iter().collect());
        let id = v["id"].as_str().unwrap_or_default();
        let link = site
            .join(&format!("projects/{}/versions/{}", url_part(project), url_part(id)))
            .map(|u| u.to_string())
            .unwrap_or_default();
        rows.push((
            at,
            vec![
                json!(at),
                end.map_or(Value::Null, |e| json!(e)),
                json!(text),
                Value::Array(tags),
                json!(label(&v["name"])),
                json!(link),
            ],
        ));
    }
    rows.sort_by_key(|(at, _)| *at);
    let total = rows.len();
    for (_, row) in rows.into_iter().take(max) {
        if !frame.push_row(row) {
            break;
        }
    }
    if total > max {
        frame.mark_truncated(
            Detail::new("jira.mark_limit", format!("only the first {max} of {total} annotations are shown"))
                .with("limit", max)
                .with("total", total),
        );
    }
    Ok(frame)
}

/// A path segment for an address in Jira (project keys and ids are plain, but never trusted).
fn url_part(s: &str) -> String {
    s.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-')).collect()
}

/// The issues of a JQL, one annotation each: a span from the time to the end field (open ones
/// until now, if wanted), the text and tags from the issue's fields.
pub async fn events(
    s: &Shared,
    q: &JiraQuery,
    req: &SourceQuery,
    text: &str,
    run: &mut Run<'_>,
) -> Result<FrameBuilder, SourceError> {
    let max = mark_limit(q)?;
    let m = merged(q.mapping.as_ref(), event_defaults());
    let time = m.time.clone().unwrap_or_else(|| "created".into());
    let template = m.text.clone().unwrap_or_else(|| "{key} {summary}".into());
    let tag_templates = m.tags.clone().unwrap_or_default();
    let mut wanted: Vec<String> = vec![time.clone()];
    wanted.extend(m.end.iter().cloned());
    wanted.extend(placeholders(&template));
    for t in &tag_templates {
        wanted.extend(placeholders(t));
    }
    wanted.retain(|f| f != "key");
    wanted.dedup();
    let mut unique = Vec::new();
    for f in wanted {
        if !field_id_ok(&f) {
            return Err(bad_field(&f));
        }
        if !unique.contains(&f) {
            unique.push(f);
        }
    }
    let known = s.fields(run).await?;
    let by_id: BTreeMap<&str, &JiraField> = known.iter().map(|f| (f.id.as_str(), f)).collect();
    let time_type = column_type(by_id.get(time.as_str()).copied(), &time);
    for f in std::iter::once(&time).chain(m.end.iter()) {
        if !matches!(column_type(by_id.get(f.as_str()).copied(), f), FieldType::Time | FieldType::Date) {
            return Err(
                SourceError::rejected("jira.mapping_time", format!("{f} is no date or time field")).with("field", f)
            );
        }
    }
    let (found, more, total) = search(s, text, &unique, max, run).await?;
    let browse = s.api.site().join("browse/").map(|u| u.to_string()).unwrap_or_default();
    let mut frame = FrameBuilder::new(mark_columns(time_type, ["key", "link"]), max, req.limits.budget.clone());
    let now = chrono::Utc::now().timestamp_millis();
    let mut cut = more;
    for issue in &found {
        let fields = &issue["fields"];
        let key = issue["key"].as_str().unwrap_or_default();
        let at = cell(time_type, &fields[time.as_str()]);
        if at.is_null() {
            continue;
        }
        let end = match m.end.as_deref() {
            None => Value::Null,
            Some(e) => {
                let ty = column_type(by_id.get(e).copied(), e);
                match cell(ty, &fields[e]) {
                    Value::Null if m.open_until_now.unwrap_or(true) => json!(now),
                    v => v,
                }
            }
        };
        let value = |f: &str| -> Option<String> {
            if f == "key" {
                return Some(key.to_string());
            }
            Some(label(&fields[f])).filter(|t| !t.is_empty())
        };
        let values = |f: &str| -> Vec<String> {
            if f == "key" {
                return vec![key.to_string()];
            }
            match &fields[f] {
                Value::Array(items) => items.iter().map(label).filter(|t| !t.is_empty()).collect(),
                Value::Null => Vec::new(),
                v => vec![label(v)].into_iter().filter(|t| !t.is_empty()).collect(),
            }
        };
        let row = vec![
            at,
            end,
            json!(fill(&template, &value)),
            Value::Array(tags_of(&tag_templates, &values)),
            json!(key),
            json!(format!("{browse}{key}")),
        ];
        if !frame.push_row(row) {
            cut = true;
            break;
        }
    }
    if cut {
        let mut d =
            Detail::new("jira.mark_limit", format!("only the first {max} annotations are shown")).with("limit", max);
        if let Some(t) = total {
            d = d.with("total", t);
        }
        frame.mark_truncated(d);
    }
    if found.is_empty() {
        frame.notice(NoticeSeverity::Info, Detail::new("jira.no_issues", "the JQL is valid but matches no issue"));
    }
    Ok(frame)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn templates_fill_fields_and_drop_empty_separators() {
        assert_eq!(placeholders("{key} {summary} {bad id} {"), ["key", "summary"]);
        let v = |f: &str| match f {
            "name" => Some("2026.49".to_string()),
            _ => None,
        };
        assert_eq!(fill("{name}: {description}", &v), "2026.49");
        assert_eq!(fill("Release {name} {", &v), "Release 2026.49 {");
    }

    #[test]
    fn tags_expand_list_fields() {
        let values = |f: &str| match f {
            "labels" => vec!["mail".to_string(), "shop".to_string()],
            "priority" => vec!["Hoch".to_string()],
            _ => Vec::new(),
        };
        let tags = tags_of(&["{labels}".into(), "{priority}".into(), "release".into(), "{none}".into()], &values);
        assert_eq!(tags, [json!("mail"), json!("shop"), json!("Hoch"), json!("release")]);
    }

    #[test]
    fn the_mapping_keeps_its_own_parts_and_takes_the_rest_from_the_template() {
        let own = Mapping { text: Some("{key}".into()), ..Default::default() };
        let m = merged(Some(&own), event_defaults());
        assert_eq!(
            (m.time.as_deref(), m.end.as_deref(), m.text.as_deref()),
            (Some("created"), Some("resolutiondate"), Some("{key}"))
        );
        // A point: an own time without an end has none.
        let own = Mapping { time: Some("updated".into()), ..Default::default() };
        assert_eq!(merged(Some(&own), event_defaults()).end, None);
        let own = Mapping { end: Some(String::new()), ..Default::default() };
        assert_eq!(merged(Some(&own), event_defaults()).end, None);
    }
}
