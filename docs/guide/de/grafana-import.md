[English](../grafana-import.md) | Deutsch

# Grafana-Dashboards importieren

Kalzit wandelt Dashboards, die aus Grafana als JSON exportiert wurden, in Kalzit-Dashboards um. Der
Import liest nur die JSON-Datei: Keine Abfrage läuft, keine Datenquelle wird kontaktiert. Jede
Datenquelle des Dashboards ordnest du einer Kalzit-Datenquelle zu. Der Import umfasst Dashboards;
Alerts, Benutzer, Datenquellen und anderer Inhalt aus Grafana werden nicht importiert.

## Was gelesen wird

- Das klassische Dashboard-JSON ab `schemaVersion` 6 (42 ist die von Grafana 13; eine neuere wird
  gelesen, und der Bericht sagt es): Das alte Layout mit `rows` und Breiten in Zwölfteln (vor 16)
  wird auf das Raster mit 24 Spalten gelegt, das `gridPos`-Layout wird übernommen, wie es ist. Ein
  Export, der das Dashboard einpackt (`{ "dashboard": ..., "meta": ... }`), geht auch, ebenso die
  Ressourcen aus „Export as code“ von Grafana 12 und 13: die v1-Ressource (das klassische JSON in
  `spec`) und die v2-Ressource (`elements` und `layout`, Grafana 13s Standard). Aus v2 werden
  Raster- und Zeilen-Layouts übernommen, Tabs werden zu Zeilen nacheinander, und das automatische
  Raster wird in festen Spalten angeordnet; der Bericht sagt es.
- **Panels** mit Gegenstück in Kalzit: Zeitreihe (auch das alte Graph-Panel), Stat (auch das alte
  Singlestat), Gauge, Balken-Gauge, Tabelle (auch die alte Tabelle), Tortendiagramm,
  Balkendiagramm, Heatmap, Histogramm, XY-Diagramm (seine erste Serien-Zuordnung: X-, Y-, Größen-
  und Farbfeld, Punkte oder Linien), Trend (mit seinem X-Feld), Zustands-Zeitleiste,
  Statusverlauf, Text, Node Graph (als Netzwerk-Panel), Geomap (als Karte), Logs (als
  Dokumente-Panel) und Traces (als Trace-Panel). Ein Panel, von dessen Abfragen keine umgewandelt
  werden konnte, wird ausgelassen; eins, das einen Teil seiner Abfragen verloren hat, ist
  angenähert. Die alten Graph- und Singlestat-Panels bringen Einheit, Grenzen, Nachkommastellen,
  Legende, Schwellenwerte und Wertzuordnungen mit; Optionen, die die neuen Panels nicht haben,
  stehen im Bericht. HTML-Text-Panels werden zu Markdown (Überschriften, Hervorhebung, Code,
  Listen, Links, Zeilenumbrüche); Skripte, Stile und andere Tags fallen weg und stehen im Bericht.
  Ein ausgelassenes Panel hinterlässt an seinem Platz ein Text-Panel, das es nennt und auf den
  Bericht verweist, damit die Lücken im Layout sichtbar bleiben.
- **Bibliothekspanels**: Ein Export mit „Export for sharing externally“ bringt sie mit
  (`__elements`); sie werden normale Panels des Dashboards, und der Bericht sagt es. Ein
  Bibliothekspanel, auf das die Datei nur verweist, wird ausgelassen und hinterlässt ein
  Text-Panel. Kopien, die eine Wiederholung in der Datei gespeichert hat, fallen weg: Kalzit
  wiederholt das Panel selbst.
- **Geomap**: Marker-Ebenen werden Punkt-Ebenen mit ihrem Ort (Koordinaten, Geohash oder
  Nachschlagen eines Ländercodes), Größenfeld, Größen und Abfrage; die Grundkarte wird zu den
  mitgelieferten Umrissen. Heatmap-, Routen-, GeoJSON- und andere Ebenen, andere
  Nachschlagelisten als Länder und ein fester Ausschnitt stehen im Bericht, ebenso das
  Nachschlagen nach Ländernamen, denn Kalzits Karte nimmt nur Ländercodes.
- **Abfragen** für Prometheus (PromQL), Loki (LogQL), PostgreSQL, MySQL, SQL Server, SQLite und
  ClickHouse (der SQL-Text; `$__timeFilter`, `$__timeFrom`, `$__timeTo` und `$__interval`
  funktionieren in Kalzit, andere Makros werden gemeldet), Elasticsearch und OpenSearch (die
  Lucene-Abfrage; ein Datums-Histogramm mit einem Terms-, Histogramm- oder Filter-Bucket und
  Mittelwert, Summe, Minimum, Maximum, Anzahl verschiedener Werte, Anzahl, erweiterten
  Statistiken, Perzentilen, Ableitung, kumulierter Summe oder serieller Differenz wird dieselbe
  Aggregation, andere werden gemeldet), InfluxDB (InfluxQL- oder Flux-Text), Tempo (TraceQL oder eine Trace-ID) und Jaeger
  (Dienst und Operation oder eine Trace-ID). Abfragen aus Grafanas Abfrage-Baukasten ohne Text
  werden ausgelassen. `[[name]]` wird zu `$name`. Kalzit bindet Werte von Variablen als
  Parameter; Formate, die Werte nur in Anführungszeichen setzen oder verbinden (`:sqlstring`,
  `:singlequote`, `:csv` in `IN (...)`, `:regex` und `:pipe` in einem Regex-Vergleich von PromQL
  oder LogQL), werden zur einfachen Variable, `:raw` und `:doublequote` als Name werden zu
  `${name:identifier}`, andere Formate stehen im Bericht. Schritt-Optionen von Prometheus und
  Loki werden zum kleinsten Schritt der Abfrage, sofortige Loki-Abfragen bleiben sofortig, andere
  Abfrage-Optionen stehen im Bericht. Eine SQL-Variable, die Grafana in
  Anführungszeichen braucht (`host = '$host'`), verliert sie, denn ein gebundener Wert braucht
  keine; ein Text in Anführungszeichen um eine Variable (`'%$host%'`) wird zu einer Verkettung,
  und ein Vergleich mit einer Variable, die mehrere Werte haben kann (Mehrfachauswahl oder
  „Alle“), wird zu einem Listentest (`channel = $channel` zu `channel IN ($channel)`); der
  Bericht nennt jede Änderung. Eine SQL-Zeitreihe in der langen Form wird über einen
  Pivot-Schritt zu einer Reihe je Metrik.
- **PromQL und LogQL**: Eine Variable außerhalb eines Label-Werts in Anführungszeichen
  (`[$interval]`, `topk($n, ...)`, `offset $shift`) läuft nur aus einer Intervall-, Konstanten-
  oder eigenen Variable, deren Werte alle Dauern oder Zahlen sind; der Bericht nennt jede solche
  Stelle. `$__range_s`, `$__range_ms` und `$__auto` funktionieren in Kalzit; andere Makros werden
  gemeldet.
- **Datenquellen**: Eine Zuordnung muss zur Abfrage passen. Eine Abfrage für eine andere Art
  (etwa PromQL auf einer SQL-Quelle) wird mit dem Grund ausgelassen, auch wenn Grafanas
  Standardquelle zur Standardquelle der Organisation von anderer Art wird.
- **Variablen**: eigene Werte, Abfrage (mit der Abfrage in der Sprache der zugeordneten Quelle),
  Konstante, Textfeld und Intervall, mit „Alle“ (`includeAll`, sein eigener Wert und eine
  gespeicherte Auswahl von „Alle“), getippten Werten (`allowCustomValue`) und bei
  Abfrage-Variablen dem regulären Ausdruck, der Sortierung (natürliche Sortierung wird zur
  Sortierung nach Namen) und wann die Werte neu gelesen werden. Ein regulärer Ausdruck, den Kalzit
  nicht ausführen kann (Lookaround, Rückverweise), fällt weg und wird gemeldet. Auf
  Prometheus-Quellen werden Grafanas Hilfsfunktionen `label_values(...)`, `label_names(...)`,
  `metrics(...)` und `query_result(...)` zu den Hilfsformen von Kalzit (eine, die sich nicht
  lesen lässt, wird ausgelassen und gemeldet); auf anderen Quellen werden sie ausgelassen.
  **Datenquellen-Variablen** behalten ihre Art von Quelle und ihren regulären Ausdruck, mit einer
  zugeordneten Quelle dieser Art als Standard (die aktuelle Wahl, wenn sie zugeordnet ist); Panels
  auf `${ds}` folgen der Variable, daher braucht nur die Quelle, mit der sie beginnt, eine
  Zuordnung. Ein gespeicherter Wert, der nicht zu den Werten einer Variable gehört, wird durch
  ihren ersten Wert ersetzt, und der Bericht sagt es. Ausgeblendete Variablen (Grafanas `hide`)
  bleiben ausgeblendet: nur der Name oder die ganze Variable, deren Wert weiter gilt.
  **Ad-hoc-Variablen** behalten ihre Quelle, wenn sie Filter anwenden kann, und die Filter, deren
  Vergleich die Quelle anwendet: `=`, `!=`, `=~` und `!~` bei Prometheus und Loki, dazu `<` und
  `>` bei Elasticsearch, `=`, `!=`, `<` und `>` bei SQL-Quellen. Ein Dashboard hat höchstens 20
  Filter über alle seine Ad-hoc-Variablen; weggelassene Filter zählt der Bericht. Eine eigene
  Variable mit genau zwei Werten wie `true, false`, `on, off`, `yes, no` oder `1, 0`, ohne
  Mehrfachauswahl, „Alle“ oder getippte Werte, wird zu einem **Schalter**, und der Bericht sagt
  es.
- **Zeilen** mit Titel, eingeklapptem Zustand und Wiederholung, **Wiederholungen** von Panels,
  **Anmerkungsabfragen** (nicht Grafanas eingebaute), **Links**, **Schlagwörter** und die
  **Zeiteinstellungen**: Zeitraum, Aktualisierung, Zeitzone, Wochenbeginn, Geschäftsjahr,
  Verzögerung von „jetzt“, Aktualisierungsintervalle und das gemeinsame Fadenkreuz oder Tooltip.
- **Optionen**: siehe den nächsten Abschnitt. Jede Option landet nur dort, wo der Editor des
  Kalzit-Panels sie zeigt; ein importiertes Panel enthält nichts, was seine Optionen nicht zeigen.
- **Transformationen** mit einem Kalzit-Schritt: organize (Felder ordnen und umbenennen), filter
  fields by name, filter data by values (Zeilen filtern), limit, convert field type, reduce, merge
  (als „Untereinander stellen“: Zeilen mit gleichen Werten werden nicht zusammengefasst), series
  to rows, add field from calculation (Rechnungen mit zwei Werten und Zeilensumme, -mittelwert,
  -minimum und -maximum, als Berechnen-Schritt), join by field (als Verbinden-Schritte), group by
  (als Gruppieren-Schritt) und sort by (als Sortieren-Schritt). Ein Schritt, den eine Variable
  steuert, wird weggelassen und gemeldet, denn Schritte in Kalzit nehmen feste Namen und Zahlen.
  Schritte für eine Tabelle wirken auf die erste Abfrage, bis ein merge oder series to
  rows die Abfragen zusammenführt; der Bericht sagt das. Andere Transformationen sowie
  Berechnungen und Bedingungen ohne Gegenstück werden weggelassen und gemeldet. Ein Namensmuster
  ohne Schrägstriche muss wie in Grafana auf den ganzen Namen passen. Ein regulärer Ausdruck, den
  Kalzit nicht lesen kann, kostet nur seine Bedingung oder den Namensfilter, mit einem Hinweis, der
  ihn nennt.

## Optionen: was übernommen wird und was nicht

| Grafana | In Kalzit |
| --- | --- |
| Einheiten (`currencyEUR`, `percent`, `percentunit`, `ms`, `s`, `bytes`, `decbytes`, `bps`, `binBps`, `short`, `none`, `reqps`, ...) | Dieselbe Einheit aus dem Katalog (Euro, Prozent, Bytes, ...). Die Datumsformate ISO und US werden zu Kalzits Einheit „Datum und Uhrzeit“ in Ortszeit; der Bericht meldet das als nächstliegende Einheit. Einheiten ohne eine solche, auch solche, die in anderen Stufen skalieren (`kbytes`, `Bps` als SI-Bytes pro Sekunde, `bits` und `binbps` als binäre Bits, `pps`, `rpm` als Lesevorgänge pro Minute, andere Währungen, `prefix:`), werden zum **eigenen Suffix** mit ihrem Zeichen und gemeldet; eine unbekannte Kennung fällt weg und wird gemeldet. |
| Nachkommastellen, Minimum und Maximum, Anzeigename, Text für „kein Wert“ | Übernommen. |
| Schwellenwerte | Farben werden zum nächsten Ton (Grün, Gelb und Orange, Rot, Blau, Lila) oder bleiben eine freie Farbe; `transparent` wird neutral und wird gemeldet. |
| Wertzuordnungen: Wert, Bereich, Regex | Mit Text und Ton übernommen, auf jedem Panel mit Wertzuordnungen (Kennzahl, Messuhr, Balkenanzeige, Balkendiagramm, Kreisdiagramm, Tabelle, Zeitreihe, Zustandsverlauf, Statusraster). Besondere Treffer (null, NaN, true, false, leer) werden gemeldet. |
| Feld-Überschreibungen nach Name, nach einer Liste von Namen, nach regulärem Ausdruck | Überschreibungen **Mit dem Namen** oder **Passend zu einem regulären Ausdruck**, mit Farbe, Einheit, Minimum und Maximum, Nachkommastellen, Anzeigename, Wertzuordnungen, Schwellenwerten, Linienbreite und den anderen Optionen des Diagrammstils, Zellanzeige, Spaltenbreite und dem ersten Datenlink. Andere Auswahlarten (nach Typ, nach Abfrage, nach Wert) und andere Eigenschaften werden gemeldet. |
| `legendFormat` von Prometheus und Loki | Die Vorlage **Namen der Reihen** der Zeitreihe (`{{label}}` und Text). Abfragen mit verschiedenen Formaten teilen sich das erste; andere Panel-Arten melden es. |
| Zeitreihe: Zeichenstil, Linieninterpolation, Linienbreite, Deckkraft der Füllung, Stapeln (normal, Prozent), Punkte, Linienstil, Lücken, Balkenausrichtung, Anzeige der Schwellenwerte (`line`, `area`, `line+area`; gestrichelt wird durchgezogen) | Die gleichnamigen Optionen des Diagrammstils. Ausgeblendete Reihen und Transformationen von Reihen werden gemeldet. |
| Farbschemata | Bei Zeitreihen: Palette, feste Farbe, Schwellenwerte, `shades` (eine Farbe) und die stufenlosen Schemata (Grün-Gelb-Rot, Blautöne; andere werden zum nächstliegenden und gemeldet). Bei Balkendiagrammen werden die Grün-nach-Rot-Schemata zu Schwellenfarben; andere Schemata werden gemeldet. |
| Legenden (Art, Platz, Breite, Werte) und Tooltips (Art) | Übernommen bei Zeitreihe, XY-Diagramm, Trend, Balkendiagramm, Tortendiagramm, Histogramm, Zustands-Zeitleiste und Statusverlauf. Legendenwerte bei Zeitreihen und Balkendiagrammen: letzter, erster, Summe, Perzentile und die übrigen Rechnungen, die Kalzit kennt (Standardabweichung und Varianz über eine Stichprobe); die anderen werden gemeldet. Sortierung, ausgeblendete Nullen und Größe des Tooltips bei Zeitreihen; sonst wird seine Sortierung gemeldet. |
| Werteachse (Platzierung, Beschriftung, Breite, Gitterlinien, Farbe, Achsenlinie, lineare, logarithmische oder Log-um-null-Skala, Null in der Mitte, weiche Grenzen) | Übernommen bei Zeitreihe, Balkendiagramm und Histogramm. Der lineare Bereich von „Log um null“ wird gemeldet: In Kalzit ist er fest. |
| Kennzahl (`stat`), Messuhr (`gauge`), Balkenanzeige (`bargauge`), Kreisdiagramm (`piechart`) | Berechnung (letzter, Mittelwert, Minimum, Maximum, Summe; andere werden gemeldet), Farb-, Graph- und Textmodus, Schwellenmarken, LCD-Anzeige, Ausrichtung, Anzeige von Wert und Name, Form des Kreisdiagramms (Kreis oder Ring) und Legendenwerte. |
| Balkendiagramm | Werte gezeigt oder nicht. Waagrechte Balken und Stapeln werden gemeldet: Das Balkendiagramm von Kalzit steht aufrecht, mit Balken nebeneinander. |
| Heatmap | Zählen in Buckets oder fertige Buckets lesen, Anzahl der Buckets, die Quadratwurzel-Farbskala und die Einheit der Achse. Bucket-Größen, logarithmische Buckets und Farbschemata werden gemeldet. |
| Tabelle | Die Zellarten Gauge, farbiger Hintergrund und farbiger Text werden zur Zellanzeige, dazu Spaltenfilter und -breiten. Der Organize-Schritt wird zu einem Schritt, der Spalten ausblendet, ordnet und umbenennt (siehe Transformationen oben); Überschreibungen treffen dann wie in Grafana die neuen Namen. Die Fußzeile und die Start-Sortierung werden gemeldet. |

## Der Bericht

Jedes Element bekommt eine Zeile: **übernommen**, **angenähert** (mit dem, was sich geändert hat)
oder **ausgelassen** (mit dem Grund). Der Bericht bleibt beim Dashboard; die API liefert ihn unter
`GET /api/orgs/{orgId}/dashboards/{dashboardId}/import-report`. Das umgewandelte Dashboard
durchläuft dieselben Prüfungen wie jedes Speichern, auch das Recht, jede zugeordnete Datenquelle
abzufragen.

## In der Oberfläche

**Dashboards > Aus Grafana importieren** führt durch vier Schritte; der letzte, Fertig, öffnet das Dashboard. Zuerst die Datei: hochladen
oder ihr JSON einfügen, das Dashboard benennen und seinen Ordner wählen (ein Ordner mit dem
Namen aus Grafanas Antwort, `meta.folderTitle`, ist vorgeschlagen, wenn du dort Dashboards
anlegen darfst). Konstanten, nach denen ein Export für eine andere Instanz fragt, bekommen je
ein Feld, wie beim Import in Grafana. Dann die Datenquellen:
Jede Quelle der Datei bekommt eine von Kalzit, vorgeschlagen nach Name und Art (Grafanas
Standardquelle: die Standard-Datenquelle der Organisation), oder wird weggelassen; ihre Panels entfallen dann. Zuletzt der Bericht, bevor etwas angelegt wird;
**Importieren** legt das Dashboard an und öffnet es mit einer Zeile, die zurück zum Bericht
führt (die Adresse des Dashboards mit `/import-report`). Kann der Import die Datei nicht lesen,
sagt der erste Schritt, warum: eine andere Art von Grafana-Ressource, ein zu altes Schema oder ein
Fehler des Imports selbst.

Importierst du dasselbe Grafana-Dashboard noch einmal (dieselbe `uid`), zeigt der Bericht den
früheren Import mit der Wahl **Ersetzen** (eine neue Version dieses Dashboards, die seine Links,
Freigaben und seinen Verlauf behält; vorausgewählt, wenn du es ändern darfst) oder **Als Kopie
importieren**.

## Über die Kommandozeile

```text
kalzit provision import-grafana lager.json --server https://kalzit.example.com --org ID \
  --map '${DS_LAGER}=0199...' --map prom-uid=Prometheus [--input VAR_SITE=Nord] \
  [--folder-id ID | --replace DASHBOARD_ID [--replace-version N]] [--dry-run] [--output json]
kalzit provision import-grafana lager.json --server https://kalzit.example.com --org ID --list-sources
```

`--list-sources` importiert nichts: Es listet jede Datenquelle der Datei mit ihren Verwendungen
und der Kalzit-Quelle, die der Zuordnungsschritt vorschlagen würde, samt dem passenden `--map`
(mit `--output json` als `suggested` mit `id` und `name`, sonst null).
`--replace` speichert den Import als neue Version eines früheren Imports desselben Dashboards;
der Befehl nennt einen solchen früheren Import und seine Version, wenn er einen findet.
`--replace-version` ist die Version, die du geprüft hast: Wurde das Dashboard seitdem
gespeichert, bricht der Import ab. Ohne die Option gilt die Version, die das Dashboard beim Start
des Befehls hat. `--input` setzt eine Konstante, nach der ein Export für eine andere Instanz
fragt.

`kalzit import grafana` ist derselbe Befehl. `--map` ordnet eine Grafana-Datenquelle einer
Kalzit-Datenquelle zu, angegeben über ihre ID oder ihren Namen (ein Name, den mehrere Quellen
tragen, braucht die ID): über ihre uid, ihren
Namen, die Eingabe `${DS_X}` eines Exports oder `default` für Panels ohne Quelle (fehlt
`default`, gilt die Standard-Datenquelle der Organisation, wenn sie eine hat). `--dry-run`
wandelt um und zeigt den Bericht, ohne zu speichern. Das Token kommt aus `KALZIT_API_TOKEN`, wie
beim [Provisioning](provisioning.md); die Rolle braucht `dashboards:write` dort, wo das Dashboard
hinkommt, und `datasources:query` auf den zugeordneten Quellen.

Die API-Route ist `POST /api/orgs/{orgId}/dashboards/import/grafana` mit
`{ dashboard, datasources: { <grafana>: <Kalzit-ID> }, folderId?, dryRun?, replace?, placeholder? }`;
sie antwortet mit dem Bericht, dem umgewandelten Modell, dem gespeicherten Dashboard und dem
früheren Import, falls es einen gibt ([API](../../api/provisioning.md#grafana-import)).

Um ein importiertes Dashboard als Code zu führen, exportiere es danach mit
`kalzit provision export`.

Kalzit behält die Grafana-`uid` des Dashboards, damit eine alte Grafana-Adresse weiter
funktioniert: `/d/<uid>` und `/d/<uid>/<slug>` öffnen das importierte Dashboard (oder die Liste
der Dashboards, wenn die uid unbekannt ist). `/datasources` und `/connections/datasources`
führen zu den Datenquellen, `/explore` ist in beiden gleich.
