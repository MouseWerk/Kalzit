# German texts against the industry standard (audit 2026-12-11)

Audit of every German text on `c091cd26b` (`origin/main`, 2026-12-11): the UI catalogs
(`ui/src/i18n/de/**/*.json`, 14,001 strings), the German server texts in `server/src` (mails,
alerting and report texts, CLI output, reasons) and the built-in handbook (`docs/guide/de`,
42 pages). The yardstick is the wording of large German-localised products: Microsoft, SAP,
Atlassian (Jira, Confluence) and Grafana's German locale.

The owner's decisions stand and are not reopened: the German text audit of 2026-11-26 with D1-D17
(Anmerkung, Dienstkarte, Reiter, E-Mail, "-e" imperatives, Auswertung, Admin/Org-Admin/Server-Admin,
Alert, Schlagwort, zurückziehen, Darstellung, Query-DSL, Property, the limit compounds, "Sie" only
on Impressum and Datenschutz, docs follow the real UI) and the CLAUDE.md names (Explore, Start,
Verwaltung). Where this audit proposes a term that is not covered by them, it is listed under
"Decisions for the owner" at the end.

Nothing is changed here. Every finding has the status "not fixed (proposed)" until a fix PR names
its commit.

## How it ran

- **Mechanical check of all 14,001 strings** (pattern scripts run outside the repository): placeholders against
  English, "Sie"/"Ihr" forms, "euer" and "man", missing umlauts and ß, strings equal to English,
  three dots, stray whitespace, numbers of four or more digits in prose, short imperatives of weak
  verbs, glossary terms that are rejected, and labels over 1.6x their English length.
- **Read in full**: the 3,891 strings added since the 2026-11-26 audit (keys not present on
  `c95b0d946`), in three parts (graph and map; Verwaltung, data sources, provisioning and Jira;
  everything else), each row against its English text and the 2026-11-26 glossary.
- **Handbook and server**: every line added or changed since `c95b0d946` in `docs/guide/de` and the
  German literals added or changed in `server/src`.
- **Follow-up of 2026-11-26**: each entry of `changes-ui.json`, `changes-docs.md` and
  `changes-server.md` compared with the current text (applied, open, changed since, key gone).
- `npm run check`, `npm run typecheck`, `node scripts/i18n-split.mjs --check` and
  `vitest run src/i18n/i18n.test.ts` pass.

## Clean areas (measured, no finding)

- Placeholders: 0 strings whose `{…}` set differs from English.
- "Sie"/"Ihr"/"Ihnen": 0 in the UI catalogs.
- Missing umlauts or ß ("ue", "oe", "ss" for ü, ö, ß): 0.
- Strings left equal to an English sentence: 0.
- Dates and times in text follow "5. November 2026, 14:20" in mails and the UI.

## Counts

| Severity | Findings | Strings or lines behind them (about) |
|---|---|---|
| high | 6 | about 870 (of which 587 UI and 214 handbook entries from 2026-11-26) |
| medium | 11 | about 330 |
| low | 8 | about 360 (of which about 260 short imperatives) |

25 findings in all; repeated issues are grouped into one finding with a list.

## Findings

### DE-01 (high): the approved UI changes of 2026-11-26 were never applied

- **Where:** `ui/src/i18n/de/**`, the 608 entries of `C:/Users/klein/kz-ci/i18n-de-audit/changes-ui.json`.
- **Current:** 1 entry applied (`ai.chat.excluded`), **587 still have the old text**, 5 changed
  since (re-check), 15 keys no longer exist. Of the 587: wording 284, term 131, grammar 89,
  punctuation 31, meaning 27, du-form 18, length 3, untranslated 2, typo 2; 190 of them are the D5
  imperatives, 27 hang on D4/D6/D8/D10/D12/D13/D1.
- **Fix:** apply `changes-ui.json` by key, skipping entries whose current text no longer equals
  `old` (the summary's own rule), in the PR split under "Fix plan". The full key list, the 52
  meaning/du-form/untranslated/typo/length entries with their texts, the 5 changed entries and the
  15 gone keys are in the appendix.
- **Status:** not fixed (proposed).

### DE-02 (high): the approved handbook changes of 2026-11-26 were mostly not applied

- **Where:** `docs/guide/de/*.md`, entries of `changes-docs.md`.
- **Current:** of the 266 single-line entries that can be checked mechanically, 22 are applied,
  **214 open**, 30 changed since. Open per page (open/total): installation 25/29, panels 16/18,
  ai 13/13, getting-started 13/15, administration 12/14, plugins 12/12, reports 11/11,
  data-sources 8/11, query-languages 8/9, grafana-import 7/15, explore 6/9, sharing 6/7,
  warehouses 6/6, account-security 5/5, dashboards 5/5, and 1-4 on 20 more pages.
- **Fix:** apply `changes-docs.md`; the multi-line entries need a reading pass.
- **Status:** not fixed (proposed).

### DE-03 (medium): the approved server changes of 2026-11-26 are open

- **Where:** `server/src/mail/templates.rs` L112 (`span()` gives "1 Minuten"), L683 ("Dort meldet
  man sich über {sso} an"), L807 and L884 ("frag"), L955 ("Dein Konto … wurde … angemeldet");
  `server/src/alerting/message.rs` L475 ("Zeitlimit überschritten"); `server/src/reports/pdf.rs`
  L134 ("weitere Beziehungen nicht gezeigt.") and the comma before "als"; `server/src/reports/run.rs`
  L479 ("Abmelde-Funktion"), L534 ("im zweiten Versuch"). L1042 changed since.
- **Fix:** as in `changes-server.md` ("Minute" for 1, "Dort meldest du dich …", "Frage",
  "Bei deinem Konto … hat sich jemand … angemeldet", "Zeitüberschreitung", "Kanten",
  "Abmeldefunktion", "beim zweiten Versuch"), with the test assertions (templates.rs L1813, L1911).
- **Status:** not fixed (proposed).

### DE-04 (medium): the glossary in the repository does not carry D1-D17

- **Where:** `docs/glossary.md`. It has no row for Dienstkarte, Reiter, Schlagwort, zurückziehen,
  Query-DSL, Versionshinweise, Reihe or Pfad; the 2026-11-26 glossary
  (`C:/Users/klein/kz-ci/i18n-de-audit/glossary.md`) stayed outside the repository. Its "Avoid"
  column is enforced by `i18n.test.ts`, so the decisions are not.
- **Fix:** move the approved glossary into `docs/glossary.md` and add the rejected forms that can be
  matched safely to "Avoid": "Release Notes", "Zeitbereich", "Bearbeiten-Modus", "Service-Karte",
  "Schnappschuss", "Vertrautes Zertifikat", "euer/eure/eurem/euren", "Rechnet im Server". The test
  then keeps DE-07 to DE-14 from coming back.
- **Status:** not fixed (proposed).

### DE-05 (high): "euer" and "man" instead of "du"

- **Where and current:**
  - `datasources.settings.jiraDeployment` "Wo läuft euer Jira?"
  - `datasources.settings.jiraDeploymentHelp` "Läuft Jira auf euren eigenen Servern, nimm …"
  - `jira.contact.caCertHint` "Für ein Jira hinter eurer eigenen Zertifizierungsstelle …"
  - `help.hint.jiraJql` "Felder heißen wie in eurem Jira; meist ist es ein Tippfehler."
  - `serverAdmin.outbound.intro` "… Kalzit selbst und eure Datenquellen ins Netz gehen."
  - `ai.admin.dialog.leavesNetworkHint` "Läuft das Modell außerhalb eures Netzes …"
  - `serverAdmin.reason.domain_not_allowed` "Mit dieser Domain kann man hier kein Konto anlegen."
  - `serverAdmin.visitor.closedTitle` "Hier erstellt man Konten nicht selbst"
  - `sharing.org.valuesText` "Ändern kann man sie danach wie immer."
  - `start/security.json security.dialog.settingText` "… welche Methoden man einrichten darf …"
  - `traces.option.collapseHint` "Tiefere Spans sind zu, bis man sie öffnet."
  - Handbook `jira.md:19` "Wo läuft euer Jira?", `jira.md:22` "mit der Cloud-Id eurer Seite".
- **Proposed:** "Wo läuft dein Jira?", "Läuft Jira auf deinen eigenen Servern, wähle Data Center /
  Server.", "… hinter deiner eigenen Zertifizierungsstelle …", "Feldnamen schreibst du so, wie Jira
  sie nennt; oft ist ein Tippfehler die Ursache.", "… Kalzit selbst und die Datenquellen ins Netz
  gehen.", "Läuft das Modell außerhalb deines Netzes …", "Mit dieser Domain kannst du hier kein Konto
  anlegen.", "Konten legst du hier nicht selbst an", "Ändern kannst du sie danach wie immer.",
  "… welche Methoden Personen einrichten dürfen …", "Tiefere Spans bleiben zugeklappt, bis du sie
  öffnest.", handbook "mit der Cloud-ID deiner Jira-Instanz".
- **Status:** not fixed (proposed).

### DE-06 (high): meaning errors in strings added since 2026-11-26

- **Where, current → proposed:**
  - `graphStyle.form.when` "Wann" → "Wenn" (a condition, not a time).
  - `graphCanvas.held.rights` "Das gehaltene Ergebnis ist freigegeben." → "Das gehaltene Ergebnis
    wurde verworfen." ("freigegeben" reads as shared).
  - `graphCanvas.filter.timeSummary` "Daten von {min} bis {max}" → "Datumswerte von {min} bis {max}".
  - `graphCanvas.time.readAsZone` "Text ohne Zeitzone steht in der Zeitzone deines Kontos." →
    "… wird in der Zeitzone deines Kontos gelesen."
  - `graphCanvas.time.unclear`: the German adds a clause the English lacks; align one of them.
  - `graphSteps.algo.op.distinct` "Eindeutige Werte", `graphPatterns.template.what` "die eindeutigen
    Werte", `graphStyle.when.kind.values` "Je eindeutigem Wert" → "Verschiedene Werte", "die
    verschiedenen Werte", "Je Wert" (distinct is not unique).
  - `settings.about.issues` "Problem melden" → "Issues auf GitHub" (the link opens the list).
  - `panels.xy.twoNumbers` "Zwei Zahlfelder gesucht" → "Zwei Zahlfelder nötig".
  - `panels.interplay.editor.title` "Zusammenspiel" → see decision T4.
  - `panels.legend.moreValues` "letzte und älteste Zeile" → "erste und letzte Zeile".
  - `admin.orgs.inTrash` "endgültig entfernt am {purged}" → "wird am {purged} endgültig entfernt".
  - `datasources.reason.pattern.value_unexpected` "braucht keinen Wert" → "darf keinen Wert haben".
  - `datasources.reason.query.filters_invalid` "jedes Feld mit Namen" → "jeder mit Feldnamen".
  - `jira.contact.onResolve.transitionHint` "Geht der Übergang vom aktuellen Status aus nicht" →
    "Führt vom aktuellen Status kein Übergang dorthin".
  - `alerting.reason.alerts.jira.project_missing` "Es fehlt, oder dem Konto fehlt dort das Recht." →
    "Es existiert nicht, oder dem Konto fehlt dort das Recht."
  - `serverAdmin.outbound.timeout` "Verbindungsaufbau (s)" → "Zeitlimit Verbindungsaufbau (s)".
  - `serverAdmin.outbound.pinHint` "… dieses Zertifikat des Proxys festhalten" → "… diesem
    Zertifikat des Proxys vertrauen".
  - `datasources.reason.jira.no_links` "Als Vorgänge siehst du sie als Tabelle." → "Mit dem
    Ergebnis „Vorgänge“ siehst du sie als Tabelle."
  - Handbook `data-sources.md:554` "zeigt den Tag, an dem ihre Quelle geht" → "… endgültig gelöscht
    wird"; `graph-filters.md:29` "**Daten** nehmen einen Zeitraum" → "Ein **Datum** nimmt …";
    `administration.md:66` "(ohne einen mit deinem Passwort)" → "(hast du keinen, mit deinem
    Passwort)"; `graph-algorithms.md:113` "zur Zeit" → "jeweils nur".
- **Status:** not fixed (proposed).

### DE-07 (high): UI names in the handbook and in mails that do not exist in the UI

- **Where, current → proposed:**
  - `docs/guide/de/zabbix.md:59` "**Inspect**" → "**Untersuchen**".
  - `docs/guide/de/jira.md:88` "**Anfrage zeigen** im Inspektor" → "**Ausgeführte Abfrage** unter
    **Untersuchen**".
  - `docs/guide/de/zabbix.md:49` history types "0 Gleitkomma, 1 Zeichen, 2 Log, …" → the UI options
    of `datasources.editor.zabbix.historyType.*` (and decision on "Protokoll" vs "Log", DE-13).
  - `docs/guide/de/grafana-import.md:24` "Netzwerk-Panel", "Dokumente-Panel" → "Netzwerk",
    "Dokument-Explorer" (panel names of `panels.md`).
  - `docs/guide/de/explore.md:26` "**Konto** > …" → "**Dein Konto** > …".
  - `docs/guide/de/sharing.md:42` "**Startet**" → "**Startet mit**".
  - `server/src/mail/templates.rs:1009` "Unter Konto > Anmeldung und Sicherheit" → "Unter
    Einstellungen > Anmeldung und Sicherheit" (L829 already says so); L1556 "unter Konto" → the
    real place ("Einstellungen > Profil und Sprache, Deine Organisationen").
- **Status:** not fixed (proposed).

### DE-08 (high): English left in German output

- **Where, current → proposed:**
  - `graphSteps.kind.centrality.harmonic` "Harmonic" → "Harmonische Zentralität" (decision T10).
  - `graphSteps.kind.communities.labelPropagation` "Label Propagation" → "Label-Propagation".
  - `apps.cap.run` "Gespeicherte Analysen ausführen" → "Gespeicherte Auswertungen ausführen" (D6).
  - `docs/guide/de/administration.md:415` link text "network profiles" → "Netzwerkprofile".
  - `docs/guide/de/panels.md:113` "Ein Override" → "Eine Abweichung" (the UI word,
    `panels.overrides.add` "Abweichung hinzufügen").
  - `docs/guide/de/grafana-import.md:100` bare English step names → Grafana ids in code style with
    the Kalzit step in brackets.
  - `server/src/provisioning/cli.rs:812, 814, 826, 828, 897`: new `--map`/`--input` errors are
    English only, while the provisioning CLI follows the system language (owner rule) → German
    forms ("--map {m}: erwartet GRAFANA=KALZIT_DATENQUELLE", "{n} Datenquellen heißen so ({ids});
    gib die ID an").
- **Status:** not fixed (proposed).

### DE-09 (medium): series is "Serie" in 48 strings, against the glossary's "Reihe"

- **Where:** 48 strings, among them `analysis.kind.seriesToRows` "Serien zu Zeilen",
  `analysis.help.reduceSeries`, `analysis.reduceMode.columns/rows`, `panels.xy.seriesBy` "Serie je
  Wert von", `panels.xy.colorBySeries`, `panels.legend.limit`, `panels.tooltip.zerosHidden.*`,
  `panels.axis.color.series`, `provisioning.note.xy_auto`/`xy_series` "Serien-Zuordnung"; the
  handbook `panels.md:97, 110, 209, 223` and `dashboards.md:194`. The catalogs stand at 48 "Serie"
  to 51 "Reihe".
- **Proposed:** "Reihe"/"Reihen" ("Reihen zu Zeilen", "Reihe je Wert von", "Reihenzuordnung").
  Grafana de-DE says "Reihe".
- **Status:** not fixed (proposed).

### DE-10 (medium): terms that break the approved glossary

| Where | Current | Proposed | Count |
|---|---|---|---|
| `handbook.releaseNotes.*`, `settings.about.releaseNotes*`, `admin.updates.fullNotes`, `upgrading.md:16` | Release Notes | Versionshinweise | 7 |
| `dashboards.tags.label`, `dashboards.column.tags` | Tag, Tags | Schlagwort, Schlagwörter (D10) | 2 |
| `graphCanvas.time.announceRange`, `time.step.range`, `time.step.unfollow`, `dashboardTools.inspector.timeOverride`, `graph-time.md:119` | Zeitbereich | Zeitraum | 5 |
| `graphStyle.sheet.viewOnly`, `dashboards.editor.continueInEdit`, `panels.md:456` | Bearbeiten-Modus | Bearbeitungsmodus | 3 |
| 16 strings (`graphCanvas.actions.from.id`, `exploration.save.internalId`, `graphPatterns.ids.*`, `jira.contact.issueTypeId/priorityId/statusId`, `jira.editor.boardId`, `datasources.reason.jira.field_invalid`, …), `query-languages.md:758`, `graph-patterns.md:29`, `provisioning.md:125` | Id, Ids, Feld-Id | ID, IDs, Feld-ID | 19 |
| `provisioning.note.annotations_capped`, `provisioning.note.builtin_annotations`, `administration.md:45` | Annotation(en) | Anmerkung(en) (D1) | 3 |
| `provisioning.note.v2_tabs`, `administration.md:56`, `data-sources.md:22, 33`, `sharing.md:37`, `grafana-import.md:18` | Tabs (UI tabs) | Reiter (D3) | 6 |
| `administration.md:323, 329` | Theme | Darstellung (D12) | 2 |
| `admin.settings.alerting.max_messages_per_org_hour.label` | Alarm-Nachrichten | Alert-Nachrichten (D8) | 1 |
| `sharing.exploration.canText`, `jira.editor.edgesHint`, `export.md:55`, `jira.md:68, 71`, `query-languages.md:737, 773, 782`, `sharing.md:16`, `graph-algorithms.md:97` | Eigenschaft (graph) | Property (D14) | 11 |
| `admin.invitations.revoke`, `revokeNamed`, `revokeTitle`, `revoked`, `roleGone` | Widerrufen (invitation) | Zurückziehen (D11) | 5 |
| `datasources.kinds.mongodb/mssql/mysql/postgres.hint`, `datasources.readOnly.lead`, `datasources.reason.health.*`, `datasources.reason.mongodb.*` | Login (database account) | Datenbankbenutzer (SQL Server keeps "Login"; 2026-11-26 item 7) | 10 |
| `panels.md:592`, `data-sources.md:409`, `sharing.md:87`, `graphCanvas.exploration.reason.snapshotNotYours`, `admin.settings.*` "Organisations-Admins" (`administration.md:314`) | Administrator(in), Admin der Organisation | Admin, Org-Admin, Server-Admin (D7) | 5 |
| `upgrading.md:38, 39, 43`, `offline.md:64` | Binary | Programmdatei | 4 |
| `zabbix.md:6` | Frame | Tabelle (`frame`) | 1 |
| `serverAdmin.auditResource.snapshot` | Schnappschuss | Snapshot | 1 |
| `serverAdmin.auditField.excludedFields` | Ausgeschlossene Felder | Ausgenommene Felder | 1 |
| `serverAdmin.auditField.secrets` | Geheimnisse | Secrets | 1 |
| `shell.preferences.weekStart`, `administration.md:38, 313`, `README.md:111` | Erster Tag der Woche, Wochenbeginn | Erster Wochentag | 4 |
| `admin.settings.accounts.default_org.description` | Registrierungen | Selbstregistrierung | 1 |
| `backup.md:20` | der leitende Server | die Leader-Instanz | 1 |
| `sharing.md:50` | Bibliotheks-Panel, gespeicherte Analyse | Bibliothekspanel, gespeicherte Auswertung (D6) | 2 |
| `offline.md:52` | Anleitung (the handbook) | Handbuch | 1 |

- **Status:** not fixed (proposed).

### DE-11 (medium): "Mail" as a noun (D4: "E-Mail")

- **Where:** about 25 strings, among them `admin.account.confirmNoMail`, `admin.invitations.refused`,
  `admin.members.passwordLinkNoMail`, `admin.userPage.addHint`,
  `admin.serviceAccounts.scimCreatorLostAdmin`, `alerting.contact.noMail`,
  `alerting.contact.testAfterSave`, `alerting.empty.step2`, `alerting.jira.content`,
  `alerting.reason.alerts.kind_invalid`, `mail_not_configured`, `network_profile_unsupported`
  ("Mail-Server"), `tls_skip_unsupported`, `reports.empty.text`, `reports.lead`,
  `reports.language.hint`, `reports.reason.attachment_too_large`, `reports.summary.limit`,
  `security.admin.resetAudit`, `serverAdmin.requests.approved`, `serverAdmin.requests.declineText`,
  `settings.mail.sends.title`, `settings.mail.testHint`, `sso.ldap.syncThresholdHint`,
  `sso.local.breakGlassHint`, `datasources.reason.mail.*`.
- **Proposed:** "E-Mail" for the noun ("per E-Mail", "eine E-Mail"), "Mailserver" joined;
  `alerting.contact.kind.mail` "Mail" → "E-Mail" as the contact point kind.
  `admin.invitations.colMail` "Mail" → "Zustellung" (2026-11-26 item 6, EN "Delivery").
- **Status:** not fixed (proposed).

### DE-12 (medium): graph and algorithm wording

- **Where, current → proposed:**
  - "Rechnet im Server: …", "im Server rechnen", "im Kalzit-Server" (47 strings:
    `analysis.place.algorithm.*`, `datasources.reason.algorithm.*`, `graphSteps.where.*`,
    `graphSteps.algo.computeOnServer`, `graphCanvas.quick.honest`,
    `admin.settings.datasources.algorithm_*`) → "Auf dem Server berechnet: …", "Auf dem Server
    berechnen", "auf dem Kalzit-Server"; a full sentence after the colon starts upper case.
  - Path as "Weg/Wege/Wegen" (about 10: `graphSteps.about.centrality.betweenness`,
    `graphSteps.about.paths.*`, `graphSteps.paths.*`, `graphPatterns.panel.pathNoConditions`,
    `graphPatterns.plan.step.expandPath.*`) → "Pfad/Pfade/Pfaden".
  - `graphSteps.algo.aggregateAdd/aggregateOp/aggregates/edgeAggregates` "Rechnung" → "Berechnung"
    ("Rechnung" reads as invoice).
  - `graphSteps.kind.communities.weaklyConnected/stronglyConnected` "Verbundene Komponenten" →
    decision T10.
  - `graphCanvas.time.*` "Abspielen angehalten/läuft/ist am Ende", `time.playbackLabel` →
    "Wiedergabe angehalten/läuft/beendet"; the Play button keeps "Abspielen".
  - `graphCanvas.time.countLiving`, `time.tableLiving` "leben", "Lebend" → "bestehen", "Bestehend".
  - `graphCanvas.time.readAsSample(None)` "Probe" → "Beispiel".
  - `graphCanvas.layout.option.lat/lon`, `map.editor.latField/lonField`, `map.table.latitude/
    longitude`, `map.fix.coords`, `map.missing.latRange/lonRange` "Breite/Länge" → "Breitengrad/
    Längengrad".
  - `graphSteps.about.aggregateAlong`, `algo.op.mean` "Mittel" → "Mittelwert".
  - `graphCanvas.options.sizeMax/sizeMin` "Größte/Kleinste Größe" → "Maximale/Minimale Größe";
    `panels.tooltip.maxHeight/maxWidth` → "Maximale Höhe/Breite".
  - `graphPatterns.panel.makeRequired`, `panel.gsqlOptional`, `keys` "fest machen" → "erforderlich
    machen" ("fest" is already the fixed value).
  - `graphPatterns.panel.directionBoth` "Egal" → "Beide Richtungen".
  - `graphStyle.form.matches`, `state.matches` "trifft {count}" → "passt auf {count}".
  - `graphCanvas.exploration.notes.keepMine` "Meinen Text darauf speichern" → "Mit meinem Text
    überschreiben".
  - `graph.export.withCaption/withLegend/withTitle` "… mitgeben" → "Mit Titel, Datenquelle und
    Zeitraum", "Mit Legende", "Mit Titel"; `graph.export.background.transparent` "Durchsichtig" →
    "Transparent".
  - `graphCanvas.options.group.limits` "Limits und Gruppen" → "Grenzen und Gruppen";
    `graph.export.data.truncated` "an ihrem Limit" → "an ihrer Obergrenze";
    `graphCanvas.layout.refused.tooLarge` "(Limit dieses Panels" → "(Knotenlimit dieses Panels";
    `graphSteps.algo.fields.centrality.betweenness` "Knotengrenze" → "Knotenlimit" (D15).
  - `graphCanvas.layout.reason.tooLarge`, `layout.refused.tooLarge` "Rechnet bis {limit}
    gezeichnete Knoten" → "Ordnet höchstens {limit} gezeichnete Knoten an".
  - `graphSteps.about.cycles` "Kreise", `dependencies.cycle` "Kreis" → "Zyklen", "Zyklus".
- **Status:** not fixed (proposed).

### DE-13 (medium): Jira and network texts against Atlassian's German UI

- **Where, current → proposed:**
  - `jira.contact.statusHint`, `alerting.reason.alerts.jira.status_missing` "Arbeitsablauf" →
    "Workflow" (decision T6).
  - `jira.contact.caCert`, `jira.contact.intro` "(freiwillig)", `jira.contact.fieldUnsupported`,
    `alerting.reason.alerts.jira.field_unsupported` "freiwillig" → "optional";
    handbook `jira.md:134` "freiwillige Einleitung" → "optionale Einleitung".
  - `jira.contact.deployment`, `jira.contact.fromSourceHint`,
    `alerting.reason.alerts.jira.token_required`, `datasources.reason.jira.wrong_deployment`
    "Bereitstellung" → decision T5 (it collides with "SCIM-Bereitstellung").
  - `datasources.settings.jiraScopedToken`, `jira.contact.tokenHint`,
    `datasources.reason.jira.cloud_id_unknown` "API-Token mit Bereichen" → "API-Token mit
    Geltungsbereichen" (decision T8); "Die Seite nennt ihre Cloud-Id nicht" → "Die Jira-Instanz
    nennt ihre Cloud-ID nicht" (T7).
  - `jira.editor.edges.hierarchy` "Eltern und Unteraufgaben" → "Übergeordnete Vorgänge und
    Unteraufgaben".
  - `datasources.reason.jira.rate_limited/waited` "Jira bremst" → "Jira drosselt die Anfragen".
  - `jira.contact.introHint` "je Eintrag" → "je Instanz".
  - `datasources.editor.zabbix.historyType.2` "Protokoll" → "Log" (glossary: logs stay "Logs";
    Zabbix calls the type "Log").
  - `datasources.settings.tlsPinSha256`, `datasources.tlsTrust.trusted`,
    `datasources.tlsTrust.removedOnSave`, `admin.auditAction.*.tls_pin_set/removed`,
    `shell.start.change*.alert_contact_point.tls_pin_*`, `alerting.contact.trustSaved` (9 strings)
    "Vertrautes Zertifikat", "einem Zertifikat vertraut" → "Vertrauenswürdiges Zertifikat",
    "ein Zertifikat als vertrauenswürdig hinterlegt" (`settings`, `plugins` already say so).
- **Status:** not fixed (proposed).

### DE-14 (medium): ad hoc filters are "Freie Filter" in 15 strings, the glossary says "Ad-hoc-Filter"

- **Where:** `dashboards.variables.type.adhoc` "Freie Filter", `dashboards.filters.full` "20 Freie
  Filter", `dashboards.filters.notApplied`, `notAppliedLong`, `unsupported`, three strings in
  `start/datasources.json`, `server/src/reports/pdf.rs:140` "Die Freien Filter …"; `provisioning.json`
  already says "Ad-hoc-Filter".
- **Proposed:** "Ad-hoc-Filter" (glossary, Duden, Grafana de-DE). The capitalised "Freien" mid
  sentence reads as an error either way. Decision T1.
- **Status:** not fixed (proposed).

### DE-15 (medium): literal or colloquial wording in strings added since 2026-11-26

- **Where, current → proposed (grouped):**
  - "geht/gehen (nicht)" for "works": `dashboards.editor.copyFailed` "Kopieren ging nicht" →
    "Kopieren fehlgeschlagen"; `dashboards.panelError.copyFailed`; `dashboards.editor.undoGone`
    "Rückgängig geht nicht mehr" → "Rückgängigmachen ist nicht mehr möglich";
    `graphCanvas.held.noDataExport`, `graphCanvas.time.single`, `graphPatterns.panel.gsqlOptional`
    "gehen mit GSQL nicht" → "sind in GSQL nicht möglich", `graphPatterns.panel.conditionsHint`,
    `pathNoConditions`, `datasources.settings.jiraApiTokenHelp`,
    `datasources.reason.graph.filter_unsupported`, `level_invalid`, `panels.describe.map` "ohne Netz
    gehen" → "auch offline funktionieren", `sharing.md:68` "der nicht geht".
  - "Leer nimmt …": `graphCanvas.options.captionHint`, `edgeWidthByHint`, `variablePropertyHint` →
    "Leer: …" as in the map catalog.
  - "Tippe …, um zu bestätigen": `admin.orgs.delete.passwordMissing`, `admin.orgs.delete.typeName`,
    `admin.userPage.deleteTypeEmail` → "Gib zur Bestätigung … ein"; `map.admin.keyStored` "Tipp
    einen neuen ein" → "Gib einen neuen ein".
  - Things that "arbeiten", "ruhen", "hören auf": `admin.orgs.delete.now` "hören auf zu arbeiten;
    Berichte und Alerts ruhen" → "funktionieren nicht mehr; Berichte und Alerts werden ausgesetzt";
    `admin.userPage.deleteNoCandidate`, `admin.orgs.restored`, `admin.serviceAccounts.
    scimCreatorLostAdmin` "Das Token arbeitet weiter" → "Das Token bleibt gültig";
    `admin.orgPage.settings.deleteText`, `admin.orgs.delete.cardText` "ruht im Papierkorb" → "liegt
    zunächst im Papierkorb"; `admin.settings.datasources.algorithm_max_results.description` "hören
    hier auf und sagen es" → "brechen hier ab und weisen darauf hin".
  - Roles "geben/nehmen": `admin.teams.rolesYouHold` → "vergeben und entziehen";
    `admin.teams.noRoles`, `rolesGivenByAdmin(One)` → "vergibt", "vergeben"; `admin.why.givenBy` →
    "enthalten".
  - Others: `admin.members.noneRemoved` "Niemand wird gegen seine Gruppen draußen gehalten." →
    "Niemand ist trotz Gruppenmitgliedschaft ausgeschlossen."; `admin.read.membersLead`,
    `membersLeadPlain`, `teamsLead` "Nur lesen." → "Nur Lesezugriff."; `admin.userPage.technicalHint`
    "Fehlt in Personen-Auswahlen." → "Erscheint nicht in der Personenauswahl.";
    `admin.settings.signin.backdrop.description` "Aus bleibt die Fläche leer; … steht das Bild
    leiser" → "Ist es aus, bleibt die Fläche leer; … tritt das Bild zurück";
    `jira.contact.checkFailed` "Die Prüfung hat gefunden:" → "Die Prüfung hat Folgendes ergeben:";
    `jira.contact.dedup` "bringt nichts" → "fügt nichts hinzu";
    `alerting.reason.alerts.jira.field_invalid` "einen Wert seiner Art" → "einen Wert des passenden
    Typs"; `interplay.editor.give/take` "Auswahl geben/annehmen" → "Auswahl weitergeben/übernehmen";
    `sharing.exploration.snapshotNote` "hält" → "enthält"; `settings.section.outbound.lead`
    "hinausgehen" → "nach außen verbinden"; `panelSave.leave.text` "ist die Änderung weg" → "geht
    die Änderung verloren"; `graphPatterns.paste.never` "lebt in der Variable" → "steht in der
    Variablen"; `graphCanvas.time.diffNote`, `setUpNote`, `ownApply` "nimmt" → "berücksichtigt",
    "verwenden", "übernehmen"; `calculated-fields.md:76` "jeder ändert nur, was er sagt" → "… was
    sein Name sagt"; `grafana-import.md:56` "sofortig" → "Sofortabfragen bleiben Sofortabfragen".
- **Status:** not fixed (proposed).

### DE-16 (medium): grammar in strings added since 2026-11-26

- **Where, current → proposed:**
  - `graphPatterns.panel.matches` + `matchAny` "Es gelten eine der Bedingungen" → "Trifft zu, wenn
    eine gilt / alle gelten".
  - `graphSteps.algo.along.paths` "Pfaden" → "Pfade".
  - `map.status.bundled` "über {max} Punkte gebündelt" → "gebündelt ab {max} Punkten".
  - `panels.trend.falls` "steigen nicht auf" → "steigen nicht an".
  - `graphSteps.algo.maxHops/maxIterations/topSuggestions`, `admin.settings.datasources.
    algorithm_max_suggestions/algorithm_max_top_k/pattern_max_values.label` "Höchstens Schritte",
    "Höchstens vorgeschlagene Kanten je Schritt" → "Höchstzahl Schritte", "Höchstzahl
    vorgeschlagener Kanten je Schritt" (an adverb cannot head a label).
  - `datasources.reason.tigergraph.install_user_too_much` "Zugang darf zu viel" → "Der
    Installationszugang darf zu viel".
  - `datasources.reason.variables.all_unresolved` "seine Werte" → "ihre Werte" (die Variable).
  - `datasources.reason.proxy.refused` "Dann „Namen auflösen: Proxy“." → "Dann wähle „Namen
    auflösen: Proxy“."; `datasources.reason.proxy.unresolvable` "löst nicht auf" → "lässt sich
    nicht auflösen".
  - `datasources.settings.jiraMaxIssuesHelp` "kann bis 10.000 anheben" → "kann die Grenze auf bis zu
    10.000 anheben".
  - `provisioning.note.schema_newer` "ist neuer, als der Import kennt" → "ist neuer als die, die der
    Import kennt".
  - `jira.editor.mark.dateHint` "mit „ganztägig“" → "markiert als „ganztägig“".
  - `graphPatterns.op.in`, `opText.in` "eine von" → "einer von"; `graphPatterns.paste.read`
    "doppelt entfernt" → "doppelte entfernt"; `graphPatterns.type.stringList` "Liste von Text" →
    "Liste von Texten"; `graphCanvas.held.narrowed` "sind wieder geschlossen" → "wurden wieder
    geschlossen".
  - `admin.auditAction.exploration.public_link_created/revoked`,
    `user.second_factor_enrolled` accusative "Öffentlichen Link …", "Zweiten Faktor" → nominative
    like the other audit entries.
  - Handbook: `graph-explorations.md:7` subject agreement with "du"; `dashboards.md:226` "Über 1.000
    Werten" → "Bei mehr als 1.000 Werten"; `graph-time.md:62` "rastet auf ganze Schritte" → "rastet
    an ganzen Schritten ein"; `administration.md:432` broken relative clause, `:434` stray "ihn";
    `query-languages.md:768` "die Treffer zählen ist" → "das Zählen der Treffer ist";
    `grafana-import.md:48` "Perzentilen" → "Perzentile"; `explore.md:93` "Eine Traversal" → "Ein
    Traversal".
- **Status:** not fixed (proposed).

### DE-17 (medium): "pro" in limit labels, where the glossary says "je"

- **Where:** about 20 limit labels and hints, all in `start/admin.json` and a few catalogs:
  `admin.settings.graph.hold_max_edges/hold_max_nodes/hold_max_per_person/hold_max_result_bytes/
  max_exploration_steps/max_explorations/max_note_chars/max_notes.label`,
  `admin.settings.reports.max_recipients/max_reports_per_org/max_runs_per_org_hour.label`,
  `admin.settings.sharing.snapshots_per_org/snapshot_bytes_per_org.label`,
  `admin.settings.ai.max_concurrent_per_org/org_tokens_per_month.label`,
  `admin.settings.dashboards.version_retention.label`, `admin.settings.datasources.max_rows.label`,
  `graph.steps.limit`, `graphCanvas.options.expandLimit`, `interplay.editor.keys`; handbook
  `panels.md:398, 423`, `sharing.md:87`, `zabbix.md:59, 66`, `query-languages.md:759`. The same
  page's other labels already say "je".
- **Proposed:** "je". Units ("Bits pro Sekunde", "Anfragen pro Minute") and "ein Eintrag pro Zeile"
  stay, as in Microsoft and Grafana German.
- **Status:** not fixed (proposed).

### DE-18 (low): short imperatives of weak verbs (D5)

- **Where:** about 260 strings (pattern match, sentence-initial or after "und/oder/dann": "Prüf"
  44, "Wähl" 29, "Versuch" 27, "Schreib" 24, "Frag" 18, "Mach", "Leg", "Setz" 9 each, "Trag",
  "Tipp", "Stell", "Teil", "Füg", …). Per catalog: datasources 76, help 29, admin 20, alerting 16,
  core 11, graphPatterns 11, sso 10, sharing 9, dashboards 8, provisioning 8, graphCanvas 7,
  panels 7, access 6, serverAdmin 6, logs 5, reports 5, and 1-4 in 12 more. 190 of them are in
  `changes-ui.json` already; about 70 are new since 2026-11-26 (Jira, Zabbix, graph, panels
  errors). In the handbook: `jira.md`, `zabbix.md`, `graph-*.md`, `panels.md:570, 587-594`,
  `account-security.md:85, 88, 104`, `dashboards.md:59, 197, 224`, `getting-started.md:95`,
  `offline.md:60`, `sharing.md:44, 90`, `plugins.md:65`. Server: `templates.rs:1556`.
- **Proposed:** "-e" forms ("Prüfe", "Wähle", "Versuche", "Lege … an", "Füge … hinzu", "Filtere"
  for "Filter enger" in `datasources.reason.jira.*_limit`). Strong verbs stay ("Gib", "Nimm",
  "Lies", "Sieh", "Lass").
- **Status:** not fixed (proposed).

### DE-19 (low): compounds written with a hyphen or apart

- **Where, current → proposed:** `datasources.settings.installAlgorithms/installPassword/installUser`
  and their reasons "Installations-Zugang/-Passwort/-Benutzer" → "Installationszugang",
  "Installationspasswort", "Installationsbenutzer"; "Kanten-Vorhersage" → "Kantenvorhersage";
  "Gruppen-Knoten" → "Gruppenknoten"; "Muster-Syntax/-Abfrage" → "Mustersyntax/-abfrage";
  "Pfad-Schritt" → "Pfadschritt"; "Graph-Daten" → "Graphdaten"; "Kanten-Tabelle(n)" →
  "Kantentabelle(n)"; "Beschriftungs-Regel", "Größen-Regel" → "Beschriftungsregel", "Größenregel";
  "Werte-Liste" → "Werteliste"; "Karten-Bilder" → "Kartenbilder"; "Bezeichner-Variable",
  "Datenquellen-Variable" → "Bezeichnervariable", "Datenquellenvariable"; "Ähnlichkeits-Schritte" →
  "Ähnlichkeitsschritte"; "Zahl-Property" → "Zahlen-Property" (as in the other 3 strings);
  "Cache, Dauer (Tage)" → "Cache-Dauer (Tage)"; "Verlauf blau/grau/grün-gelb-rot" →
  "Blauverlauf", "Grauverlauf", "Verlauf Grün-Gelb-Rot"; "selbst signiert" → "selbstsigniert"
  (`alerting.contact.tlsSkipHint`, `alerting.md:103`, `data-sources.md:74, 77`);
  "Metadaten-Adressen" → "Metadatenadressen" (`arangodb.md:24`); "Untereinander stellen" →
  "Untereinanderstellen"; `analysis.catalog.group.calculate` "Rechnen" → "Berechnen".
- **Status:** not fixed (proposed).

### DE-20 (low): status texts as statements instead of "Wird …"

- **Where:** `graph.export.image.working` "Speichere…", `serverAdmin.outbound.saving/testing`
  "Speichere…", "Teste…", `graphCanvas.held.search.searching` "Sucht…",
  `graphCanvas.quick.running`, `graphSteps.algo.running` "Rechnet…", `graphCanvas.reading.title`
  "Liest den Graphen", `graphCanvas.reading.label` "Stand des Lesens".
- **Proposed:** "Wird gespeichert…", "Wird getestet…", "Wird gesucht…", "Wird berechnet…",
  "Graph wird gelesen", "Lesefortschritt".
- **Status:** not fixed (proposed).

### DE-21 (low): numbers in prose without the thousands dot

- **Where:** `alerting.reason.alerts.jira.token_invalid` "4096", `map.admin.cacheSizeHint` "102400",
  `admin.settings.datasources.trash_retention_days.description` and
  `admin.settings.orgs.trash_retention_days.description` "3650",
  `datasources.reason.network.password_invalid` "1024", `graphStyle.error.number` "10000".
- **Proposed:** "4.096", "102.400", "3.650", "1.024", "10.000". Ports (65535, 9000), years, ISO
  numbers and code stay.
- **Status:** not fixed (proposed).

### DE-22 (low): a full sentence after a colon starts lower case

- **Where:** `analysis.place.algorithm.*` (8 of 15), `analysis.summary.bridgesNone`,
  `communitiesOne`, `componentsOne`, `linkPredictionNone`, `sharing.exploration.publicLead`,
  `graphCanvas.quick.connectNoAdopt`, `serverAdmin.outbound.exceptionsHint`; handbook
  `graph-patterns.md:22`, `panels.md:115`.
- **Proposed:** upper case after the colon when a full sentence follows (Duden rule, and the sibling
  keys already do it).
- **Status:** not fixed (proposed).

### DE-23 (low): UI place names in running text without quotes

- **Where:** `settings.outbound.text` "unter Ausgehende Verbindungen und Proxys",
  `help.source.zabbix.tip` "unter Neueste Daten", `panels.trend.missingText` "unter Trend",
  `panels.xy.missingText` "unter XY", `panels.axis.softHint` "unter Standard-Optionen";
  `graph-algorithms.md:67` "Einstellungen › Datenquellen und Ziele".
- **Proposed:** „Ausgehende Verbindungen und Proxys“, „Neueste Daten“, „Trend“, „XY“,
  „Standardoptionen“; the handbook path in bold with ">".
- **Status:** not fixed (proposed).

### DE-24 (low): labels well over the English length

- **Where:** 37 labels are over 1.6x their English; most sit in forms that wrap. Those in buttons or
  menus: `graphCanvas.layout.button` "Layout wählen, aktuell {name}" (EN "Layout: {name}"),
  `settings.section.transfer.label` "Einstellungen exportieren / importieren",
  `admin.settings.cors.allowed_methods.label` "Erlaubte HTTP-Methoden" (EN "CORS methods"),
  `dashboards.variables.sort.caseInsensitive(Desc)` "ohne Groß/Klein".
- **Proposed:** "Layout: {name}", "Exportieren / Importieren" (the section names the settings),
  "CORS-Methoden", "ohne Groß-/Kleinschreibung" (correct form; it fits a select).
- **Status:** not fixed (proposed).

### DE-25 (low): smaller server and CLI points

- **Where, current → proposed:** `server/src/provisioning/cli.rs:203, 238` `\"{title}\"` →
  „{title}“; `cli.rs:210` column "Typ" → "Art" (UI and handbook); `server/src/alerting/jira.rs:1078`
  "Vorher: {previous}" → "Vorheriger Vorgang: {previous}"; `jira.contact.onResolve.commentHint`
  "38 min" → "38 Min."; `shell.org.allSearchLabel` "Organisation suchen" → "Organisationen suchen";
  `jira.md:29` "Token werden" → "Tokens werden".
- **Status:** not fixed (proposed).

## Term table

Current term → proposed term, with the reason and the reference product. Rows marked "T" need an
owner decision (see below); the others follow the approved glossary.

| Current | Proposed | Reason | Reference |
|---|---|---|---|
| Serie | Reihe | glossary; catalogs split 48:51 | Grafana de-DE "Reihe" |
| Freie Filter | Ad-hoc-Filter (T1) | glossary, Duden; "Freien" mid sentence looks like an error | Grafana de-DE |
| Release Notes | Versionshinweise | glossary | Microsoft "Versionshinweise" |
| Zeitbereich | Zeitraum | glossary, UI majority | Grafana de-DE "Zeitraum" |
| Bearbeiten-Modus | Bearbeitungsmodus | glossary | Microsoft Office "Bearbeitungsmodus" |
| Id | ID | Duden | Microsoft style guide |
| Datenform | Form (T3) | glossary rejects "Datenform" | Kalzit's own concept |
| Vertrautes Zertifikat | Vertrauenswürdiges Zertifikat | "vertraut" means familiar | Windows "Vertrauenswürdige Stammzertifizierungsstellen" |
| Rechnet im Server | Auf dem Server berechnet | idiom "auf dem Server"; a status has no subject | Microsoft, SAP |
| Weg (graph) | Pfad | glossary path = Pfad | Neo4j DE material |
| Rechnung | Berechnung | "Rechnung" reads as invoice | SAP |
| Abspielen (noun) | Wiedergabe | the noun for playback | Windows Media, YouTube DE |
| Breite / Länge | Breitengrad / Längengrad | bare "Breite" reads as width | Google Maps DE, ArcGIS DE |
| Mittel | Mittelwert | standard statistics term | Excel DE "MITTELWERT" |
| Arbeitsablauf (Jira) | Workflow (T6) | what Jira's German UI shows | Atlassian Jira de |
| freiwillig (field) | optional | fields are optional, people volunteer | Atlassian, Microsoft |
| Bereitstellung (Jira) | Variante (T5) | collides with SCIM-Bereitstellung | Atlassian "Cloud oder Data Center" |
| Bereiche (token scopes) | Geltungsbereiche (T8) | Atlassian's term | Atlassian admin de |
| Seite (Jira site) | Jira-Instanz (T7) | "Seite" is a web page | Atlassian admin de |
| Eltern (Jira) | übergeordnete Vorgänge | Jira's word | Atlassian Jira de |
| bremst (rate limit) | drosselt | standard for throttling | Microsoft Azure de |
| Login (database) | Datenbankbenutzer | 2026-11-26 item 7; SQL Server keeps "Login" | Microsoft SQL Server de |
| Schnappschuss | Snapshot | glossary | Grafana de-DE |
| Geheimnisse (label) | Secrets | glossary: "Secret" as label | Kalzit glossary |
| Höchstens X (label) | Höchstzahl X | an adverb cannot head a label | SAP "Höchstanzahl" |
| pro (limits) | je | glossary | Kalzit glossary |
| Tippe … ein | Gib … ein | standard input verb | Microsoft "Geben Sie … ein" (du form) |
| Widerrufen (invitation) | Zurückziehen | D11 | Atlassian "Einladung zurückziehen" |
| Widerrufen (token) | Widerrufen (T14) | keep for tokens | GitHub, Microsoft Entra de |
| Harmonic, Betweenness, Closeness | Harmonische, Betweenness-, Closeness-Zentralität (T10) | one consistent set | Neo4j GDS, German graph theory |
| Verbundene Komponenten | Zusammenhangskomponenten (T10) | standard graph-theory term | German graph-theory literature |
| Abzeichen (graph style) | Badge (T11) | established in German UIs | Atlassian, Microsoft de |
| k-Core | k-Kern (T12) | about text says "Kern" | German graph-theory literature |
| Vertex (TigerGraph prose) | Knoten (T13) | glossary node = Knoten | Kalzit glossary |
| Zusammenspiel (feature name) | Verknüpfte Panels (T4) | says what it does, matches English | Grafana "Panel-Links" idea |

## Decisions for the owner

**Decided by the owner on 2026-12-11: T1 to T15 all take the recommended (first) option.** The
fix PRs start now, merge only after the 0.8.7 tag and land in 0.8.8. The decided terms are:
T1 "Ad-hoc-Filter", T3 "Form", T4 "Verknüpfte Panels", T5 "Variante", T6 "Workflow",
T7 "Jira-Instanz", T8 "Geltungsbereiche", T9 "Item-Key", T10 "Betweenness-Zentralität",
"Closeness-Zentralität", "Harmonische Zentralität", "Eigenvektor-Zentralität",
"Zusammenhangskomponenten" / "Starke Zusammenhangskomponenten", "Label-Propagation",
"Overlap-Koeffizient", T11 "Badge", T12 "k-Kern", T13 "Knoten" in prose, T14 "widerrufen" for
tokens and "zurückziehen" for invitations, links and snapshots, T15 operator CLIs stay English.

The options as they were put to the owner:

- **T1 Ad-hoc filter name.** (a) "Ad-hoc-Filter" everywhere (recommended: glossary, Duden and
  Grafana de-DE; provisioning already uses it). (b) Keep "Freie Filter" as Kalzit's own name, add it
  to the glossary and quote it in sentences.
- **T3 Result shape.** (a) "Form" (recommended: glossary, short, the label next to Tabelle /
  Dokumente / Graph / Trace). (b) "Datenform" (now in about 7 places, clearer standing alone).
- **T4 Linked panels.** (a) "Verknüpfte Panels" (recommended: matches the English and says what it
  does). (b) Keep "Zusammenspiel".
- **T5 Jira deployment.** (a) "Variante" ("Wo läuft dein Jira?" with Cloud / Data Center)
  (recommended: plain, no clash with SCIM-Bereitstellung). (b) "Betriebsart". (c) Keep
  "Bereitstellung".
- **T6 Jira workflow.** (a) "Workflow" (recommended: Atlassian's German UI). (b) "Arbeitsablauf".
- **T7 Atlassian site.** (a) "Jira-Instanz" (recommended: clear, no clash with "Seite"). (b) "Site".
  (c) "Website" (Atlassian admin de).
- **T8 Token scopes.** (a) "Geltungsbereiche" (recommended: Atlassian de). (b) "Bereiche".
- **T9 Zabbix item key.** (a) Keep "Item-Key" (recommended: the users copy keys from Zabbix and the
  help texts already use it). (b) "Item-Schlüssel" (Zabbix's German frontend says "Schlüssel").
- **T10 Algorithm names.** (a) "Betweenness-Zentralität", "Closeness-Zentralität", "Harmonische
  Zentralität", "Eigenvektor-Zentralität", "Zusammenhangskomponenten" / "Starke
  Zusammenhangskomponenten", "Label-Propagation", "Overlap-Koeffizient" (recommended: names stay
  recognisable for Neo4j GDS users, one consistent pattern, standard graph-theory terms). (b) Keep
  the English short names and translate only "Harmonic"; keep "Verbundene Komponenten".
- **T11 Badge in graph style.** (a) "Badge" (recommended: established in German UIs). (b) Keep
  "Abzeichen".
- **T12 k-core.** (a) "k-Kern" (recommended: matches the about text and the keyword). (b) Keep
  "k-Core".
- **T13 Vertex in TigerGraph texts.** (a) "Knoten" in prose; TigerGraph's own words only in code
  and privilege names (recommended: glossary node = Knoten). (b) Allow "Vertex" in TigerGraph-only
  sections, as the glossary allows "Beziehung" for Neo4j.
- **T14 Revoke a token.** (a) Tokens keep "widerrufen", invitations, links and snapshots
  "zurückziehen" (recommended: GitHub and Microsoft Entra de revoke tokens with "widerrufen"; D11
  covers links, snapshots and invitations). (b) "zurückziehen" for tokens too.
- **T15 Operator CLI language** (`kalzit backup restore`, `secrets rotate`, `db copy` errors are
  English only). (a) Keep operator CLIs English and write it into the glossary (recommended:
  log-like output that operators search for). (b) Translate them like the provisioning CLI.

## Fix plan

The open PRs #602 and #604 change `graphCanvas.json`, `sharing.json` and `start/datasources.json`
(both languages); the settings builder `ux/settings-frame` works on Verwaltung and Konto
(`admin.json`, `start/admin.json`, `serverAdmin.json`, `settings.json`, `shell.json`). Catalogs are
JSON with one key per line, so a text change next to a new key merges cleanly in most cases, but a
change of the same key conflicts.

1. **Glossary into the repo** (DE-04): `docs/glossary.md` plus the "Avoid" words. Docs only; no
   conflict. First, so the test guards every later PR.
2. **Server texts** (DE-03, DE-07 mail part, DE-08 CLI part, DE-25 server part): `templates.rs`,
   `message.rs`, `pdf.rs`, `run.rs`, `cli.rs`, `jira.rs` with their tests. No conflict.
3. **Handbook** (DE-02, the handbook parts of DE-05 to DE-23): `docs/guide/de`. No conflict.
4. **UI catalogs A, no conflict now:** `changes-ui.json` plus the new findings for `alerting`,
   `dashboards`, `dashboardTools`, `panels`, `analysis`, `analyses`, `help`, `jira`, `provisioning`,
   `datasources.json`, `graphPatterns`, `graphSteps`, `graphStyle`, `graph`, `map`, `interplay`,
   `handbook`, `dependencies`, `reports`, `sso`, `core`, `access`, `security`, `traces`, `apps`,
   `ai`, `logs`, `explore`, `plugins`. Can run in parallel with step 3.
5. **UI catalogs B, after #602 and #604 merge:** `graphCanvas.json`, `sharing.json`,
   `start/datasources.json` (the "Rechnet im Server" reasons, the Jira and proxy reasons).
6. **UI catalogs C, after `ux/settings-frame` merges:** `admin.json`, `start/admin.json`,
   `serverAdmin.json`, `settings.json`, `shell.json`, `start/shell.json` (limit labels with "je",
   delete confirmations, release notes, "Vertrautes Zertifikat", audit names).
7. **Decisions T1-T15** go into whichever of steps 4-6 holds the catalog; T1, T3, T4, T10 touch
   several catalogs and should be decided before step 4 starts.

Every catalog PR runs `vitest run src/i18n` and the e2e specs that assert German texts (search the
specs for the changed strings first), and adds a release-notes fragment under "Improved".

## Appendix: the 2026-11-26 UI changes still open (DE-01)

### A1. Open entries by catalog (keys)

- `datasources.json` (113): `datasources.bulk.selected`, `datasources.connString.error.decode`, `datasources.editor.cypherMacrosLead`, `datasources.editor.gsql.paramsHint`, `datasources.editor.http.documentsPathHint`, `datasources.editor.influx.fluxHint`, `datasources.editor.loki.hint`, `datasources.editor.promHint`, `datasources.editor.search.dslHint`, `datasources.editor.search.dslMacrosLead`, `datasources.editor.search.luceneKept`, `datasources.editor.search.luceneMacrosLead`, `datasources.editor.search.mode.dsl`, `datasources.editor.search.sizeInBody`, `datasources.form.targetLocked`, `datasources.health.warnings`, `datasources.kinds.databricks.summary`, `datasources.kinds.influxdb.hint`, `datasources.kinds.mongodb.hint`, `datasources.kinds.mongodb.summary`, `datasources.kinds.mysql.hint`, `datasources.kinds.oracle.hint`, `datasources.kinds.plugin.hint`, `datasources.kinds.postgres.hint`, `datasources.readOnly.lead`, `datasources.reason.acme.https_off`, `datasources.reason.bolt.too_large`, `datasources.reason.clickhouse.not_clickhouse`, `datasources.reason.couchbase.write_refused`, `datasources.reason.cypher.gds_arguments`, `datasources.reason.databricks.credentials_missing`, `datasources.reason.datasource.expected_version_missing`, `datasources.reason.datasource.purge_forbidden`, `datasources.reason.datasource.target_change_forbidden`, `datasources.reason.datasource.test_forbidden`, `datasources.reason.documents.schema_cut`, `datasources.reason.elasticsearch.aggregation_not_supported`, `datasources.reason.elasticsearch.not_an_api_response`, `datasources.reason.flux.import_form`, `datasources.reason.frame.fill_order`, `datasources.reason.frame.fill_row_limit`, `datasources.reason.graph.size_limit`, `datasources.reason.graphite.not_graphite`, `datasources.reason.health.connected_admin_login`, `datasources.reason.health.search_answered`, `datasources.reason.influxdb.language_unavailable`, `datasources.reason.influxdb.not_an_api_response`, `datasources.reason.influxdb.variable_outside_string`, `datasources.reason.jaeger.not_an_api_response`, `datasources.reason.ldap.bind_failed`, `datasources.reason.ldap.ca_invalid`, `datasources.reason.ldap.check_required`, `datasources.reason.ldap.directory_unreachable`, `datasources.reason.ldap.schedule_invalid`, `datasources.reason.live.check_failed`, `datasources.reason.live.slow_client`, `datasources.reason.live.too_many`, `datasources.reason.live.too_many_feeds`, `datasources.reason.live.too_many_subscriptions`, `datasources.reason.loki.not_an_api_response`, `datasources.reason.mail.auth_rejected`, `datasources.reason.mail.host_invalid`, `datasources.reason.mail.invite_link_by_mail`, `datasources.reason.mail.port_invalid`, `datasources.reason.mail.reset_unavailable`, `datasources.reason.mongodb.access_control_off`, `datasources.reason.mongodb.login_not_read_only`, `datasources.reason.mongodb.privileges_unknown`, `datasources.reason.mongodb.srv_host`, `datasources.reason.mongodb.time_filter_conflict`, `datasources.reason.oracle.definition_changed`, `datasources.reason.oracle.listener_refused`, `datasources.reason.oracle.statement_failed`, `datasources.reason.plugin.app_role_invalid`, `datasources.reason.plugin.unresponsive`, `datasources.reason.plugin.upload_incomplete`, `datasources.reason.prometheus.not_an_api_response`, `datasources.reason.promql.variable_outside_string`, `datasources.reason.provisioning.read_only`, `datasources.reason.query.count`, `datasources.reason.redis.not_redis`, `datasources.reason.redis.quote_inside_word`, `datasources.reason.redis.reply_too_large`, `datasources.reason.redis.scan_more`, `datasources.reason.request.limit`, `datasources.reason.saml.certificate_required`, `datasources.reason.saml.check_required`, `datasources.reason.saml.metadata_unreachable`, `datasources.reason.saml.name_id_transient`, `datasources.reason.saml.not_yet_valid`, `datasources.reason.server.shutting_down`, `datasources.reason.settings.file_format_unknown`, `datasources.reason.settings.warehouse_id_invalid`, `datasources.reason.source.connection_lost`, `datasources.reason.source.pool_timeout`, `datasources.reason.source.protocol_error`, `datasources.reason.sql.dash_comment_space`, `datasources.reason.sql.database_link`, `datasources.reason.sql.multiple_statements`, `datasources.reason.sql.path_table`, `datasources.reason.sql.stage_reference`, `datasources.reason.sso.check_required`, `datasources.reason.steps.failed`, `datasources.reason.tempo.not_an_api_response`, `datasources.reason.trace.span_id_duplicate`, `datasources.reason.updates.busy`, `datasources.reason.updates.channel_mismatch`, `datasources.reason.updates.mode_cluster`, `datasources.reason.updates.mode_container`, `datasources.reason.updates.mode_deb`, `datasources.reason.updates.mode_rpm`, `datasources.reason.variables.not_a_frame`, `datasources.settings.warehouseId`
- `admin.json` (68): `admin.access.cannotSee`, `admin.account.confirmNoMail`, `admin.account.orgLastOwner`, `admin.auditAction.auth.sign_in_failed`, `admin.conflict.text`, `admin.forbidden.section`, `admin.instances.database.sqlite`, `admin.instances.hint.sqlite`, `admin.invitations.colMail`, `admin.invitations.copyLinkNamed`, `admin.invitations.copyNamed`, `admin.invitations.createdText`, `admin.invitations.lead`, `admin.invitations.refused`, `admin.invitations.reinviteNamed`, `admin.invitations.removeNamed`, `admin.invitations.resendNamed`, `admin.invitations.revokeNamed`, `admin.invitations.roleGone`, `admin.members.lastOwner`, `admin.members.passwordLinkNoMail`, `admin.members.removeText`, `admin.orgs.noOwner`, `admin.overview.cluster.access`, `admin.overview.summary.instances`, `admin.permission.alerts.contacts`, `admin.roles.builtinReadOnly`, `admin.roles.limit`, `admin.serviceAccounts.disabledNotice`, `admin.serviceAccounts.empty`, `admin.serviceAccounts.onlyNowText`, `admin.serviceAccounts.scimReplaceText`, `admin.settings.ai.enabled.description`, `admin.settings.ai.provider_chat.description`, `admin.settings.ai.provider_explain.description`, `admin.settings.ai.provider_summarize.description`, `admin.settings.alerting.evaluation_timeout_secs.description`, `admin.settings.alerting.max_messages_per_org_hour.label`, `admin.settings.alerting.min_interval_secs.label`, `admin.settings.appearance.handbook.description`, `admin.settings.appearance.product_name.description`, `admin.settings.appearance.week_start.label`, `admin.settings.datasources.cache_enabled.description`, `admin.settings.mail.mark_image.description`, `admin.settings.mail.mark_image.label`, `admin.settings.plugins.catalog_enabled.description`, `admin.settings.plugins.catalog_use_proxy.description`, `admin.settings.registration.enabled.description`, `admin.settings.rejected`, `admin.settings.reports.allow_external_recipients.description`, `admin.settings.reports.max_runs_per_org_hour.description`, `admin.settings.security.trusted_proxies.description`, `admin.settings.security.two_factor_required.label`, `admin.settings.sharing.public_enabled.description`, `admin.settings.sharing.snapshot_bytes_per_org.description`, `admin.settings.sharing.snapshots_per_org.description`, `admin.settings.signin.product_line.description`, `admin.teams.lead`, `admin.teams.transferToOrg`, `admin.updates.checking`, `admin.updates.confirm.returnRestore`, `admin.updates.downloading`, `admin.updates.fullNotes`, `admin.updates.installing`, `admin.updates.pre.spaceOk`, `admin.updates.scheduleToday`, `admin.updates.scheduleTomorrow`, `admin.users.lastServerAdmin`
- `alerting.json` (49): `alerting.badge.hint`, `alerting.contact.leadAdmin`, `alerting.contact.readOnly`, `alerting.contact.slackContent`, `alerting.contact.teamsContent`, `alerting.contact.test`, `alerting.contact.testAfterSave`, `alerting.contact.testLimited`, `alerting.contact.testMissing`, `alerting.editor.contactPointsHint`, `alerting.editor.error.queryRequired`, `alerting.editor.frameHint.count`, `alerting.editor.frameHint.last`, `alerting.editor.frameHint.max`, `alerting.editor.frameHint.mean`, `alerting.editor.frameHint.min`, `alerting.editor.frameHint.sum`, `alerting.editor.graphHint`, `alerting.editor.rangeLast`, `alerting.editor.shape`, `alerting.editor.threshold`, `alerting.evalError.not_a_number`, `alerting.forbidden.text`, `alerting.found.bool`, `alerting.history.column.rule`, `alerting.message.instanceOne`, `alerting.message.newAndStill`, `alerting.panel.createNamed`, `alerting.panel.hideOverlay`, `alerting.panel.hideOverlayNamed`, `alerting.panel.showOverlay`, `alerting.panel.showOverlayNamed`, `alerting.policies.contactsInherit`, `alerting.policies.contactsInheritNone`, `alerting.policies.lead`, `alerting.policies.leadAdmin`, `alerting.policies.readOnly`, `alerting.policies.readOnlyDetail`, `alerting.policies.version`, `alerting.preview.instance`, `alerting.reason.alerts.comment_required`, `alerting.reason.alerts.label_filter_invalid`, `alerting.reason.alerts.policy_move_invalid`, `alerting.reason.alerts.reduce_invalid`, `alerting.reason.alerts.reduce_path_invalid`, `alerting.reason.alerts.status_invalid`, `alerting.rules.lead`, `alerting.rules.shapeFilter`, `alerting.silences.column.status`
- `help.json` (49): `help.cheat.cypher.degree.text`, `help.cheat.cypher.time.text`, `help.cheat.influx.flux.text`, `help.cheat.logql.json.text`, `help.cheat.redis.search.text`, `help.cheat.search.range.text`, `help.cheat.search.sort.text`, `help.cheat.sql.columns.text`, `help.hint.empty`, `help.hint.fileFormat`, `help.hint.graphiteVariable`, `help.hint.gsqlVariable`, `help.hint.httpDocumentsPath`, `help.hint.httpStatus`, `help.hint.influxLanguage`, `help.hint.mongoCollection`, `help.hint.readOnly`, `help.hint.rowLimit`, `help.hint.syntax`, `help.hint.syntaxPlain`, `help.hint.timeout`, `help.hint.traceNotFound`, `help.hint.unclosed`, `help.hint.unknownFunction`, `help.hint.variable`, `help.source.cypher.time`, `help.source.cypher.tip`, `help.source.cypher.variables`, `help.source.file.holds`, `help.source.graphite.holds`, `help.source.graphite.variables`, `help.source.gsql.time`, `help.source.gsql.variables`, `help.source.influx.variables`, `help.source.logql.tip`, `help.source.logql.variables`, `help.source.mongo.tip`, `help.source.mongo.variables`, `help.source.promql.tip`, `help.source.promql.variables`, `help.source.redis.variables`, `help.source.search.holds`, `help.source.search.time`, `help.source.search.tip`, `help.source.search.variables`, `help.source.sql.holds`, `help.source.sql.tip`, `help.source.sql.variables`, `help.source.trace.variables`
- `dashboards.json` (29): `dashboards.column.tags`, `dashboards.conflict.takeTheirs`, `dashboards.editingTag`, `dashboards.editor.noQueryRight`, `dashboards.editor.traceNeedsStep`, `dashboards.empty.filterText`, `dashboards.empty.searchText`, `dashboards.history.restoreNamed`, `dashboards.inTrash`, `dashboards.inspect.shape`, `dashboards.inspect.truncated`, `dashboards.panel.imageFailed`, `dashboards.panel.imageNamed`, `dashboards.panel.menu`, `dashboards.panel.menuNamed`, `dashboards.panel.truncated`, `dashboards.panel.unknownType`, `dashboards.queryOptions.hideNote.hint`, `dashboards.queryOptions.interval.hint`, `dashboards.queryOptions.points.hint`, `dashboards.settings.refresh`, `dashboards.shareLoadFailed`, `dashboards.star.toggle`, `dashboards.tags.all`, `dashboards.team.visibility.shared`, `dashboards.time.hint`, `dashboards.trash.lead`, `dashboards.variables.valuesFrom.edgeType`, `dashboards.variables.valuesFrom.edges`
- `sharing.json` (27): `sharing.block.off`, `sharing.block.org`, `sharing.block.permission`, `sharing.block.server`, `sharing.expiry.invalid`, `sharing.list.expiresOn`, `sharing.list.footnote`, `sharing.list.revokedOn`, `sharing.mine.emptyText`, `sharing.mine.footnote`, `sharing.mine.suspended`, `sharing.mine.suspendedOne`, `sharing.mine.tip`, `sharing.org.rangeRelative`, `sharing.public.once`, `sharing.reason.busy`, `sharing.reason.expired`, `sharing.reason.rate_limited`, `sharing.reason.snapshot_storage_full`, `sharing.reason.snapshot_too_large`, `sharing.reason.sources_forbidden`, `sharing.reason.too_many_snapshots`, `sharing.revoke.confirm`, `sharing.snapshot.noResultMany`, `sharing.snapshot.noResultOne`, `sharing.snapshot.note`, `sharing.viewer.unavailableText`
- `provisioning.json` (23): `provisioning.empty.text`, `provisioning.import.becomesFixed`, `provisioning.import.forbidden`, `provisioning.import.foundAnnotations`, `provisioning.import.notJson`, `provisioning.import.oldSchema`, `provisioning.import.sourcesLead`, `provisioning.list.footnote`, `provisioning.list.inSync`, `provisioning.managed.alertRule`, `provisioning.managed.datasource`, `provisioning.note.builtin_annotations`, `provisioning.note.link_first_tag`, `provisioning.note.link_grafana_path`, `provisioning.note.link_no_tag`, `provisioning.note.link_placeholders`, `provisioning.note.piechart_panel`, `provisioning.note.refresh`, `provisioning.note.singlestat_panel`, `provisioning.note.stat_text_none`, `provisioning.outside.alertRule`, `provisioning.outside.dashboard`, `provisioning.outside.datasource`
- `sso.json` (21): `sso.checks.lead`, `sso.form.checkFields`, `sso.form.clientSecretHint`, `sso.form.redirectUriHint`, `sso.form.required`, `sso.ldap.checkField`, `sso.ldap.checkFields`, `sso.ldap.nameHint`, `sso.local.formChanged`, `sso.mappings.idpDecidesHint`, `sso.outcome.none`, `sso.outcome.would`, `sso.providers.note`, `sso.providers.removeText`, `sso.saml.addressesHint`, `sso.saml.checkFailed`, `sso.sync.failuresInRow`, `sso.sync.note`, `sso.sync.reviewText`, `sso.sync.thresholdLine`, `sso.tab.mappings`
- `core.json` (20): `errors.busy`, `errors.confirmation_required`, `errors.conflict`, `errors.cross_origin`, `errors.datasource_error`, `errors.forbidden`, `errors.internal`, `errors.invalid_code`, `errors.invalid_response`, `errors.invalid_setup_token`, `errors.method_not_allowed`, `errors.network`, `errors.org_second_factor_required`, `errors.payload_too_large`, `errors.query_timeout`, `errors.rate_limited`, `errors.setup_token_expired`, `errors.validation`, `notFound.home`, `validation.serverRejected`
- `ai.json` (19): `ai.admin.dialog.conflict`, `ai.admin.dialog.keyResend`, `ai.admin.dialog.leavesNetworkHint`, `ai.admin.dialog.tokenLimitFieldHint`, `ai.admin.switch.connectFirst`, `ai.call.limitHint`, `ai.call.state.limit`, `ai.chat.copyFailed`, `ai.chat.empty.text`, `ai.chat.noSources`, `ai.chat.placeholder`, `ai.chat.usage`, `ai.chat.usageNoLimit`, `ai.notice.mayBeWrong`, `ai.reason.ai.enable_needs_tested_provider`, `ai.reason.ai.outward_source_free_query`, `ai.reason.ai.request_invalid`, `ai.source.excluded`, `ai.source.outwardText`
- `settings.json` (17): `settings.about.licenseNote`, `settings.about.newTab`, `settings.about.website`, `settings.accent.customLead`, `settings.acme.directory.stagingHint`, `settings.logo.description`, `settings.mail.checkField`, `settings.mail.passwordHint`, `settings.mail.serverHint`, `settings.mail.testFirst`, `settings.preview.vetted`, `settings.section.backups.lead`, `settings.section.plugins.lead`, `settings.section.profile.lead`, `settings.section.signin.lead`, `settings.section.storage.lead`, `settings.signInPage.noticeHint`
- `serverAdmin.json` (15): `serverAdmin.backup.keyNote`, `serverAdmin.backup.noTargetText`, `serverAdmin.backup.reason.no_target`, `serverAdmin.backup.running`, `serverAdmin.backup.secretStored`, `serverAdmin.backup.testFirst`, `serverAdmin.cors.star`, `serverAdmin.reason.no_domains`, `serverAdmin.reason.too_many`, `serverAdmin.requests.approved`, `serverAdmin.requests.declineText`, `serverAdmin.signup.needMail`, `serverAdmin.signup.ok`, `serverAdmin.visitor.closedTitle`, `serverAdmin.visitor.linkGone`
- `plugins.json` (14): `plugins.catalog.fileAlways`, `plugins.catalog.mismatchHint`, `plugins.catalog.publisherChange`, `plugins.catalog.untrustedText`, `plugins.catalog.urlText`, `plugins.column.status`, `plugins.details.grantedNote`, `plugins.details.shapes`, `plugins.details.tab.manifest`, `plugins.install.platformHint`, `plugins.log.lead`, `plugins.risk.landlockText`, `plugins.risk.unsignedBanner`, `plugins.strip.running`
- `access.json` (13): `access.confirm.invalidText`, `access.confirm.toStart`, `access.ldap.unreachableDetail`, `access.links.rateLimited`, `access.login.offlineDetail`, `access.reset.noMailTitle`, `access.setup.code.wrong`, `access.setup.done.inviteText`, `access.setup.done.toStart`, `access.setup.where.linuxText`, `access.setup.where.logText`, `access.setup.where.windowsText`, `access.sso.outcome.unavailable.detail`
- `panels.json` (12): `panels.color.hexHint`, `panels.colors.allSeries`, `panels.colors.byThresholdHint`, `panels.colors.lineStyle`, `panels.colors.moreSeries`, `panels.colors.noSeries`, `panels.colors.rampOrder`, `panels.colors.series`, `panels.colors.thresholdsHint`, `panels.heatmap.mode`, `panels.mappings.type`, `panels.readout.hint`
- `reports.json` (12): `reports.empty.text`, `reports.format.csvNote`, `reports.preview.note`, `reports.reason.panels_invalid`, `reports.reason.queue_late`, `reports.reason.rate_limited`, `reports.reason.recipient_is_account`, `reports.reason.recipients_required`, `reports.reason.time_unit_unsupported`, `reports.reason.too_many`, `reports.reason.weekdays_invalid`, `reports.tip`
- `shell.json` (11): `shell.palette.noResults`, `shell.pins.full`, `shell.preferences.saved.weekStart`, `shell.preferences.startDashboardHint`, `shell.preferences.startPage`, `shell.preferences.weekStart`, `shell.preferences.weekStart`, `shell.start.empty.text`, `shell.start.starredEmpty`, `shell.start.stat.activitySummary`, `shell.toast.undoHint`
- `logs.json` (9): `logs.bar`, `logs.empty.text`, `logs.empty.title`, `logs.fields.askText`, `logs.fields.askTextNoTime`, `logs.filter.refused.metric`, `logs.list`, `logs.noLevel`, `logs.volume.counting`
- `documents.json` (8): `documents.card.titlePathHint`, `documents.distribution.pathHint`, `documents.distribution.scope.failed`, `documents.pipeline.hint`, `documents.pipeline.macros`, `documents.pipeline.notStage`, `documents.pipeline.switched.aggregate`, `documents.projection.none`
- `explore.json` (8): `explore.guide.cheatLead`, `explore.guide.nothingToPick`, `explore.guide.schemaFailed`, `explore.hint`, `explore.lead`, `explore.noDatasources.textAdmin`, `explore.schema.more`, `explore.tip.steps`
- `dashboardTools.json` (7): `dashboardTools.copy.changed`, `dashboardTools.copy.panelNamed`, `dashboardTools.dataLinks.hint`, `dashboardTools.inspector.libraryHint`, `dashboardTools.inspector.timeOverride`, `dashboardTools.rows.moveHint`, `dashboardTools.time.fromHint`
- `security.json` (7): `security.account.requiredOrg`, `security.account.requiredServer`, `security.factor.passkeyCancelledDetail`, `security.factor.recoveryWrongDetail`, `security.factor.wrongDetail`, `security.policy.inherit`, `security.totp.wrong`
- `traces.json` (7): `traces.chart.errors`, `traces.ok`, `traces.option.collapseHint`, `traces.parent`, `traces.query.tagBad`, `traces.step.attribute`, `traces.step.graphHint`
- `analyses.json` (6): `analyses.forbidden.text`, `analyses.linked.note`, `analyses.menu.rename`, `analyses.rename.title`, `analyses.save.summary`, `analyses.trash.purgeText`
- `analysis.json` (4): `analysis.about.compare`, `analysis.about.degreeDistribution`, `analysis.field.aggName`, `analysis.where.server`
- `apps.json` (3): `apps.cap.analyses`, `apps.cap.run`, `apps.pagesPending`
- `shortcuts.json` (3): `shortcuts.field.cancel`, `shortcuts.footEscape`, `shortcuts.note.notKiosk`
- `graph.json` (2): `graph.notice.cut`, `graph.notice.truncated`
- `graphCanvas.json` (2): `graphCanvas.history.current`, `graphCanvas.search.listed`
- `handbook.json` (2): `handbook.notFound.text`, `handbook.search.none.text`
- `live.json` (2): `live.menu.pause`, `live.menu.resume`
- `annotations.json` (1): `annotations.addNamed`
- `libraryPanels.json` (1): `libraryPanels.emptyText`
- `playlists.json` (1): `playlists.summary`
- `toolbar.json` (1): `toolbar.calendar.previousMonth`
- `usage.json` (1): `usage.sources.lead`

### A2. Open entries with a meaning, du-form, untranslated or typo category (full text)

| Key | Current | Approved 26 Nov | Category |
|---|---|---|---|
| `admin.access.cannotSee` | Du kannst nicht sehen, wer hierauf Zugriff hat. Frag jemanden, der den Zugriff verwaltet. | Du kannst nicht sehen, wer hierauf Zugriff hat. Frage jemanden, der den Zugriff verwaltet. | du-form |
| `admin.account.orgLastOwner` | Du bist der letzte Eigentümer dieser Organisation. Mach zuerst ein anderes Mitglied zum Eigentümer; eine Organisation braucht immer einen. | Du bist der letzte Eigentümer dieser Organisation. Mache zuerst ein anderes Mitglied zum Eigentümer; eine Organisation braucht immer einen. | du-form |
| `admin.conflict.text` | Jemand anderes hat „{name}“ gespeichert, während du die Einstellung bearbeitet hast. Behalte den gespeicherten Wert oder überschreib ihn mit deinem. | Jemand anderes hat „{name}“ gespeichert, während du die Einstellung bearbeitet hast. Behalte den gespeicherten Wert oder überschreibe ihn mit deinem. | du-form |
| `admin.forbidden.section` | Dir fehlt das Recht, das dieser Bereich braucht. Frag einen Admin deiner Organisation, wenn du es brauchst. | Dir fehlt das Recht, das dieser Bereich braucht. Frage einen Admin deiner Organisation, wenn du es brauchst. | du-form |
| `admin.invitations.colMail` | Mail | Zustellung | meaning |
| `admin.invitations.roleGone` | Die Rolle dieser Einladung gibt es nicht mehr. Widerruf sie und lade neu ein. | Die Rolle dieser Einladung gibt es nicht mehr. Widerrufe sie und lade neu ein. | du-form |
| `admin.members.lastOwner` | Das ist der letzte Eigentümer der Organisation. Mach zuerst ein anderes Mitglied zum Eigentümer; eine Organisation braucht immer einen. | Das ist der letzte Eigentümer der Organisation. Mache zuerst ein anderes Mitglied zum Eigentümer; eine Organisation braucht immer einen. | du-form |
| `admin.members.removeText` | {name} aus dieser Organisation entfernen? Der Zugriff auf ihre Dashboards und Datenquellen endet sofort. Das Konto bleibt bestehen. | {name} aus dieser Organisation entfernen? Der Zugriff auf die Dashboards und Datenquellen der Organisation endet sofort. Das Konto bleibt bestehen. | meaning |
| `admin.orgs.noOwner` | Kein Konto, das sich anmelden kann, könnte die Organisation übernehmen. Leg zuerst einen Benutzer an oder entsperre einen. | Kein Konto, das sich anmelden kann, könnte die Organisation übernehmen. Lege zuerst einen Benutzer an oder entsperre einen. | du-form |
| `admin.roles.builtinReadOnly` | Feste Rollen lassen sich nicht ändern. Leg eine eigene Rolle an, um Rechte anders zu kombinieren. | Feste Rollen lassen sich nicht ändern. Lege eine eigene Rolle an, um Rechte anders zu kombinieren. | du-form |
| `admin.roles.limit` | Diese Organisation hat schon so viele eigene Rollen wie möglich. Lösch eine, bevor du eine neue anlegst. | Diese Organisation hat schon so viele eigene Rollen wie möglich. Lösche eine, bevor du eine neue anlegst. | du-form |
| `admin.serviceAccounts.empty` | Noch keine Dienstkonten. Erstell eins für ein Skript oder ein anderes System, das Kalzit abfragt. | Noch keine Dienstkonten. Erstelle eins für ein Skript oder ein anderes System, das Kalzit abfragt. | du-form |
| `admin.serviceAccounts.onlyNowText` | Kalzit speichert nur einen Hash; geht der Token verloren, erstell einen neuen. | Kalzit speichert nur einen Hash; geht der Token verloren, erstelle einen neuen. | du-form |
| `admin.serviceAccounts.scimReplaceText` | Der bisherige Token schlägt sofort fehl. Trag den neuen danach in deinem Identitätsanbieter ein. | Der bisherige Token schlägt sofort fehl. Trage den neuen danach in deinem Identitätsanbieter ein. | du-form |
| `admin.settings.rejected` | Der Server hat diesen Wert nicht angenommen. Prüf ihn und versuch es erneut. | Der Server hat diesen Wert nicht angenommen. Prüfe ihn und versuche es erneut. | du-form |
| `admin.settings.signin.product_line.description` | Steht ohne Hinweis neben dem Formular; nie mit eigenem Namen oder Logo. | Steht neben dem Formular, solange kein Hinweis gesetzt ist; nie mit eigenem Namen oder Logo. | meaning |
| `admin.teams.lead` | Mitglieder, die Rollen und Zugriff gemeinsam erhalten. | Gruppen von Mitgliedern, die Rollen und Zugriff gemeinsam erhalten. | meaning |
| `admin.updates.fullNotes` | Vollständige Release Notes | Vollständige Versionshinweise | untranslated |
| `admin.users.lastServerAdmin` | Das ist der letzte Server-Admin. Mach zuerst einen anderen Benutzer zum Server-Admin; der Server braucht immer einen. | Das ist der letzte Server-Admin. Mache zuerst einen anderen Benutzer zum Server-Admin; der Server braucht immer einen. | du-form |
| `alerting.contact.slackContent` | Slack-Blocks mit Zustand, Gruppe, je Serie Regel, Labels, reduziertem Wert und Bedingung; Knöpfe „Regel öffnen“, „Panel öffnen“, „Stummschalten“. Bis zu 10 Instanzen, danach „und N weitere“. Nie Zeilen, Dokumente oder Knoten. | Slack-Blocks mit Zustand, Gruppe, je Instanz Regel, Labels, reduziertem Wert und Bedingung; Knöpfe „Regel öffnen“, „Panel öffnen“, „Stummschalten“. Bis zu 10 Instanzen, danach „und N weitere“. Nie Zeilen, Dokumente oder Knoten. | meaning |
| `alerting.contact.teamsContent` | Adaptive Card mit Zustand, Gruppe, je Serie Regel, Labels, reduziertem Wert und Bedingung; Knöpfe „Regel öffnen“, „Panel öffnen“, „Stummschalten“. Bis zu 10 Instanzen, danach „und N weitere“. Nie Zeilen, Dokumente oder Knoten. | Adaptive Card mit Zustand, Gruppe, je Instanz Regel, Labels, reduziertem Wert und Bedingung; Knöpfe „Regel öffnen“, „Panel öffnen“, „Stummschalten“. Bis zu 10 Instanzen, danach „und N weitere“. Nie Zeilen, Dokumente oder Knoten. | meaning |
| `alerting.evalError.not_a_number` | Feld {field} ist {found}, keine Zahl. | Feld {field} enthält {found}, keine Zahl. | meaning |
| `alerting.history.column.rule` | Regel und Labels | Regel und Instanz | meaning |
| `alerting.message.newAndStill` | {fresh} neu, {still} weiter | {fresh} neu, {still} feuern weiter | meaning |
| `alerting.preview.instance` | Instanzen | Instanz | meaning |
| `alerting.rules.lead` | Regeln dieser Organisation. Ausgewertet wird mit der Dienstidentität „Alerting“, nur auf freigegebenen Datenquellen. | Regeln dieser Organisation. Sie werden mit der Dienstidentität „Alerting“ ausgewertet, nur auf Datenquellen, die für Alerting freigegeben sind. | meaning |
| `analyses.save.summary` | Wird gespeichert | Das wird gespeichert | meaning |
| `dashboardTools.copy.changed` | Dieses Dashboard wurde gerade geändert. Versuche es noch einmal. | Das Ziel-Dashboard wurde gerade geändert. Versuche es noch einmal. | meaning |
| `dashboards.conflict.takeTheirs` | Meine verwerfen, andere öffnen | Meine verwerfen, andere Version öffnen | meaning |
| `dashboards.editingTag` | Bearbeiten | In Bearbeitung | meaning |
| `dashboards.queryOptions.points.hint` | Leer: automatisch. Weniger Punkte: schneller, gröber. Der Server fragt nie mehr ab. | Leer: automatisch. Weniger Punkte: schneller, gröber. Der Server fragt nie mehr Punkte ab. | meaning |
| `datasources.connString.error.decode` | Der Teil {detail} enthält ein fehlerhaftes %-Zeichen. | Der Teil {detail} enthält eine fehlerhafte %-Kodierung. | meaning |
| `datasources.editor.http.documentsPathHint` | Ein Pfad mit Punkten in die Antwort, etwa data.items; Zahlen zählen in Listen (results.0.rows). Leer nimmt den Pfad der Datenquelle. | Ein Pfad mit Punkten in die Antwort, etwa data.items; Zahlen wählen Einträge in Listen (results.0.rows). Leer nimmt den Pfad der Datenquelle. | meaning |
| `datasources.kinds.mongodb.summary` | Dokumente in ihrer eigenen Form, abgefragt mit Pipelines. | Dokumente in ihrer eigenen Form, abgefragt mit Aggregations-Pipelines. | meaning |
| `datasources.reason.mongodb.time_filter_conflict` | {field} wird zweimal gefiltert; fasse beide Bedingungen zu einer zusammen. | {field} wird zweimal gefiltert; fasse beide Bedingungen mit $and zusammen. | meaning |
| `graphCanvas.history.current` | Stand der Ansicht | Aktueller Stand | meaning |
| `live.menu.pause` | Live-Aktualisierung pausieren | Live pausieren | length |
| `live.menu.resume` | Live-Aktualisierung fortsetzen | Live fortsetzen | length |
| `logs.filter.refused.metric` | Eine Metrik-Abfrage liefert keine Zeilen; filtere ihre Log-Abfrage. | Eine Metrik-Abfrage liefert keine Zeilen; filtere stattdessen ihre Log-Abfrage. | meaning |
| `panels.colors.moreSeries` | {count} weitere Serien: gestalte sie unter Overrides. | {count} weitere Reihen: gestalte sie unter „Abweichungen je Feld“. | untranslated |
| `panels.readout.hint` | Pfeiltasten gehen durch die Werte; {ends} springen zum ersten und letzten; {close} beendet die Ausgabe. | Pfeiltasten gehen durch die Werte; {ends} springen zum ersten und letzten; {close} beendet das Ablesen. | meaning |
| `plugins.catalog.mismatchHint` | Der Download ist nicht das Paket, das die signierte Liste nennt. Es wurde unterwegs oder auf dem Server ausgetauscht; installiert wurde nichts. | Der Download ist nicht das Paket, das die signierte Liste nennt. Vielleicht wurde es unterwegs oder auf dem Server ausgetauscht; installiert wurde nichts. | meaning |
| `plugins.details.tab.manifest` | Manifest-Datei | Manifest | length |
| `serverAdmin.backup.noTargetText` | Kalzit sichert bisher nur vor Updates. Leg ein Ziel an, am besten auf einem anderen Laufwerk oder in S3. | Kalzit sichert bisher nur vor Updates. Lege ein Ziel an, am besten auf einem anderen Laufwerk oder in S3. | du-form |
| `serverAdmin.backup.reason.no_target` | Leg zuerst ein Ziel an. | Lege zuerst ein Ziel an. | du-form |
| `serverAdmin.reason.no_domains` | Noch darf sich keine Domain registrieren. | Noch ist keine Domain für die Registrierung freigegeben. | meaning |
| `serverAdmin.reason.too_many` | Zu viele Versuche. Probier es später noch einmal. | Zu viele Versuche. Probiere es später noch einmal. | du-form |
| `serverAdmin.signup.ok` | Ok | OK | typo |
| `sharing.mine.emptyText` | Öffne ein Dashboard und wähle „Teilen“. Für Kolleginnen reicht der Link in der Organisation. | Öffne ein Dashboard und wähle „Teilen“. Für Kolleginnen und Kollegen reicht der Link in der Organisation. | meaning |
| `shell.start.starredEmpty` | Markiere ein Dashboard auf seiner Seite, um es hier zu finden. | Markiere ein Dashboard auf seiner Seite als Favorit, um es hier zu finden. | meaning |
| `traces.ok` | Ok | OK | typo |
| `traces.option.collapseHint` | Tiefere Spans sind zu, bis man sie öffnet. | Tiefere Spans bleiben zugeklappt, bis du sie öffnest. | du-form |

### A3. Entries whose text changed since 26 Nov (re-check before applying)

| Key | Text on 26 Nov | Proposed then | Text now |
|---|---|---|---|
| `dashboards.searchPlaceholder` | Dashboards, Ordner oder Tags durchsuchen | Dashboards, Ordner oder Schlagwörter durchsuchen | Suchen |
| `datasources.trash.lead` | Gelöschte Datenquellen bleiben 30 Tage mit ihren gespeicherten Passwörtern hier, danach werden sie endgültig gelöscht. Stell eine wieder her, um sie wieder in Explore und Dashboards zu nutzen. | Gelöschte Datenquellen bleiben 30 Tage mit ihren gespeicherten Passwörtern hier, danach werden sie endgültig gelöscht. Stelle eine wieder her, um sie wieder in Explore und Dashboards zu nutzen. | Gelöschte Datenquellen bleiben mit ihren gespeicherten Passwörtern bis zum angezeigten Datum hier, danach werden sie endgültig gelöscht. Stell eine wieder her, um sie wieder in Explore und Dashboards zu nutzen. |
| `plugins.catalog.proxyText` | Nutzt den Proxy aus Netzwerk, HTTPS und Proxy für die Liste und die Downloads der Plugins. Aus, gehen sie direkt hinaus. Ist dort kein Proxy eingetragen, ändert das nichts. | Nutzt den Proxy aus „Netzwerk, HTTPS und Proxy“ für die Liste und die Downloads der Plugins. Ist es aus, gehen sie direkt hinaus. Ist dort kein Proxy eingetragen, ändert das nichts. | Über welches Profil Liste und Pakete hinausgehen, legst du in der Zuordnung unter Ausgehende Verbindungen fest. |
| `provisioning.import.variableHint` | Variablen, die eine Datenquelle wählen, gibt es in Kalzit nicht. Die Panels solcher Variablen nutzen fest die gewählte Quelle. | Variablen, die eine Datenquelle wählen, gibt es in Kalzit nicht. Die Panels solcher Variablen nutzen dauerhaft die gewählte Quelle. | Panels wählen diese Quelle über eine Variable, die keine Datenquellen-Variable ist (eine eigene, konstante oder Text-Variable oder eine, die die Datei nicht festlegt). Kalzit legt diese Panels fest auf die Quelle, die du hier wählst; die Variable wechselt sie nicht mehr. |
| `sso.saml.publicUrlMissing` | Die öffentliche Adresse fehlt. SAML-Adressen entstehen aus ihr; trag sie unter Netzwerk, HTTPS und Proxy ein. | Die öffentliche Adresse fehlt. SAML-Adressen entstehen aus ihr; trage sie unter Netzwerk, HTTPS und Proxy ein. | Die öffentliche Adresse fehlt. SAML-Adressen entstehen aus ihr; trag sie unter Netzwerk und HTTPS ein. |

### A4. Entries whose key no longer exists (moved or removed)

`admin.users.setPasswordNamed`, `theme.applies.contrast`, `dashboards.tags.active`, `dashboards.tags.button`, `dashboards.tags.none`, `graph.options.captionHint`, `graph.options.colorScheme.blues`, `graph.options.colorScheme.grays`, `graph.options.colorScheme.gyr`, `graph.options.edgeWidthByHint`, `graph.options.group.limits`, `graph.options.nodeLimit`, `graph.options.nodeLimitHint`, `graph.options.variablePropertyHint`, `security.account.setUpFactor`
