[English](../panels.md) | Deutsch

# Panels

Ein Panel macht aus dem Ergebnis seiner Abfragen eine Visualisierung. Jedes Ergebnis hat eine von
vier Formen, und ein Panel sagt, welche Formen es versteht:

| Form | Typische Quelle | Panels |
|---|---|---|
| `frame` (Tabelle, Zeitreihe) | SQL, Prometheus, CSV-Dateien, Such-Aggregationen | Zeitreihe, Kennzahl, Messuhr, Balkenanzeige, Balkendiagramm, Tabelle, Kreisdiagramm, Histogramm, XY-Diagramm, Trend, Heatmap, Zustandsverlauf, Statusraster, Karte |
| `documents` | MongoDB, JSON-Dateien, HTTP JSON, Suchtreffer | Dokument-Explorer, Schema, Feldverteilung, Dokumentkarte, Karte |
| `graph` | Neo4j, Memgraph, TigerGraph | Netzwerk, Hierarchie, Pfade, Karte |
| `trace` | Tempo, Jaeger | Trace ([Traces](traces.md)) |

**Text** braucht keine Abfrage.

Im Panel-Editor zeigt die Auswahl **Visualisierung** jede Art mit einer kleinen Zeichnung und
einer kurzen Beschreibung und bietet die Arten, die zum Ergebnis passen, zuerst an; **N weitere
zeigen, die nicht zu diesem Ergebnis passen** listet den Rest. Dokumente werden nur durch einen
ausdrücklichen Schritt zur Tabelle (siehe
[Dokumente als Tabelle](calculated-fields.md#dokumente-als-tabelle)); nichts wird hinter deinem
Rücken umgewandelt. Wie Panels platziert, bearbeitet und gespeichert werden, steht auf der Seite
[Dashboards](dashboards.md).

![Text, gruppiertes Balkendiagramm, Balkenanzeige und Kreisdiagramm](../../screenshots/dashboard-panels-light.png)

## Optionen, die jedes Panel hat

**Feldoptionen** (bei Frame-Panels) gelten für alle Felder und lassen sich je Feld oder Reihe
überschreiben. Sie sind gruppiert als:

- **Einheit und Anzeige**: **Einheit**, **Nachkommastellen**, **Anzeigename**, **Text bei
  fehlendem Wert**.
- **Minimum und Maximum**: leer folgt den Daten.
- **Schwellenwerte**: siehe unten.
- **Wertzuordnungen**: siehe unten.
- **Farben**: siehe unten.
- **Tabellenzellen**: nur Tabelle.
- **Abweichungen je Feld**: siehe unten.

### Einheiten

Das Menü **Einheit** ist gruppiert: Allgemein (Zahl ohne Einheit, kurz, Prozent 0 bis 100,
Prozent 0 bis 1, Teile pro Million), Daten (Bytes binär und dezimal, Bits), Raten (Bytes, Bits,
Operationen, Anfragen pro Sekunde, Anfragen pro Minute), Dauern (Nanosekunden bis Tage), Währung,
Energie und Elektrizität (Watt, Wattstunde, Volt, Ampere, Hertz), Temperatur (Celsius,
Fahrenheit, Kelvin) sowie Datum und Uhrzeit (Datum und Uhrzeit, ISO 8601, Zeit ab jetzt). **Von
der Datenquelle** behält die Einheit, die die Quelle meldet; **Eigenes Suffix…** schreibt deinen
eigenen Text hinter den Wert. Von Hand eingetippte Einheiten in älteren Panels bleiben ein
einfaches Suffix. **Nachkommastellen** leer wählt je Wert eine sinnvolle Anzahl.

### Schwellenwerte

Schwellenwerte sind Stufen mit einer Farbe. **Schwellenwerte hinzufügen** legt eine Basis an
(„unter jeder Stufe“), und **Stufe hinzufügen** fügt einen Wert **Ab** mit einer Farbe hinzu.
**Stufen sind** entweder absolute **Werte** oder **Prozent zwischen Minimum und Maximum**.
Zeitreihen können die Schwellenwerte **Im Diagramm anzeigen**, als **Linien**, **Bereiche** oder
beides. Kennzahl, Messuhr, Balkenanzeige, Tabellenzellen und das Farbschema **Nach Schwellenwert**
nutzen die Stufen, um Werte einzufärben.

### Wertzuordnungen

Ersetzen, was für einen Wert gezeigt wird. **Trifft** nach **Wert**, **Bereich** (Von, Bis) oder
**Regulärer Ausdruck** (RE2-Syntax: kein Lookaround und keine Rückverweise), dann **Anzeigen als**
ein Text und eine Farbe. Die erste Zuordnung, die zu einem Wert passt, entscheidet. Ein Dashboard
mit einem ungültigen Muster wird nicht gespeichert, und die Meldung nennt das Panel.

### Farben

Unter **Farben** das **Farbschema**:

| Schema | Wirkung |
|---|---|
| Palette (Kalzit-Standard) | Eine Palettenfarbe je Reihe, in der Reihenfolge der Reihen |
| Einzelfarbe | Dieselbe Farbe für jede Reihe |
| Nach Schwellenwert | Linien und Werte nehmen die Farbe der Schwellenwert-Stufe, in der ihr Wert liegt |
| Verlauf grün-gelb-rot, blau, grau | Ein Verlauf von der ersten Reihe bis zur letzten |

Wähle für jede Reihe (die ersten paar; den Rest über **Abweichungen je Feld**) eine Farbe, eine
Linienart und eine Deckkraft. Eine Farbe ist eine Palettenfarbe, ein Ton (OK, Warnung, Kritisch,
Neutral) oder **Eigene Farbe** als `#rrggbb`; eine eigene Farbe bleibt in heller und dunkler
Darstellung gleich, und der Editor zeigt ihren Kontrast zum Panel und warnt, wenn er für Linien zu
gering ist (3:1).

### Abweichungen je Feld

**Abweichung hinzufügen** setzt Optionen nur für einige Felder: Treffer **Mit dem Namen** oder
**Passend zu einem regulären Ausdruck**, dann eine beliebige Option. Eine spätere Abweichung
gewinnt gegen eine frühere; **Standardwert für diese Felder leeren** zeigt die Option so, als
hätten die Standardwerte sie nicht gesetzt.

## Zeitreihe

Werte über die Zeit als Linien. Optionen: **Tooltip** (Nächste Reihe, Alle Reihen, Ausgeblendet;
sortiert nach dem Wert am Zeiger, Nullen ausgeblendet, größte Breite und Höhe), **Legende**
(gezeigt oder nicht, Liste oder Tabelle, Unten oder Rechts, eine Breite neben dem Diagramm,
**Höchstens** eine Zahl von Serien mit „alle zeigen“ für den Rest, und bis zu sechs **Werte** je
Serie), **Namen der Reihen** (Label-Namen in doppelten geschweiften Klammern, etwa
`{{job}} on {{instance}}`), die **Achsen** und der **Diagrammstil**.

Die Werte der Legende werden über den sichtbaren Zeitraum gerechnet: Letzter, Min, Max, Mittel,
Summe; Erster, Differenz, Änderung in %, Spanne; Median, jedes Perzentil (p1 bis p99),
Standardabweichung, Varianz; Anzahl, Eindeutige Werte, Lücken; und Letzter oder Erster als Zeile
(genau die jüngste oder älteste Zeile, leer bei einer Lücke) und Zeitpunkt des Max. Letzter und
Erster überspringen Lücken. Die Liste zeigt die ersten zwei, die Tabelle jeden als Spalte und sortiert
per Klick auf den Spaltenkopf.

**Achsen**: Platzierung Auto (links; ein Feld mit einer zweiten Einheit bekommt die rechte Achse),
Links, Rechts oder Aus, eine Beschriftung, eine feste Breite, Gitterlinien (Auto: nur von der
linken Achse), die Farbe der Achse (Text oder wie die Serie) und die Achsenlinie, die **Skala**
linear, logarithmisch (Basis 2 oder 10) oder **Log um null** (nahe null linear, darüber
logarithmisch, auch negative Werte), Null in der Mitte und eine weiche Unter- und Obergrenze, die
die Achse mindestens erreicht und über die sie hinauswächst. Ein Override setzt sie für ein Feld,
etwa eine zweite Achse rechts. Eine logarithmische Skala kann Werte von null und darunter nicht
zeichnen: das Diagramm nennt, wie viele Punkte es ausgelassen hat. Balkendiagramm und Histogramm
nehmen dieselben Achsen-Optionen für ihre Werteachse.

Der **Diagrammstil**:

- **Zeichnen als**: Linien, Balken oder Punkte.
- **Linienverlauf**: linear, geglättet, Stufe davor, Stufe danach. **Linienstärke** (0 bis 10 px)
  und **Linienart** (durchgezogen, gestrichelt, gepunktet).
- **Fläche**: keine, voll oder schraffiert, mit **Deckkraft der Fläche** und einem
  **Farbverlauf** (ausblendend, Farbton oder ein Schema aus den Schwellenwerten).
- **Punkte zeigen**: wenn Platz ist, immer, nie, mit einer **Punktgröße**.
- **Lücken verbinden**: nie, immer oder bis zu einer Dauer; **Linie unterbrechen nach** einer
  Dauer.
- **Reihen stapeln**: aus, normal oder Prozent (100 %), in **Stapelgruppen**; positive Werte
  stapeln nach oben und negative nach unten.
- **Balkenausrichtung** und **Balkenbreite** (10 bis 100 % des Platzes zwischen zwei Punkten).
- **Vergleichsreihe**: gedämpft und gestrichelt gezeichnet.

Jede Diagrammoption lässt sich über eine Abweichung je Reihe setzen. Ein Panel mit einer Reihe
zeichnet in einem ruhigen Stil: eine helle Linie auf Dunkel (dunkel auf Hell), 2 px, geglättet,
mit einer ausblendenden Schraffur darunter. Für den älteren Stil (1 px, gerade, ohne Fläche) setze
Linienstärke 1, linearen Linienverlauf und Fläche keine und wähle unter Farbe eine Farbe für die
Reihe. Die Pfeiltasten links und rechts lesen die Werte zu einem Zeitpunkt vor.

![Diagrammstile der Zeitreihe](../../screenshots/graph-styles-light.png)

## Kennzahl

Eine große Zahl je Feld mit optionaler Trendlinie. Optionen: **Wert** (Letzter, Mittelwert,
Minimum, Maximum, Summe), **Farbe** (Keine, Wert, Hintergrund), **Trend** (Keiner, Linie mit
Fläche), **Text** (Automatisch, Wert, Name und Wert, Name).

## Messuhr

Ein Wert auf einer Skala zwischen Minimum und Maximum, mit **Schwellenwerte am Rand zeigen**.

## Balkenanzeige

Werte als gefüllte Balken. **Stil**: **Balken** oder **Leuchtende Zellen**. Ein Ergebnis mit einem
Namen und einem Wert je Zeile zeigt einen Balken je Zeile; sonst wird jedes Feld ein Balken,
zusammengefasst mit **Wert**. Optionen: **Wert** (in der Textfarbe, in der Farbe des Balkens,
ausgeblendet), **Namen** (vor dem Balken, über dem Balken, ausgeblendet), Ausrichtung.

## Balkendiagramm

Ein Balken je Zeile, gruppiert nach Feld. Optionen: **Ausrichtung** (Waagerecht, Senkrecht),
**Kategorienamen** (so viele, wie Platz haben, ausgeblendet), **Werte an den Balken anzeigen**,
Legende. Ein Balkendiagramm mit einer Reihe nimmt den ruhigen einfarbigen Stil der Zeitreihe an.
Bei vielen Zeilen werden nur die ersten gezeichnet; das Panel sagt das.

## Tabelle

Jede Zeile und Spalte, sortierbar per Klick auf eine Kopfzeile. Optionen: **Spaltenfilter** (Text
oder `>`, `<`, `=` und `!=` bei Zahlen), **In Seiten zeigen** mit **Zeilen pro Seite**. Unter
**Tabellenzellen**, je Spalte oder Feld: **Zellendarstellung** (Wert, Farbiger Text, Farbiger
Hintergrund, Balken, Link), ein **Link** (Webadresse, E-Mail-Adresse oder Pfad auf diesem Server;
`${__value}` ist der Wert der Zelle) und **Spaltenbreite (px)**. **Ein Klick auf eine Zeile
setzt** eine Dashboard-Variable auf den Wert der Zeile in der **Spalte für die Variable** (der
Name, den die Kopfzeile zeigt, oder der Feldname; leer nimmt die erste Spalte); diese Zelle wird
zu einer Schaltfläche, sodass auch die Tastatur sie erreicht.

**Fußzeile** fügt unten eine Zeile an, die beim Scrollen stehen bleibt: eine Rechnung je Spalte,
etwa **Summe**, **Mittel**, **Anzahl** (als „4 von 2.000 Zeilen“), **Min**, **Max**, **Median**,
**p95** oder **Erster** und **Letzter** (die leere Zellen überspringen; **Erste Zeile** und
**Letzte Zeile** nicht). **Alle Zahlenspalten** setzt eine Rechnung für jede Zahlenspalte, **Je
Spalte** setzt oder ändert sie für eine Spalte. **Rechnet über** alle Zeilen der Abfrage oder nur
die Zeilen, die die Spaltenfilter behalten; eine Zeile unter der Tabelle sagt immer, worüber,
und „über die geladenen N Zeilen“, wenn das Zeilenlimit der Abfrage die Antwort gekürzt hat.
Summe, Mittel und Perzentile tragen die Einheit der Spalte; Anzahlen und die Varianz sind reine
Zahlen. Importierte Grafana-Tabellen behalten die erste Rechnung ihrer Fußzeile; wo Grafana anders
rechnet (seine Differenz für Zähler, die Streuung der Grundgesamtheit, eine Zeilenzahl), sagt es
der Import-Bericht.

## Kreisdiagramm

**Form** Kreis oder Ring. **Beschriftung** Keine, Prozent, Name oder Wert; **Position der
Beschriftung** Auf den Kreisstücken (ein Stück, das für seine Beschriftung zu klein ist, lässt sie
weg; Legende und Tooltip zeigen sie trotzdem) oder Neben dem Kreis. Die Legendentabelle kann den
Wert, den Anteil oder beides listen. **Wert** fasst Felder zu Stücken zusammen, wenn jedes Feld
eines wird.

## Histogramm

Wie sich Werte auf gleich breite Klassen verteilen. Optionen: **Klassen** (Anzahl; leer wählt eine
Anzahl nach der Datenmenge), **Klassenbreite**, **Alle Felder zusammen zählen**.

## XY-Diagramm

Zwei Zahlfelder gegeneinander, ein Punkt je Zeile: Warenkorb gegen Lieferzeit, Preis gegen
Losgröße. **Zuordnung**: **Automatisch** nimmt das erste Zahlfeld als X und jedes weitere als
Y-Serie; **Von Hand** nimmt das **X-Feld** und **Y-Feld**, das du wählst. **Serie je Wert von**
einem Feld gibt jedem Wert eine eigene Farbe, bis 8; weitere Werte fasst Kalzit als **Weitere**
zusammen. **Größe nach** einem Zahlfeld skaliert die Punkte zwischen **Punktgröße von** und
**bis**; **Farbe nach** einem Zahlfeld färbt sie von hell nach dunkel, mit der Skala über dem
Diagramm. **Zeigen**: Punkte, Linien (verbinden die Punkte einer Serie in der Reihenfolge von X)
oder Beides, dazu die **Deckkraft der Punkte**.

Das Diagramm liest Tabellen, wie sie sind: Dokumente und Graphen brauchen vorher den Schritt **In
Tabelle projizieren**. Es zeichnet bis 12.000 Punkte; darüber zeichnet es eine gleichmäßige
Auswahl, sagt, wie viele von allen es zeigt (die Achsen gelten für alle), und bietet **Als Dichte
zeigen** an. Ein gezogenes Rechteck vergrößert, **Zurücksetzen** oder ein Doppelklick stellt
zurück; der Ausschnitt wird nicht gespeichert. Die Pfeiltasten gehen durch die Punkte in der
Reihenfolge von X, die Ansage nennt die Felder der Zeile.

## Trend

Eine Zeitreihe ohne Zeit: die X-Achse ist ein Zahlfeld mit aufsteigenden Werten, etwa das Alter
eines Kontos in Tagen, eine Stufe, eine Menge oder eine Kalenderwoche. **X-Feld**: Automatisch
nimmt das erste Zahlfeld, dessen Werte aufsteigen; alle anderen Zahlfelder sind Serien, gezeichnet
wie in der Zeitreihe (**Darstellung**, Achsen, Legende und Tooltip). Das Panel sortiert und
gruppiert nie von selbst. Springt X zurück, sagt es, in welcher Zeile, und bietet den Schritt
**Sortieren** an; wiederholt sich ein X-Wert, den Schritt **Gruppieren** mit dem Mittel; ist X
Text, das Balkendiagramm. **Als XY-Diagramm zeigen** nimmt die Zeilen, wie sie sind. Die Knöpfe
stehen im Panel-Editor, auf dem Dashboard erklärt der Hinweis.

## Heatmap

Dichte über die Zeit in eingefärbten Klassen. **Felder**: **Werte zählen** (mit **Zeitabschnitte**
und **Wertklassen**) oder **Ein Datenfeld je Klasse**. **Farbskala**: Linear oder Quadratwurzel.

## Zustandsverlauf und Statusraster

Zustandsverlauf: Zustände über die Zeit als eingefärbte Abschnitte, auch über mehrere Abfragen.
Statusraster: der Status je Zeitpunkt als Raster aus Zellen. **Bekannte Zustandswörter einfärben**
färbt Werte wie ok, up, healthy, success und passed als gut; warning, degraded und pending als
Warnung; und down, error, failed, failure und critical als kritisch.

## Karte

Orte auf einer Karte, gezeichnet über Länder- und Regionsumrisse, die mit Kalzit mitkommen: Von
Haus aus braucht die Karte kein Netz und fragt keinen Kartendienst. Sie liest Zeilen, Dokumente und Graphen,
wie sie sind.

- **Ebenen**: bis zu vier, die oberste liegt vorn. **Punkte** zeichnen Orte, Größe und Farbe nach
  einem Zahlfeld (**Größe nach**, **Punktgröße von / bis**, **Farbe nach**: Einzelfarbe, Verlauf
  von hell nach dunkel oder die Schwellenwerte des Panels); nahe Punkte werden zu einem Kreis mit
  ihrer Zahl gebündelt, ein Klick zoomt hinein. **Flächen** färben Länder nach ihrem Code mit der
  Stufe des Verlaufs oder dem Ton des Schwellenwerts; mehrere Zeilen eines Landes werden addiert.
- **Ort aus**: **Koordinaten** (zwei Zahlfelder in Dezimalgrad, WGS 84, oder ein Feld mit einem
  Punkt oder GeoJSON-Punkt), **Geohash** (ein Textfeld; der Punkt steht in der Mitte der Zelle, so
  liefern Elasticsearch und OpenSearch gebündelte Orte) oder **Nachschlagen** (Ländercode nach
  ISO 3166 mit zwei oder drei Buchstaben; der Punkt steht in der Mitte des Landes). **Automatisch**
  findet die Felder an ihren Namen.
- **Liest**: alle Abfragen oder ein Ergebnis nach seiner Stelle.
- Zeilen ohne Ort verschwinden nie still: Die Statuszeile zählt sie, der Streifen unten links nennt
  jede mit ihrem Grund (keine Koordinaten, Breite außerhalb -90 bis 90, kein Geohash, Code nicht
  gefunden), und die Tabellenansicht zeigt sie auch. Ein Code, den kein Land hat, wird mit dem Land
  genannt, das er wahrscheinlich meint („UK: Meinst du GB?“); im Panel-Editor legt ein Klick das
  Paar in der Ebene an (**Code-Paare**).
- Ziehen verschiebt die Karte, Rad und Knöpfe zoomen, **An die Daten anpassen** stellt den
  Ausschnitt zurück. Mit dem Fokus auf der Karte lesen die Pfeiltasten die Orte von West nach Ost,
  Plus und Minus zoomen, 0 passt an. **Karte / Tabelle** zeigt dieselben Orte als Tabelle.
- **Kartenbilder** (Bilder eines Kartendienstes) sind aus, bis ein Server-Admin unter
  **Einstellungen > Karte** eine Quelle einträgt (siehe [Verwaltung](administration.md#karte)). Dann
  liegen die Bilder blass unter den Ebenen, und die Quellenangabe steht in der Ecke. Dein Browser
  fragt dafür nur Kalzit, nie den Kartendienst. Laden sie nicht, zeichnet die Karte die Umrisse und
  sagt es; deine Daten sind so oder so vollständig.

## Text

Text oder Markdown (**Format**: Markdown oder Reiner Text) in **Inhalt**, mit Dashboard-Variablen
als `$name` oder `${name}`. HTML wird als Text gezeigt.

## Dokument-Panels

Für Ergebnisse `documents` (siehe [Explore](explore.md#dokumente)):

- **Dokument-Explorer**: jedes Dokument als Baum mit dem Typ jedes Werts. Wähle einen Wert, um
  seinen Pfad zu kopieren oder danach zu filtern; die Pfeiltasten bewegen sich durch den Baum.
  **Ein Klick auf ein Dokument oder einen Wert setzt** eine Dashboard-Variable: auf den Wert am
  **Feldpfad für die Variable** im angeklickten Dokument (`customer.id`) oder, ohne Pfad, auf den
  angeklickten Wert (ein ganzes Dokument gibt seine `_id`). Eingabe auf einer Zeile und die
  Schaltfläche **$name setzen** tun dasselbe.
- **Schema**: jeder Feldpfad mit seinen Typen und seiner **Abdeckung**, mit Markierung von
  Feldern, die in manchen Dokumenten fehlen oder gemischte Typen haben; **Nur Ausreißer** grenzt
  die Liste ein.
- **Feldverteilung**: wie sich die Werte eines Felds (ein Pfad wie `items[].price`) verteilen, mit
  den häufigsten Werten. Bei MongoDB zählt die Datenbank das ganze Ergebnis, daher sagen die
  Zahlen **Über alle N Dokumente des Ergebnisses**, auch wenn nur eine Seite davon geladen ist; bei
  anderen Quellen zählen sie die geladenen Dokumente und sagen **Über die geladenen N Dokumente**.
  Ein Feld mit einem Punkt im Namen (`preis.netto`) wird als dieses Feld gezählt.
- **Dokumentkarte**: ein Dokument gut lesbar, Feld für Feld, mit Blättern durch die übrigen;
  **Titelfeld** benennt die Karte. Mit **Ein Klick auf einen Wert setzt** ist jeder Wert eine
  Schaltfläche, die die Variable auf den Wert am Feldpfad im gezeigten Dokument setzt oder auf
  den angeklickten Wert.

Hat eine Quelle mehr Dokumente, als ein Panel zeigt (**Die Quelle hat weitere.**), hängt **Weitere
Dokumente laden** unter dem Panel die nächsten an, bei MongoDB, Elasticsearch und OpenSearch sowie
JSON- und NDJSON-Dateien. Es setzt nur die gespeicherte Abfrage des Panels fort, sodass auch
Betrachter es nutzen können; Aktualisieren oder ein anderer Zeitraum beginnt wieder mit der ersten
Seite. Die Vorschau im Panel-Editor bietet es ebenso, für die gespeicherte wie für eine geänderte
Abfrage.

### Datenlinks aus Feldern, Knoten und Kanten

Der Dokument-Explorer, die Dokumentkarte und das Panel Pfade nehmen **Datenlinks**: einen Link an
einem **Feldpfad** (`customer.id`) oder, im Panel Pfade, an einer **Property des Knotens oder der
Kante** (`customerId`; `id` fällt auf die eigene ID des Elements zurück). Die Panels Netzwerk und
Hierarchie haben stattdessen [Aktionen](#aktionen-an-knoten); Datenlinks, die sie vorher
gespeichert haben, erscheinen als Aktionen. Ein Link hat einen
**Titel**, eine **Adresse** und **In neuem Tab öffnen**. Die Adresse beginnt mit `https://`,
`http://` oder `/` für eine Seite von Kalzit; `${__value}` ist der Wert des Felds und `${__field}`
sein Name, Dashboard-Variablen wie `${region}` gehen auch, und jeder Wert wird für die Adresse
kodiert. Um ein anderes Dashboard mit dem Wert als Variable zu öffnen, schreib
`/dashboards/<id>?var-customer=${__value}`: Ein Dashboard nimmt Parameter `var-name` als
Startwerte seiner Variablen (eine Variable mit festen Werten nur einen ihrer Werte, eine Variable
mit einem Wert den ersten von mehreren; eine Konstante behält ihren eigenen) und nimmt sie dann
aus der Adresse heraus. Der Host einer Webadresse wird ausgeschrieben: Platzhalter und Variablen
gehören in Pfad, Abfrageteil oder Fragment, nie in den Host. Der Panel-Editor hält
**Übernehmen** zurück, bis jeder Datenlink ein Feld, einen Titel und eine erlaubte Adresse hat.

Wo Links erscheinen: Der Dokument-Explorer bietet die Links eines Felds an, solange sein Wert
ausgewählt ist (bei einem ganzen ausgewählten Dokument die Links all seiner Felder), die
Dokumentkarte unter ihrem Titel und das Panel Pfade mit jedem Knoten und
jeder Kante eines Pfads. Ein Link erscheint nur, wo das Feld einen einfachen Wert hat. Der Server
lehnt beim Speichern des Dashboards andere Adressen ab (`javascript:`, `data:`, `mailto:` oder
eine andere Website ohne Schema), höchstens 20 Links pro Panel, und Links öffnen sich immer mit
`rel="noopener noreferrer"`.

![Dokumente als Baum, Schema und Verteilung](../../screenshots/dashboard-documents-dark.png)

## Graph-Panels

Für Ergebnisse `graph` (siehe [Explore](explore.md#graphen)): **Netzwerk** (Knoten und Kanten in
einem freien Layout, WebGL; Gruppen und ein Explorer), **Hierarchie** (gerichtete Strukturen in
Schichten) und **Pfade** (Pfade als Folgen von Knoten und Kanten, zum Beispiel aus
`shortestPath`).

![Panels Netzwerk, Hierarchie, Pfade und Explorer auf einem Neo4j-Shop-Graphen](../../screenshots/graph-panels-dark.png)

Die Optionen sind wie im Panel-Editor gruppiert:

- **Knoten**: **Property für den Knotennamen**; **Farbe nach** Label (mit **Farbe und Form je
  Label**: eine Palettenfarbe und eine Form für jedes Label), Property (eine Zahl entlang eines
  **Farbschemas**: Verlauf blau, grün-gelb-rot oder grau, mit einem automatischen oder festen
  **Bereich**; oder **Nach Wert (Text)**, eine Palettenfarbe je Wert; Knoten ohne die Property
  sind grau), Community oder Komponente (Communities werden im Browser bis 2.000 Knoten berechnet;
  darüber berechnet sie eine Neo4j-Quelle mit GDS oder eine Memgraph-Quelle mit MAGE, wenn du die
  Quelle abfragen darfst, siehe
  [Graph-Algorithmen](data-sources.md#graphalgorithmen-neo4j-gds-memgraph-mage)); **Knotengröße**
  nach Kanten, nach einer Property oder alle gleich, mit kleinster und größter Größe in px. Jedes
  Label gibt seinen Knoten auch eine Form, Kreis, Quadrat oder Raute, in der Reihenfolge der
  Labels, außer das Panel legt eine fest (**Form je Label**, egal was die Knoten einfärbt), sodass
  Labels auch ohne Farben auseinanderzuhalten sind, wie bei hohem Kontrast unter Windows; die
  Legende zeigt die Formen.
- **Kanten**: **Property für die Kantenstärke**, **Pfeile für die Richtung** und **Kantentyp
  beschriften**, jeweils immer, bei Auswahl oder nie.
- **Beschriftungen**: nach Zoomstufe (mit **Immer beschriften: die größten** N), immer oder nur
  die Auswahl.
- **Klick auf einen Knoten**: die **Aktion** (Details, Variable setzen, Nachbarn laden), die
  Dashboard-Variable, die ein Klick setzt, mit der Knoten-Property, die sie nimmt, und **Details
  zusätzlich öffnen**.
- **Layout** (nur Hierarchie): **Kalzit-Schichten (Standard)** oder **ELK geschichtet**, siehe
  unten.
- **Explorer**, **Große Ergebnisse** (Netzwerk; siehe [Große Ergebnisse](#große-ergebnisse)),
  **Limits und Gruppen** (Hierarchie und Pfade: **Knotenlimit**) und **Zeit** (eine Kanten-Property mit einem Zeitstempel fügt einen Zeitregler hinzu; getrennt von
  der Zeitleiste, siehe [Zeit im Graphen](graph-time.md)).
- **Aktionen**: ein Dashboard, eine Seite von Kalzit oder eine Adresse, geöffnet mit Werten eines
  Knotens, siehe [Aktionen an Knoten](#aktionen-an-knoten).

In den Werkzeugen des Panels stehen außerdem die Leiste **Filter** (Umschalt+F; siehe
[Einen Graphen filtern](graph-filters.md)), die Leiste **Zeit** (T; siehe
[Zeit im Graphen](graph-time.md)) und schnelle Antworten wie **Pfad finden** und
**Wichtigste Knoten** (siehe [Graph-Algorithmen und Pfade](graph-algorithms.md#schnellaktionen-auf-der-zeichenfläche)).

### Aktionen an Knoten

Eine Aktion öffnet etwas für einen Knoten: **Ein Dashboard** (seine Variablen aus dem Knoten
gefüllt), **Eine Seite von Kalzit** (ein Pfad wie `/explore?q=${name}`) oder **Eine Adresse
außerhalb von Kalzit** (`https://`, `http://` oder `mailto:`). Jede Aktion hat einen **Titel**,
**Für Knoten mit Label** (oder **Jeder Knoten**) und **Parameter**: einen Namen und woher sein
Wert kommt, eine **Property des Knotens**, der **Name des Knotens**, sein **Label**, seine **Id**
oder eine **Dashboard-Variable**. Eine Dashboard-Aktion gibt jeden Parameter als
Dashboard-Variable dieses Namens weiter; eine Adresse setzt ihn dort ein, wo `${name}` steht.
**Zeitraum mitgeben** hängt den Zeitraum des Dashboards an ein Dashboard oder eine Seite an. Werte
werden für die Adresse kodiert, und Schema und Host stehen fest in der Aktion, nie aus einem Wert.

Knoten bieten ihre Aktionen im Kontextmenü (Gruppe **Aktionen**) und in ihren Details an. Fehlt
einem Knoten die Property eines Parameters, bleibt die Aktion ausgegraut, mit dem Grund („Diesem
Knoten fehlt customerId.“). Adressen außerhalb von Kalzit sind mit „verlässt Kalzit“ und ihrem
Host markiert und öffnen in einem neuen Tab ohne Weg zurück zur Seite. Kanten bieten die Aktionen
für jeden Knoten an, die nur Properties lesen, wo die Kante sie hat. In öffentlichen Links
erscheinen nur Aktionen mit **Auch in öffentlichen Links zeigen**, und nie solche in Kalzit
hinein; ihre Properties werden Teil der öffentlichen Antwort. Höchstens 20 Aktionen pro Panel, 10
Parameter pro Aktion.

Datenlinks, die ein Graph-Panel vor den Aktionen gespeichert hat, erscheinen als Aktionen (ein
Parameter `__value` liest die Property des Links) und funktionieren weiter; das Panel speichert
sie beim nächsten Speichern als Aktionen.

### Zusammenspiel

Die Panels eines Dashboards können sich eine Auswahl weitergeben (**Zusammenspiel** im
Panel-Editor). **Auswahl geben** gibt weiter, was du in diesem Panel auswählst: Knoten in einem
Graphen, Zeilen in einer Tabelle (Klick, Strg oder Cmd für mehrere, Umschalt für einen Block, oder
die Kästchen), Balken in einem Balkendiagramm. **Auswahl annehmen** lässt dieses Panel der Auswahl
eines anderen folgen: Eine Tabelle oder ein Diagramm behält nur ihre geladenen Zeilen mit einem
ausgewählten Wert, darüber **Auswahl** und „6 von 15 Zeilen · gefiltert durch die Auswahl in …“;
ein Graph markiert die passenden Knoten (der Rest wird blass) und behält seine eigene Auswahl, mit
**Markierte wählen** und **Aufheben**.

Panels treffen sich über gemeinsame Schlüssel wie `kundennr`. Ein Graph-Panel nennt sie je Label
(Label, Property, Schlüssel); eine Tabelle oder ein Diagramm nimmt einen Schlüssel über ein Feld
gleichen Namens oder ein Feld, das du ihm zuordnest, und der Editor zeigt jeden Schlüssel des
Dashboards mit dem Feld, das ihn trägt, und schlägt Felder mit ähnlichem Namen vor. Nichts wird
verbunden, ohne dass es dort steht. Das Dashboard zeigt, woher die Auswahl kommt („Auswahl aus …:
2 Knoten“), mit einem Kreuz zum Aufheben; Esc hebt sie auch auf, nach einem offenen Menü oder
einer Karte. Alles läuft im Browser auf dem, was die Panels geladen haben, dafür läuft keine
Abfrage, und die Auswahl steht nicht in der Adresse. Bis zu 1.000 Werte pro Schlüssel werden
weitergegeben.

### Stilregeln

**Stil** (im Panel-Editor und als Knopf im Panel-Kopf) ist eine Liste von Regeln über der
Grundlage oben (Farbe nach Label, Größe nach Grad, Form je Label), die überall gilt, wo keine Regel
das Ziel setzt. Jede Regel liest sich als Satz: wann, für welches Label oder welchen Kantentyp,
dann was.

- **Wann**: **Immer**; eine **Bedingung** auf einer Property (Zahlen: gleich, kleiner, größer, im
  Bereich, vorhanden; Text: gleich, enthält, beginnt mit, vorhanden, ohne Groß- und
  Kleinschreibung, außer **Groß- und Kleinschreibung beachten** ist an; Datum: am, vor, nach,
  zwischen, in den letzten N Tagen; Wahrheitswerte: ist wahr, ist falsch); oder **Je eindeutigem
  Wert** einer Property, mit ehrlicher Zählung („12 von 48 Werten“): die acht Farben der Palette,
  danach dieselben Farben mit anderer Form bis zu zwölf Werten, der Rest als „Andere“ in einem
  neutralen Ton. Ein Wert behält seine Farbe, wenn sich das Ergebnis ändert.
- **Dann** für Knoten: Farbe, Größe, Form (Kreis, Quadrat, Raute, Dreieck, Sechseck), Icon, Rahmen
  (durchgezogen oder gestrichelt, immer neutral), Beschriftung (Text mit `{property}`) und
  Abzeichen (höchstens sechs Zeichen). Für Kanten: Farbe, Breite, Strichart (durchgezogen,
  gestrichelt, gepunktet), Beschriftung und Pfeil.
- **Farben** kommen aus der Datenpalette (acht), zwei neutralen Tönen und Gut, Warnung, Kritisch;
  nie die Akzentfarbe. Bei einer Zustandsfarbe bittet der Editor um ein zweites Zeichen
  (Abzeichen, Form oder Icon).
- **Reihenfolge**: Regeln gelten von oben nach unten; setzen zwei dasselbe Ziel, gewinnt die
  untere. Alt+Pfeil hoch und Alt+Pfeil runter verschieben eine Regel. Eine Regel lässt sich
  ausschalten, ruht (und sagt warum), solange ihre Property im Ergebnis fehlt, und nennt die
  Regeln darunter, die sie überschreiben.
- Höchstens 50 Regeln je Panel. **Regeln von anderem Panel übernehmen** kopiert die Regeln eines
  anderen Panels des Dashboards; verknüpft wird nichts.

Die Legende unter der Zeichnung nennt jede Regel in Worten mit ihren Treffern; ein Klick wählt sie
aus. Der Knopf **Stil** im Panel-Kopf öffnet dieselbe Liste an der Seite: beim Ansehen eines
Dashboards gilt eine Änderung dort nur für deine Ansicht, gespeichert wird im Bearbeiten-Modus.
Tabellen aus einem Graphen (Knoten- oder Kanten-Tabellen) nehmen dieselben Regeln: die Farbe als
Punkt vor dem Wert, der sie bestimmt, Icon und Abzeichen an der Beschriftung, eine
Beschriftungs-Regel ersetzt den Text; dort gewinnt eine Regel vor Farbschema, Schwellenwerten und
Wertzuordnungen der Spalte, und das Panel sagt es. Die Icons sind eine Auswahl von rund 360
[Lucide](https://lucide.dev)-Icons (ISC), aufgeführt in den Hinweisen zu Dritten. Bei erzwungenen
Farben fallen die Farben der Regeln weg; Form, Rahmen, Icon, Abzeichen und Beschriftung bleiben.

Einen Knoten auszuwählen öffnet seine Details neben der Zeichnung (in schmalen Panels darüber):
Labels, typisierte Properties, Kanten und Komponente sowie seine Nachbarn, gruppiert nach
Kantentyp und Richtung, mit **Nachbarn laden** und **$variable setzen**. Die Auswahl wird ruhig
gezeigt: der Name des Knotens fett auf einer neutralen Tönung, alles andere abgedunkelt.
Umschalt+Klick (oder die Leertaste auf der Tastatur) fügt Knoten zur Auswahl hinzu; **Nur Auswahl
zeigen** (S) blendet den Rest aus, und eine Variable mit mehreren Werten nimmt die Werte aller
ausgewählten Knoten (**$customers setzen (2 Werte)**). **Anheften** (P) behält einen Knoten, wenn
du Explorer-Schritte zurücknimmst. Deine angehefteten Knoten und deine Auswahl werden für dich an
diesem Dashboard-Panel auf dem Server aufbewahrt; sie ändern weder das Panel noch seine Abfrage.
Die Legende unter der Zeichnung blendet Labels aus und ein, und **Layout** wechselt für diese
Ansicht zwischen Kräften und Schichten. Das Netzwerk verteilt seine Knoten über das Panel, soweit
das Panel Platz hat, sodass Knoten nicht aufeinanderliegen und die Namen, die passen, neben ihrem
Knoten stehen; ein Name, der einen Knoten, einen anderen Namen oder den Rand des Panels verdecken
würde, erscheint, sobald Hineinzoomen ihm Platz gibt, und ein niedriges Panel zeichnet seine
Knoten kleiner. Immer gezeigte Beschriftungen (der Modus **Immer**) und die Beschriftungen
ausgewählter Knoten werden gezeichnet, egal was sie verdecken, sodass sie übereinanderliegen
können. Eine Auswahl gibt einer Variablen mit mehreren Werten höchstens 100 Werte und sagt das;
ein Klick auf einen Knoten, dessen Nachbarn sich nicht laden lassen, öffnet stattdessen seine
Details.

Die Werkzeuge der Zeichenfläche in der Kopfzeile des Panels (nach dem Trenner, vor Export; in
einem schmalen Panel stehen manche unter **Weitere Werkzeuge**) bestimmen, wie der Zeiger wählt (**Zeiger** V,
**Rechteck** R, **Lasso** L; Umschalt nimmt dazu, Alt nimmt weg, ein Doppelklick hält das
Werkzeug fest), öffnen die **Suche** (F), tragen **Rückgängig** und **Wiederholen** mit dem
Verlauf dieser Ansicht und zoomen. Einen Knoten zu ziehen verschiebt ihn und heftet ihn dort an,
wo du ihn loslässt; **Lösen** (P) lässt das Layout ihn wieder platzieren. Beim Ansehen merkt sich
der Server deine angehefteten Knoten, ihre Plätze und was du ausgeblendet hast, für dich; im
Panel-Editor werden angeheftete Knoten mit dem Panel für alle gespeichert. Bleibt der Zeiger auf
einem Knoten oder einer Kante stehen (oder mit I auf der Tastatur), erscheint seine Info-Karte;
der Panel-Editor wählt dafür bis zu vier Properties je Label. Ein Klick auf eine Kante wählt sie
und öffnet ihre eigenen Details. Ein Rechtsklick (oder Umschalt+F10) öffnet das Menü eines
Knotens, einer Kante, der Auswahl oder der freien Fläche, mit **Ausblenden** (H),
**Ausgeblendete einblenden** (Umschalt+H), **Auswahl umkehren** (Strg+I) und mehr. Die Suche
durchsucht Beschriftungen und Properties dessen, was das Panel geladen hat, und springt zu jedem
Treffer; die Minikarte (M) zeigt, wo du bist. Strg+Z nimmt den letzten Schritt der Ansicht zurück:
Verschieben, Anheften, Ausblenden, Explorer-Schritte, geöffnete Gruppen; Zoom und Auswahl gehören
nicht dazu. Alle Tasten stehen unter **Graph** in der Tastaturhilfe (?).

![Ein Netzwerk-Panel mit einem ausgewählten Kunden und den Details neben der Zeichnung](../../screenshots/graph-inspector-dark.png)

Der **Explorer** (in der Werkzeugleiste einschaltbar, mit der Panel-Option von Anfang an an) lädt
die Nachbarn eines Knotens Schritt für Schritt: Jeder Schritt erscheint in der Zeile **Schritte**,
ein Klick auf einen früheren Schritt nimmt alle späteren zurück (ab drei mit Rückfrage), ein
Schritt, der noch lädt, lässt sich abbrechen, und **Rückgängig** (Strg+Z) und **Von vorn** nehmen
Schritte zurück. **Nachbarn pro Schritt** (höchstens 200, die am besten vernetzten zuerst),
**Kantentypen** und **Richtung** gelten für den nächsten Schritt; **Weitere N laden** macht mit
den nächsten Nachbarn eines Knotens weiter. **Als Abfrage in Explore öffnen** macht aus dem
Gezeigten eine lesende Cypher-Abfrage im Editor von Explore (bei Neo4j und Memgraph). Nachbarn zu
laden braucht Abfragezugriff auf die Datenquelle. Bei TigerGraph schreibt Kalzit das GSQL für
jeden Schritt aus dem Schema des Graphen; gerichteten Kantentypen folgt der Explorer gegen ihre
Richtung nur über ihren Rückwärts-Kantentyp und sagt, welchen er nicht folgen kann
([Datenquellen](data-sources.md#tigergraph-explorer-schritte-und-algorithmen-in-der-datenbank)).

Das Menü **Layout** eines Netzwerks bietet Kräfte, Hierarchie und sechs weitere Layouts, jedes mit
einem kurzen Satz dazu, was es tut oder warum es für dieses Ergebnis nicht geht: **Radial** (Ringe
um die gewählten Knoten oder, wenn nichts gewählt ist, um den Knoten mit den meisten Kanten),
**Kreis**, **Raster**, **Koordinaten** (zwei Zahl-Properties oder eine `point`-Property), **Karte**
(Knoten an ihrem Ort auf derselben Karte wie im Karten-Panel, nach einem `point` oder nach
**Breite** und **Länge**, ohne Wahl an Namen wie `lat` und `lon` gefunden; Ziehen verschiebt die
Karte, nicht einen Knoten, und die Stilregeln gelten wie überall) und **Zeitachse** (Knoten nach
einer Zeit-Property, eine Bahn je Label oder eine für alle). Kreis und
Raster ordnen die Knoten nach Label, Name oder Anzahl der Kanten. Alle Layouts rechnen in einem
Web Worker, zeigen den Fortschritt mit **Abbrechen** und kommen bei gleichem Ergebnis immer gleich
heraus. **Neu anordnen** (Umschalt+L) gibt es, wo das Ergebnis anders ausfallen kann: Kräfte
beginnen an einer anderen Stelle, und Radial ordnet um die jetzt gewählten Knoten an; die anderen
Layouts stehen durch ihre Eingabe fest. Ruhige Linien hinter dem Graphen zeigen Ringe, Achsen und
Bahnen, und Knoten, für die ein Layout keinen Platz hat (kein Wert, keine Zeit, kein Ort), stehen
in einem eigenen Streifen mit ihrer Zahl und dem Grund. Die Hilfslinien sind eine Sehhilfe: Sie gehören
nicht zu einem exportierten Bild. Zeiten werden als Unix-Zeit oder aus Datumstext gelesen: Ein
Datum allein (2021-03-14) gilt als Mitternacht UTC, ein Datum mit Uhrzeit, aber ohne Zone als Zeit
in der Zone deines Browsers. Ein Ergebnis, das für die Hierarchie zu groß ist, bietet **Gruppen
schließen** an. Angeheftete Knoten bleiben an ihrem Platz, und ein Wechsel des Layouts löst sie.
Im Panel-Editor wird die Wahl mit dem Panel gespeichert.

![Explorer-Modus: die Bestellungen eines Kunden als Schritt in der Zeile Schritte geladen](../../screenshots/graph-explorer-dark.png)

Eine **Hierarchie** ordnet höchstens 10.000 gezeichnete Knoten an (geschlossene Gruppen zählen als
ein Knoten); ein größeres Ergebnis bietet **Als Netzwerk zeigen** an. Kanten, die einen Kreis
schließen, werden vermerkt. Standardmäßig nutzt sie das eigene Schichten-Layout von Kalzit. Unter **Layout** kannst du stattdessen **ELK geschichtet**
wählen (den Eclipse Layout Kernel), mit seiner **Richtung** (von oben nach unten, von links nach
rechts, von unten nach oben, von rechts nach links), **Knotenabstand** und **Schichtabstand** in px
und der **Kantenführung** (rechtwinklig oder Polylinie; Kanten werden trotzdem gerade gezeichnet,
die Führung bestimmt, wie viel Platz ELK für sie lässt). ELK wird erst geladen, wenn ein Panel es
nutzt, deshalb dauert die erste Zeichnung etwas länger und sagt „ELK wird geladen und ordnet den
Graphen an“; dasselbe Ergebnis bekommt immer dasselbe Layout. Kann ELK nicht laufen, zeigt das
Panel das Layout von Kalzit und sagt das. ELK läuft in einem Web Worker; ein Browser ohne Worker
zeigt das Layout von Kalzit.
**Pfade** zeigt den ersten Pfad aufgeklappt und die anderen eingeklappt mit ihrer Kette aus
Knoten; jede Kante zeigt ihren Typ, ihre Richtung und ihre Properties, jeder Knoten seine Labels
und seine ersten zwei Properties; höchstens 50 Pfade, mit einem Hinweis, wenn es mehr gibt, und
**Als Tabelle zeigen**. Browser ohne WebGL 2 zeigen jeden Graphen als Tabelle; **Als Tabelle
zeigen** gibt es auch auf Wunsch. Tastatur: Mit Tab in die Zeichnung, die Pfeiltasten gehen zum
nächstgelegenen Knoten, Eingabe lädt Nachbarn oder öffnet eine Gruppe, Esc hebt die Auswahl auf.

| | |
|---|---|
| ![Ein Kategorienbaum als Hierarchie in Schichten](../../screenshots/graph-hierarchy-dark.png) | ![Ein kürzester Pfad von einem Kunden zu einem Produkt](../../screenshots/graph-path-dark.png) |
| Hierarchie | Pfade |

### Große Ergebnisse

Ein Netzwerk, dessen Ergebnis mehr Knoten hat als sein **Knotenlimit** (5.000, wenn nicht anders
eingestellt, höchstens 20.000), wird als Ganzes auf dem Server gehalten und als Gruppen
gezeichnet: Eine Gruppe steht für ihre Knoten mit deren Anzahl, und Kanten zwischen Gruppen
werden als je eine Linie gezeichnet. Eine geöffnete Gruppe zeichnet ihre Knoten oder ihre
nächste Ebene; **Unterteilen…** teilt eine Gruppe nach einer Property; ein Knoten lässt sich
neben seiner Gruppe zeigen und mit **Zurück in die Gruppe** wieder einordnen. Gruppieren ist eine
Ansicht: Das Ergebnis bleibt, wie es ist.

**Große Ergebnisse** im Panel-Editor legt fest, wie ein Netzwerk-Panel das macht:

- **Gruppieren**: **Automatisch** gruppiert erst, wenn das Ergebnis über dem Knotenlimit liegt;
  **Immer** gruppiert jedes Ergebnis; **Aus** zeigt das Ergebnis bis zum Knotenlimit, wie es ist,
  und fragt darüber, ob es in Gruppen geteilt oder die am stärksten vernetzten Knoten gezeigt
  werden.
- **Ebenen**: bis zu drei Ebenen, von außen nach innen. Die erste gruppiert alle Knoten, nach
  Label oder nach einer Property; die nächsten nach einer Property, aller Knoten oder der Knoten
  eines Labels. Ein Property-Name mit mehr als 100 Zeichen kann keine Ebene bilden; das Feld sagt
  es und lässt die Ebenen, wie sie waren.
- **Offen beim Laden**: Label-Gruppen, die für alle offen sind, die das Panel öffnen (höchstens
  20).
- **Knotenlimit**: wie viele Knoten das Panel höchstens zeichnet.
- **Kanten bündeln**: Kanten zwischen zwei Gruppen als eine Linie, breiter mit mehr Kanten. Aus:
  keine Linien zwischen geschlossenen Gruppen.

Was jemand öffnet, bleibt seins: die Ebenen, die offenen und unterteilten Gruppen und die neben
ihrer Gruppe gezeigten Knoten bleiben für diese Person an diesem Dashboard-Panel, in einem mit
**Teilen** kopierten Link (innerhalb der Organisation) und in einer gespeicherten
[Exploration](graph-explorations.md). Hat sich das Ergebnis geändert, sagt das Panel, wie viele
der gespeicherten Gruppen oder Knoten nicht mehr darin sind.

**Tabelle** in der Werkzeugleiste des Panels zeigt ein großes Ergebnis als Tabellen, auf dem
Server berechnet und seitenweise gelesen: **Gruppen** (ein Baum mit den Knoten jeder Gruppe,
ihrem **Anteil**, **Kanten innen** und **Kanten nach außen**; eine Kante zwischen zwei Gruppen
zählt bei beiden), **Knoten**, **Kanten** und **Bündel**. Knoten und Kanten lassen sich durchsuchen
und sortieren. **Knoten zeigen** an einer Gruppe und **Kanten zeigen** an einem Bündel öffnen die
anderen Tabellen eingeschränkt darauf, **Alle zeigen** hebt das wieder auf. Die Tabellen ändern
nicht, was die Zeichnung zeigt.

Panels eines Dashboards mit derselben Abfrage, denselben Optionen und demselben Zeitraum teilen
sich einen Lesevorgang und ein gehaltenes Ergebnis; ein Panel, das fragt, während gelesen wird,
folgt dessen Fortschritt. Ein [Bericht](reports.md) zeichnet ein großes Netzwerk als die
gespeicherten Gruppen des Panels, mit einer Zeile wie „4 Gruppen für 100.000 Knoten“. Über einen
[öffentlichen Link](sharing.md) zeigt ein Netzwerk höchstens sein Knotenlimit.

Graph-Schritte (Anzahl je Label, Grad, Top N, gemeinsame Nachbarn, eine Tabelle aus dem Graphen)
wirken auf das Ergebnis eines Graph-Panels wie in Explore; siehe
[Graph-Schritte](explore.md#graph-schritte).

## Wenn ein Panel einen Fehler zeigt

Ein Panel, dessen Abfrage fehlschlägt, bleibt ruhig: Im Kopf erscheint neben dem Titel ein kleines
Warnzeichen. Zeig darauf oder klick es an, um zu sehen, was schiefging: zuerst ein Satz in
einfachen Worten, der Text der Datenquelle selbst unter **Technische Einzelheiten** (mit
**Einzelheiten kopieren**), dazu **Erneut versuchen**, **Untersuchen** und ein Link zu diesem
Abschnitt.

- **Das letzte Ergebnis bleibt.** Schlägt eine Aktualisierung fehl, zeigt das Panel weiter sein
  letztes Ergebnis, und im Kopf steht, von wann es ist, etwa „Stand 09:41“. Nichts auf dem
  Bildschirm ist neuer als diese Zeit.
- **Eine von mehreren Abfragen ist fehlgeschlagen.** Das Panel zeichnet, was die anderen
  geantwortet haben; im Kopf steht, welche fehlt, etwa „Abfrage B fehlt“.
- **Noch kein Ergebnis.** Im Panel steht „Die Abfrage ist fehlgeschlagen“ mit einem Satz zum Grund,
  dazu **Erneut versuchen** und **Untersuchen**.

Was die Sätze bedeuten und was meist hilft:

| Das Panel sagt | Was meist hilft |
|---|---|
| Kalzit konnte die Abfrage nicht lesen | Prüf die Schreibweise der Abfrage, etwa ein Komma oder eine Klammer zu viel. Die technischen Einzelheiten nennen die Stelle. |
| Kalzit führt nur lesende Abfragen aus | Entfern Anweisungen, die Daten ändern, und schick eine Anweisung auf einmal; siehe [Nur lesend](data-sources.md#nur-lesend). |
| Die Datenquelle hat nicht geantwortet | Prüf, ob die Datenbank läuft und vom Kalzit-Server aus erreichbar ist; siehe [Eine Verbindung testen](data-sources.md#eine-verbindung-testen). |
| Die Abfrage hat zu lange gedauert | Wähl einen kürzeren Zeitraum oder grenz die Abfrage ein. |
| Die Datenquelle hat die hinterlegte Anmeldung nicht angenommen | Prüf Benutzer und Passwort oder Token der Datenquelle. |
| Du darfst diese Abfrage nicht ausführen | Bitte eine Administratorin oder einen Administrator um Zugriff auf die Datenquelle. |
| Die Datenquelle gibt es nicht mehr, oder du darfst sie nicht nutzen | Wähl im Panel-Editor eine andere Datenquelle. |
| Das Ergebnis ist größer, als der Server erlaubt | Grenz die Abfrage oder den Zeitraum ein. |

Wer eine Datenquelle nicht lesen darf, sieht, dass die Abfrage fehlgeschlagen ist, aber nicht den
Text der Quelle. Wo der Satz auf die technischen Einzelheiten verweisen würde, sagt das Panel „Die
Abfrage ist fehlgeschlagen. Ein Server-Admin findet die Ursache mit der Anfrage-ID im
Server-Log.“; eine Zeitüberschreitung, ein ausgelasteter Server und die anderen Fälle oben behalten
ihren eigenen Satz. Die technischen Einzelheiten enthalten in jedem Fall nur die Anfrage-ID.
Öffentliche Links und Snapshots zeigen nie Fehlertexte.
