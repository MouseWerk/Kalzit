//! The state of a held result's view as it is kept (board Graph087, frames 15 and 16): the levels
//! of grouping, the groups open in place, the groups shown divided by their next level, and the
//! nodes pulled out of closed groups. A person's view state of a panel keeps it, an exploration
//! too. Groups go by their readable ids (`g:Kunde/land=DE`), never by anything internal; pulled
//! nodes by node id in a view state and by the exploration's own node names (found again by their
//! key) in an exploration. No value of a result is kept beyond what the ids already say.

use serde::{Deserialize, Serialize};

use super::groups::{Level, MAX_LEVELS};

/// Groups kept per list, and pulled-out nodes.
pub const MAX_GROUPS: usize = 200;
pub const MAX_PULLED: usize = 200;
/// Longest group or node id, and longest property key or label of a level.
pub const MAX_ID_CHARS: usize = 512;
pub const MAX_KEY_CHARS: usize = 100;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HeldView {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub levels: Vec<Level>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub open: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub expand: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pulled: Vec<String>,
}

fn plain(at: &str, value: &str, max: usize) -> Result<(), String> {
    if value.is_empty() || value.chars().count() > max || value.chars().any(char::is_control) {
        return Err(format!("{at} takes 1 to {max} characters without control characters"));
    }
    Ok(())
}

impl HeldView {
    /// Every list within its bounds, each id once; the error names the place under `at`.
    pub fn check(&self, at: &str) -> Result<(), String> {
        if self.levels.len() > MAX_LEVELS {
            return Err(format!("{at}.levels takes at most {MAX_LEVELS} levels"));
        }
        if matches!(self.levels.first(), Some(Level::Property { label: Some(_), .. })) {
            return Err(format!("{at}.levels takes a first level for all nodes"));
        }
        for level in &self.levels {
            if let Level::Property { key, label, .. } = level {
                plain(&format!("{at}.levels"), key, MAX_KEY_CHARS)?;
                if let Some(label) = label {
                    plain(&format!("{at}.levels"), label, MAX_KEY_CHARS)?;
                }
            }
        }
        for (name, list, max) in [
            ("open", &self.open, MAX_GROUPS),
            ("expand", &self.expand, MAX_GROUPS),
            ("pulled", &self.pulled, MAX_PULLED),
        ] {
            if list.len() > max {
                return Err(format!("{at}.{name} takes at most {max} entries"));
            }
            let mut seen = std::collections::HashSet::new();
            for id in list {
                plain(&format!("{at}.{name}"), id, MAX_ID_CHARS)?;
                if name != "pulled" && !id.starts_with("g:") {
                    return Err(format!("{at}.{name} takes group ids (g:...)"));
                }
                if !seen.insert(id.as_str()) {
                    return Err(format!("{at}.{name} names each entry once"));
                }
            }
        }
        Ok(())
    }

    /// Drops the ids Kalzit would not keep (empty, too long, with a control character, a group id
    /// without `g:`, or named twice), so one bad id, from a crafted link for instance, costs only
    /// itself and not the rest of a person's kept state. Levels and list lengths stay for `check`.
    pub fn tidy(&mut self) {
        let keep = |list: &mut Vec<String>, groups: bool| {
            let mut seen = std::collections::HashSet::new();
            list.retain(|id| {
                plain("", id, MAX_ID_CHARS).is_ok() && (!groups || id.starts_with("g:")) && seen.insert(id.clone())
            });
        };
        keep(&mut self.open, true);
        keep(&mut self.expand, true);
        keep(&mut self.pulled, false);
    }

    pub fn is_empty(&self) -> bool {
        self.levels.is_empty() && self.open.is_empty() && self.expand.is_empty() && self.pulled.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_kept_view_stays_within_its_bounds() {
        let ok: HeldView = serde_json::from_value(json!({
            "levels": [{ "by": "label" }, { "by": "property", "key": "land", "label": "Kunde" }],
            "open": ["g:Produkt"],
            "expand": ["g:Kunde"],
            "pulled": ["4:abc:12"],
        }))
        .unwrap();
        assert_eq!(ok.check("held"), Ok(()));
        let bad = |v: serde_json::Value| serde_json::from_value::<HeldView>(v).map(|h| h.check("held"));
        assert!(matches!(bad(json!({ "open": ["Produkt"] })), Ok(Err(_))), "group ids only");
        assert!(matches!(bad(json!({ "open": ["g:A", "g:A"] })), Ok(Err(_))), "each once");
        assert!(matches!(bad(json!({ "pulled": [""] })), Ok(Err(_))));
        assert!(matches!(bad(json!({ "levels": [{ "by": "property", "key": "x", "label": "A" }] })), Ok(Err(_))));
        let four = json!({ "levels": [{ "by": "label" }, { "by": "property", "key": "a" }, { "by": "property", "key": "b" }, { "by": "property", "key": "c" }] });
        assert!(matches!(bad(four), Ok(Err(_))));
        assert!(bad(json!({ "values": [] })).is_err(), "nothing else is kept");
        let many: Vec<String> = (0..=MAX_GROUPS).map(|i| format!("g:{i}")).collect();
        assert!(matches!(bad(json!({ "expand": many })), Ok(Err(_))));
    }

    #[test]
    fn tidy_drops_only_the_ids_it_would_not_keep() {
        let mut view: HeldView = serde_json::from_value(json!({
            "levels": [{ "by": "label" }],
            "open": ["g:Produkt", "g:A\u{7f}", "Produkt", "g:Produkt"],
            "expand": ["g:B\u{85}", "g:Kunde"],
            "pulled": ["4:abc:12", "4:\u{9f}", "", "4:abc:12"],
        }))
        .unwrap();
        assert!(view.check("held").is_err(), "refused as it came");
        view.tidy();
        assert_eq!(view.open, vec!["g:Produkt".to_string()]);
        assert_eq!(view.expand, vec!["g:Kunde".to_string()]);
        assert_eq!(view.pulled, vec!["4:abc:12".to_string()]);
        assert_eq!(view.levels.len(), 1, "the rest of the state stays");
        assert_eq!(view.check("held"), Ok(()));
    }
}
