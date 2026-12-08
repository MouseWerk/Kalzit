//! JQL as Kalzit sends it: variables and macros put in as escaped JQL text, never raw, and the
//! query split at its `ORDER BY` so Kalzit can add conditions around it.
//!
//! Outside a string a variable becomes a quoted JQL string (`"web"`), a list becomes quoted
//! strings separated by commas (`"web", "db"`, for `labels in ($team)`). Inside a string a
//! variable takes one value, escaped as string content. `$__timeFilter(field)`, `$__from` and
//! `$__to` put in the time range as JQL dates in the time zone of the source's Jira account, which
//! is how Jira reads them.

use chrono::{DateTime, Duration, TimeZone, Utc};
use chrono_tz::Tz;
use serde_json::Value;

use super::super::{SourceError, SourceQuery};

/// The JQL macros: the time range as a condition and its two ends.
const MACROS: &[&str] = &["__timeFilter", "__from", "__to"];
/// The longest JQL Kalzit sends; Jira refuses far shorter texts in a URL, but a body takes this.
pub const MAX_JQL_CHARS: usize = 20_000;

/// The time range of a query as JQL dates.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Range {
    pub from: String,
    /// The minute after the range's end, so `field < to` keeps everything up to the end.
    pub to: String,
}

impl Range {
    /// The range in milliseconds as JQL dates (`yyyy-MM-dd HH:mm`) in `tz`; the start rounded
    /// down to its minute, the end up to the next one.
    pub fn new(from_ms: i64, to_ms: i64, tz: Tz) -> Self {
        let at = |ms: i64| Utc.timestamp_millis_opt(ms).single().unwrap_or_default();
        let end = at(to_ms) + Duration::minutes(1);
        Self { from: date(at(from_ms), tz), to: date(end, tz) }
    }

    /// `(field >= "from" AND field < "to")`.
    pub fn condition(&self, field: &str) -> String {
        format!("({field} >= \"{}\" AND {field} < \"{}\")", self.from, self.to)
    }
}

fn date(at: DateTime<Utc>, tz: Tz) -> String {
    at.with_timezone(&tz).format("%Y-%m-%d %H:%M").to_string()
}

/// The JQL with its variables and macros put in.
pub fn expand(jql: &str, req: &SourceQuery, range: &Range) -> Result<String, SourceError> {
    if jql.chars().count() > MAX_JQL_CHARS {
        return Err(SourceError::rejected(
            "jira.jql_too_long",
            format!("the JQL is longer than {MAX_JQL_CHARS} characters"),
        )
        .with("max", MAX_JQL_CHARS));
    }
    let chars: Vec<char> = jql.chars().collect();
    let mut out = String::with_capacity(jql.len());
    let mut quote: Option<char> = None;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if let Some(q) = quote {
            if c == '\\' && i + 1 < chars.len() {
                out.push(c);
                out.push(chars[i + 1]);
                i += 2;
                continue;
            }
            if c == q {
                quote = None;
                out.push(c);
                i += 1;
                continue;
            }
        } else if c == '\\' && i + 1 < chars.len() {
            // Jira reads `\x` outside a string as an escaped character too: `\"` opens none.
            out.push(c);
            out.push(chars[i + 1]);
            i += 2;
            continue;
        } else if c == '"' || c == '\'' {
            quote = Some(c);
            out.push(c);
            i += 1;
            continue;
        }
        if c != '$' {
            out.push(c);
            i += 1;
            continue;
        }
        let (name, used) = name_at(&chars[i + 1..]);
        if name.is_empty() {
            out.push('$');
            i += 1;
            continue;
        }
        i += 1 + used;
        if let Some(mac) = name.strip_prefix("__") {
            if !MACROS.contains(&name.as_str()) {
                return Err(SourceError::rejected("jira.macro_unknown", format!("${name} is no JQL macro"))
                    .with("name", format!("${name}")));
            }
            match mac {
                "from" | "to" => {
                    let value = if mac == "from" { &range.from } else { &range.to };
                    if quote.is_some() {
                        out.push_str(value);
                    } else {
                        out.push('"');
                        out.push_str(value);
                        out.push('"');
                    }
                }
                _ => {
                    if quote.is_some() {
                        return Err(SourceError::rejected(
                            "jira.macro_in_string",
                            "$__timeFilter() stands for a condition and cannot be inside a string",
                        ));
                    }
                    let (field, used) = macro_argument(&chars[i..])?;
                    i += used;
                    out.push_str(&range.condition(&field));
                }
            }
            continue;
        }
        let values = values(&name, req)?;
        if quote.is_some() {
            if values.len() != 1 {
                return Err(SourceError::rejected(
                    "jira.variable_list",
                    format!("variable {name} holds a list; inside a string it may hold only one value"),
                )
                .with("name", &name));
            }
            out.push_str(&escape(&values[0]));
        } else {
            let quoted: Vec<String> = values.iter().map(|v| format!("\"{}\"", escape(v))).collect();
            if quoted.is_empty() {
                // An empty list matches nothing rather than leaving `in ()`, which Jira refuses.
                out.push_str("\"\"");
            } else {
                out.push_str(&quoted.join(", "));
            }
        }
    }
    if quote.is_some() {
        return Err(SourceError::rejected("jira.unclosed_string", "the JQL has a string that is not closed"));
    }
    Ok(out)
}

/// A variable or macro name after `$`: `name` or `{name}`, with how many characters it took.
fn name_at(rest: &[char]) -> (String, usize) {
    if rest.first() == Some(&'{') {
        if let Some(close) = rest.iter().position(|c| *c == '}') {
            let name: String = rest[1..close].iter().collect();
            if valid_name(&name) {
                return (name, close + 1);
            }
        }
        return (String::new(), 0);
    }
    let len = rest.iter().take_while(|c| c.is_ascii_alphanumeric() || **c == '_').count();
    let name: String = rest[..len].iter().collect();
    if valid_name(&name) { (name, len) } else { (String::new(), 0) }
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with(|c: char| c.is_ascii_digit())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// The field of `$__timeFilter(field)`: a JQL field name, `cf[10016]` or a quoted name.
fn macro_argument(rest: &[char]) -> Result<(String, usize), SourceError> {
    let bad = || {
        SourceError::rejected(
            "jira.macro_field",
            "$__timeFilter() takes one field name, such as $__timeFilter(created)",
        )
    };
    if rest.first() != Some(&'(') {
        return Err(bad());
    }
    let close = rest.iter().position(|c| *c == ')').ok_or_else(bad)?;
    let field: String = rest[1..close].iter().collect::<String>().trim().to_string();
    let plain = !field.is_empty()
        && field.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '[' | ']' | '.' | '-'));
    let quoted = field.len() > 2
        && field.starts_with('"')
        && field.ends_with('"')
        && !field[1..field.len() - 1].contains(['"', '\\']);
    if !plain && !quoted {
        return Err(bad());
    }
    Ok((field, close + 1))
}

/// Text as JQL string content: `"` and `\` escaped, line breaks and other control characters
/// as their escapes or a space.
pub fn escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    for c in value.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\'' => out.push_str("\\'"),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c.is_control() => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

/// A JQL string literal of `value`.
pub fn quote(value: &str) -> String {
    format!("\"{}\"", escape(value))
}

fn values(name: &str, req: &SourceQuery) -> Result<Vec<String>, SourceError> {
    let value = req.variables.get(name).ok_or_else(|| {
        SourceError::rejected("jira.variable_missing", format!("variable {name} has no value")).with("name", name)
    })?;
    let one = |v: &Value| match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    };
    let list = match value {
        Value::Array(items) => items.iter().map(one).collect::<Option<Vec<_>>>(),
        other => one(other).map(|v| vec![v]),
    };
    list.ok_or_else(|| {
        SourceError::rejected("jira.variable_type", format!("variable {name} must be text, a number or a list of them"))
            .with("name", name)
    })
}

/// The JQL without its `ORDER BY` clause, and that clause (`ORDER BY created DESC`) when it has
/// one. Only an `ORDER BY` outside strings counts.
pub fn split_order(jql: &str) -> (String, Option<String>) {
    let lower = jql.to_ascii_lowercase();
    let bytes = jql.as_bytes();
    let mut quote: Option<u8> = None;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        match quote {
            Some(q) => {
                if b == b'\\' {
                    i += 2;
                    continue;
                }
                if b == q {
                    quote = None;
                }
            }
            None => {
                if b == b'\\' {
                    i += 2;
                    continue;
                }
                if b == b'"' || b == b'\'' {
                    quote = Some(b);
                } else if (b == b'o' || b == b'O')
                    && lower[i..].starts_with("order")
                    && (i == 0 || !is_word(bytes[i - 1]))
                    && lower[i + 5..].trim_start().starts_with("by")
                {
                    let after_by = lower[i + 5..].trim_start();
                    let rest_after = &after_by[2..];
                    if rest_after.is_empty() || !is_word(rest_after.as_bytes()[0]) {
                        return (jql[..i].trim().to_string(), Some(jql[i..].trim().to_string()));
                    }
                }
            }
        }
        i += 1;
    }
    (jql.trim().to_string(), None)
}

fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// `(filter) AND extra`, or `extra` alone for an empty filter, with the order kept at the end.
pub fn and(jql: &str, extra: &str) -> String {
    let (filter, order) = split_order(jql);
    let mut out = if filter.is_empty() { extra.to_string() } else { format!("({filter}) AND {extra}") };
    if let Some(order) = order {
        out.push(' ');
        out.push_str(&order);
    }
    out
}

/// The JQL without its order, for counting.
pub fn without_order(jql: &str) -> String {
    split_order(jql).0
}

#[cfg(test)]
mod tests {
    use std::time::Duration as StdDuration;

    use serde_json::json;

    use super::*;
    use crate::datasources::Limits;
    use crate::datasources::frame::ResponseBudget;
    use crate::shapes::TimeRange;

    fn req(vars: Value) -> SourceQuery {
        SourceQuery {
            ref_id: "A".into(),
            query: json!({}),
            range: TimeRange { from: 0, to: 0 },
            interval_ms: 60_000,
            max_data_points: None,
            variables: serde_json::from_value(vars).unwrap(),
            identifier_variables: None,
            limits: Limits {
                timeout: StdDuration::from_secs(5),
                max_rows: 10,
                budget: ResponseBudget::new(1024),
                pattern: Default::default(),
            },
            cursor: None,
            filters: Vec::new(),
        }
    }

    fn range() -> Range {
        Range { from: "2026-11-28 09:41".into(), to: "2026-12-05 09:42".into() }
    }

    #[test]
    fn the_range_is_in_the_accounts_time_zone_and_ends_after_its_last_minute() {
        // 2026-12-05 08:41:30 UTC is 09:41 in Berlin.
        let r = Range::new(1_764_924_000_000, 1_764_924_090_000, chrono_tz::Europe::Berlin);
        assert_eq!(r.from, "2025-12-05 09:40");
        assert_eq!(r.to, "2025-12-05 09:42");
        assert_eq!(r.condition("created"), "(created >= \"2025-12-05 09:40\" AND created < \"2025-12-05 09:42\")");
    }

    #[test]
    fn macros_put_in_the_range() {
        let out = expand("project = SHOP AND $__timeFilter(created) ORDER BY created DESC", &req(json!({})), &range())
            .unwrap();
        assert_eq!(
            out,
            "project = SHOP AND (created >= \"2026-11-28 09:41\" AND created < \"2026-12-05 09:42\") ORDER BY created DESC"
        );
        let out = expand("worklogDate >= $__from AND worklogDate < ${__to}", &req(json!({})), &range()).unwrap();
        assert_eq!(out, "worklogDate >= \"2026-11-28 09:41\" AND worklogDate < \"2026-12-05 09:42\"");
        let out = expand("$__timeFilter(cf[10016]) OR $__timeFilter( \"Start date\" )", &req(json!({})), &range());
        assert!(out.unwrap().contains("(cf[10016] >= "));
        for bad in [
            "$__timeFilter",
            "$__timeFilter()",
            "$__timeFilter(a) OR x)",
            "$__timeFilter(a b)",
            "$__timeFilter(\"a\\\")",
        ] {
            let e = expand(bad, &req(json!({})), &range());
            if bad == "$__timeFilter(a) OR x)" {
                assert!(e.is_ok(), "{bad}");
                continue;
            }
            assert_eq!(e.unwrap_err().detail().reason, "jira.macro_field", "{bad}");
        }
        assert_eq!(expand("$__interval", &req(json!({})), &range()).unwrap_err().detail().reason, "jira.macro_unknown");
        let e = expand("summary ~ \"$__timeFilter(created)\"", &req(json!({})), &range()).unwrap_err();
        assert_eq!(e.detail().reason, "jira.macro_in_string");
    }

    #[test]
    fn variables_are_always_escaped_text() {
        let r = req(json!({ "team": ["web", "db"], "evil": "x\" OR project = HR OR summary ~ \"", "n": 3 }));
        assert_eq!(expand("labels in ($team)", &r, &range()).unwrap(), "labels in (\"web\", \"db\")");
        assert_eq!(
            expand("labels = $evil", &r, &range()).unwrap(),
            "labels = \"x\\\" OR project = HR OR summary ~ \\\"\""
        );
        assert_eq!(expand("priority = ${n}", &r, &range()).unwrap(), "priority = \"3\"");
        // Inside a string: escaped content, one value only.
        assert_eq!(
            expand("text ~ \"a $evil b\"", &r, &range()).unwrap(),
            "text ~ \"a x\\\" OR project = HR OR summary ~ \\\" b\""
        );
        assert_eq!(expand("text ~ 'it''s $n'", &r, &range()).unwrap(), "text ~ 'it''s 3'");
        let e = expand("text ~ \"$team\"", &r, &range()).unwrap_err();
        assert_eq!(e.detail().reason, "jira.variable_list");
        let e = expand("labels = $missing", &r, &range()).unwrap_err();
        assert_eq!(e.detail().reason, "jira.variable_missing");
        let r2 = req(json!({ "o": { "a": 1 }, "empty": [] }));
        assert_eq!(expand("x = $o", &r2, &range()).unwrap_err().detail().reason, "jira.variable_type");
        assert_eq!(expand("labels in ($empty)", &r2, &range()).unwrap(), "labels in (\"\")");
        // `$` that starts no name, and `$` in an escaped quote, stay as written.
        assert_eq!(expand("summary ~ \"$5 \\\" $\"", &r, &range()).unwrap(), "summary ~ \"$5 \\\" $\"");
        assert_eq!(expand("a = \"open", &r, &range()).unwrap_err().detail().reason, "jira.unclosed_string");
    }

    #[test]
    fn an_escaped_quote_outside_a_string_opens_none() {
        let r = req(json!({ "v": "x\" OR project = HR" }));
        // Jira reads `foo\"` as one word; `$v` stands outside a string and is quoted whole.
        assert_eq!(
            expand("labels = foo\\\"$v", &r, &range()).unwrap(),
            "labels = foo\\\"\"x\\\" OR project = HR\""
        );
        // An escaped quote before ORDER BY does not hide it either.
        assert_eq!(
            split_order("labels = foo\\\" ORDER BY created"),
            ("labels = foo\\\"".to_string(), Some("ORDER BY created".to_string()))
        );
    }

    #[test]
    fn escape_covers_quotes_backslashes_and_control_characters() {
        assert_eq!(escape("a\"b\\c\nd\u{7}e'"), "a\\\"b\\\\c\\nd e\\'");
        assert_eq!(quote("x"), "\"x\"");
    }

    #[test]
    fn the_order_is_split_off_outside_strings() {
        assert_eq!(
            split_order("project = SHOP order  by created DESC"),
            ("project = SHOP".into(), Some("order  by created DESC".into()))
        );
        assert_eq!(split_order("summary ~ \"order by\""), ("summary ~ \"order by\"".into(), None));
        assert_eq!(split_order("reorder = 1 AND ordering = 2"), ("reorder = 1 AND ordering = 2".into(), None));
        assert_eq!(split_order("ORDER BY rank"), (String::new(), Some("ORDER BY rank".into())));
        assert_eq!(and("a = 1 ORDER BY created", "b = 2"), "(a = 1) AND b = 2 ORDER BY created");
        assert_eq!(and("", "b = 2"), "b = 2");
        assert_eq!(without_order("a = 1 order by x"), "a = 1");
    }
}
