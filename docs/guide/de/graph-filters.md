# Einen Graphen filtern

Die Filterleiste eines Netzwerk- oder Hierarchie-Panels grenzt ein, was du siehst, ohne die
Abfrage zu ändern: ein Bereich für Zahlen, eine Werte-Liste für Text und ein Zeitraum für Daten,
auf den Knoten eines Labels oder den Kanten eines Typs. Sie filtert das Ergebnis, das das Panel
geladen hat, in deinem Browser; die Datenbank wird nichts gefragt, und es geht auch offline.

## Die Leiste öffnen

**Filter** in den Werkzeugen des Panels, oder **Umschalt+F** mit dem Fokus auf der Zeichnung,
öffnet die Leiste unter den Werkzeugen. Ohne Filter schlägt sie ein paar Properties des Ergebnisses
für den Anfang vor. **+ Filter** listet jede Property des Ergebnisses, nach Knoten-Label und
Kantentyp gruppiert, mit dem, was sie enthält: „Zahl · 19 bis 349“, „Text · 3 Werte“, „Datum ·
1. März 2026 bis 31. Mai 2026“. Auch das Label und der Grad aller Knoten und der Typ aller Kanten
stehen zur Wahl. Die Suche findet eine Property über ihren Namen oder ihr Label.

## Die Karten

Ein Filter ist ein Chip in der Leiste: sein Name, was er durchlässt und wie viele seiner Knoten
oder Kanten passen („Produkt · preis: 25 bis 200 · 4 von 6“). Der Chip öffnet seine Karte:

- **Zahlen** zeigen ein Histogramm der Werte mit zwei Griffen; **Von** und **Bis** nehmen getippte
  Werte. Ein Ende am Rand der Daten bleibt offen, so passen auch später geladene Werte.
  **Als Tabelle zeigen** listet stattdessen die Bereiche und Anzahlen des Histogramms.
- **Text** zeigt die Werte mit ihrer Häufigkeit, die häufigsten zuerst, und eine Suche. Hake die
  Werte an, die bleiben sollen; zwischen ihnen gilt „oder“. **Alle**, **Keine** und **Umkehren**
  ändern die ganze Liste. Bei vielen Werten zeigt die Liste die häufigsten (standardmäßig 200)
  und die gewählten oben; die Suche findet alle. Ist kein Wert angehakt, passt alles.
- **Daten** nehmen einen Zeitraum aus Tagen, beide Tage eingeschlossen, in der Zeitzone deines
  Kontos. Die Zeitleiste (siehe [Zeit im Graphen](graph-time.md)) setzt denselben Filter.

Jede Karte hat **Knoten ohne „preis“ bleiben** (oder Kanten): angehakt bleiben Knoten des Labels
ohne die Property; nimm den Haken weg, um sie auszuschließen. Hat eine Property bei manchen Knoten
eine andere Art von Wert (Text, wo die anderen Zahlen haben), zählen diese als „ohne Wert“, und
die Karte sagt, wie viele es sind.

## Wie Filter zusammenwirken

- Zwischen Filtern gilt „und“: Ein Knoten bleibt, wenn er jeden Filter besteht, der ihn betrifft.
- Ein Filter wirkt nur auf sein eigenes Label oder seinen Kantentyp. „Produkt · preis“ lässt
  Kunden in Ruhe.
- Eine Kante bleibt, wenn sie ihre eigenen Filter besteht und ihre beiden Enden bleiben.
- Ein Kantenfilter wirkt auch auf die Knoten, die er verbindet: Ein Knoten, dessen Kanten dieses
  Typs alle außerhalb des Filters liegen, passt nicht; ein Knoten ohne solche Kanten bleibt.
- Eine Gruppe der Zeichnung (ein Cluster) passt, wenn eines ihrer Mitglieder passt.

Die Leiste zählt, was passt: „11 von 15 Knoten, 13 von 25 Kanten passen“.

## Abblenden oder Ausblenden

Eine Wahl für die ganze Leiste. **Abblenden** (Standard) lässt alles an seinem Platz und zeichnet,
was nicht passt, blass und ohne Namen, so siehst du noch, wo es liegt. **Ausblenden** nimmt es aus
der Zeichnung; die Leiste sagt, wie viele ausgeblendet sind. Die Tabellenansicht und „Sichtbare
Knoten“ beim Export nehmen in beiden Fällen nur, was passt. Schritte, Algorithmen und die anderen
Exporte arbeiten weiter auf dem ganzen Ergebnis.

## Wenn nichts passt

Lassen die Filter nichts übrig, sagt die Leiste das und bietet an, den letzten Filter zu
entfernen. **Alle entfernen** leert die Leiste in einem Schritt, den **Rückgängig** (Strg+Z)
zurückholt; auch das Hinzufügen und Entfernen eines Filters und der Wechsel zwischen Abblenden und
Ausblenden sind Schritte im Verlauf der Ansicht.

Ein Filter, dessen Property nicht im aktuellen Ergebnis steht (ein anderer Zeitraum, eine andere
Abfrage), ist durchgestrichen und ruht. Er bleibt gespeichert und wirkt wieder, sobald die
Property zurückkommt.

## Wo Filter bleiben

- **Panel-Editor:** Die Filter gehören dem Panel und werden mit dem Dashboard für alle
  gespeichert.
- **Beim Ansehen eines Dashboards:** Eine Änderung gilt nur für dich. Sie bleibt für dich beim
  Panel, wie deine angehefteten und ausgeblendeten Knoten, und **Zurück zum Stand des Panels** im
  Menü der Zeichenfläche holt die Filter des Panels zurück.
- **Explore:** Die Filter gehören zur Analyse auf dem Bildschirm und werden mit ihr gespeichert.

## Tastatur und Screenreader

**Umschalt+F** öffnet die Leiste und setzt den Fokus auf **+ Filter**. Tab geht durch die Chips;
**Entf** entfernt den Chip mit dem Fokus; **Esc** schließt eine Karte und kehrt zu ihrem Chip
zurück. Die Pfeiltasten gehen durch die Liste der Properties. Jede Änderung wird angesagt, zum
Beispiel „Filter Produkt · preis 25 bis 200. 11 von 15 Knoten passen.“. Neben dem Histogramm gibt
es eine Tabelle (**Als Tabelle zeigen**), und jeder Griff nennt seinen Wert.

## Grenzen

Eine Ansicht nimmt höchstens 20 Filter und eine Werte-Liste höchstens 200 Werte. Die
Server-Administration kann beides unter **Verwaltung > Einstellungen > Graph** ändern; eine
Organisation kann die Werte in ihren eigenen Einstellungen nur senken.
