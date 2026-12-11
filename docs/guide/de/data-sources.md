[English](../data-sources.md) | Deutsch

# Datenquellen

Eine Datenquelle ist eine Verbindung zu einer Datenbank oder einem Dienst, den Kalzit abfragt.
Datenquellen gehören zu einer Organisation. API: [Datenquellen und Abfragen](../../api/datasources.md).

## Die Liste

**Datenquellen** zeigt einen Statusüberblick (Zahl der Quellen, Arten und dass alle nur lesbar sind,
wie viele noch nicht getestet sind, mittlere Antwortzeit, die langsamste, wie viele ausgefallen
sind) und eine Liste, die du nach Name oder Art durchsuchen, nach **Status** filtern und sortieren
kannst (**Name A–Z**, **Status, Probleme zuerst**, **Zuletzt genutzt**, **Zuletzt geändert**). Die Arten sind gruppiert als
Tabellen, Metriken, Dokumente, Graphen, APIs und Dateien.

![Die Liste der Datenquellen: Statusüberblick, Suche, Statusfilter, Sortierung und Alle testen, dazu fünf Quellen mit Adresse, Art, Team und Freigabe, Status mit der Antwortzeit der letzten 24 Stunden, Verwendung in Dashboards und letzter Änderung](../../screenshots/data-sources-light.png)

**Alle testen** testet jede Quelle. Ein Status ist **Verbunden**, **Langsam** (Antwort in 500 ms
oder mehr), **Nicht erreichbar**, **Test fehlgeschlagen**, **Nicht getestet**, **Nur in Dashboards**
(du darfst sie nicht abfragen) oder **Kein Zugriff**.

**Details** öffnet ein Seitenpanel mit vier Tabs:

- **Übersicht**: Art, Formen (**Tabelle**, **Dokumente**, **Graph**), wann sie getestet
  wurde, und die Aktionen **In Explore öffnen**, **Testen** und **Bearbeiten**.
- **Zugriff**: dein eigener Zugriff (**Abfragen**, **Abfragen und bearbeiten**, **Abfragen,
  bearbeiten und Zugriff verwalten** oder **Gespeicherte Abfragen in Dashboards**) und wer über
  seine Rolle hinaus Zugriff hat, mit **Zugriff verwalten…**.
- **Nutzung**: die Dashboards, die die Quelle nutzen, mit ihren Abfragen und den Fehlern des
  letzten Tages.
- **Verlauf**: was mit der Quelle geschehen ist und wer es getan hat.

![Das Seitenpanel einer SQLite-Quelle neben der Liste: In Explore öffnen, Testen und Bearbeiten, die Tabs Übersicht, Zugriff, Nutzung und Verlauf und die Übersicht mit Art, Adresse, Form, Datum des Hinzufügens, deinem Zugriff und dem letzten Verbindungstest](../../screenshots/data-source-details-light.png)

Bearbeiter und höher sehen und fragen jede Datenquelle ab; Betrachter sehen nur die Quellen, die
ihnen gegeben sind. Der Server prüft den Zugriff bei jeder Anfrage.

## Eine Datenquelle hinzufügen

Admins und Eigentümer (das Recht `datasources:write`) fügen Datenquellen hinzu: **Datenquelle
hinzufügen** in der Liste oder im Menü **Neu**.

1. **Art**: Karten mit dem Logo des Produkts und einer kurzen Beschreibung, gruppiert als
   **Tabellen (SQL)**, **Metriken und Suche**, **Dokumente und Graphen**, **Dateien und APIs**;
   suche mit „Postgres, Mongo, CSV“.
2. **Verbindung**: ein Name und die Einstellungen, in Abschnitten (Verbindung, Authentifizierung,
   TLS, Grenzen, Verhalten).
3. **Testen und speichern**: **Verbindung testen** prüft, was du eingegeben hast, ohne etwas zu
   speichern; **Datenquelle hinzufügen** speichert sie. Du kannst so oft testen, wie du willst
   (20-mal pro Minute), und speichern, wenn das Ergebnis stimmt, oder zuerst speichern und später
   testen.

![Eine Datenquelle hinzufügen](../../screenshots/data-source-kinds-light.png)

### Verbindungs-Strings

PostgreSQL, MySQL und MariaDB sowie MongoDB lassen sich **Als Verbindungs-String** eingeben
(`postgres://user@host:5432/database?sslmode=require`, `mysql://...`, `mongodb://...` oder
`mongodb+srv://...`) statt in Feldern. Felder und String gleichen sich laufend ab. Ein Passwort, das
du einfügst, wandert ins Passwortfeld und erscheint nur als Punkte. Alles, was der String angibt und
wofür es hier keine Einstellung gibt, wird abgelehnt statt verworfen.

### Geheimnisse

Passwörter und Tokens werden verschlüsselt gespeichert und nie wieder angezeigt. Wenn du eine Quelle
bearbeitest, kannst du bei einem Geheimnis **Gespeicherten Wert behalten**, **Ändern** oder
**Entfernen** wählen. Änderst du, wohin die Quelle sich verbindet (Host, Port, Benutzer, TLS, URL
oder Pfad), musst du ihre Geheimnisse erneut eingeben: Kalzit schickt ein gespeichertes Geheimnis
nie ungefragt an ein neues Ziel.

### Zertifikate und http ohne TLS

Kalzit prüft das Zertifikat jeder TLS-Verbindung gegen die vertrauenswürdigen Zertifikate des
Computers. Für einen Server in deinem Netz mit einem Zertifikat deiner eigenen CA oder einem selbst
signierten gibt es zwei Wege:

- **CA-Zertifikat** (empfohlen): Füge unter **TLS** das Zertifikat deiner CA oder das selbst
  signierte Zertifikat des Servers im PEM-Format ein. Die Prüfung bleibt an: Kalzit weiß, dass es
  mit deinem Server spricht.
- **Zertifikat nicht prüfen**: Kalzit nimmt jedes Zertifikat an. Die Verbindung ist weiter
  verschlüsselt, aber Kalzit prüft nicht mehr, wer am anderen Ende ist; wer die Adresse des Servers
  übernehmen kann (ein falscher DNS-Eintrag, ein Gerät im selben Netz), liest die Passwörter und
  Tokens mit, die die Quelle sendet. Nutze es nur, wenn du das CA-Zertifikat nicht bekommst. Bei SQL
  Server, Neo4j und Memgraph heißt es **Zertifikat nicht prüfen (dem Serverzertifikat vertrauen)**.
  Es ist standardmäßig aus, und nur ein Admin der Datenquelle kann es einschalten.

Scheitert ein Test am Zertifikat des Servers, bieten Quellen über HTTP, Redis und ClickHouse
(nativ) **Diesem Zertifikat vertrauen…** an: Der Dialog zeigt Server, Name, Aussteller, Ende der
Gültigkeit und SHA-256 des Zertifikats. Vertraust du ihm, hält Kalzit genau dieses Zertifikat
fest; jedes andere, auch eines mit gültiger CA, scheitert dann mit „Das Zertifikat hat sich
geändert“, und du vertraust dem neuen, nachdem du es geprüft hast. Das ist sicherer als
**Zertifikat nicht prüfen**, das weiterhin Vorrang hat. Wie der Schalter zählt es als neuer Host
und steht im Audit-Log.

Solange die Prüfung aus ist, zeigt das Formular einen Hinweis und die Liste markiert die Quelle mit
**Zertifikat nicht geprüft**. Die Prüfung aus- oder wieder einzuschalten zählt wie ein neuer Host:
Du gibst die gespeicherten Geheimnisse erneut ein, und das Audit-Log hält es fest
(**Zertifikatsprüfung einer Datenquelle ausgeschaltet**, **wieder eingeschaltet**). Bei PostgreSQL
und MySQL verlangt der Schalter TLS, egal was der TLS-Modus sagt; bei den Arten mit **TLS
verwenden** muss TLS eingeschaltet sein. Wo nichts verschlüsselt ist, lehnt Kalzit den Schalter
ab: bei einer `http://`- oder `ws://`-Adresse und bei SQL Server, Neo4j und Memgraph mit
ausgeschalteter Verschlüsselung.

`http://` ohne TLS (und `ws://` bei Gremlin) geht für jede Quelle. Passwörter und Tokens gehen dann
unverschlüsselt über das Netz; das Formular sagt es neben der URL. Nutze `https://`, wo der Server
es anbietet.

### Grenzen für jede Quelle

**Zeitlimit für Abfragen in Sekunden** (1 bis 3.600) und **Zeilenlimit** für diese Quelle; die
serverweiten Grenzen (standardmäßig 30 s und 100.000 Zeilen) sind das Maximum. Ein Ergebnis, das am
Zeilenlimit abgeschnitten wurde, sagt das.

### Cache

**Antworten auf dem Server zwischenspeichern** und **Antworten behalten für (Sekunden)**
(standardmäßig 60): Antworten werden pro Person behalten und erneut gezeigt, statt die Datenbank zu
fragen; **Aktualisieren** fragt sie immer. Standardmäßig an für SQL-Datenbanken, Elasticsearch und
die Graphdatenbanken, aus für Prometheus, MongoDB, Dateien, HTTP-APIs und Plugins. Siehe
[Performance und Caching](performance.md).

## Unterstützte Arten

Jede Art mit **CA-Zertifikat** hat auch **Zertifikat nicht prüfen**, ebenso BigQuery, Snowflake
und Databricks für eine API- oder Workspace-Adresse hinter einem Intranet-Gateway (siehe
[Zertifikate und http ohne TLS](#zertifikate-und-http-ohne-tls)).

| Art | Verbindungseinstellungen | Form |
|---|---|---|
| PostgreSQL (TimescaleDB eingeschlossen) | Host, Port (5432), Datenbank, Benutzername, Passwort, TLS-Modus (auto, disable, prefer, require, verify-ca, verify-full), CA-Zertifikat | frame |
| MySQL, MariaDB | Host, Port (3306), Datenbank, Benutzername, Passwort, TLS-Modus (auto, disabled, preferred, required, verify_ca, verify_identity), CA-Zertifikat | frame |
| Microsoft SQL Server | Host, Port (1433), Datenbank, Benutzername, Passwort, Verbindung verschlüsseln, Zertifikat nicht prüfen (dem Serverzertifikat vertrauen), CA-Zertifikat | frame |
| SQLite | Absoluter Pfad der Datei; nur lesend geöffnet, nur aus Ordnern, die ein Admin erlaubt hat | frame |
| ClickHouse (HTTP-Schnittstelle) | URL (Port 8123 oder 8443 mit TLS), Datenbank (`default`), Benutzername (`default`), Passwort, CA-Zertifikat | frame |
| Google BigQuery | Projekt-ID, Standort, Standard-Dataset, Anmeldung (Schlüssel eines Dienstkontos oder Workload-Identität), Höchstens abgerechnete Bytes je Abfrage, API-URL | frame |
| Snowflake | Kontokennung, Benutzername, Privater Schlüssel (Schlüsselpaar-Anmeldung), Warehouse, Rolle, Datenbank, Schema, URL (Private Link) | frame |
| Databricks SQL | Workspace-URL, ID des SQL-Warehouse, Katalog, Schema, Anmeldung (persönliches Zugriffstoken oder OAuth Machine-to-Machine) | frame |
| Prometheus (auch Mimir, Thanos, VictoriaMetrics) | URL, Benutzername und Passwort für Basic Auth, Bearer-Token, CA-Zertifikat | frame |
| InfluxDB 1.x, 2.x, 3.x (Flux, InfluxQL, SQL) | URL, InfluxDB-Version (v1, v2, v3), Organisation (2.x), Datenbank oder Bucket, Benutzername und Passwort (1.x), API-Token (2.x, 3.x), CA-Zertifikat | frame |
| Loki (LogQL) | URL, Basic Auth oder Bearer-Token, Loki-Org-ID (`X-Scope-OrgID`, für Installationen mit mehreren Org-IDs), CA-Zertifikat | documents (Logzeilen), frame (Metrikabfragen) |
| Tempo (TraceQL) | URL (Port 3200), Basic Auth oder Bearer-Token, Tenant-ID (`X-Scope-OrgID`, für Installationen mit mehreren Mandanten), CA-Zertifikat | trace (ein Trace über seine ID), frame (Suchergebnisse, Tag-Werte) |
| Jaeger (Abfragedienst) | URL des Abfragedienstes (Port 16686), Basic Auth oder Bearer-Token, CA-Zertifikat | trace (ein Trace über seine ID), frame (Suchergebnisse, Dienste, Operationen) |
| Elasticsearch, OpenSearch | URL, Basic Auth, API-Schlüssel oder Bearer-Token, CA-Zertifikat, Standard-Index oder Index-Muster, Zeitfeld (standardmäßig `@timestamp`; leer für keinen Zeitfilter) | documents (Treffer), frame (Aggregationen) |
| CSV-, JSON-, NDJSON-Datei | Absoluter Pfad der Datei (aus einem Ordner, den ein Admin für Dateien erlaubt hat), Dateiformat, CSV-Trennzeichen, Dezimalzeichen, „Die erste Zeile enthält die Spaltennamen“ | frame (CSV), documents (JSON, NDJSON) |
| HTTP JSON | URL, Basic Auth oder Bearer-Token, Header und Wert für einen API-Schlüssel, CA-Zertifikat, Pfad zu den Dokumenten in der Antwort | documents |
| MongoDB | Hosts (durch Kommas getrennt), „Server im DNS nachschlagen (mongodb+srv)“, Replica Set, Datenbank, Benutzername, Passwort, Datenbank für die Anmeldung, TLS verwenden, CA-Zertifikat, Größengrenze einer Antwort | documents |
| Neo4j, Memgraph (Cypher über Bolt) | Host, Port (7687), Datenbank, Benutzername, Passwort, Verbindung verschlüsseln, Vertrauens- und CA-Einstellungen, Knotenlimit (10.000), Kantenlimit (50.000) | graph |
| TigerGraph 3.10+ und 4.x (GSQL) | URL des GSQL-Servers, REST++-URL, Graph, Benutzername, Passwort, REST++-Secret, CA-Zertifikat, Freigegebene installierte Abfragen, Knoten- und Kantenlimits, Algorithmus-Abfragen installieren, Installations-Benutzer, Installations-Passwort | graph |
| Graphite (graphite-web, carbonapi) | URL, Benutzername und Passwort für Basic Auth, Bearer-Token, CA-Zertifikat | frame |
| Redis, Valkey (auch Redis Stack: JSON, Suche, Zeitreihen) | Host, Port (6379), Datenbanknummer (0), Benutzername (ein ACL-Benutzer, optional), Passwort, TLS verwenden, CA-Zertifikat | frame, documents (Streams, JSON, Suchtreffer) |
| Oracle Database | Host, Port (1521), Dienstname, Benutzername, Passwort, TLS verwenden, CA-Zertifikat | frame |
| ClickHouse (natives Protokoll) | Host, Port (9000 oder 9440 mit TLS), Datenbank (`default`), Benutzername (`default`), Passwort, TLS verwenden, CA-Zertifikat | frame |
| [ArangoDB](arangodb.md) 3.11+ (AQL) | URL, Datenbank (`_system`), Benutzername, Passwort, CA-Zertifikat, Benutzer mit Schreibrechten erlauben, Knoten- und Kantenlimits | graph (Kanten, Pfade), documents |
| [Gremlin](gremlin.md) (Apache TinkerPop Gremlin Server 3.7+) | WebSocket-URL, Traversal-Quelle (`g`), Benutzername, Passwort, CA-Zertifikat, Knoten- und Kantenlimits | graph (Knoten, Kanten, Pfade), documents |
| [Couchbase](couchbase.md) 7.x (SQL++) | URL des Query-Dienstes, Benutzername, Passwort, CA-Zertifikat, Benutzer mit Schreibrechten erlauben, Bucket (für das Schema) | documents |
| [Jira](jira.md) Cloud, Data Center 10.3+ (JQL) | Bereitstellung, Adresse, E-Mail und API-Token (Cloud) oder persönliches Zugriffstoken (Data Center), CA-Zertifikat (Data Center), Vorgänge je Abfrage, Personen in Arbeitsprotokollen ausblenden | frame, graph |
| [Zabbix](zabbix.md) 6.4+ (Item-Verlauf) | Zabbix-URL, API-Token, CA-Zertifikat | frame |

Jede Art endet mit dem Zeitlimit für Abfragen und dem Zeilenlimit. Dezimalzeichen und Trennzeichen einer Datei lassen sich setzen oder auf automatisch lassen; eine `.csv`-, `.tsv`- oder `.txt`-Datei
wird als CSV gelesen, `.json` als JSON und `.ndjson` oder `.jsonl` als NDJSON.

MongoDB kann mehr, als Dokumente zu liefern. Das Panel **Feldverteilung** zählt die Datenbank über
das ganze Ergebnis, nicht nur die geladene Seite, mit demselben nur lesenden Login. **Live** auf
einem Dashboard oder in Explore folgt einer MongoDB-Abfrage, während sich ihre Daten ändern, wenn
die Installation Change Streams hat (ein Replica Set oder ein Sharded Cluster) und der Zeitraum fest
ist; ein einzelner Server, eine View oder ein Zeitraum, der jetzt endet, führt die Abfrage
stattdessen im Intervall des Dashboards erneut aus, wie jede andere Art. Siehe
[Explore](explore.md#dokumente) und [Dashboards](dashboards.md#live-aktualisierung).

### ClickHouse

ClickHouse wird mit SQL über seine HTTP-Schnittstelle abgefragt (Port 8123 oder 8443 mit TLS) oder
als Art **ClickHouse (natives Protokoll)** über sein natives Protokoll (Port 9000 oder 9440 mit TLS).
Schreib die Abfrage wie bei den anderen SQL-Quellen, mit der
eigenen Syntax von ClickHouse (`FINAL`, `PREWHERE`, `ARRAY JOIN`); die Makros (`$__timeFilter(t)`,
`$__interval`, ...) und Variablen erreichen ClickHouse als Abfrageparameter, nie als Text. Kalzit
schickt jede Abfrage mit `readonly=1`, fügt das Ergebnisformat selbst hinzu und lehnt
`SETTINGS`- und `FORMAT`-Klauseln sowie Tabellenfunktionen ab, die Dateien lesen oder andere Server
erreichen (`file`, `url`, `s3`, `remote`, `mysql`, ...). Nutze `--` für Kommentare. Kalzit schickt
das Zeitlimit für Abfragen als `max_execution_time` und bittet den Server, eine Abfrage zu stoppen,
wenn Kalzit die Verbindung trennt. Ein Benutzer, dessen Profil schon `readonly = 1` ist, muss erlauben, dass sich
diese beiden Einstellungen ändern (`changeable_in_readonly`), oder `readonly = 2` verwenden.

Das native Protokoll arbeitet genauso: dieselbe Prüfung, `readonly=1` und Parameter bei jeder
Abfrage, und eine Abfrage, die zu lange läuft oder an einer Grenze stoppt, wird auf dem Server
abgebrochen. Sein Client ändert beim Verbinden eine Einstellung, deshalb braucht der Benutzer dort
`readonly = 2` oder nur `SELECT`-Rechte statt eines Profils mit `readonly = 1`.

### Graphite

Graphite (graphite-web, carbonapi) wird über seine Render-API gelesen. Schreib ein Ziel wie in
Graphite, mit Funktionen (`sumSeries(app.*.requests)`, `summarize(app.cpu, '$__interval', 'avg')`);
jede Reihe wird eine Linie, und Reihen mit Tags behalten ihre Tags als Labels. Der Editor schlägt
die Metriknamen der Datenquelle vor. Variablen können ein Teil eines Pfads sein
(`servers.$host.cpu`, eine Liste wird zu `{a,b}`) oder in Anführungszeichen stehen; außerhalb von
Anführungszeichen darf ein Wert nur Buchstaben, Ziffern und `_ - : . # @` enthalten. Kalzit ruft nur
die lesenden Endpunkte von Graphite auf.

### Redis

Redis und Valkey beantworten einen Befehl je Abfrage, geschrieben wie in `redis-cli`:
`HGETALL user:42`, `ZREVRANGE leaderboard 0 9 WITHSCORES`,
`TS.RANGE temp $__timeFrom $__timeTo AGGREGATION avg $__interval`. Nur lesende Befehle laufen;
schreibende, administrative, Skripte, blockierende Lesebefehle und `KEYS` werden abgelehnt, bevor
sie Redis erreichen (Schlüssel findest du mit `SCAN`). Werte, Listen, Hashes, sortierte Mengen mit
Werten, `INFO` und Zeitreihen werden Tabellen; Stream-Einträge, JSON-Dokumente (`JSON.GET`) und
Suchtreffer (`FT.SEARCH`) werden Dokumente. Die Makros sind in Millisekunden, wie Redis Zeiten
speichert. Eine Variable füllt ein Argument, nie den Befehl; schreib ein Argument in einfache
Anführungszeichen, damit ein `$` Text bleibt. Das Schema listet bis zu 1.000 mit `SCAN` gefundene
Schlüssel mit ihren Typen. Gib Kalzit einen ACL-Benutzer, der nur lesen darf
(`ACL SETUSER kalzit on >... ~* -@all +@read -@dangerous +ping +info +select`).

### Oracle

Oracle Database wird mit SQL abgefragt und braucht keinen Oracle Client: Kalzit spricht das
Netzwerkprotokoll von Oracle selbst, unter Windows und Linux. Gib den **Dienstnamen** ein (etwa
`FREEPDB1`). Jede Abfrage läuft in einer schreibgeschützten Transaktion, die danach zurückgerollt
wird; Datenbank-Links (`table@link`), Texte in `q'...'` und Pakete, die das Netzwerk oder Dateien
erreichen (`UTL_HTTP`, `UTL_FILE`, `DBMS_XMLGEN`, ...), werden abgelehnt. Schreib die
Zeilengrenze als `FETCH FIRST 100 ROWS ONLY`. Zeiten werden als UTC gelesen. Kalzit folgt keiner
Umleitung eines Listeners an eine andere Adresse und spricht keine native Netzwerkverschlüsselung
von Oracle; schalte **TLS verwenden** (TCPS) ein, was empfohlen ist: über einfaches TCP lässt sich
der Anmeldeablauf auf eine ältere, schwächere Form herabstufen. Mit TLS vertraut Kalzit dem
eingegebenen **CA-Zertifikat** oder sonst den in Kalzit eingebauten öffentlichen
Zertifizierungsstellen (nicht dem Zertifikatsspeicher des Systems). Die schreibgeschützte
Transaktion hält keine Funktion auf, die in einer autonomen Transaktion schreibt, deshalb sind die
Rechte der Anmeldung die echte Grenze: Gib ihr `CREATE SESSION`, `SELECT` auf das, was sie lesen
soll, und kein `EXECUTE` über das hinaus, was die Abfragen brauchen. Sequenzen (`NEXTVAL`,
`CURRVAL`) werden abgelehnt.

### BigQuery, Snowflake und Databricks SQL

Die drei Data-Warehouses werden mit SQL über ihre REST-APIs abgefragt. Jede Abfrage läuft als Job
im Warehouse und kostet dort Geld, deshalb ist der Abfrage-Cache für sie standardmäßig an, und
Kalzit bricht eine Abfrage ab, auf die es nicht mehr wartet. BigQuery schätzt jede Abfrage zuerst
in einem Probelauf und lehnt eine ab, die über **Höchstens abgerechnete Bytes je Abfrage** der
Datenquelle liegt. Einrichtung, Anmeldung und die Rollen nur zum Lesen stehen unter
[Data-Warehouses](warehouses.md).

### InfluxDB

Wähle die **InfluxDB-Version**: 1.x beantwortet InfluxQL (und ab 1.8 Flux, wenn es eingeschaltet
ist), 2.x Flux und InfluxQL, 3.x SQL und InfluxQL. 2.x braucht die **Organisation** für Flux und ein
**API-Token**; 1.x mit Authentifizierung nimmt einen Benutzernamen und ein Passwort; 3.x nimmt ein
Token oder keins, wenn der Server ohne Authentifizierung läuft. **Datenbank oder Bucket** ist der
Standard für InfluxQL und SQL und wird in Flux zu `v.bucket`; das Schema (Measurements, Felder, Tags)
für Vorschläge wird daraus gelesen.

Im Abfrage-Editor wählst du die **Sprache** je Abfrage. In Flux übernehmen `v.timeRangeStart`,
`v.timeRangeStop` und `v.windowPeriod` den Zeitraum und das Intervall des Dashboards, wie in den
eigenen Werkzeugen von InfluxDB; InfluxQL hat `$__timeFilter` und `GROUP BY time($__interval)`; SQL
hat die SQL-Makros. Variablen stehen innerhalb von Strings (`r.host == "$host"`, `host = '$host'`).
Kalzit lehnt Flux ab, das schreibt (`to`, `wideTo`, in jeder Schreibweise), Pakete importiert, die
andere Systeme erreichen (`http`, `sql`, `csv`, ...), oder mit einem Alias importiert, und Flux, das
`host` oder `token` nennt (lies so eine Spalte als `r.host`), und InfluxQL, das etwas anderes ist als
ein `SELECT` ohne `INTO` oder ein `SHOW`. Serien werden zu einer Zeitreihe mit einer Linie je Serie,
beschriftet mit ihren Tags.

### Loki

Log-Abfragen (`{app="api"} |= "error"`) zeigen einen Eintrag je Logzeile mit ihrer Zeit, der Zeile
und den Stream-Labels, neueste zuerst; **Reihenfolge** schaltet auf älteste zuerst um, und
**Höchstzahl Zeilen** (standardmäßig 1.000, höchstens das Zeilenlimit) begrenzt die Zeilen.
Metrikabfragen (`sum by (level) (count_over_time({app="api"}[$__interval]))`) liefern eine Zeitreihe
wie Prometheus. Der Editor schlägt die Labels der letzten sechs Stunden und ihre Werte innerhalb
eines Matchers vor (`{app="`). Für ein Loki mit mehreren Org-IDs setze die **Loki-Org-ID**; eine
Änderung braucht die Geheimnisse erneut, wie die URL. **Live** führt die Abfrage im Intervall des
Dashboards erneut aus; Lokis eigenes Live-Tail wird nicht genutzt.

### Tempo

Gib die URL der HTTP-API von Tempo an (Port 3200, oder das Query-Frontend), nicht den
OTLP-Empfänger. Eine Abfrage wird vorerst als JSON im Abfrage-Editor geschrieben:

- eine Suche ohne Abfragesprache, etwa `{"service": "shop", "status": "error", "minDuration":
  "250ms"}` (dazu `operation`, `tags`, `maxDuration`, `limit`; standardmäßig 100 Traces,
  höchstens 1.000). Sie liefert eine Tabelle mit einer Zeile je Trace und zeigt das TraceQL, das
  Kalzit dafür geschrieben hat;
- selbst geschriebenes TraceQL, `{"traceql": "{ span.http.status_code >= 500 }"}`;
- `{"traceId": "4bf92f3577b34da6a3ce929d0e0e4736"}` liefert diesen ganzen Trace in der Form
  `trace`;
- `{"tagValues": "resource.service.name"}` liefert die Werte eines Tags als Tabelle, für
  Variablen.

Variablen (`$name`) wirken in jedem Suchfeld, in TraceQL nur in Zeichenketten in
Anführungszeichen, wie in PromQL. **Verbindung testen** fragt die Echo- und Tag-Endpunkte von
Tempo; der Editor schlägt die Tags mit Bereich (`resource.service.name`, `span.http.method`) und die
Namen von Diensten und Operationen vor. Für ein Tempo mit mehreren Mandanten setze die
**Tenant-ID**. Was ein Trace ist und welche Schritte auf ihm wirken, steht unter
[Traces](traces.md).

### Jaeger

Gib die URL des Abfragedienstes von Jaeger an (Port 16686, den auch Jaegers eigene Oberfläche
nutzt), nicht den Collector. Eine Abfrage wird vorerst als JSON geschrieben:

- eine Suche, etwa `{"service": "shop", "operation": "checkout", "tags": {"http.status_code":
  "500"}, "status": "error", "minDuration": "250ms"}`; `service` ist Pflicht, standardmäßig 20
  Traces, höchstens 1.000. Sie liefert eine Tabelle mit einer Zeile je Trace samt Spans, Fehlern
  und Diensten;
- `{"traceId": "0af7651916cd43dd8448eb211c80319c"}` liefert diesen ganzen Trace in der Form
  `trace`;
- `{"list": "services"}` und `{"list": "operations", "service": "shop"}` liefern Tabellen, für
  Variablen.

`$name` nimmt in jedem Textfeld den Wert einer Variablen an. Jaegers Tags `span.kind`, `error`,
`otel.status_code`, `otel.status_description` und `otel.scope.name` werden Art, Status und Scope
des Spans; Logs werden Ereignisse; Verweise außer dem auf den Eltern-Span werden Links. Siehe
[Traces](traces.md).

## Nur lesend

Datenquellen sind nur lesbar. Kalzit lehnt Abfragen ab, die Daten ändern, in jeder Art:

- SQL-Quellen nehmen eine `SELECT`- oder `WITH`-Anweisung an (geparst, nicht per Muster erkannt) und
  führen sie in einer nur lesenden Transaktion aus, wo die Engine eine hat.
- Cypher läuft in einer lesenden Transaktion; GSQL wird geparst und abgelehnt, wenn es schreibt;
  MongoDB-Pipelines, die schreiben, werden abgelehnt; Such-, Loki-, Tempo-, Jaeger- und
  HTTP-Quellen erreichen nur lesende Endpunkte (nie die Span-Empfänger von Tempo oder Jaeger).
- ClickHouse-Abfragen laufen mit `readonly=1`; InfluxDB-Abfragen werden je Sprache geprüft (kein
  `to()` in Flux, kein `INTO` in InfluxQL), und InfluxQL wird so geschickt, dass InfluxDB nur Lesen
  ausführt.
- Redis führt nur lesende Befehle aus einer Liste im Server aus; Graphite wird nur über seine
  Render-API gelesen; Oracle führt jede Abfrage in einer schreibgeschützten Transaktion aus.
- BigQuery-Abfragen laufen nur, wenn der Probelauf von BigQuery
  sie als `SELECT` erkennt; Snowflake und Databricks kennen keine Sitzung nur zum Lesen, dort sind
  die Rolle oder die Rechte in Unity Catalog die einzige echte Grenze
  ([Data-Warehouses](warehouses.md)).
- Eine Abfrage, die Daten ändern würde, wird mit einer Meldung abgelehnt („Datenquellen sind nur
  lesbar“).

Das Einstellungsformular fragt trotzdem nach einem **nur lesenden Login**, und das ist der
eigentliche Schutz: eine PostgreSQL-Rolle nur mit `SELECT`, ein MySQL-Benutzer nur mit dem Privileg
`SELECT`, ein SQL-Server-Login in `db_datareader`, ein MongoDB-Benutzer mit der Rolle `read`, ein
Neo4j-Benutzer mit der Rolle `reader`, `queryreader` bei TigerGraph, ein ClickHouse-Benutzer mit
einem Profil `readonly = 1`, ein InfluxDB-Token nur mit Leserechten auf seine Buckets. Kalzit lehnt
MongoDB-Logins ab, die mehr dürfen, und Server ohne Zugriffskontrolle; bei Memgraph und TigerGraph
prüft es die Rechte des Benutzers und lehnt einen Benutzer ab, der schreiben darf (Memgraph
Community braucht **Benutzer mit Schreibrechten erlauben**, dann schützt nur die Abfrageprüfung die
Daten).

Schalte bei TigerGraph die REST++-Authentifizierung ein (`gadmin config set
RESTPP.Factory.EnableAuth true`, dann `gadmin config apply -y` und `gadmin restart restpp -y`); eine
frische Community Edition startet ohne sie, und dann führt REST++ jede installierte Abfrage für
jeden aus, der es erreicht; **Verbindung testen** warnt davor, und die Seite der Datenquelle behält
die Warnung im Blick. Ein `queryreader` kann den Text installierter Abfragen nicht lesen, also
laufen sie nur, wenn sie unter **Freigegebene installierte Abfragen** stehen; eine, die TigerGraph
als datenändernd markiert, wird selbst dann abgelehnt. Der Abfrage-Editor listet die Parameter der
gewählten Abfrage mit ihren Typen, und ein Parameter ohne Wert nimmt die Dashboard-Variable mit
demselben Namen, wie in geschriebenem GSQL; ein Wert vom falschen Typ (Text für einen `INT`, eine zu
große Zahl) wird abgelehnt, bevor er gesendet wird. Ein `queryreader` von TigerGraph 4.2 wird
angenommen, und seine Auswahl listet die installierten Abfragen des Graphen. Das eigene HTTPS von
TigerGraph braucht eine Enterprise-Lizenz; stelle mit der Community Edition einen Reverse Proxy mit
TLS vor REST++ und den GSQL-Server und gib seine CA unter **CA-Zertifikat** an. Kalzit erneuert ein
abgelaufenes Anmelde-Token selbst.

Graph-Quellen antworten in der Form `graph`: Neo4j und Memgraph über Cypher, TigerGraph über GSQL
(`PRINT` von Knoten- und Kantenmengen wird zum Graphen; andere ausgegebene Werte werden zu einer
Tabelle). Kanten erscheinen nur, wenn die Abfrage sie zurückgibt. Was du mit dem Ergebnis machst,
steht in [Explore](explore.md#graphen) und [Panels](panels.md#graph-panels).

### TigerGraph: Explorer, Schritte und Algorithmen in der Datenbank

**Explorer.** In Graph-Panels funktioniert der Explorer (einen Knoten per Klick erweitern) nur mit
Neo4j und Memgraph; bei einer TigerGraph-Quelle sagt das Panel das und öffnet die Details des
Knotens. Über die API (`{"explore": ...}`, [Datenquellen-API](../../api/datasources.md)) schreibt
Kalzit das GSQL für die Nachbarn eines Knotens aus dem Schema des Graphen (Vertex- und Kantentypen,
ihre Richtungen) und führt es als interpretierte Abfrage mit dem lesenden Benutzer der Quelle aus.
Ungerichteten Kantentypen folgt Kalzit in jede Richtung, einem gerichteten gegen seine Richtung nur
über seinen Rückwärts-Kantentyp; lege Kantentypen also `WITH REVERSE_EDGE` an, wenn du sie
rückwärts erkunden willst (die Antwort sagt, welchen Kalzit nicht folgen kann).

**Schritte in der Datenbank.** Das Zählen der Vertex-Typen läuft in TigerGraph, wenn eine
interpretierte Abfrage nur Vertex-Mengen ausgibt (`PRINT A, B;`): Es zählt das ganze Ergebnis, nicht
nur das, was ins Knotenlimit passt. Andere Schritte laufen auf dem Kalzit-Server.

**Algorithmen.** PageRank, schwach zusammenhängende Komponenten, Kernzahlen, Dreiecke und
Erreichbarkeit laufen in TigerGraph, wenn Kalzits eigene, nur lesende Algorithmus-Abfragen auf dem
Graphen installiert sind (`kalzit_pagerank`, `kalzit_wcc`, `kalzit_kcore`, `kalzit_triangles`,
`kalzit_reachable`). Sie rechnen nur auf den Knoten deines Ergebnisses und den Kanten zwischen
ihnen, schreiben nichts, und Kalzit prüft nach jedem Lauf, dass sie dieselben Kanten gesehen haben
wie dein Ergebnis; sonst, und für jeden anderen Algorithmus, rechnet der Schritt auf dem
Kalzit-Server, und sein Ort sagt warum. Ohne sie funktioniert alles wie bisher, auf dem Server.

Es gibt zwei Wege, sie zu installieren:

- **Kalzit installiert sie (Installations-Zugang).** Schalte an der Datenquelle **Algorithmus-
  Abfragen installieren** ein und gib einen zweiten TigerGraph-Benutzer unter **Installations-
  Benutzer** und **Installations-Passwort** an. Nur Admins der Datenquelle können das setzen, das
  Passwort wird wie jedes Geheimnis verschlüsselt gespeichert, und der Installations-Zugang dient
  nur dazu, Kalzits Abfragen zu installieren, zu aktualisieren, zu entfernen und ihre Texte zu
  lesen; der normale Benutzer bleibt `queryreader` und führt sie aus. Installieren, Aktualisieren
  und Entfernen laufen über die API, nicht über eine Schaltfläche in der Oberfläche:
  `GET /api/orgs/{orgId}/datasources/{id}/tigergraph/algorithms` zeigt den Zustand jeder Abfrage
  und das genaue GSQL, das eine Installation oder Entfernung ausführen würde, mit seiner Prüfsumme,
  und `POST` (installieren oder aktualisieren) oder `DELETE` (entfernen) auf demselben Pfad führt
  nur das Skript aus, dessen Prüfsumme du mitschickst
  ([Datenquellen-API](../../api/datasources.md#tigergraph-the-install-access-and-kalzits-algorithm-queries));
  beides braucht das Recht, die Datenquelle zu bearbeiten (`datasources:write` oder eine
  `admin`-Freigabe an ihr).
  Es fasst nur Abfragen namens `kalzit_...` an, die es selbst installiert hat, bricht ab, wenn ein
  solcher Name jemand anderem gehört, speichert eine Prüfsumme jeder installierten Abfrage und
  führt keine Abfrage aus, deren Text in der Datenbank geändert wurde. Nach einem Kalzit-Update wird
  nichts von selbst ersetzt: Abfragen einer älteren Version rechnen auf dem Server, bis ein Admin
  das Update über die API bestätigt (Abfragen, die Kalzit 0.8.3 oder 0.8.4 installiert hat, stehen
  als `older`). Jede Installation, Aktualisierung und Entfernung steht im Audit-Log, ebenso
  das Speichern des Installations-Zugangs und das Ein- und Ausschalten des Schalters.
- **Ein Administrator installiert sie.** Ersetze `MyGraph` in `algorithms.gsql` (im Kalzit-
  Repository, `server/src/datasources/tigergraph/`), führe die Datei mit `gsql` aus und dann
  `INSTALL QUERY kalzit_pagerank, kalzit_wcc, kalzit_kcore, kalzit_triangles, kalzit_reachable`.
  Weil ein `queryreader` Abfragetexte nicht lesen kann, trage die fünf Namen unter **Freigegebene
  installierte Abfragen** ein; TigerGraph muss melden, dass sie keine Daten ändern.

Der Installations-Zugang muss ein anderer Benutzer sein, der `CREATE_QUERY` und `READ_DATA` hat
(und höchstens `READ_SCHEMA`, `READ_QUERY`, `DROP_QUERY` und `INSTALL_QUERY`); Kalzit prüft seine
Rechte vor jeder Nutzung und lehnt einen ab, der mehr hat (auch Abfragen ausführen oder Daten oder
das Schema schreiben), eine eingebaute Rolle wie `designer` oder `admin` oder Superuser ist
(„Zugang darf zu viel“). In TigerGraph 4.x gehört eine Abfrage dem Benutzer, der sie anlegt, und er
darf sie installieren und entfernen; dafür reicht `CREATE_QUERY` auf dem Graphen. Um eine Abfrage
anzulegen, die Vertices jedes Typs liest, verlangt TigerGraph außerdem `READ_DATA` auf dem Graphen
(READ auf einzelnen Vertextypen reicht nicht). Als Besitzer dürfte dieser Benutzer laut TigerGraph
auch Kalzits fünf lesende Abfragen ausführen; Kalzit führt mit dem Installations-Zugang nie eine
Abfrage aus. Für den Graphen `social`:

```
CREATE USER
GRANT CREATE ON ALL QUERIES IN GRAPH social TO kalzit_install
GRANT READ ON ALL DATA IN GRAPH social TO kalzit_install
```

(`CREATE USER` fragt nach dem Namen, `kalzit_install`, und dem Passwort.) Das geht auch in der
Community Edition, die keine eigenen Rollen kennt; in der Enterprise Edition kannst du das Recht
stattdessen einer Rolle geben (`CREATE ROLE kalzit_installer`, dasselbe `GRANT ... TO
kalzit_installer`, dann `GRANT ROLE kalzit_installer ON GRAPH social TO kalzit_install`). Prüfe es
mit `SHOW PRIVILEGE ON USER kalzit_install`. Die Algorithmus-Abfragen brauchen TigerGraph 4.x.

**Vervollständigung.** Der GSQL-Editor vervollständigt Vertex- und Kantentypen mit ihren Attributen
und den Richtungen, in denen einem Kantentyp gefolgt werden kann, sowie die Akkumulator-Typen von
GSQL.

### Graphalgorithmen (Neo4j GDS, Memgraph MAGE)

Cypher darf die Graphalgorithmen von Neo4j Graph Data Science (GDS) und Memgraph MAGE aufrufen,
aber nur die, die lesen, aus einer geprüften Liste; der Server prüft jede Abfrage.

- **Neo4j GDS**: die Modi `stream` und `stats` der gelisteten Algorithmen, etwa
  `gds.louvain.stream`, `gds.leiden.stream`, `gds.pageRank.stream`, `gds.betweenness.stream`,
  `gds.wcc.stream`, `gds.nodeSimilarity.stream` oder `gds.shortestPath.dijkstra.stream`, auch in
  den Stufen `alpha` und `beta`, dazu `gds.graph.list`, `gds.version` und die Funktionen
  `gds.util.asNode`, `gds.util.asNodes` und `gds.similarity.*`. Abgelehnt: die Modi `write` und
  `mutate`, `estimate` und jede andere `gds.graph.*`-Prozedur, `gds.graph.project` eingeschlossen.
- **Memgraph MAGE**: die `get`-Prozeduren, die rechnen, ohne etwas zu behalten, etwa
  `community_detection.get`, `community_detection.get_subgraph`, `pagerank.get`,
  `betweenness_centrality.get`, `degree_centrality.get` und `weakly_connected_components.get`.
  Abgelehnt: die Online-Module (`set`, `update`, `reset`), Loader, Exporter und `periodic` sowie
  `cycles.get` und `node_similarity.*`, deren Aufwand mit dem Graphen zu schnell wächst. Memgraph
  erzwingt keine lesenden Transaktionen und stoppt keinen laufenden Algorithmus; starte Memgraph
  also mit einem Abfrage-Timeout (`--query-execution-timeout-sec`, standardmäßig 600; senke ihn für
  geteilte Server): Dort ist die Liste die einzige Grenze.
- APOC-Prozeduren bleiben abgelehnt, ebenso jede Prozedur, die nicht auf der Liste steht.

GDS läuft auf einem Graphen, der in seinen In-Memory-Katalog projiziert ist. Projizieren ändert
diesen Katalog, der die lesende Transaktion überdauert, die Kalzit zurückrollt, und eine Projektion
kann viel Speicher brauchen; darum projiziert oder entfernt eine Abfrage in Kalzit nie einen
Graphen: Ein Administrator projiziert ihn in Neo4j (zum Beispiel
`CALL gds.graph.project('people', 'Person', 'KNOWS')`), und Abfragen in Kalzit nennen ihn:

```cypher
CALL gds.louvain.stream('people') YIELD nodeId, communityId
RETURN gds.util.asNode(nodeId).name AS name, communityId ORDER BY communityId
```

Der Graph wird als Text oder als `$parameter` genannt, und eine optionale Konfiguration wird als Map
ausgeschrieben (`CALL gds.pageRank.stream('people', {maxIterations: 20})`). Abgelehnt: anonyme
Projektionen von GDS 1.x (`nodeQuery`, `relationshipQuery`, `nodeProjection`,
`relationshipProjection`), die Cypher als Text tragen, und die Einstellungen `sudo` (schaltet die
Speicherprüfung von GDS ab) und `concurrency`, `readConcurrency`, `writeConcurrency` (der Standard
von GDS gilt).

`gds.graph.list` zeigt jedem abfragenden Benutzer die Konfiguration jedes Graphen, den der Login
sehen kann, einschließlich des Cyphers einer Cypher-Projektion. Gib Kalzit einen Login, der nur
Graphen sieht, die für Kalzit gedacht sind, oder halte vertrauliches Cypher aus Projektionen heraus.

**Communities in Graph-Panels.** Das Panel berechnet Communities im Browser für bis zu 2.000 Knoten.
Für einen größeren Graphen aus einer Neo4j- oder Memgraph-Quelle und eine betrachtende Person, die
diese Quelle abfragen darf (`datasources:query`), fragt es die Datenbank: Memgraph führt
`community_detection.get_subgraph` von MAGE über die gezeigten Knoten aus; Neo4j führt GDS Louvain
auf einem Graphen aus, den Kalzit aus den gezeigten Knoten unter einem für diese Anfrage erzeugten
Namen projiziert und gleich danach entfernt, auch wenn die Anfrage auf halbem Weg aufgegeben wird;
pro Quelle läuft immer nur eine solche Anfrage, und einen zurückgebliebenen Graphen (eine
abgebrochene Verbindung) entfernt eine spätere Anfrage, sobald er älter ist als das Zeitlimit der
Anfrage plus 10 Minuten, sodass Kalzit-Server, die sich eine Datenbank teilen, die Graphen der
anderen behalten. Diese Abfragen sind im Server festgelegt, nicht von jemandem getippt. Ohne GDS
oder MAGE oder ohne das Recht sagt das Panel, dass Communities bis 2.000 Knoten berechnet werden.
Für Neo4j braucht das GDS 2.4 oder neuer, und der Benutzer braucht das Recht, GDS-Prozeduren
auszuführen.

## Ziele

Quellen dürfen auf private Netze und localhost zeigen. Immer abgelehnt werden Kalzits eigener
Datenordner und seine Datenbank, Link-Local- und Cloud-Metadaten-Adressen sowie SQLite- oder andere
Dateien außerhalb der Ordner, die ein Server-Admin erlaubt hat (die Server-Einstellungen
**datasources.sqlite_dirs** und **datasources.file_dirs**). Administratoren können Quellen weiter auf
eine Liste von Hosts und Netzen beschränken (**datasources.allowed_targets**). Eine abgelehnte
Adresse zeigt „Der Server erlaubt keine Verbindungen zu dieser Adresse“. Nur ein Admin der
Datenquelle kann ändern, wohin eine Quelle sich verbindet.

## Eine Verbindung testen

**Verbindung testen** im Formular prüft die Einstellungen, die du eingegeben hast, gespeichert oder
nicht, sodass du eine Änderung ausprobieren kannst, bevor du sie behältst; bei einer bearbeiteten
Quelle wird ein Passwort, das du leer lässt, aus der gespeicherten Quelle genommen. **Verbindung
testen** im Kopf der Seite und **Testen** im Seitenbereich der Liste prüfen die gespeicherte Quelle. So oder so: Die Quelle ist erreichbar, der
Login funktioniert und der Login ist nur lesend. Ein Test ungespeicherter Einstellungen folgt
denselben Regeln wie das Speichern (private Netze, Kalzits eigene Datenbank, Ordner) und braucht das
Recht, Datenquellen zu ändern. Er zeigt die Engine und Version und die Antwortzeit („Verbunden in
N ms“) oder den Grund für das Scheitern. Ein Login mit Administratorrechten (ein
PostgreSQL-Benutzer mit allen Rechten, ein SQL-Server-Sysadmin) wird gemeldet, mit dem Rat, einen nur lesenden Login
zu verwenden.

Hat der letzte Test im Formular bestanden und speicherst du genau das Getestete, wird die
gespeicherte Quelle noch einmal getestet und dieses Ergebnis ist ihr letzter Test; die Liste zeigt
sie also sofort als getestet.

## Standard-Datenquelle

Eine Datenquelle der Organisation kann ihre Standard-Datenquelle sein: **Als Standard festlegen**
im Menü einer Quelle in der Liste oder **Standard-Datenquelle** im Formular, für alle, die die
Quelle ändern dürfen. Die Liste markiert sie mit **Standard**. Explore und neue Panels beginnen
damit, wenn keine Quelle gewählt ist, und ein Grafana-Import schlägt sie für Grafanas
Standardquelle vor. Wird eine andere Quelle Standard, wechselt er dorthin; eine Quelle im
Papierkorb ist nie Standard.

Grafanas Adressen führen zu denselben Seiten: `/datasources` und `/connections/datasources` zu den
Datenquellen, `/connections/datasources/new` zum Hinzufügen.

## Zugriff je Team

Über ihre Rolle hinaus bekommen Mitglieder, Teams oder Rollen Zugriff auf eine einzelne Datenquelle
mit **Zugriff verwalten…** (im Seitenpanel oder im Formular): **Darf abfragen** (eigene Abfragen in
Explore und Panels), **Darf bearbeiten** (auch die Verbindung und ihre Einstellungen ändern) und
**Darf verwalten** (auch entscheiden, wer Zugriff hat). Ein Entzug beendet freie Abfragen, Tests und
das Lesen des Schemas sofort. Ein Mitglied, das eine Quelle nicht sehen darf, bekommt „nicht
gefunden“. Siehe [Verwaltung](administration.md#rollen-und-rechte).

## Papierkorb

**Löschen…** verschiebt eine Datenquelle in den **Papierkorb** (**Datenquellen** > **Papierkorb**).
Dashboards, die sie nutzen, zeigen einen Fehler, bis du sie wiederherstellst (**Wiederherstellen**). Nur
Mitglieder, die Datenquellen ändern dürfen, sehen den Papierkorb. Eine Quelle bleibt mit ihren
gespeicherten Passwörtern 30 Tage im Papierkorb, dann wird sie endgültig gelöscht; ein Server-Admin
stellt die Zahl der Tage unter **Einstellungen > Speicher und Aufbewahrung** ein („Papierkorb der
Datenquellen (Tage)“, 1 bis 3650). Jede Zeile des Papierkorbs zeigt den Tag, an dem ihre Quelle
geht.

**Endgültig löschen…** im Papierkorb entfernt eine Datenquelle samt ihren gespeicherten Passwörtern
und Schlüsseln endgültig, nachdem du bestätigt hast. Das geht nicht, solange ein Dashboard (auch
eines im Papierkorb) oder ein Bibliothekspanel die Quelle noch nutzt; die Meldung sagt, wie viele,
also nimm die Quelle zuerst aus ihnen heraus. Das Löschen wird ins Audit-Log geschrieben. Es braucht
das Recht, zu ändern, wohin eine Quelle sich verbindet (ein Admin der Datenquelle). Ältere Versionen
eines Dashboards, die die Quelle genutzt haben, nennen sie weiterhin: Stellst du so eine Version
wieder her, zeigt sie für ihre Panels „Datenquelle nicht gefunden“, bis du eine andere Quelle
wählst.

![Formular für eine PostgreSQL-Datenquelle](../../screenshots/data-source.png)
