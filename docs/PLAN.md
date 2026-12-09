# Kalzit: Plan

Arbeitstitel war Granit; der Produktname ist Kalzit (siehe Abschnitt 14).

Kalzit ist eine selbst gehostete Plattform zur Visualisierung und Auswertung von Daten, im
Funktionsumfang von Grafana (Dashboards, Datenquellen, Rollen, Teams, Plugins), neu entworfen. Sie
richtet sich nicht nur an Monitoring, sondern an jede Art von Daten: Geschäftsdaten, Produktdaten,
Beziehungsnetze, Metriken. Der Unterschied: Dokumentdatenbanken (MongoDB) und Graphdatenbanken
(Neo4j, Memgraph, TigerGraph) sind gleichberechtigte, native Datenformen. Ein Ergebnis aus MongoDB
bleibt ein Baum von Dokumenten, ein Ergebnis aus Neo4j bleibt ein Graph aus Knoten und Kanten.
Nichts wird intern in eine Tabelle gepresst. Daneben werden alle üblichen Quellen unterstützt
(MySQL, PostgreSQL, SQL Server, Prometheus, ...). Server läuft auf Windows und Linux.

Grundlage: https://github.com/mauricekleindienst/AICodeGuidelines. Kalzit ist eine Neuentwicklung,
kein Fork: kein Grafana-Code, kein Grafana-Name oder -Logo im Produkt. Lizenz: AGPL-3.0. Betrieb:
nur selbst gehostet, keine Cloud-Variante.

---

## 1. Kernidee: drei native Datenformen statt "alles ist ein DataFrame"

Grafana normalisiert jedes Ergebnis zu einem DataFrame (Spalten mit gleich langen Feldern).
Verschachtelte Dokumente werden dabei flachgeklopft, Graphen zu zwei Tabellen ("nodes", "edges")
zerlegt. Genau das baut Kalzit nicht nach.

Jede Abfrage liefert einen **Result Envelope** mit genau einer Form:

```ts
type QueryResult =
  | { shape: "frame";     frame: Frame }        // Zeitreihen, SQL-Tabellen, Metriken
  | { shape: "documents"; docs: DocumentSet }   // MongoDB & Co.
  | { shape: "graph";     graph: GraphSet };    // Neo4j, Memgraph, TigerGraph & Co.

interface DocumentSet {
  documents: Document[];          // Original-BSON als typisiertes JSON (ObjectId, Date, Decimal128,
                                  // Binary bleiben als eigene Typen erhalten, kein String-Cast)
  schema: FieldSchema;            // aus Stichprobe abgeleitet: Pfade, Typen je Pfad, Häufigkeit in %,
                                  // Array-Längen, polymorphe Felder (z. B. 80 % string, 20 % int)
  cursor?: CursorToken;           // Nachladen statt alles auf einmal
}

interface GraphSet {
  nodes: Node[];                  // id, labels[], properties (typisiert)
  edges: Edge[];                  // id, type, from, to, properties
  paths?: Path[];                 // wenn die Abfrage Pfade zurückgibt, bleiben sie als Pfade erhalten
  schema: GraphSchema;            // Labels, Kantentypen, Property-Keys je Label
  truncated?: { reason: string; limit: number };
}
```

Regeln:

- Panels deklarieren, welche Formen sie verstehen. Der Panel-Picker zeigt zuerst die, die zur
  Form passen.
- **Projektionen sind sichtbar und gewollt, nie versteckt.** Wer aus Dokumenten eine Zeitreihe will
  (z. B. `$.metrics.cpu` über `$.ts`), legt im Query-Editor einen Schritt "Projektion" an. Er steht
  als Schritt beim Panel (Entscheidung 13), ist abschaltbar und rückgängig zu machen, und das
  Original bleibt verfügbar. Es gibt keine implizite Konvertierung im Backend.
- Transformationen arbeiten formgerecht: Dokument-Transformationen (Feld auswählen, Array
  entfalten, gruppieren) und Graph-Transformationen (Nachbarschaft erweitern, Subgraph filtern,
  Knoten zusammenfassen) sind eigene Kataloge, nicht Tabellen-Transformationen mit anderem Namen.

## 2. Visualisierung, die zur Datenform passt

### Dokumente (MongoDB)

- **Dokument-Explorer**: Liste mit aufklappbarem Baum je Dokument, Typ-Anzeige pro Wert,
  Pfad kopieren, Werte filtern per Klick (erzeugt `$match`-Stufe).
- **Schema-Panel**: alle Feldpfade mit Typverteilung und Abdeckung in %, Ausreißer sichtbar
  (Feld fehlt in 3 % der Dokumente, Typ gemischt). Das ist bei Mongo die eigentlich wertvolle Sicht.
- **Feldverteilung**: Histogramm, Top-Werte, Min/Max je Feldpfad, auch innerhalb von Arrays.
- **Verschachtelte Arrays**: Drilldown-Ansicht (Array als eigene Unterliste, nicht als JSON-String).
- **Dokumentkarte**: ein Dokument als lesbare Karte (für "Detail zu Variable $id").
- **Geo**: GeoJSON-Felder direkt auf einer Karte.
- Zeitreihe, Stat, Balken funktionieren über eine sichtbare Projektion (s. o.).

### Graphen (Neo4j, Memgraph, TigerGraph)

- **Netzwerk-Panel** (WebGL, Sigma.js + Graphology): Force-Layout, Farbe nach Label, Größe nach
  Property oder Grad, Kantenstärke nach Property, Beschriftung je nach Zoomstufe.
- **Hierarchie-/Baum-Layout** für gerichtete, azyklische Strukturen (Abhängigkeiten, Org-Charts).
- **Pfad-Panel**: kürzeste Wege und Pfade als lesbare Abfolge Knoten → Kante → Knoten.
- **Explorer-Modus**: Klick auf einen Knoten lädt die Nachbarschaft nach (Abfrage beim Aufklappen,
  mit Limit), Rückgängig für jeden Schritt.
- **Graph-Kennzahlen**: Grad, Komponenten, optional Community-Erkennung (Neo4j GDS / MAGE, wenn
  vorhanden; sonst im Client für kleine Graphen).
- **Zeitregler** für Kanten mit Zeitstempel (Graph zu Zeitpunkt t).
- **Große Graphen**: hartes Knotenlimit pro Panel mit sichtbarem Hinweis, Clustering und
  Level-of-Detail statt Absturz des Browsers.
- Auswahl und Hervorhebung nach den Design-Regeln: der Rest des Graphen wird gedimmt, der gewählte
  Knoten bekommt Beschriftung und Gewicht. Keine Glow-Ringe oder Akzentrahmen.

### Querverbindungen

- Dashboard-Variablen funktionieren formübergreifend: ein Klick auf ein Mongo-Dokument setzt
  `$customerId`, das Graph-Panel zeigt die Beziehungen dieses Kunden.
- Data Links aus Dokument-Feldern und Knoten-Properties.

### Datenauswertung

Dashboards zeigen, die Auswertung beantwortet Fragen. Beides arbeitet auf denselben Abfragen.

- **Explore**: Ad-hoc-Abfragen ohne Dashboard, mit Verlauf; ein Ergebnis lässt sich mit einem
  Klick als Panel in ein Dashboard übernehmen.
- **Gespeicherte Auswertungen**: Abfrage, Schritte und Ansicht als benannte Auswertung, mit Rechten
  wie Dashboards, teilbar im Team.
- **Berechnete Felder und Ausdrücke**: Formeln über Felder einer Quelle und über mehrere Abfragen
  hinweg (z. B. Umsatz aus SQL geteilt durch Sitzungen aus Prometheus), formgerecht: für Dokumente
  auf Feldpfaden, für Graphen auf Knoten- und Kanten-Properties.
- **Statistik**: Summe, Mittelwert, Median, Perzentile, Standardabweichung, Trend, gleitender
  Durchschnitt, Korrelation zweier Reihen, Vergleich mit Vorperiode (Woche, Monat, Jahr).
- **Gruppieren und Pivotieren** für `frame`, **Gruppieren nach Feldpfad und Array-Entfaltung** für
  `documents`, **Aggregation über Nachbarschaften und Pfade** für `graph` (z. B. Kunden mit den
  meisten gemeinsamen Produkten).
- **Drilldown**: von der Kennzahl über die Gruppe bis zum einzelnen Datensatz, Dokument oder Knoten.
- **Anmerkungen** an Zeitpunkten und Datensätzen, im Team sichtbar.
- **Export**: CSV (Trennzeichen und Dezimalkomma je nach Sprache, BOM für Excel), Excel, JSON;
  Dokumente als JSON/NDJSON, Graphen als GraphML/JSON. Export nur mit Recht `data:export`.
- Schwere Auswertungen laufen in der Datenbank (Pushdown: SQL `GROUP BY`, Mongo `$group`, Cypher-
  Aggregation), nicht im Browser; nur wo die Quelle es nicht kann, rechnet der Server.

## 3. Datenquellen

Neben den nativen Dokument- und Graph-Quellen unterstützt Kalzit alle üblichen Standards. Jede Quelle
liefert die Form, die ihr Datenmodell hat; relationale und Zeitreihen-Quellen sind von Natur aus
`frame`.

| Quelle | Form | Treiber | Meilenstein |
|---|---|---|---|
| PostgreSQL (inkl. TimescaleDB) | frame | `sqlx` | M1 |
| MySQL, MariaDB | frame | `sqlx` | M1 |
| Microsoft SQL Server | frame | `tiberius` (wichtig für Windows-Umgebungen) | M1 |
| SQLite | frame | `sqlx` | M1 |
| Prometheus (PromQL, auch Mimir, Thanos, VictoriaMetrics) | frame | HTTP-API | M1 |
| MongoDB | documents | `mongodb` | M2 |
| Elasticsearch, OpenSearch | documents (Treffer), frame (Aggregationen) | HTTP-API | M2 |
| Neo4j, Memgraph | graph | `neo4rs` (Bolt) | M3 |
| TigerGraph 3.10+ und 4.x (GSQL) | graph | HTTP-Client-Factory: REST++ `/query/{graph}/{query}` für installierte, GSQL-Server `/gsql/v1/queries/interpret` für interpretierte Abfragen; Token über `/gsql/v1/tokens` (3.x: `/requesttoken`) aus einem verschlüsselt gespeicherten Geheimnis | M3 |
| InfluxDB (1.x InfluxQL, 2.x/3.x SQL und Flux) | frame | HTTP-API | M5 |
| Loki (Logs) | frame mit Log-Zeilen | HTTP-API | M5 |
| ClickHouse | frame | HTTP; natives Protokoll über `nativeclick` (eigene Art `clickhouse_native`) | M5, M7 |
| Graphite | frame | HTTP-API | M7 |
| Redis | frame bzw. documents (Streams, JSON, Suchtreffer) | eigener RESP-Client mit Positivliste lesender Befehle | M7 |
| Oracle | frame | `oracle-rs` (reines Rust, kein Oracle Client nötig, daher eingebaut) | M7 |
| Tempo, Jaeger (Traces) | trace (Spans; Tabelle und Graph als sichtbare Schritte) | HTTP | M7 |
| CSV/JSON-Datei, HTTP-JSON | frame bzw. documents | eingebaut | M2 |
| Zabbix (leicht: Item-Verlauf) | frame | JSON-RPC über die HTTP-Client-Factory, Positivliste lesender Methoden (`apiinfo.version`, `item.get`, `history.get`) | 0.8.6, voll in M11 |

- Gemeinsame Basis für SQL-Quellen: ein Editor mit Schema-Browser (Datenbanken, Tabellen, Spalten),
  Makros für Zeitbereich und Intervall (`$__timeFilter`, `$__interval`), Variablen, Nur-Lesen-Prüfung
  (nur `SELECT`/`WITH`, zusätzlich Read-only-Transaktion, wo die Datenbank das anbietet).
- Jede Quelle ist intern ein Plugin mit derselben Schnittstelle (Abschnitt 7); Quellen, die externe
  Client-Bibliotheken brauchen, werden als separates Plugin ausgeliefert, damit das Haupt-Binary
  ohne Zusatzinstallation auf Windows und Linux läuft (Oracle braucht dank `oracle-rs` keine).
- Für jede Quelle gibt es Integrationstests gegen die echte Datenbank in einem Container und eine
  Doku-Seite.

## 4. Query-Editoren

- **MongoDB**: Aggregation-Pipeline-Editor mit Vorschau nach jeder Stufe (wie Compass),
  Autovervollständigung aus dem gesampelten Schema, Modus "find" für einfache Filter, Zeitbereich
  des Dashboards als Makro (`$__timeFilter("ts")`).
- **Cypher**: Editor mit Autovervollständigung für Labels, Kantentypen und Properties aus dem
  Schema, optional ein visueller Pattern-Builder (`(:Kunde)-[:KAUFT]->(:Produkt)`).
- **SQL**: Standard-Editor für PostgreSQL/MySQL.
- Alle Editoren: Abfrage wird serverseitig ausgeführt, nie direkt vom Browser zur Datenbank.

## 5. Sicherheit beim Abfragen

- Datenquellen sind standardmäßig **nur lesend**:
  - MongoDB: Pipelines mit `$out`, `$merge` und schreibenden Befehlen werden abgelehnt; zusätzlich
    Empfehlung und Prüfung eines DB-Users mit `read`-Rolle.
  - Neo4j/Memgraph: Ausführung in Read-Transaktionen (`AccessMode::Read`); `CREATE`, `MERGE`,
    `DELETE`, `SET`, `CALL ... write` werden abgelehnt.
  - TigerGraph kennt keine Read-Transaktion wie Bolt, daher sichern zwei Ebenen ab:
    - **Zwingend ein lesender Nutzer**: Rolle `queryreader` (ab 4.1 das gleichwertige Recht
      `EXECUTE_QUERY` je Abfrage). Kalzit prüft die Rechte beim Speichern und beim Verbindungstest
      und lehnt die Datenquelle ab, wenn der Nutzer mehr darf.
    - **Prüfung des GSQL-Texts** mit einem echten Tokenizer und Parser, kein Muster-Abgleich;
      was sich nicht parsen lässt, wird abgelehnt. Erlaubt ist genau ein Abfragekörper.
      Abgelehnt werden `INSERT INTO`, `UPDATE`, `DELETE` und `DELETE FROM` (auch als eigene
      Anweisung), Attribut-Zuweisungen in `ACCUM`/`POST-ACCUM`, Aufrufe anderer Abfragen,
      Dateiausgabe (`PRINT ... TO_CSV`, `FILE`-Objekte), Loading Jobs sowie Schema-, Rechte- und
      Verwaltungsanweisungen (`CREATE`, `ALTER`, `DROP`, `RUN SCHEMA_CHANGE`, `INSTALL QUERY`,
      `GRANT`, `REVOKE`, `CLEAR GRAPH STORE`). Globale Akkumulatoren (`@@`) gelten nur für
      einen Lauf und sind kein Schreiben.
    - Installierte Abfragen werden nur ausgeführt, wenn ihr GSQL-Text lesbar ist und die
      Prüfung besteht. Ist er nicht lesbar, nur über eine vom Admin freigegebene Liste; eine
      freigegebene Abfrage, die TigerGraph als schreibend kennzeichnet (`graphUpdate` in der
      Abfrage-Info), wird trotzdem abgelehnt, sonst schützt allein der lesende Nutzer.
    - Gegen TigerGraph 4.2.5 (Community Edition, nächtlicher Job) geklärt: `queryreader` darf
      den eigenen Nutzer-Eintrag lesen und interpretierte Abfragen ausführen (ohne
      `EXECUTE_QUERY`), aber den Text installierter Abfragen nicht (`READ_QUERY` fehlt), daher
      laufen sie mit einem reinen `queryreader` nur über die Freigabeliste. Die Rolle hat in 4.2
      zusätzlich `APP_ACCESS_DATA` und `READ_POLICY` (beides lesend). Schreibende Abfragen lehnt
      der Server für ihn ab. REST++-Authentifizierung ist in einer frischen Community Edition
      aus; ohne sie läuft jede installierte Abfrage für jeden, daher ist sie Voraussetzung.
    - Kalzit ruft weder Upsert- noch Lade-Endpunkte von REST++ auf.
    - Variablen gehen als typisierte Abfrageparameter an REST++, nie als Text in den GSQL-Code.
- TLS: Das Zertifikat wird geprüft (Plattform-Zertifikate plus optionales CA-Zertifikat je
  Quelle). Ein Admin der Datenquelle kann die Prüfung je Quelle abschalten („Zertifikat nicht
  prüfen“, auditiert, mit Hinweis); `http://` ist erlaubt, mit Hinweis (Abschnitt 15,
  „Zertifikatsprüfung und http für Datenquellen“).
- Limits je Datenquelle: Zeitlimit, maximale Dokumente/Knoten, maximale Antwortgröße.
- Collection- bzw. Label-Allowlist pro Datenquelle möglich.
- Guard-Tests prüfen genau diese Ablehnungen (Testfälle mit schreibenden Abfragen).

## 6. Organisationen, Teams, Rollen

- **Modell**: Server → Organisationen → Teams → Benutzer; Ordner (verschachtelt) → Dashboards und
  gespeicherte Auswertungen; Datenquellen gehören zur Organisation.
- **Zwei Ebenen von Rollen**:
  - *Server-Ebene*: Server-Admin (Server-Einstellungen, Organisationen, alle Benutzer, Plugins,
    Lizenz- und Systeminfo) und normale Benutzer.
  - *Organisations-Ebene*: Eigentümer, Admin, Bearbeiter, Betrachter als feste Rollen, dazu
    **eigene Rollen** aus feingranularen Rechten.
- **Reichweite des Server-Admins** (Entscheidung des Owners vom 03.12.2026, ab 0.8.4; Board
  `Access084.dc.html`, am 03.12.2026 mit allen Empfehlungen freigegeben, Entscheidungen D1 bis
  D15; Audit `docs/quality/rights/audit-2026-12-03.md`):
  - Ein Server-Admin hat in **jeder** Organisation vollen Zugriff, ohne ihr beizutreten:
    Einstellungen, Mitglieder, Teams, Rollen, Dashboards, Datenquellen und Daten, eingeschränkte
    Ordner und Team-Bereiche eingeschlossen, ebenso das Löschen der Organisation (mit getipptem
    Namen).
  - Der Zugriff kommt allein vom Schalter "Server-Admin" am Konto. Es gibt dafür keine
    Mitgliedschaft: Der Server-Admin steht in keiner Mitgliederliste, in keiner Personen-Auswahl
    und in keinem Team der Organisation, und die Organisation kann den Zugriff weder ändern noch
    entfernen. Ist ein Server-Admin zusätzlich Mitglied, lässt sich diese Mitgliedschaft ändern
    wie jede andere; der volle Zugriff hängt nicht an ihr, und Gruppen-Zuordnungen fassen sie
    nicht an.
  - Er gilt nur für angemeldete Sitzungen, nie für API-Tokens oder Dienstkonten, und verlangt
    immer einen zweiten Faktor; die Anmelderegeln der Organisation gelten nicht zusätzlich (D5).
    Der zweite Faktor muss in der Sitzung bestätigt sein, für jede Aktion in einer Organisation
    ohne eigene Mitgliedschaft: „Organisation öffnen“ ebenso wie die Detailseiten unter Verwaltung >
    Server > Organisationen (Mitglieder, Rollen, Kontingente, Löschen). Hatte die Anmeldung keinen
    (SSO ohne zweiten Faktor, nur Passwort), fragt die erste solche Aktion einmal danach, und das
    gilt für die Sitzung; wer keinen eingerichtet hat, wird zuerst nach Konto > Anmeldung und
    Sicherheit geführt und kann bis dahin nichts davon. Die frische Bestätigung (10 Minuten) bleibt
    den gefährlichen Aktionen vorbehalten.
  - In der Oberfläche an beiden Stellen (D11): Verwaltung > Server > Organisationen mit
    Detailseite je Organisation (Mitglieder, Teams, Rollen, Einstellungen, Kontingente,
    Audit-Log, Löschen), und "Organisation öffnen" sowie "Alle Organisationen" im
    Organisationswechsler für die Arbeit in der Organisation.
  - Der Hinweis (D14): Solange jemand so arbeitet, steht unter der Kopfleiste ein ruhiges Band
    "Server-Admin-Zugriff", ohne Akzentfarbe. Es lässt sich zu einem Feld in der Kopfleiste
    einklappen, aber nicht abschalten.
  - Audit: Jede Änderung über diesen Zugriff steht einzeln im Audit-Log der betroffenen
    Organisation, markiert mit "als Server-Admin" und dort filterbar; das Öffnen einer
    Organisation einmal je Sitzung und Organisation, das Lesen von Daten höchstens alle
    10 Minuten. Vergabe und Entzug der Server-Admin-Rolle sind eigene Einträge im Audit-Log des
    Servers, mit Mail an die anderen Server-Admins.
  - "Warum darf ich das?" nennt "Server-Admin" als Quelle.
  - Was über diesen Zugriff angelegt wird (Berichte, öffentliche Links, Schnappschüsse,
    Alert-Regeln), läuft, solange die Person Server-Admin und nicht gesperrt ist, und ruht
    danach wie bei verlorenen Rechten; am Eintrag steht "erstellt durch Server-Admin" (D12).
  - Ein Server-Admin setzt ein vorhandenes Konto direkt in eine weitere Organisation, mit der
    Herkunft "vom Server-Admin hinzugefügt"; die Anmelderegeln der Organisation gelten beim
    Betreten, die Person bekommt eine Mail (D4).
- **Organisationen löschen**: Server-Admins und Eigentümer, mit getipptem Namen und frischer
  Bestätigung des zweiten Faktors (höchstens 10 Minuten alt). Die Organisation ruht 30 Tage im
  Papierkorb (Vorgabe, einstellbar) und wird dann endgültig entfernt. Auch die letzte
  Organisation darf gelöscht werden (D3). Organisationen legen nur Server-Admins an (D10).
- **Kontingente je Organisation**: Mitglieder, Dashboards, Datenquellen, Dienstkonten,
  API-Tokens. Vorgabe des Servers 100, 500, 25, 10 und ohne Grenze; der Server-Admin setzt sie je
  Organisation, Organisationen dürfen nur senken.
- **Mitglieder und Teams lesen** (D6): Wer `users:read` oder `teams:read` hat, aber nicht
  verwalten darf, bekommt Leseseiten außerhalb der Verwaltung, erreichbar über das Menü der
  Organisation.
- **Team-Admin** (D13) ersetzt den "Betreuer": Mitglieder, Name und Einstellungen des Teams,
  Inhalt des Team-Bereichs und Team-Rollen bis zu den eigenen Rechten. Das ist der Bereich "ein
  Team" des Rechte-Katalogs; einzeln auf ein Team begrenzbare Rechte gibt es nicht.
- **Gruppen je Team** (D7): Org-Admins verknüpfen ein Team mit Gruppen der Anbieter, die der
  Server-Admin für die Organisation freigegeben hat; nur ins Team, nie in eine Rolle der
  Organisation.
- **Von Hand geht vor Gruppe** (D15): Entfernt oder stuft eine Organisation jemanden von Hand
  herab, bleibt das, bis sich die Gruppenzugehörigkeit ändert. "IdP entscheidet" bleibt gesperrt
  und verwaltet nur Mitgliedschaften, die es selbst angelegt hat.
- **SCIM und Tokens**: Ein SCIM-Token arbeitet weiter, wenn sein Ersteller kein Admin mehr ist;
  die Karte nennt den Ersteller, Admins und Eigentümer bekommen eine Mail (D8). API-Tokens ändern
  keine Rechte, außer das Dienstkonto hat `rights:automate`; Provisioning bleibt der Weg dafür
  (D9).
- **Rechte-Katalog** (Aktion:Ressource, mit Bereich): `dashboards:read|write|delete|share|public`,
  `folders:read|write|permissions`, `datasources:query|read|write|permissions`,
  `analyses:read|write`, `data:export`, `teams:read|write|members`, `users:read|invite|write`,
  `roles:read|write`, `serviceaccounts:write`, `annotations:write`, `audit:read`,
  `plugins:install|configure`, `settings:read|write`. Bereich: alle, ein Ordner, eine Datenquelle,
  ein Team.
- **Zuweisung** an Benutzer, Teams und Dienstkonten; effektive Rechte sind die Vereinigung aus
  Rolle, Team-Rollen und direkten Freigaben; für Server-Admins kommt die Reichweite von oben
  dazu. Ein "Warum darf ich das?"-Dialog zeigt die Herkunft jedes Rechts.
- **Vererbung**: Rechte an Ordnern gelten für Unterordner und enthaltene Dashboards; Rechte pro
  Datenquelle (wer darf abfragen, wer darf bearbeiten). Kein Recht ohne Grundlage: Standard ist
  "kein Zugriff".
- **Schutzregeln**: der letzte Eigentümer einer Organisation und der letzte Server-Admin können
  nicht entfernt oder herabgestuft werden; niemand kann sich selbst mehr Rechte geben, als er hat.
  Eine Organisation ohne Server-Admin unter ihren Mitgliedern bleibt für Server-Admins erreichbar.
- **Prüfung immer auf dem Server**, pro Anfrage und pro Ressource (Guideline: nie nur im UI). Ein
  Guard-Test stellt sicher, dass jede Route eine Rechteprüfung deklariert.
- **Anmeldung**: lokale Benutzer (Argon2id), OIDC (Entra ID, Keycloak, Google, Authentik), LDAP
  inkl. Active Directory (wichtig für Windows-Umgebungen) und SAML 2.0 (seit M5), dazu SCIM 2.0 für
  Personen und Gruppen; Rollen- und Team-Zuordnung aus Gruppen; Zwei-Faktor mit TOTP und Passkeys
  (WebAuthn), erzwingbar auf dem Server und pro Organisation.
- **Benutzerverwaltung**: Einladung per Mail-Link (der Link als Hash gespeichert, läuft ab; für
  "Link erneut kopieren" bleibt eine mit dem Secrets-Schlüssel versiegelte Kopie, die beim Annehmen
  oder Ablaufen gelöscht wird), Passwort
  vergessen, Konto sperren, Sitzungen ansehen und beenden ("überall abmelden").
- **Dienstkonten und API-Tokens**: nur Hash gespeichert, Ablaufdatum, Bereich (Scopes).
- **Audit-Log**: wer hat was wann geändert (Anmeldungen, Rechte, Dashboards, Datenquellen,
  Plugins, Einstellungen), durchsuchbar, Aufbewahrungsdauer einstellbar, Export.

## 7. Plugins

| Typ | Läuft wo | Schnittstelle |
|---|---|---|
| Datenquelle | Eigener Prozess neben dem Server, in einer Sandbox | gRPC über lokale Verbindung (Named Pipe unter Windows, Unix-Socket unter Linux; stdio für Handshake und Logs) |
| Panel | Browser, in einem abgeschotteten iframe (sandbox) | Web-Bundle (ein ES-Modul) mit kleiner, versionierter Nachrichten-API: Daten rein, Ereignisse raus; deklariert unterstützte Formen |
| App (M7) | Beides | Seiten plus Backend-Teil |

- Die eingebauten Datenquellen (SQL-Quellen, Prometheus, MongoDB, Neo4j/Memgraph usw.) benutzen **dieselbe** Schnittstelle
  wie externe Plugins, nur in den Server einkompiliert; ein In-Process-Adapter bedient jede von
  ihnen über das Plugin-Protokoll, so ist die Plugin-API von Anfang an echt.
- **Manifest** (`kalzit-plugin.toml`, TOML, versioniert mit `manifest = 1`): ID (umgekehrter
  Domainname wie `dev.example.redis`, damit nie gleich einem eingebauten Typ), Name, Version,
  Typ (`datasource` oder `panel`), gelieferte bzw. angezeigte Formen (`frame`, `documents`,
  `graph`), Einstellungsformular, Rechte (Netzwerkziele), Plattform-Binaries (`windows-x64`,
  `linux-x64`, `linux-arm64`) mit SHA-256, Mindestversion von Kalzit; bei Datenquellen dazu die
  Protokollversion und die Fähigkeiten, bei Panels statt Binaries das Web-Bundle mit Hash und
  Version der Nachrichten-API. `files` hält jede Datei des Pakets mit SHA-256 fest; Kalzit
  lehnt Pakete mit weiteren Dateien oder Links ab. Der Validator im Crate `kalzit-plugin-api`
  meldet alle Fehler auf einmal, jeden mit Pfad und Code.
- **Protokoll** (Entscheidung des Owners vom 27.10.2026): gRPC (tonic/prost), Kalzit ist der
  Client. Verbindung unter Windows über eine Named Pipe, unter Linux über einen Unix-Socket;
  stdio nur für den Handshake und die Logs des Plugins. Version 1 enthält Health, Schema,
  Einstellungsprüfung, Abfrage mit gestreamtem Ergebnis in der nativen Form, Abbruch und
  Deadlines; dazu die Fähigkeiten `check_on_save` und `watch`. Feldverteilungen und Pushdown von
  Graph-Schritten bleiben vorerst den eingebauten Quellen vorbehalten, weil sie an Kalzits
  Schrittsprache hängen, die noch kein stabiler Vertrag ist. Kalzit setzt die Grenzen der
  Abfrage (Zeilen, Elemente, Bytes, Teile) selbst durch und prüft jeden Wert gegen seinen Typ.
  Version 1 wächst nur: Kalzit nennt in `Describe` seine Unterversion und die Erweiterungen,
  die es kennt, und ein Plugin nutzt nur diese.
- **Signatur** (Entscheidung vom 27.10.2026): Ed25519 über das Manifest (das die Hashes aller
  Dateien festhält), in einem eigenen Signaturkontext, getrennt von den Release-Signaturen.
  Vertraut wird Kalzits eigenem Plugin-Schlüssel und Herausgeber-Schlüsseln, die ein Admin
  hinzufügt; die Release-Schlüssel gelten nie für Plugins. Unsignierte Plugins nur mit einem
  ausdrücklichen Admin-Schalter, standardmäßig aus. Eine ungültige Signatur wird immer
  abgelehnt, auch mit diesem Schalter. Wird ein vertrauter Schlüssel entfernt, laufen seine
  Plugins nach einer Bestätigung nicht mehr. Eine Plugin-ID ist an ihren Schlüssel gebunden:
  Updates müssen mit demselben Schlüssel signiert sein oder mit einem, an den der alte die ID
  per signierter Übergabe weitergereicht hat; ältere Versionen werden nie installiert. IDs
  unter `io.kalzit.` und `dev.kalzit.` sind Kalzits eigenem Schlüssel vorbehalten.
- **Rechte und Organisationen** (Entscheidung vom 27.10.2026): Ein Update, das neue Rechte
  (Netzwerkziele) verlangt, läuft erst nach erneuter Freigabe durch einen Admin.
  Organisations-Admins können installierte Plugins für ihre Organisation sperren.
- **Panel-Plugins** (Entscheidung vom 27.10.2026): laufen im Browser in einem iframe mit
  `sandbox`, nicht als gRPC-Prozess, und sprechen mit Kalzit nur über die versionierte
  Nachrichten-API (Daten und Einstellungen hinein, Ereignisse wie Klick oder Auswahl heraus).
- **Katalog** (Entscheidung vom 27.10.2026): ein signierter, gehosteter Index, standardmäßig aus;
  die Offline-Installation aus einer Datei geht immer. Jeder Index trägt eine fortlaufende
  Nummer und ein Ablaufdatum, damit niemand einen alten Index wieder ausliefern oder einfrieren
  kann.
- **Sandbox** (Entscheidung vom 27.10.2026): Plugin-Prozesse laufen, wo das Betriebssystem es
  erlaubt, in einer Sandbox (Windows: Job Object und eingeschränktes Token; Linux: Namespaces,
  seccomp, Landlock). Netzwerk nur zu den im Manifest erklärten Zielen und nur über Kalzit.
- **SDKs**: Rust (seit M4), TypeScript/Node und Go in M7.
- Plugin-Prozesse werden mit Zeitlimit gestartet, überwacht und neu gestartet; ein abgestürztes
  Plugin legt nur seine Panels lahm, nicht den Server.
- Stand M4: Protokoll (`plugin-api/proto`), Manifest mit Validator, Signaturkontext, Registry der
  Datenquellen-Typen und In-Process-Adapter für die eingebauten Quellen sind fertig, ebenso der
  Host für Datenquellen-Plugins (Installation aus einer Datei mit allen Prüfungen, Vertrauen,
  Freigabe der Rechte, Prozesse mit Überwachung, Neustart und Sandbox, Admin-API in
  `docs/api/plugins.md`) und Kalzits Netzwerk-Connector: Plugins haben kein eigenes Netzwerk
  (Linux: seccomp-Filter und eigener Netzwerk-Namespace, Windows: AppContainer ohne
  Capabilities) und erreichen nur die im Manifest erklärten Ziele über Kalzit.
  Panel-Nachrichten-API und Panel-Host sind fertig: Panel-Plugins erscheinen in der
  Visualisierungsauswahl, laufen im abgeschotteten iframe ohne Netz und ohne Zugriff auf Kalzit,
  ihr Optionseditor entsteht aus dem Manifest. Der Katalog ist fertig (standardmäßig aus, ohne
  voreingestellte Adresse, signierte Liste mit Schutz vor Rücksprung und Ablauf, Rücknahmen,
  Installation über denselben Weg wie eine Datei). Die Oberfläche folgt dem Board
  `docs/design/blueprint/Plugins.dc.html`.

## 8. Windows- und Linux-Server

- **Ein Binary** `kalzit` mit eingebetteter Weboberfläche, für Windows x64, Linux x64 und Linux
  arm64.
- **Windows**: `kalzit service install|uninstall` als Windows-Dienst (Start und Stopp über die
  Dienste-Verwaltung), Daten unter `%ProgramData%\Kalzit`, Log im Datenordner und frühe Fehler im
  Ereignisprotokoll, Installer als MSI (seit M5; signiert, sobald das Code-Signing des Projekts
  eingerichtet ist). Ein winget-Paket kommt in M6: Das Manifest erzeugt der Release-Workflow,
  die Einreichung bei winget-pkgs ist ein Schritt von Hand.
- **Linux**: `.deb` und `.rpm` für x64 und arm64 mit gehärteter systemd-Unit, `/etc/kalzit`,
  `/var/lib/kalzit`, eigener Systembenutzer; Docker-Image für amd64 und arm64.
- **Geheimnisse** (Passwörter und Tokens von Datenquellen, Schlüssel der KI-Anbieter, Mailserver,
  ACME-Konto und -Zertifikat): verschlüsselt mit AES-256-GCM in der Datenbank bzw. im Datenordner,
  nicht im Credential Store des Betriebssystems. Nur der Secrets-Schlüssel kommt von außen, in
  dieser Reihenfolge: `KALZIT_SECRETS_KEY`, unter Linux systemd credentials
  (`kalzit-secrets-key`), unter Windows eine mit DPAPI geschützte Schlüsseldatei, als letzte
  Möglichkeit `secrets.key` mit Rechten 0600 im Datenordner (mit Warnung im Log). Nie im Klartext
  in Config oder Log.
- Pfade, Zeilenenden, Groß-/Kleinschreibung und reservierte Dateinamen (`CON`, `COM1`) werden an
  der Grenze normalisiert (Guideline `quality/bug-classes.md`).
- **CI-Matrix**: jeder Build, jeder Unit- und jeder e2e-Test läuft auf `ubuntu-latest` **und**
  `windows-latest`. Ein Release nur, wenn beide grün sind.

### Server-Einstellungen

Einstellungen kommen aus drei Quellen mit fester Rangfolge: Umgebungsvariable (`KALZIT_*`) vor
Konfigurationsdatei (`kalzit.toml`) vor Datenbank (in der UI geändert). Was per Datei oder
Umgebung gesetzt ist, zeigt die UI gesperrt mit Hinweis auf die Quelle. Netzwerk- und
TLS-Einstellungen sind nur über Datei/Umgebung änderbar (sonst sperrt man sich aus).

| Bereich | Einstellungen |
|---|---|
| Netzwerk | Adresse und Port für HTTP und HTTPS, öffentliche URL, Unterpfad (`server.base_path`, z. B. `/kalzit`, seit M6), HTTP → HTTPS-Umleitung |
| TLS | eigenes Zertifikat und Schlüssel (PEM, Neuladen ohne Neustart), automatisch über ACME/Let's Encrypt (HTTP-01, TLS-ALPN-01; in der UI mit einem Speichern nach Prüfung, weil ein falscher Wert nicht aussperrt: HTTPS behält das bisherige Zertifikat), minimale TLS-Version 1.2, HTTP/2 |
| Reverse Proxy | vertrauenswürdige Proxys (IP-Bereiche), `X-Forwarded-*` oder `Forwarded` nach RFC 7239 nur von diesen (`security.forwarded_headers`), Beispielkonfigurationen für nginx, Caddy, IIS, Traefik (`docs/guide/reverse-proxy.md`) |
| Sicherheit | HSTS (an, Dauer), CSP, Cookie-Flags, Login-Ratenlimit |
| Sitzungen | Dauer, Leerlauf-Timeout |
| Passwörter | Mindestlänge (fest 12 Zeichen), 2FA-Pflicht und erlaubte Verfahren |
| Anmeldung | lokale Anmeldung an/aus, OIDC, SAML, LDAP/AD, Standardrolle neuer Benutzer |
| Mail (SMTP) | Server, Port, STARTTLS/TLS, Absender, Testmail senden |
| Darstellung | Standardsprache, Standardthema (hell, dunkel, System, Kontrast), Startseite, Logo und Name (Branding) |
| Daten | Datenbank (SQLite/PostgreSQL), Abfrage-Timeouts und Limits global, Abfrage-Cache, Aufbewahrung von Verlauf, Audit-Log und Nutzung |
| Betrieb | Log-Level und -Format (Text/JSON), Health (`/healthz`), Readiness (`/readyz`), Prometheus-Metriken (`/metrics`, standardmäßig aus, nur mit Token oder erlaubten Netzen; seit M6) |
| Plugins | Katalog an/aus mit Adresse, unsignierte Plugins erlauben (aus); die Pakete liegen im Datenordner (eigener Ordner: M8) |
| Updates | Prüfung auf neue Versionen (aus, opt-in), keine Telemetrie |
| Info | Version, Build, Lizenz (AGPL-3.0 mit Link zum Quellcode, wie die Lizenz es bei Netzwerknutzung verlangt), Systemstatus |

Aus der ursprünglichen Liste in M7 verschoben (Entscheidung des Inhabers zu M6): CORS,
Selbstregistrierung, Backup-Zeitplan und -Ziel. Erlaubte Einbettung (`frame-ancestors`, bis dahin
keine Einbettung), gleichzeitige Sitzungen, „Angemeldet bleiben“ und die Prüfung gegen bekannte
geleakte Passwörter kommen mit den übrigen Einstellungslücken in M8 (Entscheidung des Inhabers vom
6. November 2026, Abschnitt 12).

Jede Änderung in der UI landet im Audit-Log; Einstellungen mit mehreren abhängigen Feldern (SMTP,
OIDC, LDAP) haben einen expliziten Speichern-Knopf mit Verbindungstest, alle anderen gelten sofort
mit Rückgängig (Ausnahme nach `design/principles.md`, in `CLAUDE.md` festgehalten).

## 9. Technik

| Bereich | Wahl | Begründung |
|---|---|---|
| Server | Rust (axum, tokio, sqlx) | Ein natives Binary für Windows und Linux, Windows-Dienst ohne Zusatz, bekannter Stack aus Arcalo |
| Treiber | `mongodb` (offiziell), `neo4rs` (Bolt, auch Memgraph), `sqlx` (PostgreSQL, MySQL/MariaDB, SQLite), `tiberius` (SQL Server), HTTP-Client-Factory für API-Quellen (Prometheus, Elasticsearch, TigerGraph) | Native Typen bleiben erhalten (BSON, Bolt-Strukturen, SQL-Typen) |
| Eigene Daten | SQLite (Standard, ein Server), PostgreSQL (mehrere Kalzit-Server, HA) | Kein Pflicht-Datenbankserver für kleine Installationen |
| Frontend | React 19.3 mit React Compiler 1.0, TypeScript 7 (nativer Compiler), Vite 8 (Rolldown), TanStack Router und Query | Stand Oktober 2026; größtes Ökosystem für Panels und Plugin-Autoren, typsichere Routen |
| CSS | Eigene Tokens in modernem CSS: OKLCH-Farben, `light-dark()`, Cascade Layers, Container Queries, View Transitions, Popover-API und Anchor Positioning | Kein CSS-Framework nötig, Guard-Tests prüfen die Regeln |
| Werkzeuge | Biome (Format und Lint), Vitest 5, Playwright | Schnell, wenige Abhängigkeiten |
| HTTPS | rustls (kein OpenSSL, identisch auf Windows und Linux) | Keine Systembibliothek nötig |
| Zeitreihen | uPlot | Sehr schnell bei vielen Punkten |
| Graphen | Sigma.js + Graphology (WebGL); ForceAtlas2 für Netzwerke, für Hierarchien ein eigenes Schichten-Layout (Zyklen aufbrechen, Schichten nach längstem Pfad, Baryzentrum-Sortierung) im Layout-Worker | Zehntausende Knoten flüssig, keine zusätzliche Layout-Bibliothek im Start-Bundle; ELK (elkjs) ist seit M5 ein optionales Hierarchie-Layout, das erst bei Auswahl nachgeladen wird |
| Diagramme sonst | ECharts | Balken, Heatmaps, Verteilungen |
| Live-Daten | WebSocket; MongoDB Change Streams, sonst Polling | Push statt ständiges Neuladen |
| Plugin-Protokoll | gRPC (tonic/prost) über Named Pipe (Windows) bzw. Unix-Socket (Linux); das Protokoll wird mit protox (Protobuf-Compiler in Rust) übersetzt, kein protoc nötig | Plattformübergreifend, SDKs in mehreren Sprachen |

Dashboards werden als versioniertes JSON mit Schema-Version gespeichert; jede Version hat einen
Migrationsschritt. Jede Speicherung erzeugt eine Version (Verlauf, Wiederherstellen), Löschen geht
zuerst in den Papierkorb mit Rückgängig.

## 10. Design und Texte

- Guideline `design/principles.md` vollständig: Tokens, keine Akzentrahmen oder Glows für
  Zustände, neutraler Fokusring nur auf `:focus-visible`, keine farbigen Balken links, AA-Kontrast
  in hellem, dunklem und Kontrast-Thema (auch für Graph-Farben und Diagrammfüllungen: 3:1).
- Panels mit Tastatur bedienbar (Pfeiltasten im Dokumentbaum, Knotenauswahl im Graphen per Tab
  und Pfeil), F6 zwischen Regionen.
- UI auf Deutsch ("du") und Englisch über i18n-Kataloge, Glossar ab Tag 1
  (z. B. „Datenquelle“, „Panel“, „Dokument“, „Knoten“, „Kante“).
- Breiten: 900, 1280, 1920 px und Smartphone (Dashboards lesen unterwegs).

## 11. Tests und Qualität

| Ebene | Was |
|---|---|
| Unit | Result Envelope, Schema-Sampling (polymorphe Felder, Umlaute/Emoji in Feldnamen), Rechteauflösung, Dashboard-Migrationen |
| Integration | Jede Datenquelle gegen die echte Datenbank in Containern (MongoDB, Neo4j, Memgraph, PostgreSQL, MySQL, MariaDB, SQL Server, Prometheus, ...) (lokal und CI, Linux; Windows mit Dienst-Installationen oder Fakes). TigerGraph ist für den PR-Check zu groß (Image 2,5 GB komprimiert, Abfragen installieren dauert Minuten, kein Windows-Container): im PR-Check ein Fake, gegen die echte Community Edition (ohne Lizenz, läuft auf GitHub-Runnern) ein nächtlicher Linux-Job, auch manuell startbar |
| Contract | Plugin-Protokoll gegen ein Test-Plugin; abstürzende und hängende Plugins |
| E2E | Playwright gegen den Produktions-Build, auf Linux und Windows; Login einmal pro Lauf |
| Guard | Nur-Lesen-Regeln (Mongo `$out`/`$merge`, Cypher-Schreibklauseln, GSQL-Schreibanweisungen), CSS-Design-Regeln, ein HTTP-Client, i18n-Parität, Rechteprüfung an jeder Route |
| Budget | Deterministischer Datengenerator: 1 Mio. Dokumente, Graph mit 100.000 Knoten / 500.000 Kanten. Ziele z. B. Netzwerk-Panel 20.000 Knoten in < 1 s gezeichnet, Dokument-Explorer scrollt flüssig bei 10.000 Treffern |

Jeder Fix mit Test, der ohne den Fix fehlschlägt; keine übersprungenen Tests; CI-Rot hat Vorrang.

## 12. Meilensteine

1. **M0 Fundament**: Repository, `CLAUDE.md`, CI-Matrix Windows/Linux, Server-Gerüst mit HTTP und
   HTTPS (eigenes Zertifikat), Proxy-Unterstützung, Sicherheits-Header, Health/Readiness, eigene
   Datenbank mit Migrationen (SQLite/PostgreSQL), Ersteinrichtung, lokale Anmeldung,
   Design-Tokens, i18n, Guard-Tests.
2. **M1 Kern**: Organisationen, Teams, vollständiges Rollen- und Rechtesystem, Benutzerverwaltung,
   Server-Einstellungen in der UI, Audit-Log; Ordner und Dashboards mit Verlauf;
   Datenquellen-Verwaltung mit verschlüsselten Zugangsdaten; Query-API mit Result Envelope und
   Plugin-Schnittstelle (intern); PostgreSQL, MySQL/MariaDB, SQL Server, SQLite, Prometheus;
   Zeitreihe, Stat, Balken, Tabelle; Explore, berechnete Felder, Statistik, Export.
3. **M2 MongoDB nativ**: Treiber, Pipeline-Editor mit Stufen-Vorschau, Schema-Sampling,
   Dokument-Explorer, Schema-Panel, Feldverteilung, Projektionen, Change Streams;
   Elasticsearch/OpenSearch, CSV/JSON/HTTP-JSON; gespeicherte Auswertungen; Docker-Image
   (linux/amd64 und linux/arm64 auf ghcr.io, Compose-Beispiele mit SQLite und PostgreSQL; auf
   Wunsch des Owners aus M5 vorgezogen).
   **Stand: abgeschlossen (Oktober 2026, Version 0.2.0).** Dazu kamen Live-Aktualisierung über
   eine WebSocket-Verbindung (Change Streams bei MongoDB, sonst Abfrage im Intervall) und die
   Feldverteilung über das ganze Ergebnis in der Datenbank. Das Docker-Image ist aus M5 in M2
   gewandert. Die E2E-Tests in CI prüfen HTTP-JSON auf beiden Plattformen, MongoDB und
   OpenSearch unter Linux; unter Windows deckt diese die Checkliste der Release Notes ab, da
   Windows-Runner keine Linux-Container ausführen.
4. **M3 Graph nativ**: Neo4j und Memgraph über Bolt mit Cypher-Editor, TigerGraph über GSQL mit
   GSQL-Editor und Auswahl installierter Abfragen (Knoten- und Kantenmengen aus `PRINT`-Blöcken
   werden zum `graph`, Knoten-ID ist Typ plus ID, Kanten-IDs werden abgeleitet; Kanten erscheinen
   nur, wenn die Abfrage sie ausgibt; andere `PRINT`-Werte werden zum `frame`), Netzwerk-,
   Hierarchie- und Pfad-Panel, Explorer-Modus, Graph-Aggregationen, Variablen über Formen hinweg.
   **Stand: abgeschlossen (Oktober 2026, Version 0.3.0).** Enthalten: Neo4j, Memgraph und
   TigerGraph mit Cypher- und GSQL-Editor; Netzwerk-, Hierarchie- und Pfad-Panel mit
   Knotendetails, Mehrfachauswahl, Pins und pro Betrachter gespeicherter Ansicht; Explorer mit
   Schrittleiste, Rücknahme, Abbruch und „Als Abfrage in Explore öffnen“; Graph-Schritte (Zählen,
   Grad, Top N, gemeinsame Nachbarn, Graph zu Tabelle), bei Neo4j und Memgraph als Cypher in der
   Datenbank; Variablen über alle drei Formen (Klick auf Dokument, Zeile oder Knoten, Cypher- und
   GSQL-Parameter, Abfragevariablen aus Graphen und Dokumenten); dazu die neue Anmeldung und
   Ersteinrichtung mit Prüfung des Einrichtungscodes, Beispieldaten und mitgelieferter Hilfe.
   Die Hierarchie behält das eigene Schichten-Layout; ELK bleibt ein optionales Layout für M5.
   Der Explorer bleibt für TigerGraph-Quellen aus; seine Nachbarschaftsabfragen sind Cypher.
   TigerGraph prüft ein nächtlicher Lauf gegen die echte Community Edition (mit REST++-
   Authentifizierung, `queryreader` und typisierten Parametern installierter Abfragen); Test
   connection warnt bei REST++ ohne Authentifizierung. Neo4j und Memgraph laufen in den E2E-Tests
   unter Linux; unter Windows deckt sie die Checkliste der Release Notes ab.
5. **M4 Plugins und KI**: externe Plugin-Prozesse, Manifest, Signaturen, Katalog, Rust-SDK,
   Beispiel-Plugins (eine Datenquelle, ein Panel). Eingebaute KI-Funktionen über eine
   Anbieter-Schnittstelle: OpenAI und OpenAI-kompatible APIs, LiteLLM als Proxy, weitere Anbieter
   und lokale Modelle (z. B. Ollama, OpenAI-kompatible lokale Server); einfache Aufrufe (Abfrage
   erklären oder entwerfen, Ergebnis zusammenfassen) und agentenbasierte Abläufe, die mit Werkzeugen
   arbeiten (Datenquellen lesen, Explore-Schritte vorschlagen). KI ist standardmäßig aus: ein
   Schalter in den Server-Einstellungen schaltet alle KI-Funktionen ein oder aus, und ohne
   verbundenen Anbieter erscheinen keine KI-Knöpfe oder -Hinweise in der Oberfläche. KI fragt nur
   mit den Rechten des angemeldeten Benutzers ab, nur lesend; Schlüssel der Anbieter liegen
   verschlüsselt in der Datenbank wie die Geheimnisse von Datenquellen (Abschnitt 8,
   „Geheimnisse“).
   **Stand: abgeschlossen (Oktober 2026, Version 0.4.0).** Enthalten: Host für
   Datenquellen-Plugins (gRPC-Protokoll 1, Installation aus Datei mit allen Prüfungen, Signaturen
   und vertraute Schlüssel, Freigabe der Netzwerkziele, Prozesse mit Überwachung und Neustart),
   Sandbox auf Windows (eingeschränktes Token, Job Object, AppContainer ohne Netz) und Linux
   (Landlock, seccomp, Namespaces), Netzwerk nur über Kalzits Connector, Plugin-Seiten unter
   Verwaltung > Plugins und Sperre je Organisation, Rust-SDK mit `kalzit-plugin` zum Packen und
   Signieren, Panel-Plugins im abgeschotteten iframe mit Optionseditor aus dem Manifest, der
   signierte Katalog (standardmäßig aus) und die Beispiele „CSV and JSON over HTTP“ und „KPI
   tile“. KI: OpenAI-kompatibler und Anthropic-Client, Anbieter des Servers und der Organisation,
   ein Anbieter je Funktion, Angabe „Daten verlassen das eigene Netz“, Grenzen, Hinweis vor dem
   ersten Aufruf, Freigabe und ausgenommene Felder je Quelle, Erklären, Entwerfen und
   Zusammenfassen, „Fragen“ (Beta) mit Werkzeugen, Verlauf und Aufbewahrung, Audit jedes Aufrufs.
   Offen für M6: `Release`-Aufrufe an Plugins bei geänderten oder gelöschten Quellen; Kategorien
   über die Art hinaus im Katalog; der Schalter „Über Proxy laden“ des Katalog-Boards.

   Entscheidungen des Inhabers zur KI (27.10.2026), Architektur in `docs/ARCHITECTURE.md` („AI“),
   API in `docs/api/ai.md`:
   - M4 enthält alle KI-Funktionen. Reihenfolge: erst der Kern (Anbieter, Einstellungen, Grenzen,
     Audit, Status), dann einfache Aufrufe (Abfrage erklären oder entwerfen, Ergebnis
     zusammenfassen), danach der Agenten-Chat mit Werkzeugen.
   - Anbieter: ein OpenAI-kompatibler Client (OpenAI, LiteLLM, Ollama und andere lokale Server mit
     dieser API) und ein nativer Anthropic-Client (Messages API). Modelle sind frei einstellbar;
     Kalzit hat keine eingebaute Modellliste.
   - Anbieter werden serverweit eingerichtet (Server-Admin); eine Organisation kann mit eigenem
     Anbieter und Schlüssel übersteuern (Org-Admin, `settings:write`).
   - Grenzen pro Benutzer (Aufrufe und Tokens pro Tag, UTC) und pro Organisation (Tokens pro
     Kalendermonat), dazu gleichzeitige Aufrufe auf dem Server und pro Benutzer. Organisationen
     können die Grenzen nur senken und KI für ihre Mitglieder ausschalten. Angezeigt werden
     Tokens und Aufrufe, keine Kosten oder Währungen.
   - Chat-Verläufe werden pro Benutzer gespeichert, mit einstellbarer Aufbewahrung (Standard
     30 Tage, `ai.chat_retention_days`); eine Organisation kann eine kürzere Aufbewahrung
     wählen. Gespeichert werden sie mit „Fragen“; ein stündlicher Lauf löscht abgelaufene Chats.
   - Pro Datenquelle wird freigegeben, ob KI sie lesen darf (Standard: nein); das entscheidet,
     wer die Quelle bearbeiten darf. „Erklären“ und „Entwerfen“ lesen das Schema einer Quelle
     nur nach dieser Freigabe, sonst nur den eingegebenen Abfragetext.
   - Pro Datenquelle lassen sich Felder ausnehmen: Ihre Werte erreichen die KI nie, nur der
     Name. Das setzt ein gemeinsamer Helfer auf dem Server durch (`ai::redact`), den alle
     KI-Funktionen nutzen.
   - Vor dem ersten KI-Aufruf sieht jede Person einmal je Anbieter einen Hinweis, welche Daten
     wohin gehen; die Bestätigung wird gespeichert, vorher lehnt der Server KI-Aufrufe ab.
   - Die Oberfläche folgt dem freigegebenen Board `docs/design/blueprint/AI.dc.html`.
   - Basis-Adressen der Anbieter laufen durch dieselbe Ziel-Prüfung wie Datenquellen; Kalzit selbst
     ist als Ziel ausgeschlossen. Schlüssel liegen verschlüsselt wie die Geheimnisse von
     Datenquellen und erscheinen nie in Antworten, Logs oder im Audit-Log.
   - Jeder KI-Aufruf wird protokolliert (wer, Anbieter, Modell, Tokens, Zweck, Ergebnis), nie der
     Inhalt von Frage oder Antwort.
6. **M5 Betrieb**: OIDC, LDAP/AD, 2FA (TOTP, Passkeys), SMTP und Einladungen, ACME, Dienstkonten, Audit-Log, Windows-Dienst und MSI, deb/rpm,
   Backup und Wiederherstellung, HA mit PostgreSQL; InfluxDB, Loki, ClickHouse; ELK (elkjs) als
   optionales Hierarchie-Layout, nur bei Auswahl nachgeladen; SAML und SCIM; Abfrage-Cache auf dem
   Server (pro Abfrage, Variablen und Zeitbereich, mit Rechten im Schlüssel); Nutzungsstatistiken
   (welche Dashboards, Abfragen und Quellen wie oft und wie langsam).
   **Stand: abgeschlossen (Oktober 2026, Version 0.5.0; Betrieb, Cache und neue Quellen schon mit
   0.4.2).** Enthalten: Windows-Dienst mit MSI (Assistent auf Deutsch und Englisch, Selbst-Update
   nur mit `SELFUPDATE=1`), deb- und rpm-Pakete mit gehärteter systemd-Unit, HTTPS-Zertifikate
   über ACME (HTTP-01 und TLS-ALPN-01, Erneuerung ohne Neustart), der Abfrage-Cache auf dem Server
   (pro Person, mit Rechten im Schlüssel), ClickHouse über die HTTP-Schnittstelle, InfluxDB 1.x
   bis 3.x und Loki, ELK als optionales Hierarchie-Layout; OIDC, SAML 2.0 und LDAP/Active
   Directory mit Gruppenzuordnung und nächtlichem Abgleich, SCIM 2.0, Zwei-Faktor mit Passkeys,
   Authenticator-App und Wiederherstellungscodes, letzte Anmeldungen, Dienstkonten mit API-Tokens,
   Mailserver mit Einladungen und Passwort-Reset, mehrere Kalzit-Server auf einer
   PostgreSQL-Datenbank mit leitendem Server und der Seite Verwaltung > Instanzen, Nutzung je
   Dashboard, Panel und Datenquelle (nie je Person). Backup und Wiederherstellung: Kalzit sichert
   die SQLite-Datenbank vor jedem Update und mit „Jetzt sichern“ auf der Update-Seite; PostgreSQL
   sichert `pg_dump`. Die Anleitung dazu (`docs/guide/backup.md`) kam in M6, ein Backup-Zeitplan
   ist M7. Pakete für Linux arm64 kamen in M6 (Version 0.6.0); das native Protokoll von
   ClickHouse ist M7.
7. **M6 Feinschliff**: Ein Meilenstein nur zum Beheben und Polieren, ohne neue Funktionen: alle
   offenen Fehler und Review-Punkte, UI-Mängel aus den Durchgängen (z. B. überlappende Beschriftungen
   in Graphen, eigene Auswahllisten statt Browser-Standard), instabile Tests, Performance,
   Barrierefreiheit, Doku und Screenshots, ein vollständiger Durchgang nach
   `quality/perfection-pass.md` über alle Bereiche. Dazu gehört auch, was schon versprochen, aber nie
   gebaut wurde: Graph-Export (GraphML, JSON, Bild), Graph-Algorithmen der Datenbank (Neo4j GDS,
   Memgraph MAGE) nur lesend im Stream-Modus freischalten, Form je Label laut Graph-Board, aus den
   Server-Einstellungen (Abschnitt 8) der Unterpfad und `/metrics`. Außerdem
   die beiden Ausnahmen in `.cargo/audit.toml` entfernen (RUSTSEC-2023-0071 `rsa`,
   RUSTSEC-2026-0387 `crypto-bigint`, nur über webauthn-rs), sobald webauthn-rs auf Crates mit den
   Korrekturen wechselt, und dann auf die erste stabile 0.6-Version gehen.
8. **M7 Ausbau**: in Versionen 0.7.x je Bereich, Alerting zuerst (Entscheidung des Inhabers vom
   10. November 2026; Einzelheiten zum Alerting in Abschnitt 13):
   - 0.7.0 Alerting-Kern: Regeln, geplante Auswertung, Zustände mit „für“-Dauer, Mail und
     signierter Webhook, Stummschaltungen, Verlauf, Alert-Badge an Panels.
   - 0.7.1 Sicherheits-Patch für das Alerting aus 0.7.0.
   - 0.7.2 Alerting-Ausbau: Routing-Bäume, Gruppierung über Regeln hinweg, Eskalation, weitere
     Kanäle (Slack, Teams); Vorlagen für Nachrichten später.
   - Entscheidung des Inhabers vom 14. November 2026: M7 so schnell wie möglich, alle Bereiche
     parallel, in drei Versionen: 0.7.3 Sicherheits-Patch für 0.7.2; 0.7.4 Teilen, Provisioning
     und Grafana-Import, Berichte; 0.7.5 neue Quellen, restliche Server-Einstellungen, SDKs und
     App-Plugins. Die Punkte unten tragen ihre neue Version. Traces (Tempo, Jaeger) werden eine
     vierte native Form `trace` mit Wasserfall-Panel und ausdrücklichen Projektionen nach
     `frame` (Span-Tabelle) und `graph` (Service-Karte). PDF-Berichte zeichnet Kalzits eigener
     Renderer auf dem Server, ohne Browser, nah an der Oberfläche, nicht pixelgleich. Eine Version
     braucht drei grüne CI-Läufe auf ihrem Commit: Merge-Queue, Push und ein manueller Lauf.
   - 0.7.3 Sicherheits-Patch für das Alerting aus 0.7.2 (Befunde der beiden Reviews).
   - 0.7.4 Teilen: Freigabe-Links und Snapshots (eigenes Recht für öffentliche Links).
     Entscheidungen des Inhabers vom 14. November 2026 (Board `Sharing.dc.html`): Teilen in der
     Organisation bleibt `dashboards:share` und kopiert einen Link mit Zeitraum und Variablen, der
     Anmeldung und normales Leserecht verlangt. Öffentlich (für Menschen ohne Konto) gibt es
     öffentliche Live-Links und öffentliche Snapshots; beide brauchen das neue Recht
     `dashboards:public` (Vorgabe Admin und Eigentümer der Organisation, eigene Rollen können es
     bekommen) und eine Server-Einstellung, die anfangs aus ist; eine Organisation kann sie nur
     ausschalten, nie einschalten, wenn der Server sie aus hat. Öffentliche Live-Links führen nur
     die gespeicherten Panel-Abfragen des Dashboards aus und prüfen bei jeder Anfrage die
     aktuellen Rechte der Person, die den Link erstellt hat; der Link geht nicht mehr, sobald sie
     Lese- oder Abfragerecht oder `dashboards:public` verliert, die Organisation verlässt oder
     der Schalter aus ist. Besucher ändern nur den Zeitraum, innerhalb eines größten Zeitfensters
     am Link; Variablen sind auf die geteilten Werte festgelegt. Jeder öffentliche Link und jeder
     Snapshot hat einen Pflicht-Ablauf (Vorgabe 30 Tage, Höchstwert setzt die Verwaltung, Vorgabe
     1 Jahr), lässt sich jederzeit zurückziehen und hat einen Aufrufzähler ohne Daten über
     Besucher; Erstellen und Zurückziehen stehen im Audit-Log. Snapshots frieren die
     Panel-Ergebnisse beim Erstellen ein und speichern sie in Kalzits eigener Datenbank in ihrer
     Form (`frame`, `documents`, `graph`), mit einer Größengrenze je Snapshot (Vorschlag 10 MB,
     von der Verwaltung einstellbar); sie sind intern (Mitglieder der Organisation mit Leserecht
     auf das Quell-Dashboard) oder öffentlich (braucht `dashboards:public`), mit denselben Regeln
     zum Ablauf. Das Board ist seit dem 14. November 2026 freigegeben, mit diesen Festlegungen:
     Besucher sehen in jedem Fall (abgelaufen, zurückgezogen, ausgesetzt, unbekannt) nur „Dieser
     Link ist nicht verfügbar.“; Status und Grund sehen Admins und die Person selbst unter
     Verwaltung > Freigaben und Konto > Meine Freigaben. Ein Link ohne Rechte, bei
     ausgeschaltetem Schalter oder nach dem Austritt der Person ist ausgesetzt und geht wieder,
     wenn Recht oder Schalter zurückkommen, bis zum Ablauf. Das Zeitfenster ist ein Zeitraum
     innerhalb der letzten N Tage (Vorgabe 7). Der Ablauf lässt sich bis zum Höchstwert ab heute
     ändern; Zurückziehen ist endgültig und steht der Person selbst und Organisations-Admins zu.
     Snapshots in der Organisation brauchen `dashboards:share`; Daten werden 30 Tage nach dem
     Ablauf gelöscht. Öffentliche Seiten zeigen keine Datenquellen, keinen Abfragetext und keine
     Fehlertexte. Namen: Verwaltung > Teilen (Server), Verwaltung > Freigaben (Organisation),
     Konto > Meine Freigaben.
   - 0.7.4 Provisioning als Code (Git mit Kommandozeile: Dashboards, Quellen, Rollen und
     Alert-Regeln als Dateien) und Import von Grafana-Dashboards (soweit sinnvoll).
   - 0.7.4 Berichte: geplante PDF- und CSV-Berichte per Mail.
   - 0.7.5 Neue Quellen: Graphite, Redis, Oracle, Traces (Tempo, Jaeger), weitere Graph-Quellen
     (ArangoDB, Gremlin) und Dokument-Quellen (Couchbase), Data-Warehouses (BigQuery, Snowflake,
     Databricks; getestet gegen aufgezeichnete Antworten, dazu ein optionaler nächtlicher Lauf mit
     Zugangsdaten aus einer GitHub-Umgebung), das native Protokoll von ClickHouse.
   - 0.7.5 Server-Einstellungen aus Abschnitt 8: CORS, Selbstregistrierung, Backup-Zeitplan und
     -Ziel; dazu die SDKs für TypeScript/Node und Go und App-Plugins (Abschnitt 7).
9. **M8 Analyse-Tiefe**: Aus dem Abgleich mit Grafana und Graph-Werkzeugen (Oktober 2026), aus M7
   herausgelöst:
   - Analyse und Explore: zweite Runde des Schritt-Katalogs, tieferes Explore (Verlauf, Vergleich,
     geteilte Ansichten), tiefere Variablen (siehe Einstellungslücken unten), Dashboard-Tabs und
     Regeln zum Ein- und Ausblenden, XY- und Karten-Panel (GeoJSON), Prognose- und
     Ausreißer-Schritte, Drill-down ohne Abfrage je Ergebnisform.
   - Graph-Analyse zuerst (Entscheidung des Inhabers vom 20.11.2026, Ziel in Abschnitt 15):
     Stufen 0.8.1 bis 0.8.4, dann 0.8.5 als TigerGraph-Patch (Entscheidung des Inhabers vom
     06.12.2026), 0.8.6 als Feinschliff der ganzen Oberfläche (Entscheidung des Inhabers vom
     30.11.2026; veröffentlicht), danach 0.8.7 mit den Netzwerkprofilen und der Graph-Stufe
     Größe und Tempo und 0.8.8 mit Graph-Alerts und KI; die übrigen Punkte von M8 folgen ab
     0.8.9 oder laufen nebenher.
   - KI: ein MCP-Server, über den andere KI-Werkzeuge Kalzit mit den Rechten einer Person nur lesend
     nutzen.
   - Performance und Tempo: gemessene Beschleunigung über die Performance-Prüfung in M6 hinaus:
     Startzeit und Größe der Binärdatei, erste Darstellung und Bundle-Größe der Oberfläche, Laden
     von Dashboards mit vielen Panels (parallele Abfragen, Ergebnisse als Stream), große Ergebnisse
     (virtualisierte Tabellen und Dokumentbäume, Graph-Darstellung über 20.000 Knoten mit
     Detailstufen, für Graphen in 0.8.7), Abfrage-Cache pro Panel mit TTL, Speicher und CPU des
     Servers unter Last; dazu eine Benchmark-Suite in der CI, die bei Verschlechterungen
     fehlschlägt.
   - Nachzügler aus M6: Erweiterungen aus den Reviews in M6, die keine Fehlerbehebungen sind: Liste
     „Letzte Anmeldungen“ (2FA-Board Frame 4A), erneute Anmeldung beim Anbieter (`max_age`) vor dem
     Einrichten des ersten zweiten Faktors, „Mehr laden“ auch in gespeicherten Analysen und in der
     Vorschau des Panel-Editors,
     Audit-Eintrag und Hinweis bei wiederholt falschem Passwort innerhalb einer Sitzung,
     einstellbare Aufbewahrung des Papierkorbs für Datenquellen (bisher fest 30 Tage) und eine
     Einstellung für den Plugin-Ordner (bisher fest im Datenordner).
   - Anmeldeseiten, in 0.8.2 (Entscheidung des Inhabers vom 27.11.2026; zuvor zum Abschluss von
     M8 geplant, Entscheidung vom 23.11.2026): die Schritte 2
     und 3 aus dem Board `Auth.dc.html` (Schritt 1 ist mit #378 umgesetzt). Schritt 2: das Bild im
     Panel als „Doppelbrechung“ (Tabelle, Dokument und Graph doppelt im Kristall, still; ein Licht
     über die Kanten nach gelungener Anmeldung), Bewegung, erzwungene Farben, Fehlerseite im
     Rahmen und der Schalter `signin.backdrop` unter Verwaltung > Darstellung. Schritt 3 (Server):
     „Mit Passkey anmelden“ auf der ersten Seite mit Vorschlag im Adressfeld, und bei „Geteilter
     oder fremder Computer“ endet die Sitzung beim Schließen des Browsers, spätestens nach 12
     Stunden.
   - Einstellungslücken (Entscheidung des Inhabers vom 6. November 2026): Optionen, die übliche
     Dashboard-Plattformen haben und Kalzit noch fehlen. Eigene Beschreibung und eigener Entwurf;
     die Einzelheiten werden vor dem Bau gegen öffentliche Dokumentation geprüft, ohne fremden
     Code oder fremde Begriffe zu übernehmen:
     - Variablen: voneinander abhängige Variablen, Neuladen bei geändertem Zeitraum, Option „Alle“
       mit eigenem Wert dafür, Sortierung, Filtern der Werte mit regulärem Ausdruck; Ad-hoc-Filter
       und eine Variable, die die Datenquelle wählt.
     - Dashboard-Darstellung, gespeichert je Dashboard: Zeitauswahl, Variablenleiste und Links
       ausblenden, nur lesbar markieren, Beschreibung.
     - Abfrage-Optionen je Panel: höchste Zahl der Datenpunkte, kleinstes Intervall, eigene
       Cache-Dauer.
     - Benutzerverwaltung des Servers: Detailseite einer Person mit ihren Organisationen und der
       Rolle je Organisation, Abmelden auf allen Geräten erzwingen, Person löschen, Organisation
       löschen.
     - Passwort- und Sitzungsregeln: einstellbare Mindestlänge, Prüfung gegen bekannte geleakte
       Passwörter, Zahl gleichzeitiger Sitzungen, „Angemeldet bleiben“.
     - Sicherheits-Header: erlaubte Einbettung, eigene CSP, Cookie-Flags, HSTS mit Preload.
     - Kontingente je Organisation und Person.
     - Vorgaben je Organisation und Team: Standardthema, Sprache, Start-Dashboard, Zeitzone des
       Teams.
     - Annotationen: ausblenden, nur auf gewählten Panels, Abfrage nach Tags, Zuordnung der Felder.
     - Dashboard-Links: als Auswahlliste, Zeitraum und Variablen mitnehmen, Tooltip, Icon.
     - Log-Dateien: Rotation und Filter.

     Freigabe-Links und Snapshots bleiben in M7.

     Grafana-Abgleich (Entscheidungen des Inhabers vom 23. und 24.11.2026): Der erste Abgleich
     am laufenden System lief am 24.11.2026 (Grafana neben Kalzit mit denselben Quellen und
     Beispieldaten, Bereich für Bereich: Funktion vorhanden, anders oder fehlend, Grafanas Name
     neben Kalzits Name). Seine Befunde werden als Parity-Programm vor dem Rest von M8 behoben,
     auch vor den weiteren Graph-Stufen, in drei Wellen:
     - Welle 1, ohne Board: Hänger und Fehlverhalten im Bearbeiten-Modus, Diagrammgrößen und
       Seitenaufbau, Treue des Grafana-Imports, SQL-Zeitmakros, der Intervall-Variablen-Fehler
       und die Details der Datenquellen.
     - Welle 2, nach einem gemeinsamen Board "Parity: Editor-Ergänzungen": fehlende Optionen in
       den vorhandenen Editoren (Achsen, Legende und Tooltip der Zeitreihe, Feldkonfiguration,
       Variablen, Transformationen als Schritte, Tabellenfuß).
     - Welle 3, je Panel nach eigenem Board: Logs (auch die Log-Ansicht in Explore), XY-Diagramm,
       Karte und Trend; XY-Diagramm und Karte sind das XY- und Karten-Panel von oben. Nicht
       geplant: Candlestick, Canvas, Flame graph und News.

     Die offenen M8-PRs werden daneben weiter gemergt. Nach dem Parity-Programm und einem
     Durchgang durch alle Bildschirme folgt ein zweiter Abgleich am laufenden System, auch für
     die beim ersten Mal nicht geprüften Bereiche (Alerting, Verwaltung, Variablen- und
     Annotationseditor, Bibliotheks-Panels, Playlists, Prometheus und SQL in Explore,
     Tastenkürzel, helles Thema). Es gilt der
     Clean-Room-Grundsatz: verglichen werden Verhalten und Funktionen, kein Code, Name oder Logo
     von Grafana im Produkt, und die nativen Datenformen bleiben.
10. **M9 Plugin-Store**: Community-Store für Plugins: Website-Bereich mit allen Plugins
    (Beschreibung, Screenshots, Versionen, Herausgeber-Schlüssel), Einreichung durch
    Community-Entwickler über ein eigenes Repository, Prüfung und Signatur der Einreichungen,
    Rücknahmen; der signierte Katalog dort ist die Quelle für den Katalog in Kalzit (M4). Die
    Store-Seiten der Website bleiben bis M9 verborgen. Der Komponenten-Baukasten erscheint als
    Paket `@kalzit/ui` (Button, Field, Select, Menu, List und Row, Card, Badge, Notice, Dialog
    und weitere, mit den Design-Tokens und Themen), damit App-Plugins in ihrem abgeschirmten
    iframe wie Kalzit selbst aussehen; die Oberfläche entsteht von jetzt an nur noch aus
    Baukasten-Komponenten (Entscheidung des Inhabers vom 05.12.2026).
    Seit dem 08.12.2026 (Entscheidung des Inhabers) wird daraus ein eigener Dienst unter
    `plugins.kalzit.dev` im Stil von Modrinth oder CurseForge: Anmeldung mit GitHub, Plugin-Seiten
    mit Versionen, Änderungen, Bildern und Verträglichkeit, Hochladen, Suche, Downloads mit
    Zählern, Herausgeber-Seiten, Prüfwarteschlange, Meldungen und eine API für Kalzit. Der
    signierte Katalog bleibt der Vertrauensanker, Kalzit bleibt ohne den Dienst voll benutzbar.
    Konzept mit Recherche, Sicherheitsmodell, Architektur und Phasen: `docs/plugins/platform.md`;
    Board `docs/design/blueprint/PluginPlatform.dc.html`. Vom Inhaber am 08.12.2026 mit allen
    Empfehlungen freigegeben (D1 bis D22): eigener Rust-Dienst vor dem Git-Register als
    öffentlichem Protokoll, Kalzits eingebaute Schlüssel als Offline-Wurzel für Katalog- und
    Prüf-Schlüssel, Gegenzeichnung jeder von Menschen geprüften Version, Build-Nachweis und
    OSI-Lizenz Pflicht, SDKs und `@kalzit/ui` unter Apache-2.0, keine bezahlten Plugins,
    anonyme Download-Zähler, Katalog in Kalzit weiter standardmäßig aus.
11. **M10 Icon-Satz**: Kalzits eigener, animierter Icon-Satz in der Sprache „Facette“ (Board in
    PR #361, vom Inhaber am 21.11.2026 freigegeben). Vorgezogen: die
    statischen Zeichnungen und danach die Bewegung je Bereich laufen schon neben M8.
12. **M11 Mehrmodell, eigene Daten und Zabbix** (Entscheidung des Inhabers vom 21.11.2026; kein eigenes
    Datenbanksystem; Abfragen bleiben gegenüber jeder Quelle nur lesend):
    - Mehrmodell-Quellen nativ: eine Abfrage liefert je nach Inhalt genau eine Form, `frame`,
      `documents` oder `graph` (Abschnitt 1), ohne Umweg über Tabellen. ArangoDB (seit 0.7.4
      angebunden) liefert heute `graph` oder `documents`; neu liefert ein Ergebnis aus einfachen
      Werten ein `frame`. Neu kommen SurrealDB und PostgreSQL mit der Erweiterung Apache AGE
      (Cypher im SQL, Graph neben Tabellen und `jsonb`-Dokumenten). Für jede Quelle gelten die
      bestehenden Regeln: nur lesend mit einem konkreten Mechanismus je Quelle (für AGE eine
      lesende Transaktion und eine Prüfung des eingebetteten Cypher, denn Cypher im SQL kann
      schreiben), serverseitige Prüfung, Grenzen, gleiche Schritte auf allen drei Wegen. Die
      Quellen kommen beim Bau in die Tabelle in Abschnitt 3.
    - Eigener Datenspeicher für Dateien, aufbauend auf der eingebauten Datei-Quelle (M2: CSV, JSON
      und NDJSON aus vom Admin erlaubten Ordnern, gleiche Leser): neu sind das Hochladen in Kalzit,
      GraphML als Graph, Ersetzen und Versionen. Tabellen bleiben Tabellen, JSON bleibt Dokument,
      GraphML bleibt Graph. Die Dateien sind Kalzits eigene Daten, keine fremde Quelle: lokal
      gespeichert, offline nutzbar, mit Rechten je Organisation und Prüfung auf dem Server bei
      jeder Anfrage, Größengrenzen, in Sicherungen enthalten. Abfragen darauf bleiben nur lesend,
      Betrachter führen nur gespeicherte Abfragen aus, und ein Upload erreicht nie Dateien außerhalb
      des Speichers (Kalzits übrige Daten bleiben gesperrt). Intern ein einfacher Speicher, kein
      Datenbankprodukt.
    - Vollständige Zabbix-Unterstützung (Entscheidung des Inhabers vom 25.11.2026): eine Quelle für
      Zabbix über dessen API (JSON-RPC mit API-Token; nur lesende Methoden, `*.get` und
      `apiinfo.version`, alles andere wird serverseitig abgelehnt; Kalzits Rechte gelten zusätzlich
      zu denen des Tokens). Jede Antwort behält ihre Form: Verlauf und Trends numerischer Items als
      `frame`, Text- und Log-Verläufe, Probleme, Ereignisse und Host-Inventar als `documents`,
      Netzwerkkarten und Trigger-Abhängigkeiten als `graph`. Auswahl über Hostgruppe, Host, Item und
      Tag (mit Mustern und Variablen), Annotationen aus Ereignissen, Alert-Regeln auf Items und
      Probleme. Der Grafana-Import übernimmt Panels des Zabbix-Plugins für Grafana mit Notizen;
      Anwendungsfilter älterer Panels werden als Tag-Filter übernommen oder mit Hinweis
      ausgelassen. Unterstützt werden die aktuellen LTS-Versionen von Zabbix; getestet gegen
      aufgezeichnete Antworten und einen Zabbix-Container in der CI. Die Quelle kommt beim Bau in
      die Tabelle in Abschnitt 3. Die kleine Zabbix-Quelle (Art `zabbix`, 0.8.6, siehe "Kleine
      Zabbix-Quelle") ist der leichte erste Schritt dazu: M11 erweitert dieselbe Art und denselben
      Client (`datasources::zabbix::rpc`) um weitere lesende Methoden, statt eine zweite Quelle
      anzulegen.
    - Board vor dem Bau; die Reihenfolge der drei Teile entscheidet der Inhaber zu Beginn von M11.

Jeder Meilenstein endet mit grüner CI auf beiden Plattformen, Doku-Seiten zu jeder neuen Funktion
und einem Durchgang nach `quality/perfection-pass.md`.

## 13. Alerting (M7)

Entscheidungen des Inhabers vom 10. November 2026; die Oberfläche folgt dem Board
`docs/design/blueprint/Alerting.dc.html`, das vor dem Bau freigegeben wird. Alerting ist die
erste Version von M7 (0.7.0, Kern); Routing, Gruppierung und Eskalation folgen in 0.7.2.

**Grundidee**: Eine Alert-Regel ist eine gespeicherte Abfrage, ein expliziter Reduzier-Schritt und
eine Bedingung. Alle drei stehen als sichtbare Schritte in der Regel, wie die Schritte in Explore.
Die Abfrage behält ihre native Form (`frame`, `documents`, `graph`); der Reduzier-Schritt ist
formgerecht und macht aus dem Ergebnis eine Zahl je Instanz. Es gibt keine implizite Umwandlung:
Wer aus Dokumenten eine Zeitreihe braucht, setzt davor einen sichtbaren Schritt wie `toFrame`
(Entscheidung 13 in Abschnitt 14).

### Regel und Reduzier-Schritt

- **Abfrage**: Datenquelle, Abfragetext in der Sprache der Quelle, die sichtbaren Schritte davor
  (optional) und ein relativer Zeitraum (z. B. „letzte 10 Minuten“), der `$__timeFilter` und
  `$__interval` füllt. Variablen haben feste Werte, die in der Regel stehen. Eine Regel entsteht
  neu, aus einem Panel („Alert-Regel erstellen“ im Panel-Menü) oder aus einer gespeicherten
  Auswertung. Sie hält eine eigene Kopie der Abfrage; der Bezug zum Panel bleibt für das Badge
  erhalten, ändert sich das Panel, zeigt die Regel einen Hinweis mit „Abfrage übernehmen“.
- **Reduzieren, je Form**:
  - `frame`: je Serie (jedes Zahlenfeld mit seinen Labels; bei langen Tabellen je
    Label-Kombination) eine der Funktionen `last`, `min`, `max`, `mean`, `sum`, `count`. `last`
    nimmt den Wert mit dem jüngsten Zeitstempel, ohne Zeitfeld die letzte Zeile. Jede Serie wird
    eine eigene Instanz mit ihren Labels.
  - `documents`: Anzahl der Dokumente im Ergebnis (welche passen, entscheidet die Abfrage) oder
    ein Feldwert über einen Pfad (`$.queue.depth`) mit `first`, `min`, `max`, `mean`, `sum`.
    Dokumente ohne das Feld zählen nicht mit und werden in der Vorschau genannt; ein Feld mit
    Text statt Zahl ergibt den Zustand Fehler, nie eine stille Umwandlung. Eine Instanz je Regel.
  - `graph`: Anzahl der Knoten, Kanten oder Pfade, optional auf ein Label bzw. einen Kantentyp
    beschränkt. Eine Instanz je Regel.
- **Bedingung**: `>`, `>=`, `<`, `<=`, `=`, `≠`, „außerhalb von“ und „innerhalb von“ (zwei
  Grenzen) gegen feste Zahlen.
- **Weiteres je Regel**: Intervall (Standard 1 Minute), „für“-Dauer (Standard 0, also sofort),
  Verhalten bei keinen Daten (Zustand „Keine Daten“, OK oder Feuert) und bei Fehlern (Zustand
  „Fehler“ oder letzten Zustand halten), Labels (Schlüssel und Wert, z. B. `team=lager`),
  Kontaktpunkte (bis zu 5), Erinnerung bei anhaltendem Feuern (Standard 4 Stunden, aus möglich),
  Beschreibung und optional ein Link zu einer Anleitung. Eine Regel lässt sich pausieren.
- **Vorschau**: Im Editor zeigt „Jetzt auswerten“ das Ergebnis jedes Schritts in seiner Form (Serien
  mit reduziertem Wert, Dokumente mit Anzahl bzw. Feldwerten, Graph mit Zählung) und den Zustand,
  den jede Instanz jetzt hätte. Die Vorschau läuft mit den Rechten der bearbeitenden Person, nicht
  mit der Dienstidentität.

### Datenmodell

| Tabelle | Inhalt |
|---|---|
| `alert_rules` | Organisation, Name, Beschreibung, Datenquelle, Abfrage und Schritte (JSON in der Sprache der Quelle), Zeitraum, Reduzieren und Bedingung (JSON mit `shape`), Intervall, „für“-Dauer, Verhalten bei keinen Daten und Fehlern, Labels, Erinnerung, pausiert, optional Dashboard und Panel, Version, erstellt und geändert von und wann |
| `alert_rule_contact_points` | Regel zu Kontaktpunkt (n:m) |
| `alert_instances` | Regel, Fingerprint (SHA-256 aus Regel-ID und sortierten Labels), Labels, Zustand, seit wann, Beginn von „ausstehend“, letzte Auswertung mit Wert oder Fehlertext, letzte Benachrichtigung mit Zustand |
| `alert_history` | Zustandswechsel je Instanz: von, nach, Wert, Zeitpunkt, ggf. Stummschaltung; dazu Zustellungen (Kontaktpunkt, Art, Versuch, Ergebnis) |
| `alert_contact_points` | Organisation, Name, Art (`mail`, `webhook`), Einstellungen (Empfänger und Sprache bzw. URL), Geheimnis verschlüsselt wie die Geheimnisse von Datenquellen (Abschnitt 8), letzter Zustellstatus |
| `alert_silences` | Organisation, Label-Bedingungen, Beginn, Ende, Kommentar, erstellt von, vorzeitig beendet von |
| `datasources.alerting_enabled` | Freigabe für Alerting je Quelle (Standard: aus) |

Jede Organisation hat eine **Dienstidentität „Alerting“** (ein Dienstkonto der Art `alerting`, ohne
Tokens, nicht löschbar, nicht anmeldbar). Ihre Rechte sind fest: `datasources:query`, nur auf
Quellen mit Alerting-Freigabe. Die geplante Auswertung läuft immer mit ihr, nie mit den Rechten
der Person, die die Regel angelegt hat; so hängt eine Regel nicht an einem Konto, das gesperrt
oder entfernt wird.

### Auswertung

- **Planer**: ein Job nur auf dem leitenden Server (`cluster::spawn_job`, wie `mail:cleanup`).
  Jede Regel hat einen festen Versatz innerhalb ihres Intervalls (aus der Regel-ID abgeleitet),
  damit nicht alle Regeln zur vollen Minute laufen. Wechselt die Leitung, übernimmt der neue
  leitende Server ab dem nächsten Takt.
- **Intervalle**: kleinstes Intervall 30 Sekunden (Server-Einstellung `alerting.min_interval`),
  „für“-Dauer ein Vielfaches des Intervalls, höchstens 24 Stunden.
- **Gleichzeitigkeit**: höchstens 8 Auswertungen auf dem Server, 4 je Organisation und 2 je
  Datenquelle gleichzeitig (einstellbar). Organisationen kommen reihum dran, damit eine
  Organisation mit vielen Regeln die anderen nicht aufhält. Ist eine Regel beim nächsten Takt
  noch nicht dran gewesen, wird der Takt übersprungen, nicht nachgeholt; das zählt eine Metrik
  und steht in der Regel („2 Auswertungen ausgelassen“).
- **Zeitlimit**: je Auswertung das kleinere aus dem Zeitlimit der Quelle, dem Intervall und
  `alerting.evaluation_timeout` (Standard 30 Sekunden). Überschreiten ergibt den Zustand Fehler.
  Die Grenzen der Quelle (Zeilen, Dokumente, Knoten, Bytes) gelten unverändert.
- **Abfrage-Cache**: Auswertungen lesen nie aus dem Cache und schreiben nicht hinein.
- **Neustart**: Zustand, Beginn von „ausstehend“ und letzte Benachrichtigung jeder Instanz stehen
  in der Datenbank. Nach dem Start geht es mit dem nächsten Takt weiter; eine laufende „für“-Dauer
  zählt ab dem gespeicherten Beginn weiter, war der Server länger aus als die „für“-Dauer, wird
  nach der ersten Auswertung entschieden. Bereits gemeldetes Feuern wird nicht erneut gemeldet,
  nur bei Fälligkeit der Erinnerung.
- **Mehrere Organisationen**: Regeln, Kontaktpunkte, Stummschaltungen und Verlauf gehören je zu
  einer Organisation; eine Regel kann nur Quellen und Kontaktpunkte ihrer Organisation nutzen.
  Der Server-Admin kann Alerting für den Server ausschalten, ein Organisations-Admin für die
  Organisation (Regeln bleiben erhalten, werden aber nicht ausgewertet).

### Zustände

| Zustand | Bedeutung |
|---|---|
| OK | Bedingung nicht erfüllt |
| Ausstehend | Bedingung erfüllt, „für“-Dauer läuft noch |
| Feuert | Bedingung länger als die „für“-Dauer erfüllt |
| Keine Daten | `frame` ohne eine einzige Serie oder ein Feldwert, der in allen Dokumenten fehlt; eine Anzahl von 0 Dokumenten, Knoten, Kanten oder Pfaden ist ein Wert, keine fehlenden Daten |
| Fehler | Abfrage fehlgeschlagen, Zeitlimit, Quelle nicht freigegeben oder Wert keine Zahl |

- OK → Ausstehend, sobald die Bedingung erfüllt ist; Ausstehend → Feuert nach der „für“-Dauer;
  Ausstehend → OK ohne Meldung, wenn die Bedingung vorher endet. Mit „für“ = 0 geht es direkt
  von OK zu Feuert.
- Feuert → OK meldet „Behoben“. Keine Daten und Fehler laufen ebenfalls über die „für“-Dauer und
  werden wie Feuern gemeldet, mit eigenem Betreff; ist für die Regel „OK“ oder „letzten Zustand
  halten“ gewählt, entsteht kein eigener Zustand.
- Eine Serie, die in drei Auswertungen nacheinander fehlt, wird als Instanz beendet (Behoben mit
  dem Hinweis „Serie nicht mehr vorhanden“).
- Pausierte Regeln haben keine Instanzen; beim Fortsetzen beginnt alles bei OK.
- Die Farben der Zustände folgen den Tokens (`--danger` Feuert, `--warn` Ausstehend und Fehler,
  `--ok` OK, neutral Keine Daten und Stumm), immer zusammen mit Text, nie nur als Farbe.

### Benachrichtigungen

- **Inhalt**: Betreff „[Feuert] Regelname · Organisation“ (bzw. Behoben, Keine Daten, Fehler,
  Erinnerung); Zustand und seit wann, je Instanz die Labels, der reduzierte Wert und die Bedingung
  („Lager-API p95 = 1,84 s, Bedingung > 1,5 s“), Beschreibung und Anleitungslink der Regel, Links zu
  Regel, Panel und „Stummschalten“. Keine Zeilen, Dokumente oder Knoten aus dem Ergebnis, nur die
  reduzierten Werte. Sprache je Kontaktpunkt (Deutsch oder Englisch).
- **Eine Nachricht je Regel und Auswertung** mit allen Instanzen, die sich in dieser Auswertung
  geändert haben; Gruppierung über Regeln hinweg kommt in 0.7.2.
- **Deduplizierung**: Gesendet wird nur bei einem Zustandswechsel, der gemeldet wird, und bei
  fälliger Erinnerung. Schlüssel ist (Fingerprint, Kontaktpunkt, Zustand, Beginn des Zustands,
  Nummer der Erinnerung; 0 für den Wechsel selbst), bei „Behoben“ mit dem Beginn des behobenen
  Zustands; ein zweiter Versand mit demselben Schlüssel wird nicht ausgelöst, auch nicht nach einem
  Neustart oder Wechsel der Leitung. Stummgeschaltete Instanzen werden ausgewertet und stehen im
  Verlauf, aber nicht gesendet; endet die Stummschaltung bei weiterhin feuernder Instanz, wird
  einmal gemeldet, ebenso ein während der Stummschaltung Behoben einer gemeldeten Instanz.
- **Zustellung**: im Hintergrund, bis zu 3 Versuche (sofort, nach 10 Sekunden, nach 1 Minute),
  10 Sekunden Zeitlimit je Versuch (Mail: 10 Sekunden je Empfänger, höchstens 1 Minute je
  Versuch). Webhooks gehen über den Ausgangs-Proxy, wenn einer eingerichtet ist. Das Ergebnis jedes Versuchs steht im Verlauf und am
  Kontaktpunkt („Letzte Zustellung fehlgeschlagen: 503“).
- **Mail**: über den Mailserver aus Verwaltung > E-Mail (Abschnitt 8); ohne Mailserver lässt sich
  kein Mail-Kontaktpunkt anlegen. Bis zu 20 Empfänger je Kontaktpunkt. Text und HTML.
- **Webhook**: `POST` mit JSON (`Content-Type: application/json`, höchstens 256 KB), Nutzlast mit
  `version: 1`, Organisation, Regel, Zustand, Instanzen mit Labels und Werten, Links. Die URL läuft
  durch dieselbe Ziel-Prüfung wie Datenquellen (private Netze erlaubt, Kalzit selbst und
  Metadaten-Adressen nie), Weiterleitungen werden nicht verfolgt. `http://` geht mit Hinweis.
- **Webhook-Signatur**: Kalzit erzeugt je Kontaktpunkt ein Geheimnis (32 Byte, einmal angezeigt,
  danach nur „Neu erzeugen“). Header `Kalzit-Signature: t=<Unix-Sekunden>,v1=<hex>` mit
  HMAC-SHA256 über `<t>.<Rohtext der Nutzlast>`; dazu `Kalzit-Delivery` (eindeutig je Nachricht,
  bleibt bei Wiederholungen gleich) und `Kalzit-Event` (`firing`, `resolved`, `no_data`, `error`,
  `reminder`, `test`). Empfänger sollen Zeitstempel älter als 5 Minuten ablehnen. Nach dem
  Neuerzeugen gilt das alte Geheimnis 24 Stunden weiter; in der Zeit trägt der Header zwei
  `v1`-Werte. Die Anleitung bekommt Prüfbeispiele.
- **Kontaktpunkte verwalten** nur Organisations-Admins (`alerts:contacts`, siehe „Rechte und
  Audit“); Bearbeiter sehen sie ohne Bearbeiten und wählen sie in der Regel aus.
- **Testsenden** an jedem Kontaktpunkt mit Beispielinhalt (`Kalzit-Event: test`), höchstens
  5 je Minute und Kontaktpunkt.

### Stummschaltungen

- Label-Bedingungen (`=`, `≠`, `=~` mit regulärem Ausdruck in linearer Laufzeit), alle müssen
  passen; dazu Beginn, Ende (höchstens 90 Tage) und ein Pflichtkommentar. Anlegen frei oder aus
  einer Instanz (Bedingungen vorausgefüllt mit Regel und Labels) mit Dauer 1 Stunde, 4 Stunden,
  1 Tag oder bis zu einem Zeitpunkt. Vor dem Speichern zeigt die Seite, welche Instanzen jetzt
  betroffen sind.
- Stummschaltungen unterdrücken nur das Senden, nie die Auswertung. Vorzeitig beenden geht
  jederzeit; abgelaufene bleiben bis zum Ende der Aufbewahrung sichtbar.

### Verlauf und Aufbewahrung

- Verlauf je Organisation: Zustandswechsel und Zustellungen, filterbar nach Regel, Zustand,
  Label und Zeitraum; je Regel als Zeitleiste der Zustände.
- Aufbewahrung als Server-Einstellung `alerting.history_retention_days` (Standard 90 Tage); eine
  Organisation kann sie nur verkürzen. Ein stündlicher Job auf dem leitenden Server löscht
  Abgelaufenes, wie bei den Chats der KI.

### Rechte und Audit

- Neue Rechte (Entscheidung des Inhabers vom 10. November 2026), alle drei auch in eigenen Rollen
  wählbar:
  - `alerts:read` (Betrachter und höher): Regeln, Zustände, Verlauf, Stummschaltungen, das Badge
    und die Kontaktpunkte (nur Name, Art und letzte Zustellung; Empfänger gekürzt, die URL nur mit
    Host) sehen.
  - `alerts:write` (Bearbeiter und höher): Regeln und Stummschaltungen anlegen, ändern und
    löschen. Eine Regel wählt nur aus vorhandenen Kontaktpunkten.
  - `alerts:contacts` (Organisations-Admin und höher): Kontaktpunkte anlegen, ändern, löschen,
    testen und das Webhook-Geheimnis neu erzeugen. Nur so bestimmt die Organisation, wohin
    reduzierte Werte gesendet werden.
- Speichern einer Regel verlangt `alerts:write`, `datasources:query` auf der Quelle für die
  speichernde Person und die Alerting-Freigabe der Quelle. Die Freigabe setzt, wer die Quelle
  bearbeiten darf (`datasources:write`); wird sie entzogen, gehen die Regeln dieser Quelle in den
  Zustand Fehler („Quelle nicht für Alerting freigegeben“) und das wird gemeldet.
- Das Badge an einem Panel sieht nur, wer das Dashboard lesen darf und `alerts:read` hat. Links in
  Nachrichten führen zur Anmeldung; wer kein Recht hat, sieht nach der Anmeldung nichts.
- Alles wird auf dem Server geprüft, für jede Anfrage und jede Regel; ein Guard-Test deckt die
  neuen Routen ab.
- Audit-Log: `alert_rule.created|updated|deleted|paused|resumed`,
  `alert_contact_point.created|updated|deleted|tested|secret_rotated`,
  `alert_silence.created|expired`, `datasource.alerting_changed`, `alerting.settings_changed`. Nie
  Geheimnisse, Empfänger-Adressen nur gekürzt. Auswertungen stehen im Verlauf, nicht im Audit-Log.

### Grenzen (Standardwerte, Server-Einstellungen)

| Grenze | Standard |
|---|---|
| Regeln je Organisation | 500 |
| Instanzen je Regel | 100 (darüber: Zustand Fehler „Zu viele Serien“) |
| Kontaktpunkte je Regel | 5 |
| Kleinstes Intervall | 30 Sekunden |
| Zeitlimit je Auswertung | 30 Sekunden |
| Gleichzeitige Auswertungen | 8 Server, 4 je Organisation, 2 je Datenquelle |
| Webhook-Nutzlast | 256 KB |
| Aufbewahrung des Verlaufs | 90 Tage |

Organisationen können die Grenzen nur senken.

### Nicht in 0.7.0

Routing-Bäume und Benachrichtigungsrichtlinien, Gruppierung über Regeln hinweg, Eskalation und
Bereitschaftspläne, wiederkehrende Ruhezeiten, weitere Kanäle (Slack, Teams, PagerDuty, SMS und
andere), eigene Vorlagen für Nachrichten, Regeln über mehrere Abfragen oder Ausdrücke zwischen
Abfragen, Instanzen je Feldwert bei Dokumenten oder je Teilgraph, Hysterese (eigene Grenze für
Behoben), Regeln als Dateien (kommt mit Provisioning in 0.7.4), Regeln im Ordner mit Rechten je
Ordner, Anbindung externer Alert-Manager, KI-Funktionen am Alerting.

### 0.7.2: Routing, Gruppierung, Eskalation, Slack und Teams

Entscheidungen des Inhabers vom 12. November 2026; die Oberfläche folgt dem Board
`docs/design/blueprint/AlertingRouting.dc.html`, das vor dem Bau freigegeben wird. Mit „(Vorschlag)“
markierte Punkte entscheidet der Inhaber bei der Freigabe des Boards; die übrigen folgen den
Vorgaben.

**Grundidee**: Jede Organisation hat einen Baum von Benachrichtigungsrichtlinien. Eine Regel
liefert Instanzen mit Labels; der Baum entscheidet anhand dieser Labels, an welche Kontaktpunkte
sie gehen, wie sie zu Nachrichten gebündelt werden, wie oft erinnert und wann eskaliert wird.
Regeln müssen dafür nichts über Empfänger wissen; das Team, das die Regeln baut, und die Admins,
die die Wege festlegen, arbeiten getrennt.

**Datenmodell**

| Tabelle | Inhalt |
|---|---|
| `alert_policies` | Organisation, übergeordnete Richtlinie (leer nur bei der Wurzel), Position unter den Geschwistern, Name, Label-Bedingungen (JSON), `group_by` (JSON, leer = geerbt), Gruppenwartezeit, Gruppenintervall, Wiederholungsintervall (je leer = geerbt), „weiter prüfen“ (`continue`), Version, erstellt und geändert von und wann |
| `alert_policy_contact_points` | Richtlinie zu Kontaktpunkt (n:m), mit Stufe 0 für die Richtlinie selbst und 1 bis 3 für die Eskalationsstufen |
| `alert_policy_escalations` | Richtlinie, Stufe (1 bis 3), Wartezeit seit Beginn des Feuerns der Gruppe |
| `alert_groups` | Organisation, Richtlinie, Gruppenschlüssel (SHA-256 aus Richtlinien-ID und den sortierten Werten der `group_by`-Labels), diese Labels, Beginn des Feuerns, nächster Versand, letzter Versand, letzte Wiederholung, erreichte Eskalationsstufe |
| `alert_group_pending` | Gruppe, Fingerprint, Regel, die wartende Meldung (Zustand, Beginn, Wert) bis zum nächsten Versand der Gruppe |
| `alert_rules.routing` | `policies` (über den Baum) oder `direct` (an die Kontaktpunkte der Regel, wie in 0.7.0) |
| `alert_contact_points.kind` | zusätzlich `slack` und `teams`; die Webhook-URL liegt verschlüsselt im Geheimnis |
| `alert_deliveries` | zusätzlich Gruppe und Richtlinie (leer bei direkten Regeln) und die Stufe der Nachricht |

Die Wurzel heißt „Standard“, gibt es in jeder Organisation genau einmal und lässt sich nicht
löschen und nicht verschieben. Sie hat keine Label-Bedingungen (passt immer), kein „weiter
prüfen“ und muss alle Zeitwerte selbst setzen; darunter erbt jede Richtlinie, was sie leer lässt.

**Labels, auf die Richtlinien passen**: dieselben wie bei Stummschaltungen, also die Labels der
Instanz (Serie), die Labels der Regel und der Regelname unter `alertname`. Bedingungen: `=`, `≠`,
`=~` und `!~` mit regulärem Ausdruck in linearer Laufzeit, immer über den ganzen Wert; alle
Bedingungen einer Richtlinie müssen passen, ein fehlendes Label zählt als leer. Stummschaltungen
bekommen `!~` ebenfalls.

**Auswertung des Baums**

- Jede Instanz läuft für sich von der Wurzel aus durch den Baum. An jedem Knoten werden die
  Kinder in ihrer Reihenfolge geprüft; das erste passende Kind übernimmt, und es geht in dessen
  Kindern weiter. Hat das passende Kind „weiter prüfen“ an, werden auch die folgenden Geschwister
  geprüft, sodass eine Instanz mehrere Wege nehmen kann.
- Passt kein Kind, bleibt die Instanz an dem Knoten, an dem sie gerade ist. Am Ende steht je Weg
  die tiefste passende Richtlinie; sie liefert Kontaktpunkte, `group_by`, Zeiten und Eskalation.
- Vererbung: `group_by` und die drei Zeiten erbt eine Richtlinie, solange sie sie nicht setzt.
  Kontaktpunkte erbt sie nur, wenn sie keine eigenen hat. Eskalationsstufen werden nicht geerbt
  (Vorschlag), damit eine Stufe nur dort gilt, wo sie sichtbar steht.
- Erreicht eine Instanz auf zwei Wegen denselben Kontaktpunkt, geht sie dort nur einmal hin: Der
  Schlüssel der Deduplizierung enthält den Kontaktpunkt, nicht die Richtlinie. Sie steht dann in
  der Nachricht der ersten Gruppe in Baumreihenfolge.
- Der Weg wird bei jeder Auswertung neu bestimmt. Ändert sich der Baum, gilt der neue Weg ab der
  nächsten Auswertung; Gruppen, die keine Instanz mehr haben, melden ihr Behoben auf dem alten Weg
  und werden danach gelöscht.
- Die Seite „Richtlinien“ hat einen Prüfer: Labels eingeben (oder eine Regel mit ihren Instanzen
  wählen) und sehen, welchen Weg sie nehmen, mit Kontaktpunkten und Zeiten. Dieselbe Prüfung zeigt
  der Regel-Editor im Schritt „Benachrichtigung“ für die Instanzen aus „Jetzt auswerten“; in der
  Regelliste steht der Weg als eigene Spalte („Standard › Lager › Kritisch“).

**Regeln mit direkten Kontaktpunkten** (Vorschlag): Eine Regel wählt im Schritt „Benachrichtigung“
entweder „Über Richtlinien“ (Standard für neue Regeln) oder „Direkt an Kontaktpunkte“. Direkt
heißt genau das Verhalten von 0.7.0: bis zu 5 Kontaktpunkte, eine Nachricht je Regel und
Auswertung, die Erinnerung der Regel, keine Gruppierung über Regeln, keine Eskalation; der Baum
wird für diese Regel nicht benutzt. Beides zugleich gibt es nicht, damit eine Instanz nie auf zwei
Arten mit verschiedenen Zeiten zugestellt wird. Wer eine Regel zusätzlich an einen Kontaktpunkt
schicken will, legt eine Richtlinie mit `alertname = …` und „weiter prüfen“ an; der Editor bietet
das als Knopf an („Eigene Richtlinie für diese Regel“, nur mit `alerts:contacts`). Die Alternative
wäre „direkt und Baum zusammen“; sie wird verworfen, weil dann Erinnerung und Wiederholung doppelt
laufen.

**Gruppierung und Zeiten**

- Instanzen derselben Richtlinie mit denselben Werten der `group_by`-Labels bilden eine Gruppe,
  über Regeln hinweg. `group_by` leer heißt: alle Instanzen der Richtlinie in einer Gruppe;
  „Jede Instanz einzeln“ (`...`) heißt: eine Gruppe je Instanz. Standard der Wurzel:
  `alertname`, also eine Nachricht je Regel wie in 0.7.0.
- **Gruppenwartezeit** (Standard 30 Sekunden, 0 bis 1 Stunde): Entsteht eine Gruppe, wartet der
  erste Versand so lange, damit gleichzeitig feuernde Instanzen in einer Nachricht ankommen.
- **Gruppenintervall** (Standard 5 Minuten, 30 Sekunden bis 24 Stunden, nicht kleiner als
  `alerting.min_interval`): Danach geht eine Nachricht der Gruppe höchstens so oft, und nur, wenn
  sich in ihr etwas geändert hat (neu feuernd, behoben, Keine Daten, Fehler).
- **Wiederholungsintervall** (Standard 4 Stunden, Gruppenintervall bis 7 Tage, oder aus): Hat sich
  nichts geändert und feuert die Gruppe weiter, geht sie nach dieser Zeit erneut als Erinnerung.
  Für Regeln „Über Richtlinien“ ersetzt es die Erinnerung der Regel; das Feld der Regel ist dann
  ausgeblendet.
- **Inhalt**: Betreff „[Feuert] 3 Instanzen · Lager · Organisation“ (Gruppen-Labels als
  Kurztext); oben die Änderungen seit der letzten Nachricht (neu feuernd, behoben), darunter die
  weiter feuernden, je Instanz Regel, Labels, reduzierter Wert und Bedingung, Links zu Regel, Panel
  und „Stummschalten“ (vorbelegt mit den Gruppen-Labels). Höchstens 20 Instanzen ausgeschrieben,
  danach „und 12 weitere“ mit Link zur gefilterten Liste. Wie bisher nur reduzierte Werte.
- **Ablauf**: Die Auswertung schreibt ihre Meldungen in derselben Transaktion wie Instanzen und
  Verlauf in `alert_group_pending` (statt sofort in die Zustellung) und setzt bei einer neuen
  Gruppe den nächsten Versand auf jetzt plus Gruppenwartezeit. Ein Job auf dem leitenden Server
  (alle 5 Sekunden) nimmt fällige Gruppen, prüft die Stummschaltungen, schreibt je Kontaktpunkt
  eine Nachricht über `outbox::record` mit den bekannten Schlüsseln der Deduplizierung und leert
  die wartenden Meldungen, alles in einer Transaktion. Zustellung, Versuche, Lease und
  `Kalzit-Delivery` bleiben unverändert; ein Neustart oder ein Wechsel der Leitung findet die
  wartenden Meldungen und die Zeiten in der Datenbank.
- **Deduplizierung**: Der Schlüssel bleibt (Fingerprint, Kontaktpunkt, Zustand, Beginn des
  Zustands, Stufe). Die Stufe ist 0 für den Wechsel selbst, die Nummer der Erinnerung bei
  Wiederholungen (gezählt ab dem ersten Versand der Gruppe) und `e1` bis `e3` für Eskalationen.
  Die Schlüssel aus 0.7.0 behalten ihre Form, ein Update sendet also nichts doppelt.

**Eskalation**

- Je Richtlinie bis zu 3 Stufen: „Feuert die Gruppe nach 15 Minuten noch, zusätzlich an …“. Jede
  Stufe hat eine Wartezeit (5 Minuten bis 24 Stunden, jede länger als die vorige) und 1 bis 5
  Kontaktpunkte.
- Gezählt wird ab dem Beginn des Feuerns der Gruppe, also ab der ersten nicht stummgeschalteten
  feuernden Instanz. Ist zum Zeitpunkt der Stufe keine Instanz der Gruppe mehr feuernd (oder alle
  stumm), entfällt die Stufe; wird die Gruppe ganz behoben, beginnt die Zählung beim nächsten
  Feuern neu.
- Eine erreichte Stufe sendet einmal die volle Gruppe mit dem Betreff „[Eskaliert, Stufe 2] …“.
  Danach bekommen ihre Kontaktpunkte auch die Änderungen, Wiederholungen und das Behoben der
  Gruppe, bis sie behoben ist (Vorschlag).
- Eine Stummschaltung hält die Eskalation an (Vorschlag): Wer die Gruppe stummschaltet, hat sie
  gesehen; ein eigenes „Bestätigen“ gibt es in 0.7.2 nicht. Endet die Stummschaltung bei weiter
  feuernder Gruppe, läuft die Zählung ab dann weiter.
- Keine Bereitschaftspläne, keine Rotation, keine Rückfrage beim Empfänger.

**Stummschaltungen**: Sie wirken wie bisher je Instanz, geprüft beim Versand der Gruppe; stumme
Instanzen fehlen in der Nachricht, eine ganz stumme Gruppe sendet nichts. Endet die
Stummschaltung, geht die Gruppe mit dem nächsten Gruppenintervall, nicht sofort. Der Dialog
„Stummschalten“ aus einer Gruppennachricht ist mit den Gruppen-Labels vorbelegt.

**Slack und Microsoft Teams**

- Zwei neue Arten von Kontaktpunkten mit der Incoming-Webhook-URL des Kanals (Slack: App
  „Incoming Webhooks“; Teams: Workflow „Bei Empfang einer Webhook-Anforderung in einem Kanal
  posten“). Die URL ist das Geheimnis: Sie wird verschlüsselt gespeichert wie andere Geheimnisse,
  nach dem Speichern nur mit Host und den letzten vier Zeichen gezeigt und lässt sich nur
  ersetzen, nicht lesen. Nur `https://`.
- Gesendet wird über denselben Ausgang wie Webhooks: Ziel-Prüfung bei jedem Versuch, Ausgangs-Proxy,
  keine Weiterleitungen, 10 Sekunden je Versuch, 3 Versuche. Antwortet Slack oder Teams mit 429 und
  `Retry-After` bis 60 Sekunden, wird der nächste Versuch so lange geschoben (Vorschlag).
- Formatiert: Slack mit Blocks (Kopfzeile mit Zustand und Gruppe, je Instanz ein Abschnitt mit
  Regel, Labels, Wert und Bedingung, Knöpfe „Regel öffnen“, „Panel öffnen“, „Stummschalten“),
  Teams mit einer Adaptive Card desselben Inhalts. Höchstens 10 Instanzen ausgeschrieben, danach
  „und 12 weitere“ mit Link; die Nachricht bleibt unter den Grenzen der Dienste (Slack 50 Blocks,
  Teams 28 KB). Sprache je Kontaktpunkt. Ohne öffentliche Adresse des Servers fehlen die Knöpfe.
- Testsenden wie bei Mail und Webhook (höchstens 5 je Minute), mit Beispielinhalt und dem Ergebnis
  am Formular.
- Kein Erwähnen von Personen oder `@channel`, keine Rückkanäle (Knöpfe in Slack, die in Kalzit
  stummschalten), keine Bot-Tokens.

**Webhook-Nutzlast**: Nachrichten über Richtlinien können mehrere Regeln enthalten. Sie gehen mit
`version: 2`: oben `group` (Richtlinie, Gruppen-Labels, Stufe), dann `alerts` mit je Instanz der
Regel wie bisher unter `rule`. Direkte Regeln senden weiter `version: 1`, unverändert (Vorschlag).
Signatur und Header bleiben gleich; `Kalzit-Event` bekommt `escalation`.

**Rechte und Audit**

- Richtlinien anlegen, ändern, verschieben und löschen verlangt `alerts:contacts`
  (Organisations-Admin). Wer `alerts:read` hat, sieht den Baum, die Zeiten und den Prüfer nur
  lesend, mit Kontaktpunkten in der gekürzten Form; Bearbeiter wählen in ihrer Regel nur „Über
  Richtlinien“ oder „Direkt“.
- Eine Richtlinie kann nur Kontaktpunkte ihrer Organisation nutzen. Ein Kontaktpunkt, den eine
  Richtlinie oder eine Stufe nutzt, lässt sich nicht löschen (`409`, mit der Liste der Nutzer).
- Eine Richtlinie wird explizit gespeichert, mit Version gegen gleichzeitiges Bearbeiten.
  Verschieben im Baum (Ziehen oder Menü und Tastatur: „Nach oben“, „Nach unten“, „Einrücken“,
  „Ausrücken“) wirkt sofort und lässt sich rückgängig machen.
- Audit-Log: `alert_policy.created|updated|moved|deleted` (mit Name, Bedingungen und
  Kontaktpunkt-IDs, nie URLs), `alert_contact_point.*` auch für Slack und Teams,
  `alert_rule.updated` beim Wechsel zwischen „Über Richtlinien“ und „Direkt“. Versand und
  Eskalation stehen im Verlauf, nicht im Audit-Log; der Verlauf zeigt je Zustellung die
  Richtlinie und die Stufe.

**Übernahme der Regeln aus 0.7.0**: Die Migration legt in jeder Organisation die Wurzel „Standard“
an, ohne Kontaktpunkte, mit `group_by` `alertname`, 30 Sekunden, 5 Minuten und 4 Stunden. Jede
bestehende Regel mit Kontaktpunkten bekommt `routing = direct` und behält Kontaktpunkte und
Erinnerung; ein Update ändert also an keiner Zustellung etwas. Regeln ohne Kontaktpunkte bekommen
`policies` (sie senden weiterhin nichts, solange die Wurzel keine Kontaktpunkte hat). Die
Regelliste zeigt bei direkten Regeln „Direkt“ und bietet „Auf Richtlinien umstellen“ an; vorher
zeigt der Prüfer, wohin die Instanzen dann gingen. Hat die Wurzel keine Kontaktpunkte, steht auf
der Seite „Richtlinien“ und an jeder Regel, die dort endet, „Wird nicht zugestellt“.

**Grenzen (Standardwerte, Server-Einstellungen; Organisationen können sie nur senken)**

| Grenze | Standard |
|---|---|
| Richtlinien je Organisation | 100 |
| Tiefe unter der Wurzel | 5 Ebenen |
| Label-Bedingungen je Richtlinie | 10 |
| `group_by`-Labels je Richtlinie | 10 |
| Kontaktpunkte je Richtlinie und je Stufe | 5 |
| Eskalationsstufen je Richtlinie | 3 |
| Aktive Gruppen je Organisation | 1000 (darüber kommen neue Instanzen in eine Sammelgruppe der Richtlinie, mit Hinweis) |
| Instanzen ausgeschrieben je Nachricht | 20 (Mail, Webhook), 10 (Slack, Teams) |
| Versand-Job | alle 5 Sekunden |

**Nicht in 0.7.2**: Bereitschaftspläne, Rotation und Bestätigen, wiederkehrende Ruhezeiten
(„nachts nur Mail“), Erwähnungen und interaktive Knöpfe in Slack und Teams, weitere Kanäle
(PagerDuty, Opsgenie, SMS, Telegram, Discord und andere), eigene Vorlagen für Nachrichten,
Richtlinien als Dateien (kommt mit Provisioning in 0.7.4), Richtlinien je Team statt je
Organisation, Gruppierung über Organisationen hinweg.

## 14. Entscheidungen

Getroffen (stehen auch in `CLAUDE.md`):

1. Server in Rust.
2. Lizenz AGPL-3.0.
3. Nur selbst gehostet.
4. Graph-Quellen zum Start: Neo4j, Memgraph und TigerGraph.
5. UI auf Deutsch mit „du“ und Englisch.
6. Alle üblichen Datenquellen werden unterstützt (Abschnitt 3), nicht nur MongoDB und Graphen.
7. Ausrichtung: Plattform zur Visualisierung und Auswertung von Daten allgemein, nicht nur Monitoring.
8. Mehrere Organisationen pro Installation.
9. Alerting in M7, nach dem Kern und dem Feinschliff in M6; die Analyse-Tiefe folgt danach in M8.
10. Öffentliches Repository auf GitHub.
11. Produktname Kalzit (statt Arbeitstitel Granit).
12. Website mit Astro und ausdrucksstarker Bewegung, angelehnt an die Referenz des Inhabers; Hosting wird später entschieden.
13. Die Projektion (Abschnitt 1) steht nicht in der Abfrage, sondern als Schritt `toFrame` in den
    `transformations` des Panels (bzw. den Schritten in Explore): Die Abfrage bleibt in der Form
    der Datenquelle, die Projektion ist sichtbar, abschaltbar, und die Schritte danach arbeiten
    mit ihrer Tabelle. Schritte laufen im Browser für die Anzeige und auf dem Server für den
    Export, mit denselben Regeln (`docs/api/settings-dashboards.md`, „Analysis steps“).
14. KI (M4): standardmäßig aus, ein Schalter für alles; OpenAI-kompatibler und nativer
    Anthropic-Client; serverweite Anbieter mit Übersteuerung pro Organisation; Grenzen pro
    Benutzer und Organisation; Chat-Aufbewahrung standardmäßig 30 Tage; Freigabe pro Datenquelle;
    nur mit den Rechten des Benutzers und nur lesend (Abschnitt 12, M4).
15. Alerting (M7, Entscheidung vom 10.11.2026): Regel = gespeicherte Abfrage, expliziter
    Reduzier-Schritt und Bedingung auf allen drei Formen; Kanäle zuerst Mail und signierter
    Webhook; Rechte `alerts:read`, `alerts:write` und `alerts:contacts` (Kontaktpunkte nur für
    Organisations-Admins); Auswertung mit einer Dienstidentität der
    Organisation und nur auf freigegebenen Quellen; Einzelheiten in Abschnitt 13.
16. Graph-Analyse in M8 (Entscheidung vom 20.11.2026): Ziel und Stufen in Abschnitt 15;
    Reihenfolge „Zeichenfläche zuerst“ (0.8.1 bis 0.8.4, 0.8.7 und 0.8.8; 0.8.5 ist ein
    TigerGraph-Patch, 0.8.6 der Feinschliff der Oberfläche); Algorithmen laufen in der Bibliothek der Datenbank, wo es eine gibt, sonst in Kalzit selbst, mit gleichwertigem Ergebnis
    (Konformitätsfälle mit festgelegter Toleranz); große Graphen mit Sigma, Zusammenfassung auf dem
    Server, Detailstufen und Streaming statt eigener GPU-Engine; Graph-Alerts gehören zu M8. Kein
    Zurückschreiben von Ergebnissen in die Quelle.

## 15. Graph-Analyse (M8)

Ziel (Inhaber, 20.11.2026): Kalzit kann alles, was TigerGraph Insights kann, und mehr, und wird das
beste Werkzeug zur Analyse und Darstellung von Graph-Datenbanken. Grundlage ist der Abgleich in
`research/graph-tools-2026-11.md` (Stand von Kalzit, Insights im Einzelnen, Bloom, Memgraph Lab,
Linkurious, Graphistry, GraphXR, KeyLines, Gephi, yFiles). Reinraum: übernommen werden Fähigkeiten,
nie Code, Gestaltung oder Begriffe anderer Werkzeuge.

Feste Regeln für alle Stufen:

- Nur lesend. Algorithmen nutzen in der Datenbank nur lesende Modi (`stream`, `stats`, lesende
  Abfragen); Ergebnisse werden nie in die Quelle zurückgeschrieben, sie leben als Ergebnis eines
  Schritts, einer gespeicherten Erkundung oder eines Snapshots in Kalzit. Einzige Ausnahme ist
  der flüchtige Arbeitsspeicher-Katalog von GDS: Kalzit legt dort mit festem Text eine Projektion
  mit eindeutigem Namen an und löscht sie gleich danach (wie die bestehende Community-Anfrage in
  `server/src/datasources/neo4j.rs`); Abfragen der Nutzer dürfen das weiterhin nicht.
- In der Datenbank rechnet ein Schritt auf genau dem Teilgraphen des Abfrageergebnisses
  (Projektion der Ergebnis-Knoten), nie auf der ganzen Datenbank; so rechnen Datenbank und
  Kalzit-Server auf derselben Eingabe. Memgraph: nur Prozeduren mit Teilgraph-Variante
  (`*_subgraph`) oder über `project()`, das dafür in die feste Abfrage von Kalzit aufgenommen
  wird; TigerGraph-Bibliotheksabfragen nur, wenn sie sich auf eine Knotenmenge begrenzen lassen;
  sonst rechnet der Kalzit-Server.
- Jede Ergebnisform bleibt nativ; Algorithmen sind sichtbare Schritte mit Parametern, Ort der
  Ausführung (`StepPlace`) und einer Zusammenfassung in einfacher Sprache.
- Ein Schritt rechnet in der Datenbank, wo sie eine Bibliothek hat (Neo4j GDS, Memgraph MAGE,
  TigerGraph-Bibliothek), sonst auf dem Kalzit-Server; beide Wege bestehen dieselben Fälle in
  `analysis/conformance.json`. Iterative und nicht deterministische Verfahren (Louvain, Leiden,
  Label Propagation, PageRank) werden über Invarianten verglichen: Modularität oder Werte innerhalb
  einer Toleranz, Zahl der Communities, gleiche Aufteilung bei klar getrennten Testgraphen; nicht
  über gleiche Ids.
- Neo4j, Memgraph und TigerGraph sind gleichwertig: jede Funktion gibt es für alle drei oder die
  Oberfläche sagt sichtbar, warum nicht.
- Ehrliche Mengenangaben: wo nicht alles gezeigt wird, steht „N von M“ mit dem Grund.
- Jede Stufe beginnt mit einem vom Inhaber freigegebenen Board in `design/blueprint/`
  (Graph-Board erweitert, neue Boards für Muster-Suche, Zeit und Erkundungen); die Gestaltung
  folgt den freigegebenen Boards.
- Barrierefreiheit wie bisher: Tabellenansicht als gleichwertige Alternative, Tastatur für jede
  neue Interaktion, Ansagen in der Live-Region, erzwungene Farben.

### 0.8.1 Zeichenfläche, Stil, Layouts

- Interaktion: Knoten ziehen und Positionen behalten, Info-Karte beim Darüberfahren mit den
  wichtigsten Eigenschaften, Kanten auswählen (eigene Detailansicht), Kontextmenü für Knoten,
  Kanten und Auswahl, Lasso- und Rechteckauswahl, Auswahl umkehren, ausblenden und wieder
  einblenden, Suche auf der Zeichenfläche (Beschriftung und Eigenschaften, springt zum Treffer),
  Minikarte, Rückgängig und Wiederholen für alle Änderungen der Ansicht.
- Stil als Regeln: Bedingung (gleich, Vergleich, Bereich, enthält, vorhanden), je
  eindeutigem Wert, immer; auf Zahl, Text, Datum und Wahrheitswert; Ziel Farbe, Größe, Form, Icon,
  Rahmenart (durchgezogen, gestrichelt; keine Akzentfarbe), Beschriftung, Abzeichen; für Knoten
  und Kanten (Farbe, Breite, Strichart je Typ). Eine Regelliste gilt für Graph-, Karten- und
  Tabellen-Panel. Icons aus einem mitgelieferten freien Satz mit AGPL-verträglicher Lizenz, bis
  Kalzits eigener Icon-Satz (M10) ihn ersetzt.
- Layouts: radial (um gewählte Knoten), kreisförmig, Raster, Koordinaten (zwei
  Zahl-Eigenschaften oder `point`), Zeitachse (Knoten nach Zeit-Eigenschaft); geschichtet
  bis 10.000 Knoten im Worker; gespeicherte Positionen pro Panel. Das Layout „Karte“ folgt in
  0.8.2.
- Karten-Panel: aus „Danach in M8“ (Welle 3 des Parity-Programms, Abschnitt 12) in 0.8.1
  vorgezogen, ohne Kacheln: Punkte und Flächen auf mitgelieferten Umrissen von Ländern und
  Regionen, ohne Netz und ohne fremden Kartendienst. Kacheln über den Kalzit-Server und das
  Graph-Layout „Karte“ wandern nach 0.8.2 (Entscheidung des Inhabers vom 27.11.2026).
- Export als SVG und PDF zusätzlich zu PNG, GraphML und JSON; CSV für Knoten und Kanten.
- Vorgezogen aus 0.8.2: die Algorithmus- und Pfad-Schritte auf dem Server (in GDS, MAGE oder auf
  dem Kalzit-Server, mit Grenzen in den Einstellungen); ihre Oberfläche folgt in 0.8.2.
- Daneben enthält 0.8.1 die bis dahin gemergten Teile des Parity-Programms (Abschnitt 12, M8),
  die Nachzügler aus M6, Schritt 1 der Anmeldeseiten (#378), eigene Icons und vier weitere Themen.

### 0.8.2 Algorithmen und Pfade, Kartenkacheln, Anmeldung

Aus 0.8.1 verschoben und neu dazugenommen (Entscheidung des Inhabers vom 27.11.2026):

- Oberfläche für Algorithmen und Pfade: Schritt-Katalog in Explore und im Panel-Editor und die
  Aktionen auf der Zeichenfläche (unten), nach dem Board `Graph082.dc.html`; die Berechnung auf
  dem Server kam mit 0.8.1.
- Kartenkacheln über den Kalzit-Server: die Kachelquelle ist eine Server-Einstellung und
  standardmäßig aus; ohne Kacheln zeigt die Karte die mitgelieferten Umrisse. Kacheln laufen über
  den Kalzit-Server (Proxy-Einstellung, Cache), damit die CSP gilt und Betrachter keine fremden
  Server direkt abrufen (umgesetzt mit #456).
- Graph-Layout „Karte“: Knoten nach Koordinaten auf der Karte (umgesetzt mit #456).
- Neue Anmeldung: die Schritte 2 und 3 aus dem Board `Auth.dc.html` (Abschnitt 12, M8,
  „Anmeldeseiten“) und aus dem Ultrawide-Abgleich UW-A1 (der Hintergrund der Anmeldeseiten liegt
  nicht mehr über dem Text der Hilfeseiten) und UW-A2 (Hintergrund über die volle Breite,
  Formularspalte unverändert), siehe `docs/quality/ultrawide/auth.md`.

Algorithmen und Pfade im Einzelnen:

- Schritte: Zentralität (Grad, PageRank, Betweenness, Closeness, Eigenvektor, Harmonic),
  Communities (Louvain, Leiden, Label Propagation, verbundene Komponenten, stark verbundene
  Komponenten, k-Core, Dreiecke und Clustering-Koeffizient), Ähnlichkeit (Jaccard, Overlap,
  Kosinus über Eigenschaften, k nächste Nachbarn; immer als Top-k), Pfade (kürzester Pfad, alle
  kürzesten Pfade, gewichteter Pfad, k kürzeste Pfade, Erreichbarkeit innerhalb von n Schritten),
  Strukturen (Brücken, Gelenkpunkte, Zyklen), Vorhersage von Kanten über topologische Maße
  (gemeinsame Nachbarn, Adamic-Adar, Preferential Attachment) als vorgeschlagene, gestrichelte
  Kanten, auf dem Kalzit-Server oder über lesende Funktionen; keine trainierten Modelle.
- Ergebnisse werden Eigenschaften im Ergebnis (`score`, `community`, ...), lesbar für Regeln,
  Größe, Farbe, Variablen, Tabellen und Alerts; GDS- und MAGE-Ergebnisse aus eigener Abfrage
  lassen sich auf die Knoten zurückführen (Abbildung über die Knoten-Id).
- Auf der Zeichenfläche: „Pfad zwischen zwei gewählten Knoten“ (einer, alle, gewichtet), „Wie
  hängen diese zusammen“ für eine Auswahl, „Wichtigste Knoten“ als Schnellaktion.
- Neue Schritte aus dem Plan: Knoten zusammenfassen (nach Label, Eigenschaft oder Community, mit
  Aggregaten), Aggregation über Nachbarschaften und Pfade (Summe, Mittel, Anzahl entlang).
- Grenzen: Rechenzeit, Größe und Speicher je Schritt über die Server-Einstellungen; aufzählende
  Schritte (Zyklen, Pfade) mit Höchstzahl und Höchstlänge, Ähnlichkeit als Top-k; auf Memgraph
  laufen Zyklen und Ähnlichkeit auf dem Kalzit-Server (laufende MAGE-Prozeduren lassen sich nicht
  abbrechen); Server-Algorithmen laufen begrenzt parallel und abbrechbar.

### 0.8.3 Muster-Suche und TigerGraph gleichwertig

- Visueller Muster-Baukasten: Knoten und Kanten eines Musters zeichnen, Typen, Richtung,
  Bedingungen auf Eigenschaften, Pfadlängen, optionale Teile, Ergebnis-Begrenzung; erzeugt Cypher
  oder GSQL und zeigt es immer. Rückweg in den Baukasten für eine festgelegte Teilmenge von
  Cypher und GSQL; alles andere zeigt „nicht als Baukasten darstellbar“ statt einer halben
  Übernahme. Werte als Variablen, gebunden als typisierte Parameter, nie als Text in der Abfrage;
  Einfügen vieler Ids auf einmal; als Suchvorlage speichern („Kunden von $firma“), die auch
  Betrachter mit Leserecht aufrufen dürfen (gespeicherte Abfrage, kein freies Abfragen).
- Schema-Panel für Graph-Quellen: Labels und Kantentypen als Graph mit Anzahlen, Eigenschaften je
  Label und Typ mit Datentyp; das Schema der Quelle je Label statt flacher Liste (die
  Vervollständigung filtert danach); Memgraph über eine feste Schema-Abfrage von Kalzit, wenn der
  Server mit Schema-Info läuft, sonst Stichprobe wie bisher.
- TigerGraph: Explorer (Nachbarn mit Typ und Richtung über erzeugtes GSQL), Ausführung von
  Schritten in der Datenbank, Algorithmen über nur lesende GSQL-Abfragen, die Kalzit selbst
  mitbringt (ohne Attribut- oder Dateiausgabe), sonst auf dem Kalzit-Server. Diese Abfragen
  installiert Kalzit über einen eigenen Installations-Zugang je Quelle (Entscheidung des
  Inhabers vom 27.11.2026, Board Graph083, D16): standardmäßig aus, nur von denen gesetzt, die
  die Datenquelle bearbeiten dürfen, im verschlüsselten Secret Store; ein Zugang mit
  Schreibrechten auf Daten oder Schema wird abgelehnt. Kalzit legt nur eigene `kalzit_…`-Abfragen
  an, bricht ab, wenn der Name schon von anderer Hand existiert, und entfernt nur, was es selbst
  installiert hat. Nie ohne Bestätigung: jede Installation, Aktualisierung und Entfernung zeigt
  den exakten GSQL-Text und fragt vorher, auch nach einem Kalzit-Update; nichts geschieht
  automatisch. Vor jeder Ausführung vergleicht Kalzit die Prüfsumme des installierten Texts, den
  der Installations-Zugang liest (nur lesend), mit der gespeicherten; weicht sie ab, läuft der
  Schritt auf dem Kalzit-Server. Installation, Aktualisierung, Entfernung, das Speichern des
  Zugangs und das Einschalten stehen im Audit-Log; der Abfrage-Zugang bleibt nur lesend und
  führt die Abfragen aus, die Prüfung auf `graphUpdate` gilt weiter. Ohne Installations-Zugang
  erkennt Kalzit vom Datenbank-Admin installierte Abfragen;
  GSQL-Vervollständigung (Vertex- und Kantentypen, Attribute, Richtungen, Akkumulator-Typen);
  nächtliche CI auch gegen 3.10, sofern ein frei nutzbares Image verfügbar ist, sonst
  Fake-Tests.
- Abfrageplan: EXPLAIN und PROFILE als lesbarer Plan-Baum für Cypher (Neo4j liefert den Plan in
  den Metadaten der Antwort, Memgraph als Zeilen; zwei Leser). Für GSQL gibt es keinen allgemein
  verfügbaren Plan; die Oberfläche sagt es.

### 0.8.4 Zeit, Filter, Erkundungen, Zusammenspiel

- Zeit: Histogramm über Zeit-Eigenschaften von Knoten und Kanten mit Bereichswahl, Abspielen,
  Lebensdauer (Beginn und Ende), Unterschied zwischen zwei Zeitpunkten (neu, entfernt, geändert),
  Layout bleibt beim Abspielen stabil.
- Filterleiste: Histogramme für Zahlen, Werte-Listen für Text, Zeitbereiche; Filter dimmen oder
  entfernen; Filter werden mit der Ansicht gespeichert.
- Gespeicherte Erkundungen: Zustand des Explorers (Schritte, Auswahl, Positionen, Filter, Regeln)
  speichern, benennen, teilen (Organisation), als Freigabe-Link und Snapshot (Wege aus M7); Bezug
  über stabile Eigenschaften statt interner Ids, mit Warnung, wenn Elemente fehlen; Notizen an
  Knoten (in Kalzit gespeichert).
- Zusammenspiel in beide Richtungen: Auswahl im Graph filtert Tabellen und Diagramme des
  Dashboards, Auswahl in Diagramm oder Tabelle markiert Knoten; Aktionen an Knoten (Seite oder
  Dashboard mit Parametern öffnen).

### 0.8.5 TigerGraph-Patch

Entscheidung des Inhabers vom 06.12.2026: 0.8.5 ist ein Patch aus `main` für TigerGraph 4.x
(Kantentypen mit Alias im Explorer und in Mustern, Installations-Zugang und Einbau der
Algorithmus-Abfragen auf 4.x); die folgenden Stufen rücken eine Version nach hinten.

### 0.8.6 Feinschliff der ganzen Oberfläche

Entscheidung des Inhabers vom 30.11.2026: 0.8.6 ist eine reine Fix-und-Feinschliff-Version wie
M6, ohne neue Funktionen; die folgenden Stufen rücken eine Version nach hinten. Ziel ist ein gutes
Gefühl bei jeder Bedienung.

Veröffentlicht: neben dem Feinschliff kamen auf Wunsch des Inhabers Jira (Quelle, Anmerkungen,
Kontaktpunkt), die kleine Zabbix-Quelle, Zertifikatsprüfung abschaltbar und `http://` für
Datenquellen, Kontextmenüs überall, Bearbeiten eines Panels aus der Ansicht, regionale
Datumsformate und die Release Notes auf der Seite „Über Kalzit“ hinzu, dazu der Graph-Explorer auf
TigerGraph, wobei der Schritt-Katalog vorher sagt, welche Algorithmen in der Datenbank rechnen. Die
Netzwerkprofile kommen mit 0.8.7.

- Jeder Bildschirm wird durchgegangen, auch die Graph-Zeichenfläche: jeder Hover, jede
  Schaltfläche, jeder Fokus, leere, ladende, fehlerhafte und rechtelose Zustände, Menüs, Dialoge,
  Tastatur und Bewegung.
- Ergebnisse nutzen den verfügbaren Platz (zum Beispiel füllt ein Graph in Explore die Seite nach
  unten); schwebende Listen, Legenden und die Minikarte überdecken sich nie.
- Breiten vom Telefon bis Ultrawide, alle Themes, Deutsch und Englisch.
- Funde stehen in Funddateien `docs/quality/ui/<bereich>.md` (Id, Ort, Schwere, Vorschlag,
  behoben mit Commit oder verschoben mit Grund), Behebungen als PRs je Bereich, abgesichert über
  die Bildvergleiche je Bildschirm, Theme und Breite. Dazu kommen die offenen Funde RO-1, RO-2
  (ResizeObserver) und IC-1 (Icons) und die Bereinigung der deutschen Texte.
- Freigabe, wenn kein Fund der Schwere „major“ oder höher offen ist.

### 0.8.7 Netzwerkprofile, Größe und Tempo für Graphen

Entscheidung des Inhabers vom 09.12.2026: zuerst die Netzwerkprofile (siehe „Netzwerkprofile für
ausgehende Verbindungen“), dann Größe und Tempo für Graphen. Dazu der Umzug der Oberfläche auf
CSS-Layer und den Baukasten `@kalzit/ui` sowie die Arbeit am Icon-Satz, beide mit einem Board
zuerst.

- Mit dem Datensatz aus Abschnitt 11 (100.000 Knoten, 500.000 Kanten) bleibt die Ansicht
  bedienbar (Zusammenfassung, Detailstufen); 20.000 sichtbare Knoten in unter einer Sekunde.
- Zusammenfassung auf dem Server (nach Label, Eigenschaft oder Community, verschachtelt, auf
  Wunsch geöffnet), Ergebnisse als Stream, Detailstufen beim Zoomen, Kantenbündelung zwischen
  Gruppen; Sigma bleibt der Renderer.
- Benchmarks in der CI (Darstellung, Layout, Server-Algorithmen, Streaming), die bei
  Verschlechterung fehlschlagen.
- Board: `docs/design/blueprint/Graph087.dc.html` (vom Inhaber am 09.12.2026 mit allen
  22 Empfehlungen freigegeben, D1 bis D22 in Frame 29). Gebaut wird nach dem Board.

#### CSS ohne Reihenfolge und der Umzug auf den Baukasten (0.8.7)

Entscheidung des Inhabers vom 09.12.2026: der CSS-Umbau, den das Update auf Vite 8.4.1 braucht,
bereitet zugleich den vollständigen Umzug der Oberfläche auf den eigenen Baukasten vor (das Paket
`@kalzit/ui` folgt in M9). Vite bleibt bis dahin auf 8.3.8 (#572): 8.4.1 lädt die Sheets der
Startseite in anderer Reihenfolge, und `.top-bar__new` gewinnt den Gleichstand gegen `.button`,
sodass der Knopf „Neu“ einen Rahmen bekommt. Board:
`docs/design/blueprint/KitCss087.dc.html`, vom Inhaber am 09.12.2026 mit allen Empfehlungen
freigegeben (D1 bis D21). Entschieden: eine
feste Ebenenfolge (`reset, tokens, base, vendor, kit, shell, features, utilities, overrides`),
ein Besitzer je Klasse mit Varianten statt Umstylen, eine Prüfung gegen Gleichstände und CSS ohne
Ebene, Vite 8.4.1 als eigener PR mit Bildvergleich ohne Abweichung, die fehlenden Bausteine und
danach der Umzug Bereich für Bereich (1.495 rohe Baukasten-Klassen in 218 Dateien), bis der
Wächter überall auf null steht. Dazu (Wunsch des Inhabers vom 09.12.2026) der eigene Icon-Satz als
Teil des Baukastens: die heutigen 113 Icons auf das 16-px-Pixelraster und die Facetten-Regel
korrigiert, je Bedeutung ein Icon, 84 neue Icons je Bereich, Graph-Knoten-Icons aus Lucide mit
Strich 1,5, eingeführt in eigenen Icon-PRs vor dem Umzug des jeweiligen Bereichs. Gebaut nach dem Tag von 0.8.6.

### 0.8.8 Graph-Alerts und KI

- Alert-Regeln auf Graph-Ergebnissen über den bestehenden Reduzier-Schritt (Abschnitt 13) und die
  neuen Algorithmus- und Pfad-Schritte: Pfad vorhanden oder Anzahl Pfade, Anzahl Communities,
  höchster Grad über einer Schwelle, Anzahl Zyklen über 0, Anzahl je Label. Vergleiche mit der
  vorigen Auswertung (neuer Pfad, geänderte Community, Anstieg des Grades) brauchen einen
  gespeicherten Zustand der vorigen Auswertung; das erweitert Abschnitt 13 mit eigenem Board und
  eigener Entscheidung des Inhabers. Die Regeln für verborgene Labels aus Abschnitt 13 gelten auch
  für Knoten-Ids und Eigenschaften in Graph-Alerts.
- KI (nur lesend, mit den Rechten der Person, Abfrage immer sichtbar): Muster aus Sprache in den
  Baukasten, „Warum ist dieser Knoten wichtig“, Pfad oder Community erklären; nur bei Freigabe
  der Quelle für KI, ausgeschlossene Felder erreichen kein Modell, ohne Anbieter keine KI
  (Abschnitt 12, M4).

### Danach in M8

Die übrigen Punkte von M8 (Explore und Variablen, Dashboard-Tabs, XY-Panel, Prognose und
Ausreißer, MCP-Server, allgemeine Performance, Nachzügler aus M6, Einstellungslücken) ab 0.8.9;
was davon den Graph-Stufen hilft, wird vorgezogen (das Karten-Panel in 0.8.1). Über das
Parity-Programm kamen schon mit 0.8.1 das XY-Panel und Teile der tieferen Variablen.

### Kleine Zabbix-Quelle (nach 0.8.4)

Entscheidung des Inhabers vom 04.12.2026: eine kleine, nur lesende Zabbix-Quelle als erster PR
nach der Freigabe von 0.8.4. Sie liest Items und ihren Verlauf über die Zabbix-API (`item.get`,
`history.get`) als `frame`, mit API-Token und einem CA-Zertifikat für interne
Zertifizierungsstellen; die Zertifikatsprüfung lässt sich wie bei jeder Quelle abschalten (siehe
„Zertifikatsprüfung und http für Datenquellen“). Die vollständige
Zabbix-Unterstützung (Probleme, Ereignisse, Hosts, Karten) bleibt in M11 (Abschnitt 12).

Gebaut für 0.8.6 als Art `zabbix`: nur `apiinfo.version`, `item.get` und `history.get`, jede andere
Methode lehnt der Server ab, bevor eine Anfrage hinausgeht; Items über Key (mit Host) oder Item-ID,
Verlaufstyp automatisch oder fest, wahlweise nur der neueste Wert; das allgemeine Formular für
Datenquellen, kein eigener Bildschirm. Sie ist der leichte erste Schritt der vollen Unterstützung
in M11, die dieselbe Art erweitert (docs/guide/zabbix.md). Für M11 vorgemerkt: der neueste Wert
kostet heute einen `history.get`-Aufruf pro Item; M11 liest ihn für viele Items gebündelt (etwa
über `lastvalue` aus `item.get`).

### Jira-Integration (nach 0.8.4)

Entscheidung des Inhabers vom 04.12.2026: eine volle Jira-Anbindung für Jira Cloud und für selbst
betriebenes Jira (Data Center und Server), gebaut nach der Freigabe von 0.8.4 neben der kleinen
Zabbix-Quelle. Die Oberfläche folgt dem Board `docs/design/blueprint/Jira.dc.html`, das der Inhaber
am 05.12.2026 mit allen Empfehlungen (D1 bis D23) freigegeben hat. Jira bleibt
freiwillig: Nichts in Kalzit hängt davon ab, dass Jira erreichbar ist. KI ist nicht Teil davon.

- Datenquelle, nur lesend: Vorgänge über JQL mit einer Ergebnisart je Abfrage. Vorgänge, Zeitreihe
  (erstellt und erledigt je Intervall), Sprints und Arbeitsprotokolle sind `frame`, Verknüpfungen
  zwischen Vorgängen sind `graph`; Umwandlungen bleiben sichtbare Schritte. Anmeldung mit E-Mail
  und API-Token (Cloud) oder persönlichem Zugriffstoken (Data Center), CA-Zertifikat für interne
  Zertifizierungsstellen; die Zertifikatsprüfung lässt sich wie bei jeder Quelle abschalten. Der
  Server ruft nur eine feste
  Liste lesender Endpunkte auf.
- Kontaktpunkt „Jira“ in Alerting: Eine feuernde Gruppe legt einen Vorgang an; beim Beheben ein
  Kommentar oder ein Übergang (einstellbar); derselbe Fingerabdruck legt keinen zweiten Vorgang an.
  Das ist eine Benachrichtigung mit eigenem Zugang im Geheimnisspeicher, kein Schreiben in eine
  Datenquelle; es gelten Outbox, Grenzen und die Regeln für Verborgenes aus Abschnitt 13.
- Anmerkungen: Jira als Quelle einer Anmerkungsabfrage, mit Vorlagen für Versionen eines Projekts
  und für Vorgänge zu einer JQL.
- Die Quelle kommt beim Bau in die Tabelle in Abschnitt 3.

### Zertifikatsprüfung und http für Datenquellen (0.8.6)

Entscheidung des Inhabers vom 08.12.2026: Server im Intranet mit selbst signierten Zertifikaten und
mit `http://` sollen gehen. Das ersetzt die frühere Regel „CA-Zertifikat, nie ein Abschalten der
Prüfung“.

- Jede Datenquelle, die über TLS spricht, hat „Zertifikat nicht prüfen“ (`tlsSkipVerify`; bei SQL
  Server, Neo4j und Memgraph weiter `trustServerCertificate`). Standardmäßig aus; ein Zielfeld,
  also nur für Admins der Datenquelle und nur mit erneut eingegebenen Geheimnissen, wie ein neuer
  Host. Ein- und Ausschalten steht im Audit-Log (`datasource.tls_verify_off`,
  `datasource.tls_verify_on`). Formular und Liste zeigen einen ruhigen Hinweis: verschlüsselt, aber
  der Server ist nicht geprüft.
- Das CA-Zertifikat bleibt der empfohlene Weg; das Formular sagt es neben dem Schalter.
- An einer Stelle gebaut: der HTTP-Client (`crate::http::client`) und ein gemeinsamer
  TLS-Baustein (`datasources::tls`) für die Treiber mit eigenem TLS; Treiber mit eigenem
  TLS-Stapel bekommen ihren eigenen Schalter dafür.
- `http://` (und `ws://`) ist für jede Datenquelle erlaubt; das Formular warnt, dass Passwörter und
  Tokens unverschlüsselt gehen. Für Kontaktpunkte und Webhooks bleibt die http-Regel unverändert.
- Erweiterung (Owner, 2026-12-08): Webhook, Slack und Teams bekommen denselben Schalter
  (`tlsSkipVerify`): standardmäßig aus, nur mit `alerts:contacts`; bei Slack und Teams ist die URL
  das Geheimnis und wird zum Ändern erneut eingegeben; ruhiger Hinweis im Formular, Markierung in
  der Liste, Audit (`alert_contact_point.tls_verify_off`, `alert_contact_point.tls_verify_on`).
  Mail-Kontaktpunkte lehnen ihn ab (Mail geht über die Mail-Einstellungen des Servers). Der
  Jira-Kontaktpunkt hat ihn auch (das Token wird zum Ändern erneut eingegeben), ebenso die
  Zabbix- und die Jira-Quelle (Jira nur Data Center, wie das CA-Zertifikat); die Jira-Quelle nimmt
  wie jede Quelle auch `http://` mit Hinweis.
- Unverändert: die Zielregeln (private Netze erlaubt, Kalzits eigene Daten und Metadaten-Adressen
  abgelehnt), Umleitungen, keine Geheimnisse in Logs, die Regeln für KI und Schwärzung.

### Netzwerkprofile für ausgehende Verbindungen (0.8.7)

Wunsch des Inhabers vom 08.12.2026: Proxys und verwandte Netzwerk-Einstellungen so einstellen wie
in Arcalo. Heute hat Kalzit einen ausgehenden Proxy für seine eigenen Anfragen; Datenquellen nutzen
nie einen. Die Oberfläche folgt dem Board `docs/design/blueprint/Network086.dc.html`, das der
Inhaber am 08.12.2026 mit allen Empfehlungen (D1 bis D19) freigegeben hat. Gebaut wird für 0.8.7
(0.8.6 erschien ohne sie, Entscheidung des Inhabers vom 08.12.2026), auf dem Branch
`feat/network-profiles`.

- Eigener Bereich Verwaltung > Server > Ausgehende Verbindungen. Profile mit den Arten Direkt,
  System (Umgebung des Dienstes, unter Windows ersatzweise WinHTTP) und Manuell mit einer
  Proxy-Adresse (`http://`, `https://`, `socks5://`); kein PAC. Je Profil Ausnahmen, zusätzliche
  Stammzertifikate, Zeit für den Verbindungsaufbau (Vorgabe 10 s), Anmeldung am Proxy.
- Eingebaut „Direkt“ (fest) und „Standard“ aus der heutigen Einstellung; was heute den Proxy nutzt,
  folgt Standard, Datenquellen und OpenID Connect stehen auf Direkt: kein Weg ändert sich.
- Zuordnung je Dienst (Plugin-Katalog, Updates, ACME, KI je Anbieter, Alerting, Karten-Bilder,
  Sicherungen, OpenID Connect) sofort mit Undo; E-Mail und LDAP bleiben direkt. Datenquellen über
  HTTP und mit Kalzits eigenem Socket (Redis, ClickHouse nativ) wählen ihr Profil, Vorgabe Direkt;
  Arten mit eigenem Treiber zeigen den Grund. Kontaktpunkte folgen Alerting, außer sie wählen selbst.
- Kalzit löst Ziele auf, prüft sie und schickt CONNECT und SOCKS5 zur geprüften Adresse, TLS gegen
  den Namen; je Profil „Namen auflösen: Proxy“ für Netze ohne eigenes DNS, mit Warnung und Audit.
- Stammzertifikate des Profils gelten für den Proxy und jedes Ziel darüber, zusätzlich zur CA der
  Quelle; kein Abschalten der Prüfung am Profil. Fingerabdruck je Quelle, Kontaktpunkt und Profil.
- Profile nur auf dem Server, für alle oder ausgewählte Organisationen freigegeben; wählen darf,
  wer die Quelle bearbeiten darf (Kontaktpunkte: `alerts:contacts`). Ein Profil speichert einmal
  nach bestandenem Test des Proxys; ein benutztes Profil lässt sich nicht löschen.
- Passwörter im Geheimnisspeicher, nie wieder angezeigt; Audit-Log für Profile, Freigaben und
  Zuordnungen; eine Debug-Zeile `kalzit::net` je Anfrage ohne Pfad und Zugangsdaten.
- `[[network.profile]]`, `[network.routes]` und `KALZIT_NETWORK_ROUTE_*` sperren in der Oberfläche;
  Provisioning-Dateien von Quellen nennen `network.profile`.
- Bau: eine gemeinsame Stelle für die HTTP-Clients je Profil, Umstellung ohne geänderten Weg, Tests
  mit Mock-Proxys für HTTP CONNECT und SOCKS5 und für die Zielregeln, Handbuch auf Deutsch und
  Englisch, Release-Fragment.
