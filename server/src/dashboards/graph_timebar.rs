//! The time bar of a graph panel's view (board Graph084, frames 2 to 7, decisions 3 to 7): which
//! time properties of nodes and edges it reads, how wide a bar is, whether it asks for a range,
//! a single date or the difference between two dates, and how it plays. Like the filter bar it
//! runs in the browser on the loaded result and never reaches a data source; the range itself is
//! a `time` condition of the filter set (`graph_filters`: one filter, two views). The server keeps
//! these settings, bounded, in the same three places as the filters: the panel's options
//! (`options.timeBar`), a viewer's own view state of the panel, and a saved analysis.
//!
//! The UI keeps the same shape (`ui/src/panels/graph/timebar/model.ts`). How many bars a
//! histogram may have and the fastest step of the playback are admin settings
//! (`graph.max_time_bins`, `graph.min_play_step_ms`); an organization may only make them stricter
//! (fewer bars, a slower fastest step).

use serde::{Deserialize, Serialize};

use super::graph_filters::{FilterTarget, MAX_TEXT_CHARS};
use crate::app::AppState;
use crate::error::ApiResult;

/// The admin's largest number of bars in a time histogram (zoomed in), and the organization's.
pub const SETTING_MAX_TIME_BINS: &str = "graph.max_time_bins";
/// The admin's fastest playback step in ms (speed 4x), and the organization's slower one.
pub const SETTING_MIN_PLAY_STEP_MS: &str = "graph.min_play_step_ms";
/// The defaults (frame 23, decision 4).
pub const DEFAULT_MAX_TIME_BINS: u64 = 400;
pub const DEFAULT_MIN_PLAY_STEP_MS: u64 = 250;
/// The bounds the settings take: automatic steps already give 12 to 60 bars, and a step faster
/// than 50 ms is no longer a picture but a flicker.
pub const MIN_TIME_BINS: u64 = 60;
pub const MAX_TIME_BINS_CEILING: u64 = 5_000;
pub const MIN_PLAY_STEP_FLOOR: u64 = 50;
pub const MAX_PLAY_STEP_MS: u64 = 1_000;
/// Time sources one view sets up (edges, nodes, lifetimes and "changed" ones together).
pub const MAX_TIME_SOURCES: usize = 20;
/// The speeds of the playback (1x is one step a second).
const SPEEDS: [f64; 4] = [0.5, 1.0, 2.0, 4.0];
/// The longest pattern of "Als Zeit lesen" (`MAX_TIME_FORMAT_CHARS` in the UI).
pub const MAX_TIME_FORMAT_CHARS: usize = 32;
/// The counts since 1970 a format may name instead of a pattern.
const EPOCH_FORMATS: [&str; 2] = ["unixSeconds", "unixMillis"];
/// The parts of a pattern, and the characters between them.
const FORMAT_PARTS: [&str; 6] = ["YYYY", "MM", "DD", "HH", "mm", "ss"];
const FORMAT_SEPARATORS: [char; 7] = ['.', '/', '-', ':', ',', 'T', ' '];

/// Whether a format is one the time bar reads ("Als Zeit lesen", frames 2 and 7): a count since
/// 1970 (`unixSeconds`, `unixMillis`) or a pattern of `YYYY`, `MM`, `DD`, `HH`, `mm`, `ss` and the
/// separators `. / - : , T` and space, with year, month and day once each, minutes only with
/// hours and seconds only with minutes. The UI reads values with the same grammar
/// (`ui/src/panels/graph/filters/timeFormat.ts`).
pub fn valid_time_format(format: &str) -> bool {
    if EPOCH_FORMATS.contains(&format) {
        return true;
    }
    if format.is_empty() || format.chars().count() > MAX_TIME_FORMAT_CHARS {
        return false;
    }
    let mut seen: Vec<&str> = Vec::new();
    let mut rest = format;
    while !rest.is_empty() {
        if let Some(part) = FORMAT_PARTS.iter().find(|part| rest.starts_with(**part)) {
            if seen.contains(part) {
                return false;
            }
            seen.push(part);
            rest = &rest[part.len()..];
            continue;
        }
        let Some(next) = rest.chars().next() else { break };
        if !FORMAT_SEPARATORS.contains(&next) {
            return false;
        }
        rest = &rest[next.len_utf8()..];
    }
    let has = |part: &str| seen.contains(&part);
    has("YYYY") && has("MM") && has("DD") && (has("HH") || !has("mm")) && (has("mm") || !has("ss"))
}

/// A format in its place, as `check` refuses it.
pub fn check_time_format(at: &str, format: &str) -> Result<(), String> {
    if valid_time_format(format) {
        return Ok(());
    }
    Err(format!(
        "{at} is unixSeconds, unixMillis or a pattern of YYYY, MM, DD, HH, mm, ss and . / - : , T or \
         space, at most {MAX_TIME_FORMAT_CHARS} characters, such as DD.MM.YYYY"
    ))
}

/// How wide one bar of the histogram is: chosen for 12 to 60 bars, or a calendar unit.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TimeStep {
    #[default]
    Auto,
    Day,
    Week,
    Month,
    Quarter,
    Year,
}

/// What the bar asks: what lay in a range, what there was on one date, or what changed between
/// two dates.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TimeMode {
    #[default]
    Range,
    Date,
    Difference,
}

/// A moving window keeps the range's width; a growing one keeps its start.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PlayKind {
    #[default]
    Window,
    Grow,
}

/// What the playback does at the end: stop (the default) or start again.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PlayEnd {
    #[default]
    Stop,
    Loop,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Playback {
    #[serde(default)]
    pub kind: PlayKind,
    #[serde(default = "one")]
    pub speed: f64,
    #[serde(default)]
    pub end: PlayEnd,
}

impl Default for Playback {
    fn default() -> Self {
        Self { kind: PlayKind::Window, speed: 1.0, end: PlayEnd::Stop }
    }
}

fn one() -> f64 {
    1.0
}

/// One time property of the nodes of a label or the edges of a type: a point in time (when an
/// element begins), a lifetime with `until` (where it ends), or with `changed` the time it was
/// last changed, which only the difference reads. With `format` its values are numbers or text
/// read as times ("Als Zeit lesen").
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TimeSource {
    pub target: FilterTarget,
    pub property: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub until: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub changed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
}

/// The time bar's settings; its range is the filter set's `time` condition on the chosen source.
#[derive(Debug, Clone, PartialEq, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TimeBar {
    #[serde(default)]
    pub sources: Vec<TimeSource>,
    /// The source the histogram, the range and the playback read (an index into `sources`).
    #[serde(default)]
    pub source: usize,
    #[serde(default)]
    pub step: TimeStep,
    #[serde(default)]
    pub mode: TimeMode,
    /// The two dates of the difference, Unix ms.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub a: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub b: Option<f64>,
    #[serde(default)]
    pub play: Playback,
    /// Whether the range is the dashboard's time range (read only; the bar never sets it).
    #[serde(default)]
    pub follow_dashboard: bool,
}

fn check_text(at: &str, text: &str) -> Result<(), String> {
    if text.trim().is_empty() || text.chars().count() > MAX_TEXT_CHARS || text.chars().any(char::is_control) {
        return Err(format!("{at} takes 1 to {MAX_TEXT_CHARS} characters without control characters"));
    }
    Ok(())
}

impl TimeBar {
    /// Everything within its bounds; `at` names the place in the error (`options.timeBar`).
    pub fn check(&self, at: &str) -> Result<(), String> {
        if self.sources.len() > MAX_TIME_SOURCES {
            return Err(format!("{at}.sources takes at most {MAX_TIME_SOURCES} sources"));
        }
        if self.source >= self.sources.len().max(1) {
            return Err(format!("{at}.source names one of its sources"));
        }
        let mut seen = std::collections::HashSet::new();
        for (i, source) in self.sources.iter().enumerate() {
            let place = format!("{at}.sources[{i}]");
            check_text(&format!("{place}.property"), &source.property)?;
            match &source.target {
                FilterTarget::Node { label: Some(name) } => check_text(&format!("{place}.target.label"), name)?,
                FilterTarget::Edge { edge_type: Some(name) } => check_text(&format!("{place}.target.type"), name)?,
                _ => {}
            }
            if let Some(end) = &source.until {
                check_text(&format!("{place}.until"), end)?;
                if source.changed {
                    return Err(format!("{place} is a lifetime or a time of change, not both"));
                }
            }
            if let Some(format) = &source.format {
                check_time_format(&format!("{place}.format"), format)?;
            }
            let key = serde_json::to_string(&(
                &source.target,
                &source.property,
                &source.until,
                source.changed,
                &source.format,
            ))
            .unwrap_or_default();
            if !seen.insert(key) {
                return Err(format!("{at}.sources names each source once"));
            }
        }
        if !self.a.is_none_or(f64::is_finite) || !self.b.is_none_or(f64::is_finite) {
            return Err(format!("{at} takes finite dates a and b"));
        }
        if !SPEEDS.contains(&self.play.speed) {
            return Err(format!("{at}.play.speed is 0.5, 1, 2 or 4"));
        }
        Ok(())
    }

    /// The properties the bar reads, each with its target: what a public answer keeps (D2).
    pub fn reads(&self) -> impl Iterator<Item = (&FilterTarget, &str)> {
        self.sources.iter().flat_map(|source| {
            std::iter::once((&source.target, source.property.as_str()))
                .chain(source.until.as_deref().map(|end| (&source.target, end)))
        })
    }
}

/// The time bar in a graph panel's options, if it holds one that can be read.
pub fn of_options(options: &serde_json::Value) -> Option<TimeBar> {
    options.get("timeBar").and_then(|raw| serde_json::from_value(raw.clone()).ok())
}

/// How many bars a histogram may have and the fastest step of the playback.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeLimits {
    pub max_time_bins: u64,
    pub min_play_step_ms: u64,
}

impl TimeLimits {
    /// The limits in effect for an organization: the server's, or the organization's where it is
    /// stricter (fewer bars, a slower step; a looser one counts as the server's).
    pub async fn load(state: &AppState, org_id: &str) -> ApiResult<Self> {
        let server = |key: &'static str, fallback: u64| async move {
            Ok::<u64, crate::error::ApiError>(crate::settings::get(state, key).await?.as_u64().unwrap_or(fallback))
        };
        let own = |key: &'static str| async move {
            Ok::<Option<u64>, crate::error::ApiError>(crate::settings::get_org(state, org_id, key).await?.as_u64())
        };
        let bins =
            server(SETTING_MAX_TIME_BINS, DEFAULT_MAX_TIME_BINS).await?.clamp(MIN_TIME_BINS, MAX_TIME_BINS_CEILING);
        let step = server(SETTING_MIN_PLAY_STEP_MS, DEFAULT_MIN_PLAY_STEP_MS)
            .await?
            .clamp(MIN_PLAY_STEP_FLOOR, MAX_PLAY_STEP_MS);
        Ok(Self {
            max_time_bins: own(SETTING_MAX_TIME_BINS).await?.map_or(bins, |o| o.clamp(MIN_TIME_BINS, bins)),
            min_play_step_ms: own(SETTING_MIN_PLAY_STEP_MS).await?.map_or(step, |o| o.clamp(step, MAX_PLAY_STEP_MS)),
        })
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn parse(value: serde_json::Value) -> TimeBar {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn a_time_bar_reads_and_writes_as_the_ui_keeps_it() {
        let text = json!({
            "sources": [
                { "target": { "kind": "edge", "type": "KAUFT" }, "property": "am" },
                { "target": { "kind": "node", "label": "Produkt" }, "property": "gültig_ab", "until": "gültig_bis" },
                { "target": { "kind": "node", "label": "Kunde" }, "property": "geändert_am", "changed": true },
                { "target": { "kind": "edge", "type": "KAUFT" }, "property": "tag", "format": "DD.MM.YYYY" }
            ],
            "source": 0,
            "step": "month",
            "mode": "difference",
            "a": 1_772_323_200_000.0,
            "b": 1_788_220_800_000.0,
            "play": { "kind": "grow", "speed": 0.5, "end": "loop" },
            "followDashboard": true
        });
        let bar = parse(text.clone());
        assert!(bar.check("timeBar").is_ok());
        assert_eq!(bar.mode, TimeMode::Difference);
        assert_eq!(serde_json::to_value(&bar).unwrap(), text);
        let reads: Vec<&str> = bar.reads().map(|(_, p)| p).collect();
        assert_eq!(reads, ["am", "gültig_ab", "gültig_bis", "geändert_am", "tag"]);
        // Without anything the bar has no source, steps automatically and plays a window at 1x.
        let empty = parse(json!({}));
        assert!(empty.check("timeBar").is_ok());
        assert_eq!(empty.play, Playback::default());
        assert_eq!(empty.step, TimeStep::Auto);
    }

    #[test]
    fn unknown_or_malformed_parts_are_refused() {
        for bad in [
            json!({ "extra": 1 }),
            json!({ "step": "decade" }),
            json!({ "mode": "compare" }),
            json!({ "play": { "kind": "jump" } }),
            json!({ "sources": [{ "target": { "kind": "graph" }, "property": "am" }] }),
            json!({ "sources": [{ "target": { "kind": "edge" }, "property": "am", "colour": "x" }] }),
        ] {
            assert!(serde_json::from_value::<TimeBar>(bad.clone()).is_err(), "{bad}");
        }
    }

    #[test]
    fn sources_speeds_and_dates_are_checked() {
        let edge = json!({ "target": { "kind": "edge", "type": "KAUFT" }, "property": "am" });
        assert!(parse(json!({ "sources": [edge], "source": 1 })).check("t").unwrap_err().contains("t.source"));
        assert!(parse(json!({ "sources": [edge, edge] })).check("t").unwrap_err().contains("each source once"));
        let many: Vec<_> = (0..=MAX_TIME_SOURCES)
            .map(|i| json!({ "target": { "kind": "edge" }, "property": format!("p{i}") }))
            .collect();
        assert!(parse(json!({ "sources": many })).check("t").unwrap_err().contains("at most"));
        let both = json!({ "target": { "kind": "node" }, "property": "a", "until": "b", "changed": true });
        assert!(parse(json!({ "sources": [both] })).check("t").is_err());
        let blank = json!({ "target": { "kind": "node" }, "property": " " });
        assert!(parse(json!({ "sources": [blank] })).check("t").unwrap_err().starts_with("t.sources[0].property"));
        let long = json!({ "target": { "kind": "node" }, "property": "a", "until": "x".repeat(MAX_TEXT_CHARS + 1) });
        assert!(parse(json!({ "sources": [long] })).check("t").is_err());
        assert!(parse(json!({ "play": { "speed": 3 } })).check("t").unwrap_err().contains("speed"));
        assert!(parse(json!({ "play": { "speed": 4 } })).check("t").is_ok());
    }

    #[test]
    fn formats_follow_the_grammar_of_read_as_time() {
        for good in [
            "unixSeconds",
            "unixMillis",
            "DD.MM.YYYY",
            "DD.MM.YYYY HH:mm",
            "MM/DD/YYYY HH:mm:ss",
            "YYYYMMDD",
            "YYYY-MM-DDTHH:mm",
            "DD, MM, YYYY",
        ] {
            assert!(valid_time_format(good), "{good}");
        }
        for bad in [
            "",
            "unixMinutes",
            "DD.MM",
            "YYYY-MM-DD-DD",
            "DD.MM.YYYY mm",
            "DD.MM.YYYY HH:ss",
            "DD.MM.YYYY %H",
            "DD.MM.YYYY\n",
            "yyyy-mm-dd",
            &format!("DD.MM.YYYY{}", " ".repeat(MAX_TIME_FORMAT_CHARS)),
        ] {
            assert!(!valid_time_format(bad), "{bad}");
        }
        let with = |format: &str| {
            parse(json!({ "sources": [{ "target": { "kind": "edge" }, "property": "tag", "format": format }] }))
                .check("t")
        };
        assert!(with("DD.MM.YYYY").is_ok());
        assert!(with("DD.MM.YY").unwrap_err().starts_with("t.sources[0].format"));
        // The same property read two ways is two sources.
        let twice = json!({ "sources": [
            { "target": { "kind": "edge" }, "property": "tag", "format": "DD.MM.YYYY" },
            { "target": { "kind": "edge" }, "property": "tag", "format": "MM/DD/YYYY" }
        ] });
        assert!(parse(twice).check("t").is_ok());
    }

    #[test]
    fn the_time_bar_is_read_from_panel_options() {
        let options = json!({ "timeBar": { "step": "day" } });
        assert_eq!(of_options(&options).map(|b| b.step), Some(TimeStep::Day));
        assert!(of_options(&json!({})).is_none());
    }
}
