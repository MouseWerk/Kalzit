[English](../graph-explorations.md) | Deutsch

# Graph-Erkundungen

Wenn du einen Graphen Schritt für Schritt erkundest, erst die Nachbarn eines Knotens lädst und
dann die des nächsten, lohnt es sich, diesen Weg zu behalten. Eine **Erkundung** behält ihn unter
einem Namen: die Abfrage, die Schritte des Explorers und wie die Zeichnung aussah. Du oder eine
Kollegin öffnet sie später wieder, schreibt Notizen an ihre Knoten, friert sie als Snapshot ein und
teilt sie. API: [Erkundungen](../../api/explorations.md).

Nichts in einer Erkundung schreibt in die Datenquelle. Erkundungen, Notizen und Snapshots liegen in
Kalzits eigener Datenbank.

## Welche Quellen

Erkundungen gibt es für Datenquellen **Neo4j** und **Memgraph**. Das Menü **Erkundung** steht am
Graphen in Explore und auf der Seite einer gespeicherten Erkundung. Andere Graph-Quellen können
einen Graphen zeigen und erkunden, ihn aber nicht als Erkundung behalten.

## Eine Erkundung speichern

Führ in [Explore](explore.md) eine Cypher-Abfrage aus, klick Knoten an, um ihre Nachbarn zu laden,
ordne die Zeichnung, wie du magst, und wähl dann **Erkundung** > **Erkundung speichern**. Der
Dialog zeigt, was gespeichert wird:

- die Abfrage und die **Explorer-Schritte** in ihrer Reihenfolge (welcher Knoten, welche
  Kantentypen, wie viele Nachbarn);
- die Ansicht: Positionen, angeheftete Knoten, die Auswahl, ausgeblendete Knoten und Kanten sowie
  Zoom und Ausschnitt; Filter und Zeitleiste gehören zur Ansicht und werden mitgespeichert;
- je Label die Property, über die die Knoten wiedergefunden werden (**Wiederfinden über**).

Gespeichert wird der Weg, nicht das Ergebnis. Öffnet jemand die Erkundung, laufen Abfrage und
Schritte erneut, mit den Rechten dieser Person, und zeigen die Daten von heute. Der Verlauf der
Ansicht (Rückgängig) wird nicht gespeichert.

**Wiederfinden über** ist wichtig, weil sich die Datenbank inzwischen geändert haben kann. Kalzit
schlägt eine Property vor, die bei jedem geladenen Knoten eines Labels gesetzt und eindeutig ist
(**Eindeutig im Ergebnis**). Ohne eine solche werden die Knoten über die interne ID der Datenbank
gefunden, markiert als **nicht stabil**: Solche IDs können sich ändern, wenn die Datenbank neu
geladen wird, und dann findet Kalzit diese Knoten nicht wieder. Wähl, wo es geht, eine eindeutige
Property.

**Speichern als…** legt eine Kopie unter einem neuen Namen an und fragt, ob die Notizen mitkommen.

## Wieder öffnen

Öffne eine Erkundung aus der Liste **Gespeichert** oder über einen Link. Die Schritte laufen
nacheinander; was schon da ist, kannst du dir ansehen, Positionen und Auswahl folgen am Ende.
Schlägt ein Schritt fehl, ist der Graph unvollständig, und **Schritt wiederholen** versucht es noch
einmal.

Ein Knoten, der nicht mehr gefunden wird (sein Schlüsselwert passt zu keinem Knoten oder zu
mehreren; dann nimmt Kalzit keinen), wird in einem Hinweis genannt und als gestrichelter Platzhalter
dort gezeichnet, wo er stand. Die Erkundung bleibt, wie sie gespeichert ist, bis du sie wieder
speicherst; **Platzhalter entfernen** nimmt die Platzhalter aus der Zeichnung.

## Ordner und Rechte

Eine Erkundung ist eine eigene Art von Auswertung ([Auswertungen](saved-analyses.md)): Sie liegt in
denselben Ordnern, hat Versionen, kommt in den Papierkorb und hat ein Eigentümer-Team wie jede
Auswertung. Ein neues Recht braucht es nicht.

| Was | Braucht |
|---|---|
| Öffnen, ihre Schritte ausführen, Notizen und Snapshots lesen | `analyses:read` an der Erkundung |
| Speichern, umbenennen, löschen | `analyses:write` im Ordner; neue oder geänderte Abfragen und Schritte brauchen zusätzlich `datasources:query` an der Quelle |
| Eine Notiz schreiben oder löschen | `analyses:write` an der Erkundung; ändern darf eine Notiz nur, wer sie geschrieben hat |
| Einen Snapshot erstellen | `analyses:read` und `dashboards:share` |
| Einen öffentlichen Link oder öffentlichen Snapshot erstellen | `dashboards:public` und Abfragerechte an der Quelle |

Betrachter können für sie freigegebene Erkundungen also öffnen und lesen, aber nicht ändern.

## Notizen

Notizen stehen an Knoten. Eine Notiz findet ihren Knoten über denselben Schlüssel wie die
Erkundung und kommt deshalb wieder, wenn die Erkundung erneut geöffnet wird. Knoten mit Notizen
tragen eine kleine Markierung mit ihrer Anzahl.

- Schreib eine mit Umschalt+N an einem gewählten Knoten oder mit **Notiz…** im Menü eines Knotens.
  Eine Notiz ist reiner Text mit höchstens 2.000 Zeichen.
- Das Blatt des Knotens zeigt seine Notizen; die Tabellenansicht hat eine Spalte **Notiz**.
- **Erkundung** > **Notizen (N)…** listet alle Notizen mit Verfasser und Zeit, mit einer Suche.
  Notizen, deren Knoten gerade fehlt, stehen unter **Ohne Knoten** und kommen mit dem Knoten
  zurück.
- Ändern darf eine Notiz nur, wer sie geschrieben hat; löschen darf sie, wer die Erkundung
  bearbeiten darf. Ändern zwei Personen dieselbe Notiz, sieht die zweite die gespeicherte Fassung
  und entscheidet.
- Bevor die Erkundung zum ersten Mal gespeichert ist, warten Notizen im Tab als Entwürfe (**Als
  Entwurf behalten**) und werden mit **Erkundung speichern** geschrieben.

Notizen gehören nicht zu den Versionen: Eine ältere Version wiederherzustellen lässt sie, wie sie
sind.

## Snapshots und der Unterschied

**Erkundung** > **Snapshot erstellen…** friert den Graphen ein, wie er jetzt ist. Keine Abfrage
läuft mehr, und der Snapshot ändert sich nie. Er kann die Notizen behalten, wie sie in diesem
Moment sind. Ein Snapshot läuft ab (nach 30 Tagen, wenn du kein anderes Datum wählst) und wird 30
Tage nach dem Ablauf gelöscht.

**Unterschied zu einem Snapshot…** vergleicht einen Snapshot dieser Erkundung (A) mit dem Graphen
jetzt (B), über die Schlüssel der Knoten: was neu ist, was entfernt wurde und welche Properties
sich geändert haben, mit dem Wert im Snapshot und jetzt. **Auf dem Graphen zeigen** markiert sie in
der Zeichnung und in der Tabelle, wie es der Unterschied der Zeitleiste tut; **Unterschied
beenden** geht zurück. Auch die Zeitleiste kann einen Snapshot für ihren Vergleich wählen
([Zeit im Graphen](graph-time.md)).

## Teilen

**Erkundung** > **Teilen…** öffnet denselben Dialog zum Teilen wie bei einem Dashboard:

- **Link in der Organisation** kopiert einen Link; er braucht eine Anmeldung und Leserechte an der
  Erkundung.
- **Öffentlicher Link** für Personen ohne Konto. Er führt die gespeicherte Abfrage und die Schritte
  bei jedem Besuch mit deinen aktuellen Rechten aus und zeigt nur, was die Zeichnung zeigt: keine
  ausgeblendeten Knoten, keine Namen von Quellen, keinen Abfragetext und keine Fehlertexte. Notizen
  kommen ohne Namen mit, wenn du das wählst.
- **Snapshot** für die Organisation oder öffentlich: der Graph, wie er jetzt ist, fest.

Öffentliche Links und Snapshots brauchen eine Laufzeit und die Schalter von Server und
Organisation; jeder nicht verfügbare Link zeigt „Dieser Link ist nicht verfügbar.“.
**Verwaltung > Organisation > Freigaben** und **Konto > Meine Freigaben** listen sie neben denen der
Dashboards. Die Regeln stehen unter [Teilen](sharing.md).

Solange eine Erkundung aktive öffentliche Links hat, braucht das Speichern `dashboards:public`;
ebenso das Schreiben einer Notiz, solange ein Link Notizen zeigt.

## In der Liste Gespeichert

Die Liste **Gespeichert** ([Auswertungen](saved-analyses.md#die-liste)) zeigt Erkundungen neben
Auswertungen und Suchvorlagen. Die Spalte **Art** sagt, was was ist, und eine Erkundung zeigt, wie
viele Knoten, Schritte und Notizen sie enthält. Der Filter **Art** mit **Erkundungen** listet nur
sie.

## Grenzen

Server-Admins legen diese Grenzen fest; eine Organisation darf sie nur senken.

| Grenze | Standard |
|---|---|
| Erkundungen je Organisation (außerhalb des Papierkorbs) | 2.000 |
| Schritte je Erkundung | 50 |
| Größe einer Erkundung | 2 MB |
| Notizen je Erkundung | 500 |
| Zeichen je Notiz | 2.000 |

Eine Erkundung hält außerdem höchstens 50 Snapshots, die noch nicht abgelaufen sind (eine feste
Grenze, keine Einstellung). Snapshots von Erkundungen zählen außerdem zu den Snapshot-Grenzen der Organisation, die sie mit den
Dashboards teilen ([Teilen](sharing.md)).

## API

Erkundungen, Notizen, Snapshots und ihre Links haben eigene Routen:
[Erkundungen-API](../../api/explorations.md).
