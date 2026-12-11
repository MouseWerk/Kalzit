[English](../export.md) | Deutsch

# Export

Exportiere ein Panel oder ein Ergebnis aus Explore als Datei, mit angewendeten
[Schritten](calculated-fields.md), oder speichere ein Panel als Bild. API: [Export](../../api/datasources.md#export).
Das Audit-Log hat einen eigenen Export, siehe [Audit-Log](administration.md#audit-log).

Die Datei behält die Form des Ergebnisses: Eine Tabelle bleibt eine Tabelle, Dokumente bleiben
Dokumente, ein Graph bleibt ein Graph und ein Trace ein Trace. Kalzit macht nie von selbst aus
einer Form eine andere;
für eine Tabelle aus Dokumenten oder aus einem Graphen füge zuerst den Schritt hinzu, der eine
erzeugt (siehe „Tabellen aus Dokumenten und Graphen“ unten).

## So geht’s

- **Panel:** der Eintrag **Exportieren…** im Menü des Panels oder **Exportieren…** im Panel-Editor.
- **Explore:** **Exportieren…** neben dem Ergebnis.

Der Dialog fragt nach dem **Ergebnis**, wenn es mehrere gibt (jedes mit seiner Form benannt:
Tabelle, Dokumente oder Graph), nach dem **Format**, das dieses Ergebnis haben kann, und bei CSV
nach den **Zahlen in der CSV-Datei**. Die Datei enthält das Ergebnis nach allen aktiven Schritten;
Zeiten in CSV- und Excel-Dateien sind in UTC. Ein Panel exportiert seine **gespeicherte** Version:
Speichere zuerst das Dashboard, um deine Änderungen zu exportieren (der Dialog weist darauf hin).

Exportieren braucht das Recht `data:export`. Bearbeiter, Admins und Eigentümer haben es,
Betrachter nicht. Ein Panel zu exportieren setzt nur voraus, dass du sein Dashboard sehen darfst:
Die Datei enthält die gespeicherten Abfragen des Panels, du brauchst also nicht das Recht, seine
Datenquellen abzufragen. Ein Export aus Explore oder aus einem Panel, das du gerade bearbeitest,
führt deine eigenen Abfragen aus und braucht das Recht, jede Datenquelle darin abzufragen. Jeder
Export wird im [Audit-Log](administration.md#audit-log) festgehalten, mit Format, Zeitraum, Umfang
(Zeilen, Dokumente oder Knoten und Kanten) und dem Panel oder den Datenquellen, nie mit den Daten.

## Formate

| Format | Details |
|---|---|
| CSV, für Excel und andere Tabellenkalkulationen | UTF-8 mit Byte Order Mark, damit Excel Umlaute richtig liest, CRLF-Zeilenenden. **Deutsch** verwendet Semikolon und Dezimalkomma, **Englisch** Komma und Dezimalpunkt. Zeiten sind ISO 8601 in UTC. Text, der mit `=`, `+`, `-` oder `@` beginnt, bekommt ein vorangestelltes `'`, damit eine Tabellenkalkulation ihn nie als Formel ausführt. |
| Excel-Arbeitsmappe (.xlsx) | Ein Blatt mit fetter, fixierter Kopfzeile und typisierten Zellen: Zahlen, Wahr/Falsch und Zeiten sind Zellen ihres Typs. Sehr große ganze Zahlen und Zeiten vor 1900 sind Text; Text wird an der Zellgrenze von Excel bei 32.767 Zeichen abgeschnitten. |
| JSON | Das Ergebnis als Tabelle (`frame`), mit ihren Feldern und Typen. |

### Dokumente

| Format | Details |
|---|---|
| NDJSON, ein Dokument je Zeile | Jedes Dokument auf einer eigenen Zeile, mit seinen Feldern in der Reihenfolge, in der die Datenbank sie gespeichert hat, und mit unveränderten Werten. Werkzeuge wie `jq` und `mongoimport` von MongoDB lesen es. |
| JSON | Die Dokumente mit ihrer Feldliste (Schema) und den Hinweisen zum Ergebnis, etwa dass es am Zeilenlimit abgeschnitten wurde. |

### Graphen

| Format | Details |
|---|---|
| GraphML, für Gephi, yEd und Cytoscape | Knoten mit ihren Labels (`:Person:Customer`) und Eigenschaften, Kanten mit ihrem Typ und ihren Eigenschaften. Jede Eigenschaft bekommt einen Typ, der zu all ihren Werten passt (Wahr/Falsch, ganze Zahl, Dezimalzahl oder Text); Listen und Objekte werden als JSON-Text geschrieben. Pfade sind nicht Teil von GraphML, ihre Knoten und Kanten schon. |
| JSON | Knoten, Kanten und Pfade so, wie die Abfrage sie geliefert hat, mit den Labels und Kantentypen des Graphen. |
| CSV: Knoten, CSV: Kanten | Die beiden Listen des Graphen als CSV-Dateien, geschrieben wie eine Tabelle. Knoten: `id`, `labels` (`:Person:Customer`), dann eine Spalte je Eigenschaft. Kanten: `id`, `type`, `source`, `target`, dann eine Spalte je Eigenschaft. Die Eigenschaftsspalten stehen in Namensreihenfolge und sind in jeder Zeile gleich; fehlt einem Knoten die Eigenschaft, bleibt die Zelle leer. Listen und Objekte werden als JSON-Text geschrieben. |

In einem Graph-Panel stehen die Formate im eigenen Menü **Exportieren**, in drei Gruppen: **Bild**,
**Graph** (GraphML, JSON) und **Tabellen** (die beiden CSV-Dateien). Die Datenformate exportieren
**Alles Geladene** oder nur die **Sichtbaren Knoten** (die du nicht ausgeblendet oder in einer
Gruppe geschlossen hast), mit den Kanten dazwischen. GraphML hält außerdem fest, wo die Knoten
so wie gezeichnet liegen, sodass Gephi und yEd den Graphen so öffnen, wie du ihn siehst; Knoten in
einem Cluster haben keine Position. Knoten, die du mit
dem Explorer nachgeladen hast, gehören nicht zur Datei: Der Server erstellt sie aus der Abfrage des
Panels.

### Traces

| Format | Details |
|---|---|
| JSON | Der Trace als OTLP-JSON, die Form, die Werkzeuge von OpenTelemetry wieder lesen. |

Für CSV oder Excel füge zuerst den Schritt **Spans als Tabelle** oder **Traces als Tabelle** hinzu
([Traces](traces.md#exporte)).

### Tabellen aus Dokumenten und Graphen

- Dokumente: Füge den Projektionsschritt („Dokumente als Tabelle“) hinzu und wähle die Felder; der
  Export bietet dann CSV, Excel und JSON für die Tabelle an.
- Graphen: Füge einen Graph-Schritt hinzu, der eine Tabelle erzeugt, etwa Labels zählen oder den
  Grad jedes Knotens; der Export bietet dann die Tabellenformate dafür an.

## Panel als Bild

**Bild speichern (PNG)** im Menü eines Panels speichert, was das Panel zeigt, als PNG-Bild: seinen
Titel, das Diagramm, die Tabelle, den Graphen oder den Text und seine Legende, in der Darstellung,
die du siehst, scharf genug für Dokumente und Folien (mindestens doppelt so viele Pixel wie auf dem
Bildschirm). Das Bild wird in deinem Browser vom Bildschirm gezeichnet, enthält also genau das, was
du siehst, ohne Anfrage an den Server, und es wird nicht im Audit-Log festgehalten. Es wird
zusammen mit dem Export angeboten, für Mitglieder, die Daten exportieren dürfen. Geöffnete Menüs
und Tooltips gehören nicht zum Bild; eine Tabelle zeigt die Zeilen, die sichtbar sind. Panels eines
Panel-Plugins zeichnen in einem eigenen Rahmen, den der Browser Kalzit nicht lesen lässt: Ihr
Bereich bleibt im Bild leer. Bilder in einem Panel (etwa in einem Text-Panel) sind Teil davon, wenn
sie von deinem Kalzit-Server kommen; Bilder von anderen Seiten werden weggelassen.

### Graph als Bild

Das Menü **Exportieren** eines Graph-Panels speichert, was das Panel zeigt, als **PNG**, **SVG**
oder **PDF**. Der Dialog fragt nach dem **Umfang** (Sichtbarer Ausschnitt, Ganzer Graph oder Nur
die Auswahl), dem **Hintergrund** (Wie angezeigt, Hell oder Durchsichtig), ob die **Legende** sowie
Titel, Datenquelle und Zeitraum dabei sein sollen, und bei PDF nach der **Seite** (Größe der
Zeichnung oder A4 quer). Das Bild entsteht in deinem Browser aus der Zeichnung, ohne Anfrage an den
Server und ohne Eintrag im Audit-Log; deshalb darf jede Person es speichern, die das Panel sehen
darf.

- **PNG** ist ein Bild, mindestens doppelt so scharf wie der Bildschirm, wie bisher.
- **SVG** ist Vektorgrafik: Formen bleiben Formen, jede Beschriftung bleibt Text, den du markieren
  und durchsuchen kannst. Die Datei enthält keine Skripte und keine Verweise auf andere Dateien; die
  Schrift der Beschriftungen ist eingebettet (manche Editoren ignorieren eingebettete Schriften und
  zeigen ihre eigene).
- **PDF** ist eine Seite aus Vektorpfaden, der Text steht in Helvetica, einer Schrift, die jedes
  PDF-Programm mitbringt. So bleibt die Datei klein (einige Kilobyte bei einigen hundert Knoten)
  und nichts wird eingebettet. Helvetica deckt westeuropäische Texte ab; eine Beschriftung in einer
  anderen Schrift (Kyrillisch, Griechisch, Chinesisch) wird als kleines Bild ihrer selbst
  eingesetzt. Dafür wird keine Bibliothek verwendet: Eine PDF-Bibliothek hätte der App 300 bis
  500 kB Skript hinzugefügt.

Ohne das Recht `data:export` bietet das Menü nur die drei Bilder an und sagt, dass GraphML, JSON und
CSV dieses Recht brauchen.

## Grenzen

- Ein Server erstellt höchstens drei Exportdateien gleichzeitig; darüber hinaus antwortet er mit
  „ausgelastet“, und du kannst es erneut versuchen.
- Eine Datei hat höchstens 256 MiB; Excel-Dateien haben höchstens 1.048.575 Zeilen und 16.384
  Spalten. Dateien werden zuerst auf der Festplatte des Servers erstellt und dann gesendet, damit
  große Exporte seinen Speicher nicht füllen. Du kannst immer nur einen Export gleichzeitig laufen lassen. Ein
  Download, der mittendrin abbricht (etwa wenn die Verbindung abreißt oder dein Browser eine Minute
  lang nicht mehr liest), wird nicht gespeichert: Exportiere erneut.
- Jede Abfrage hat das Zeitlimit für Abfragen, wie in Explore. Hat die Datenquelle geantwortet,
  haben die Schritte und die Datei bis zu 5 Minuten für sich, sodass eine große Datei auf einem
  ausgelasteten Server nicht am Zeitlimit für Abfragen scheitert. Die Grenzen der Schritte gelten
  auch (siehe [Berechnete Felder und Statistik](calculated-fields.md#grenzen)).
- Ein Export enthält ein Ergebnis. Bei mehreren Abfragen wählst du im Dialog, welches.
