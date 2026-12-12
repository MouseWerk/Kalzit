[English](../README.md) | Deutsch

# Kalzit-Anleitung

So arbeitest du mit Kalzit, eine Seite pro Bereich. Die Anleitung beschreibt, was die Oberfläche
heute kann; die [Roadmap in der README](../../../README.md#roadmap) nennt, was noch kommt. Die
Bezeichnungen sind so geschrieben, wie die deutsche Oberfläche sie zeigt.

## Seiten

| Seite | Inhalt |
|---|---|
| [Installation](installation.md) | Die deb- und rpm-Pakete mit ihrem systemd-Dienst, Pfade, Updates und Entfernen; das Container-Image: Volume, Konfiguration, Secrets-Schlüssel, Compose mit SQLite oder PostgreSQL, Health-Check, Updates; der Windows-Installer (MSI) mit seinem Assistenten, stille Installation, der Dienst, Updates und Deinstallieren |
| [Linux ohne Paket](linux-binary.md) | Das einzelne Programm als gehärteter systemd-Dienst: Konto, Ordner, Konfiguration, der Secrets-Schlüssel im Credential-Speicher, AppArmor unter Ubuntu, Updates |
| [Überwachung](monitoring.md) | Health-Checks und Prometheus-Metriken (`/metrics`): einschalten, schützen, was sie messen |
| [HTTPS und Zertifikate](https.md) | HTTPS mit eigenen Zertifikatsdateien oder automatischen Zertifikaten über ACME (Let’s Encrypt oder eine andere Zertifizierungsstelle): Einrichtung, Prüfung, Erneuerung, Fehlersuche |
| [Reverse Proxy](reverse-proxy.md) | Kalzit hinter nginx, Caddy, Traefik oder IIS: WebSocket, weitergeleitete Header, Timeouts und Upload-Größen, die Einrichtung prüfen; Kalzit unter einem Unterpfad wie `/kalzit` |
| [Sichern und wiederherstellen](backup.md) | Was du sicherst (Datenbank, Secrets-Schlüssel, ACME- und Plugin-Ordner, `kalzit.toml`), konsistente Kopien von SQLite und PostgreSQL, Wiederherstellen, eine Wiederherstellung üben |
| [Aktualisieren](upgrading.md) | Der Wechsel auf ein neues Release je Art der Installation, der eingebaute Updater, was du vorher und nachher prüfst |
| [Offline- und Air-Gap-Betrieb](offline.md) | Was ohne Internet funktioniert, welche Funktionen nach außen greifen und wann sie aus sind, Aktualisieren mit einem Offline-Paket |
| [Erste Schritte](getting-started.md) | Einrichtung mit dem Einrichtungscode, Anmelden, die Beispieldaten und die mitgelieferte Hilfe, deine erste Datenquelle, dein erstes Dashboard und deine erste Abfrage in Explore |
| [Dashboards](dashboards.md) | Ansichts- und Bearbeitungsmodus, Menü „Hinzufügen“, Zeilen, Panel-Editor, Variablen (auch per Klick auf Dokumente, Zeilen und Graph-Knoten gesetzt), Zeitraum, Anmerkungen, Links, Bibliothekspanels, Verlauf, Papierkorb, Teilen, Kiosk, Anheften, Favoriten |
| [Panels](panels.md) | Jede Visualisierung mit ihren Optionen, die Graph-Panels mit Knotendetails, Auswahl, Pins und Explorer; Farben, Schwellenwerte, Einheiten, Wertzuordnungen, Abweichungen je Feld |
| [Graph-Algorithmen und Pfade](graph-algorithms.md) | Zentralität, Communities, Ähnlichkeit, Pfade, Strukturen und vorgeschlagene Kanten als Schritte; wo sie rechnen; Schnellaktionen auf der Zeichenfläche |
| [Einen Graphen filtern](graph-filters.md) | Die Filterleiste der Graph-Panels: Bereiche, Werte-Listen und Zeiträume, Abblenden oder Ausblenden, wo Filter bleiben |
| [Zeit im Graphen](graph-time.md) | Die Zeitleiste der Graph-Panels: woher die Zeit kommt, Bereich, Stichtag und Unterschied, Lebensdauern, Abspielen, dem Dashboard folgen |
| [Explore](explore.md) | Freie Abfragen je Datenquellen-Typ (auch Cypher und GSQL), die drei Datenformen, Schritte und Graph-Schritte, zum Dashboard hinzufügen |
| [Abfragesprachen für Einsteiger](query-languages.md) | Was jede Datenquelle enthält, kleine lesende Beispielabfragen je Sprache (SQL, PromQL, Flux und InfluxQL, LogQL, Lucene und JSON-DSL, MongoDB-Pipelines, Cypher, GSQL), Dateien und HTTP-JSON, und wie Zeitraum und Variablen wirken |
| [Auswertungen](saved-analyses.md) | Abfragen aus Explore speichern, die Liste unter Explore, verknüpfte Dashboard-Panels, Versionen und Konflikte |
| [Graph-Muster](graph-patterns.md) | Der Muster-Baukasten für Neo4j, Memgraph und TigerGraph, Variablen und eingefügte Werte, Suchvorlagen, das Schema als Graph und der Abfrageplan |
| [Graph-Erkundungen](graph-explorations.md) | Speichern, was du in einem Graphen erkundet hast (Neo4j, Memgraph), wieder öffnen, Notizen, Snapshots und ihr Unterschied, Teilen |
| [Berechnete Felder und Statistik](calculated-fields.md) | Auswertungsschritte, die Ausdruckssprache, Statistik, Graph-Schritte, mit Beispielen |
| [Export](export.md) | CSV-, JSON- und Excel-Dateien und ihre Grenzen |
| [Alerting](alerting.md) | Regeln (gespeicherte Abfrage, Reduzieren, Bedingung), die Zustände, Kontaktpunkte (Mail, Webhook, Slack, Teams), Richtlinien mit Gruppieren, Zeiten und Eskalation, Stummschaltungen, Verlauf, die Rechte und was Personen ohne Zugriff auf eine Quelle sehen |
| [Berichte](reports.md) | Dashboards per Mail nach Zeitplan als PDF und CSV: Zeitpläne und Zeitzonen, wie die Dateien aussehen, die Rechte des Erstellers, Aussetzen und Fehler, Adressen außerhalb der Organisation, Einstellungen und API |
| [Teilen](sharing.md) | Öffentliche Links und Snapshots für Menschen ohne Konto: Einschalten, Laufzeit, Zeitfenster, ausgesetzte und widerrufene Links, Verwaltung |
| [Leistung und Cache](performance.md) | Der Abfrage-Cache des Servers pro Person, seine Einstellungen je Datenquelle und für den Server, Aktualisieren, was Untersuchen zeigt, die übrigen Grenzen |
| [Datenquellen](data-sources.md) | Jeder unterstützte Typ, Verbindungseinstellungen und -zeichenfolgen, nur lesender Zugriff (inklusive der REST++-Authentifizierung von TigerGraph), Testen, Zugriff, Papierkorb |
| [ArangoDB](arangodb.md), [Gremlin](gremlin.md), [Couchbase](couchbase.md) | Verbinden, der Benutzer nur mit Leserechten und die Prüfungen, Abfragen mit Variablen, Ergebnisse als Graphen oder Dokumente, Schema und Explore |
| [Jira](jira.md) | Jira Cloud und Data Center: Anmeldung mit API-Token oder persönlichem Zugriffstoken, JQL mit maskierten Variablen, Vorgänge, Zeitreihe, Sprints und Arbeitsprotokolle, Grenzen |
| [Zabbix](zabbix.md) | Verbinden mit einem API-Token, die lesenden Methoden, Item-Verlauf über Key oder Item-ID, der neueste Wert, Variablen |
| [Traces](traces.md) | Die Form `trace` von Tempo und Jaeger, Span-Tabelle und Service-Karte als Schritte, Suchergebnisse, Alerts und Exporte von Traces |
| [Data-Warehouses](warehouses.md) | BigQuery, Snowflake und Databricks SQL: Rollen nur zum Lesen, Anmeldung (Schlüssel eines Dienstkontos, Workload-Identität, Schlüsselpaar, Zugriffstoken, OAuth), Kosten und Probelauf, Abfragen und Makros, Fehlersuche |
| [Plugins](plugins.md) | Datenquellen- und Panel-Plugins aus einer Datei oder dem signierten Katalog installieren, die Prüfungen und Rechte, Status, Log, Sandbox und Netzwerk eines Plugins, vertrauenswürdige Schlüssel, unsignierte Plugins, Sperren je Organisation, Panels aus Plugins |
| [KI](ai.md) | KI mit einem Anbieter einschalten, ein Anbieter je Funktion, Grenzen, der eigene Anbieter der Organisation, was die KI von einer Datenquelle lesen darf, der Hinweis bei der ersten Nutzung, Erklären, Entwerfen und Zusammenfassen, Fragen (Chat über deine Daten) mit Verlauf und Aufbewahrung |
| [Anmeldung und Sicherheit](account-security.md) | Dein zweiter Faktor (Passkeys, Authenticator-App, Wiederherstellungscodes), der zweite Schritt der Anmeldung, einen zweiten Faktor auf dem Server und je Organisation verlangen, den zweiten Faktor einer Person zurücksetzen |
| [Verwaltung](administration.md) | Organisationen, Mitglieder, Teams, Rollen und Rechte, Audit-Log, Servereinstellungen, Updates |
| [TypeScript-SDK](sdk-typescript.md) | Der typisierte Client für Node und Browser: Token von Dienstkonten, Dashboards, Datenquellen, Abfragen in ihrer Datenform, Alerts |
| [Go-SDK](sdk-go.md) | Derselbe Client in Go |
| [Provisioning als Code](provisioning.md) | Dashboards, Datenquellen, Rollen und Alert-Regeln als Dateien: Sätze, das Dateiformat, Verweise auf Geheimnisse, `kalzit provision plan`, `apply` und `export`, schreibgeschützte Ressourcen, Entsperren, Abweichungen |
| [Grafana-Dashboards importieren](grafana-import.md) | Was der Import übernimmt, annähert und auslässt, der Bericht, die Zuordnung der Datenquellen, `kalzit provision import-grafana` |

Für den Betrieb gibt es weitere Anleitungen: [Updates](../../operations/de/updates.md)
(der eingebaute Updater, Offline-Pakete, Rückkehr zu einer früheren Version, Signatur der
Releases), [winget](../../operations/de/winget.md) (das winget-Paket und seine Einreichung),
[mehrere Server](../../operations/de/high-availability.md) (Hochverfügbarkeit auf einer
PostgreSQL-Datenbank, der Load Balancer, Updates nacheinander) und, für Plugin-Autoren,
[Plugins schreiben](../../plugins/authoring.md) (das Rust-SDK, das Manifest, Paketieren und
Signieren).

Die HTTP-API hinter jeder Funktion ist in [docs/api](../../api) beschrieben (auf Englisch):
[Zugriff](../../api/access.md), [Datenquellen und Abfragen](../../api/datasources.md),
[Einstellungen und Dashboards](../../api/settings-dashboards.md),
[Dashboard-Funktionen](../../api/dashboard-features.md), [Auswertungen](../../api/analyses.md),
[Erkundungen](../../api/explorations.md), [Explore-Verlauf](../../api/explore-history.md),
[Live-Aktualisierung](../../api/live.md), [Shell](../../api/shell.md), [Nutzung](../../api/usage.md),
[Anmeldeanbieter](../../api/sso.md), [SCIM](../../api/scim.md), [Mail](../../api/mail.md),
[Updates](../../api/updates.md), [Plugins](../../api/plugins.md), [KI](../../api/ai.md),
[Teilen](../../api/sharing.md), [Berichte](../../api/reports.md),
[Provisioning](../../api/provisioning.md), [Sicherungen](../../api/backups.md),
[Karte](../../api/map.md) und [Alerting](../../api/alerting.md). Die Begriffe der Oberfläche erklärt das
[Glossar](../../glossary.md); wie du einen Server installierst und betreibst, steht unter
[Installation](installation.md), [Linux ohne Paket](linux-binary.md) und in der
[README](../../../README.md#quick-start).

## Zurechtfinden

Die **Seitenleiste** links ist die Hauptnavigation:

- **Start**: die Startseite mit deiner Organisation in Zahlen, Favoriten und zuletzt geöffneten
  Dashboards.
- **Dashboards**, **Explore** (für Betrachter **Auswertungen**), **Alerting**, **Berichte** und
  **Datenquellen**: die Arbeit mit Daten ([Alerting](alerting.md), [Berichte](reports.md)).
- **Fragen** (Beta): Fragen zu deinen Daten in einfachen Worten, solange KI eingeschaltet ist
  ([KI](ai.md#fragen)).
- Gruppe **Organisation**: **Verwaltung** mit den Ebenen **Organisation** und **Server**; sie
  erscheint nur, wenn deine Rolle einen ihrer Abschnitte öffnen darf. **Konto**, deine eigenen
  Einstellungen, öffnet sich über das Kontomenü unten in der Seitenleiste.
- Deine **angehefteten Dashboards** stehen unter der Navigation, in deiner eigenen Reihenfolge.
- Die **Organisationskarte** oben zeigt die Organisation, in der du arbeitest; öffne sie für ihre
  Einstellungen, Mitglieder und Teams und zum Wechseln der Organisation (Server-Admins sehen alle
  Organisationen).

Die **Leiste oben** zeigt, wo du bist (Brotkrumen), die Suche, ein Menü **Neu** (Dashboard,
Ordner, Import, Datenquelle) und **Hilfe** (**Handbuch**, **Tastenkürzel** und **Kalzit auf
GitHub**; ist das Handbuch ausgeschaltet, nur die Tastenkürzel). Auf dem Handy sind Suche, Neu und
Hilfe Symbolschaltflächen.

Schneller geht es so:

| Tasten | Was passiert |
|---|---|
| Strg+K (Cmd+K unter macOS) | Befehlspalette: Dashboards, Ordner, Datenquellen und Seiten über ein paar Buchstaben finden oder eine Aktion ausführen, etwa ein neues Dashboard, Explore oder die Darstellung. Sie zeigt nur, was du öffnen darfst. |
| `/` | Suche (außerhalb von Textfeldern) |
| `?` | Alle Tastenkürzel des aktuellen Bereichs |
| Strg+B | Seitenleiste ein- oder ausklappen |
| Strg+Umschalt+B | Seitenleiste ganz ausblenden oder wieder zeigen |
| F6, Umschalt+F6 | Zum nächsten oder vorigen Bereich der Seite |
| Esc | Menü, Dialog oder Palette schließen |

Deine Sprache (Englisch oder Deutsch), Darstellung (System, Hell, Dunkel, Hoher Kontrast, mit
einer hellen und einer dunklen Variante), Zeitzone, dein Start-Dashboard, den ersten Tag der Woche,
das regionale Format (wie Datum und Uhrzeit geschrieben werden) und die Tipps stellst du auf deiner
Kontoseite ein (siehe [Verwaltung](administration.md#dein-konto)).
