//! Unit tests of the Jira contact point: fingerprints, templates, priority, steps and what an
//! issue carries. The deliveries themselves run against a mock Jira in
//! `tests/alerting_delivery.rs`.

use super::*;
use crate::alerting::group_message::GroupMessage;
use crate::alerting::group_message::tests::sample;
use crate::alerting::message::{self, Instance, Links, Message, Organization, RuleInfo};
use crate::alerting::rule::{Condition, Reduce};

fn settings() -> JiraSettings {
    JiraSettings {
        deployment: "cloud".into(),
        url: "https://sunstone.atlassian.net/".into(),
        email: Some("kalzit-alerts@sunstone.example".into()),
        ca_cert: None,
        project: "OPS".into(),
        issue_type: "10004".into(),
        issue_type_name: "Störung".into(),
        summary: "[Kalzit] {group}: {count} feuern".into(),
        intro: "Gemeldet von Kalzit für {org}.".into(),
        labels: vec!["kalzit".into(), "betrieb".into()],
        priority_label: "severity".into(),
        priorities: vec![
            PriorityMap { value: "critical".into(), id: "1".into(), name: "Höchste".into() },
            PriorityMap { value: "warning".into(), id: "3".into(), name: "Mittel".into() },
        ],
        on_resolve: OnResolve::Comment,
        resolve_status: None,
        fields: Vec::new(),
    }
}

fn group() -> GroupMessage {
    sample()
}

fn rule_message(event: Event) -> Message {
    Message {
        version: message::VERSION,
        event: event.as_str().into(),
        delivery_id: "d".into(),
        organization: Organization { id: "o".into(), name: "Sunstone Analytics".into() },
        rule: RuleInfo {
            id: "rule-1".into(),
            name: "Lagerbestand niedrig".into(),
            description: String::new(),
            runbook_url: None,
            labels: [("severity".to_string(), "warning".to_string())].into(),
            reduce: Reduce::parse(&json!({ "shape": "frame", "function": "last" })).unwrap(),
            condition: Condition::parse(&json!({ "op": "lt", "value": 10 })).unwrap(),
        },
        instances: vec![Instance {
            fingerprint: "f".into(),
            labels: [("lager".to_string(), "nord".to_string())].into(),
            event,
            state: if event == Event::Resolved { State::Ok } else { State::Firing },
            state_since: 1_794_319_260_000,
            value: Some(4.0),
            error: None,
            reminder: 0,
            reason: None,
        }],
        omitted_instances: 0,
        truncated: false,
        links: Links::default(),
        evaluated_at: 1_794_319_260_000,
    }
}

#[test]
fn fingerprints_name_a_group_or_a_rule_in_twelve_hex_digits() {
    let g = Payload::Group(group());
    let fp = fingerprint(&g).unwrap();
    assert_eq!(fp.len(), FINGERPRINT_HEX);
    assert_eq!(FINGERPRINT_HEX, 12);
    assert!(fp.chars().all(|c| c.is_ascii_hexdigit()));
    // Stable: the same group key gives the same fingerprint, another key another one.
    assert_eq!(fingerprint(&g), Some(fp.clone()));
    let mut other = group();
    other.group.key = "anderer".into();
    assert_ne!(fingerprint(&Payload::Group(other)), Some(fp.clone()));
    let r = Payload::Rule(rule_message(Event::Firing));
    assert_ne!(fingerprint(&r), Some(fp));
    let mut test = rule_message(Event::Firing);
    test.event = message::TEST_EVENT.into();
    assert_eq!(fingerprint(&Payload::Rule(test)), None);
    assert_eq!(fingerprint_label("a41f09c2"), "kalzit-a41f09c2");
}

#[test]
fn templates_fill_the_fixed_placeholders_and_keep_unknown_ones() {
    let g = Payload::Group(group());
    assert_eq!(fill("[Kalzit] {group}: {count} feuern", &g, Lang::De), "[Kalzit] Lager-API Latenz p95: 3 feuern");
    assert_eq!(fill("{state} · {org} · {rule}", &g, Lang::De), "Feuert · MouseWerk · Lager-API Latenz p95");
    assert_eq!(fill("{label.team}/{label.instance}", &g, Lang::En), "lager/lager-api-3");
    assert_eq!(fill("{label.fehlt}|{grop}|{offen", &g, Lang::En), "|{grop}|{offen");
    assert_eq!(unknown_placeholders("{group} {grop} {label.team} {label.1x} {grop}"), ["grop", "label.1x"]);
    assert!(unknown_placeholders("{state}{group}{rule}{count}{org}").is_empty());
}

#[test]
fn summaries_are_cut_to_255_characters_on_one_line() {
    let long = "ä".repeat(300);
    let cut = cut_summary(&long);
    assert_eq!(cut.chars().count(), MAX_SUMMARY_CHARS);
    assert!(cut.ends_with('…'));
    assert_eq!(cut_summary(" a\nb "), "a b");
}

#[test]
fn the_highest_listed_priority_wins() {
    let s = settings();
    let mut g = group();
    g.alerts[1].instance.labels.insert("severity".into(), "warning".into());
    g.alerts[2].instance.labels.insert("severity".into(), "critical".into());
    assert_eq!(priority(&s, &Payload::Group(g)).map(|p| p.id.as_str()), Some("1"));
    assert_eq!(priority(&s, &Payload::Rule(rule_message(Event::Firing))).map(|p| p.id.as_str()), Some("3"));
    // No label, or a value not listed: the project's default.
    assert_eq!(priority(&s, &Payload::Group(group())), None);
}

#[test]
fn steps_follow_the_board() {
    let mut g = group();
    assert_eq!(step(&Payload::Group(g.clone()), true), Step::Change);
    g.group.kind = Kind::Repeat;
    assert_eq!(step(&Payload::Group(g.clone()), true), Step::Nothing, "a repetition sends nothing (D17)");
    g.group.kind = Kind::Escalation;
    g.group.level = 2;
    assert_eq!(step(&Payload::Group(g.clone()), true), Step::Escalation(2));
    g.group.kind = Kind::Change;
    for a in &mut g.alerts {
        a.instance.event = Event::Resolved;
    }
    assert_eq!(step(&Payload::Group(g.clone()), true), Step::Resolve { whole: false });
    g.group.firing_since = None;
    assert_eq!(step(&Payload::Group(g), true), Step::Resolve { whole: true });
    let resolved = Payload::Rule(rule_message(Event::Resolved));
    assert_eq!(step(&resolved, true), Step::Resolve { whole: false });
    assert_eq!(step(&resolved, false), Step::Resolve { whole: true });
    assert_eq!(step(&Payload::Rule(rule_message(Event::Reminder)), false), Step::Nothing);
    assert_eq!(step(&Payload::Rule(rule_message(Event::NoData)), false), Step::Change);
}

#[test]
fn wiki_text_turns_line_breaks_and_control_characters_into_spaces() {
    // A line break would start a heading, a list or a table on Data Center.
    let text = Text { blocks: vec![Block::Paragraph("Lager\nh1. Gross\r\n||a||b||\t\u{7}Ende".into())] };
    let wiki = text.wiki();
    assert!(!wiki.chars().any(char::is_control), "{wiki:?}");
    assert_eq!(wiki, "Lager h1. Gross  \\|\\|a\\|\\|b\\|\\|  Ende");
    let items = Text { blocks: vec![Block::List(vec!["eins\n# zwei".into()])] };
    assert_eq!(items.wiki(), "# eins \\# zwei");
}

#[test]
fn wiki_text_counts_escaped_characters_twice_and_stays_below_jiras_limit() {
    // Every character is escaped: the wiki text is twice as long as the text.
    let marks = "-_|".repeat(MAX_LINE_CHARS);
    let text = Text {
        blocks: vec![
            Block::Paragraph(marks.repeat(2)),
            Block::List(vec![marks.clone(); 200]),
            Block::Links(vec![(marks.clone(), "https://kalzit.example/r".into())]),
        ],
    };
    let wiki = text.wiki();
    assert!(wiki.chars().count() < 32_767, "{}", wiki.chars().count());
    assert!(wiki.chars().count() > MAX_TEXT_CHARS, "the cap still fills the text");
    let capped = text.capped_for_wiki();
    let Block::Paragraph(intro) = &capped.blocks[0] else { panic!("{capped:?}") };
    assert_eq!(intro.chars().count(), MAX_INTRO_CHARS / 2, "{intro}");
    let Block::List(items) = &capped.blocks[1] else { panic!("{capped:?}") };
    assert!(items.iter().all(|i| i.chars().count() <= MAX_LINE_CHARS / 2 + 1));
    // Plain text keeps its full length; the document form is not cut more.
    let plain = Text { blocks: vec![Block::Paragraph("a".repeat(MAX_INTRO_CHARS))] };
    assert_eq!(plain.capped_for_wiki(), plain);
    assert_eq!(text.capped().blocks[0], Block::Paragraph(cut_like_capped(&marks.repeat(2), MAX_INTRO_CHARS)));
}

fn cut_like_capped(text: &str, max: usize) -> String {
    let mut out: String = text.chars().take(max - 1).collect();
    out.push('…');
    out
}

#[test]
fn long_lines_and_long_texts_are_cut_below_jiras_limit() {
    let long = "x".repeat(2 * MAX_LINE_CHARS);
    let text = Text {
        blocks: vec![
            Block::Paragraph("y".repeat(3 * MAX_INTRO_CHARS)),
            Block::List(vec![long.clone(); 200]),
            Block::Links(vec![(long.clone(), "https://kalzit.example/r".into())]),
        ],
    };
    let capped = text.capped();
    let Block::Paragraph(intro) = &capped.blocks[0] else { panic!("{capped:?}") };
    assert_eq!(intro.chars().count(), MAX_INTRO_CHARS);
    assert!(intro.ends_with('…'));
    let Block::List(items) = &capped.blocks[1] else { panic!("{capped:?}") };
    assert!(items.iter().all(|i| i.chars().count() <= MAX_LINE_CHARS));
    let total: usize = capped
        .blocks
        .iter()
        .map(|b| match b {
            Block::Paragraph(t) => t.chars().count(),
            Block::List(items) => items.iter().map(|i| i.chars().count()).sum(),
            Block::Links(links) => links.iter().map(|(l, _)| l.chars().count()).sum(),
        })
        .sum();
    assert!(total <= MAX_TEXT_CHARS, "{total}");
    assert!(items.len() < 200, "what does not fit is left out");
    // Both forms stay below the 32,767 characters Jira takes.
    assert!(text.wiki().chars().count() < 32_767);
    assert!(text.adf().to_string().chars().count() < 2 * 32_767);
    // Short text stays as it is.
    let short = Text { blocks: vec![Block::Paragraph("kurz".into())] };
    assert_eq!(short.capped(), short);
}

#[test]
fn rich_text_is_a_document_on_cloud_and_escaped_wiki_text_on_data_center() {
    let text = Text {
        blocks: vec![
            Block::Paragraph("Lager [nord] *kritisch*".into()),
            Block::List(vec!["eins".into(), "zwei".into()]),
            Block::Links(vec![("Regel öffnen".into(), "https://kalzit.example/r|x]".into())]),
            Block::Paragraph(String::new()),
        ],
    };
    let adf = text.adf();
    assert_eq!(adf["type"], "doc");
    assert_eq!(adf["version"], 1);
    assert_eq!(adf["content"].as_array().unwrap().len(), 3);
    assert_eq!(adf["content"][0]["content"][0]["text"], "Lager [nord] *kritisch*");
    assert_eq!(adf["content"][1]["type"], "orderedList");
    assert_eq!(adf["content"][2]["content"][0]["marks"][0]["attrs"]["href"], "https://kalzit.example/r|x]");
    assert_eq!(
        text.wiki(),
        "Lager \\[nord\\] \\*kritisch\\*\n\n# eins\n# zwei\n\n[Regel öffnen|https://kalzit.example/rx]"
    );
}

#[test]
fn a_new_issue_carries_summary_description_labels_priority_and_fixed_values() {
    let mut s = settings();
    s.fields = vec![
        FixedField {
            id: "customfield_10010".into(),
            name: "Team".into(),
            kind: FieldKind::Option,
            value: "Lager".into(),
        },
        FixedField {
            id: "customfield_10011".into(),
            name: "System".into(),
            kind: FieldKind::Text,
            value: "Shop".into(),
        },
        FixedField {
            id: "customfield_10012".into(),
            name: "Zahl".into(),
            kind: FieldKind::Number,
            value: "2.5".into(),
        },
        FixedField {
            id: "components".into(),
            name: "Komponenten".into(),
            kind: FieldKind::Components,
            value: "API, Lager".into(),
        },
        FixedField {
            id: "labels".into(),
            name: "Labels".into(),
            kind: FieldKind::Labels,
            value: "extra, kalzit".into(),
        },
        FixedField {
            id: "customfield_10013".into(),
            name: "Notiz".into(),
            kind: FieldKind::Textarea,
            value: "Text".into(),
        },
    ];
    let mut g = group();
    g.alerts[0].instance.labels.insert("severity".into(), "critical".into());
    let p = Payload::Group(g);
    let digest = p.digest(Lang::De, None);
    let fields = create_fields(&s, Deployment::Cloud, &p, &digest, vec!["kalzit-a41f09c2".into()], Some("OPS-3402"));
    assert_eq!(fields["project"]["key"], "OPS");
    assert_eq!(fields["issuetype"]["id"], "10004");
    assert_eq!(fields["summary"], "[Kalzit] Lager-API Latenz p95: 3 feuern");
    assert_eq!(fields["priority"]["id"], "1");
    assert_eq!(fields["labels"], json!(["kalzit", "betrieb", "kalzit-a41f09c2", "extra"]));
    assert_eq!(fields["customfield_10010"], json!({ "value": "Lager" }));
    assert_eq!(fields["customfield_10011"], "Shop");
    assert_eq!(fields["customfield_10012"], 2.5);
    assert_eq!(fields["components"], json!([{ "name": "API" }, { "name": "Lager" }]));
    assert_eq!(fields["customfield_10013"]["type"], "doc");
    let description = fields["description"].to_string();
    assert_eq!(fields["description"]["type"], "doc");
    assert!(description.contains("Gemeldet von Kalzit für MouseWerk."), "{description}");
    assert!(description.contains("lager-api-3"), "{description}");
    assert!(description.contains("Vorheriger Vorgang: OPS-3402"), "{description}");
    // Data Center: wiki text.
    let fields = create_fields(&s, Deployment::DataCenter, &p, &digest, vec![], None);
    let wiki = fields["description"].as_str().unwrap();
    assert!(wiki.contains("# Lager\\-API Latenz p95"), "{wiki}");
    assert!(!wiki.contains("Vorher"), "{wiki}");
    assert_eq!(fields["customfield_10013"], "Text");
}

#[test]
fn an_issue_lists_at_most_ten_instances() {
    let mut g = group();
    let first = g.alerts[0].clone();
    for i in 0..12 {
        let mut a = first.clone();
        a.instance.labels.insert("instance".into(), format!("i-{i}"));
        g.alerts.push(a);
    }
    let p = Payload::Group(g);
    let mut digest = p.digest(Lang::En, None);
    // Make sure the cap is Kalzit's own, whatever the digest keeps.
    digest.more = 0;
    while digest.entries.len() < 15 {
        digest.entries.push(digest.entries[0].clone());
    }
    let text = description(&settings(), &p, &digest, None);
    let Block::List(items) = &text.blocks[2] else { panic!("{text:?}") };
    assert_eq!(items.len(), MAX_LISTED);
    assert_eq!(text.blocks[3], Block::Paragraph("and 5 more".into()));
}

#[test]
fn required_fields_leave_out_what_kalzit_fills_and_name_the_kind() {
    let mut s = settings();
    s.fields = vec![FixedField {
        id: "customfield_1".into(),
        name: "Team".into(),
        kind: FieldKind::Option,
        value: "Lager".into(),
    }];
    let meta = vec![
        json!({ "fieldId": "summary", "name": "Summary", "required": true, "schema": { "type": "string" } }),
        json!({ "fieldId": "reporter", "name": "Reporter", "required": true, "schema": { "type": "user" } }),
        json!({ "fieldId": "priority", "name": "Priority", "required": true, "schema": { "type": "priority" } }),
        json!({ "fieldId": "customfield_1", "name": "Team", "required": true,
                "schema": { "type": "option", "custom": "com.atlassian.jira.plugin.system.customfieldtypes:select" },
                "allowedValues": [{ "value": "Lager" }, { "value": "Shop" }] }),
        json!({ "fieldId": "customfield_2", "name": "System", "required": true, "schema": { "type": "string" } }),
        json!({ "fieldId": "customfield_3", "name": "Freigabe durch", "required": true, "schema": { "type": "user" } }),
        json!({ "fieldId": "customfield_4", "name": "Mit Standard", "required": true, "hasDefaultValue": true,
                "schema": { "type": "string" } }),
        json!({ "key": "components", "name": "Komponenten", "required": true,
                "schema": { "type": "array", "items": "component", "system": "components" } }),
        json!({ "fieldId": "customfield_5", "name": "Freiwillig", "required": false, "schema": { "type": "string" } }),
    ];
    let found = required_fields(&meta, &s);
    let ids: Vec<&str> = found.iter().map(|f| f.id.as_str()).collect();
    // The priority is Kalzit's once a map is set.
    assert_eq!(ids, ["customfield_1", "customfield_2", "customfield_3", "components"]);
    assert_eq!(found[0].kind, Some(FieldKind::Option));
    assert_eq!(found[0].options, ["Lager", "Shop"]);
    assert!(found[0].filled);
    assert_eq!(found[1].kind, Some(FieldKind::Text));
    assert!(!found[1].filled);
    assert_eq!(found[2].kind, None, "a person cannot be filled (D20)");
    assert_eq!(found[3].kind, Some(FieldKind::Components));
    s.priorities.clear();
    assert!(required_fields(&meta, &s).iter().any(|f| f.id == "priority"));
}

#[test]
fn durations_read_in_hours_and_minutes() {
    assert_eq!(duration_text(38 * 60_000), "38 min");
    assert_eq!(duration_text((5 * 60 + 16) * 60_000), "5 h 16 min");
    assert_eq!(duration_text(2 * 3_600_000), "2 h");
    assert_eq!(duration_text(-5), "0 min");
}

#[test]
fn site_addresses_end_in_a_slash_and_carry_nothing_else() {
    assert_eq!(site_url("https://jira.sunstone.intern/jira").unwrap().as_str(), "https://jira.sunstone.intern/jira/");
    assert_eq!(site_url(" https://sunstone.atlassian.net ").unwrap().as_str(), "https://sunstone.atlassian.net/");
    assert!(site_url("https://u:p@jira.example/").is_none());
    assert!(site_url("https://jira.example/?x=1").is_none());
    assert!(site_url("ftp://jira.example/").is_none());
}

#[test]
fn settings_keep_their_defaults_and_refuse_unknown_fields() {
    let s: JiraSettings = serde_json::from_value(json!({
        "deployment": "datacenter", "url": "https://jira.example/", "project": "OPS", "issueType": "1",
        "summary": "x",
    }))
    .unwrap();
    assert_eq!(s.priority_label, "severity");
    assert_eq!(s.on_resolve, OnResolve::Comment);
    assert!(
        serde_json::from_value::<JiraSettings>(json!({ "deployment": "cloud", "url": "x", "token": "t" })).is_err()
    );
}
