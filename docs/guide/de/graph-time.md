# Zeit im Graphen

Die Zeitleiste eines Netzwerk- oder Hierarchie-Panels zeigt, wann die Knoten und Kanten des
Ergebnisses entstanden sind, lässt dich einen Zeitraum wählen und abspielen, kennt Lebensdauern
mit Beginn und Ende und zeigt den Unterschied zwischen zwei Tagen. Das Layout bleibt dabei stehen:
Nichts wandert, nur was in der Zeit liegt, wird kräftig gezeichnet, der Rest blass (oder
ausgeblendet). Alles läuft auf dem Ergebnis, das das Panel geladen hat, in deinem Browser; die
Datenbank wird nichts gefragt, und es geht auch offline.

## Die Leiste öffnen

**Zeit** in den Werkzeugen des Panels, oder **T** mit dem Fokus auf der Zeichnung, öffnet die
Leiste unter der Zeichnung und setzt den Fokus in ihr Histogramm. Eine Leiste, die für das Panel
eingerichtet ist, öffnet sich von selbst. Auf einem sehr kleinen Panel wird die Leiste nicht
angeboten.

## Woher die Zeit kommt

**Zeit aus** nennt die Property, die die Leiste liest, zum Beispiel „PLACED · at“. Die Leiste
wählt eine aus dem Ergebnis: zuerst ein Datum an Kanten, dann eine Lebensdauer, dann ein Datum an
Knoten. Das Menü listet jede Property des Ergebnisses, die ein Datum oder einen Zeitpunkt hält,
nach Kanten, Knoten und Lebensdauern:

- Ein **Zeitpunkt** an einer Kante oder einem Knoten sagt, wann sie entstanden sind. Das
  Histogramm zählt, wie viele je Schritt dazukommen.
- Eine **Lebensdauer** sind zwei Properties, Beginn und Ende, etwa „gültig_ab“ bis „gültig_bis“.
  Das Menü schlägt Paare vor, deren Namen zusammengehören; **Eigene Lebensdauer…** nimmt zwei
  beliebige. Das Histogramm zählt, wie viele je Schritt leben. Fehlt der Beginn, lebt es von
  Anfang an, fehlt das Ende, lebt es weiter. Ein Ende vor dem Beginn ist ein Fehler in den Daten:
  Solche Elemente zählen als „Zeit unklar“ und bleiben sichtbar.
- Eine Kante lebt, solange beide Enden leben.

Zeiten werden in der Zeitzone deines Kontos gelesen und gezeigt. Ein Datum ohne Uhrzeit
(„2026-03-01“) ist dieser Tag, wo du bist.

Im Menü steht auch die **Schrittweite**: automatisch (12 bis 60 Balken), Tag, Woche, Monat,
Quartal oder Jahr.

## Bereich, Stichtag und Unterschied

- **Bereich** zeigt, was in einem Zeitraum liegt. Zieh über das Histogramm, um einen Bereich
  aufzuziehen, zieh einen Griff, um ein Ende zu versetzen, zieh die Fläche dazwischen, um den
  ganzen Bereich zu schieben, und doppelklicke einen Balken, um genau ihn zu wählen. Der Bereich
  rastet auf ganze Schritte. Ein Klick auf den Zeitraum unter dem Histogramm öffnet die genaue
  Eingabe mit beliebigen Tagen und schnellen Zeiträumen (alles, letzte 30 Tage, letzte 90 Tage,
  dieses Jahr).
- **Stichtag** zeigt den Graphen an einem Tag: bei Zeitpunkten alles bis zu diesem Tag, bei
  Lebensdauern alles, was an ihm lebt.
- **Unterschied** vergleicht zwei Tage, A und B. Neue Elemente bekommen ein „+“, entfernte ein
  „−“ mit gestricheltem Umriss, geänderte ein „~“. Die Liste neben der Leiste zählt sie, und die
  Tabellenansicht bekommt eine Spalte „A → B“. **Nur Änderungen** lässt weg, was an beiden Tagen
  gleich ist. Der Unterschied nimmt jede Zeit, die für die Ansicht eingerichtet ist, jede für ihr
  Label oder ihren Kantentyp; eine als **Zeit einer Änderung** markierte Zeit sagt nur, dass sich
  etwas geändert hat.

Der Bereich ist ein Filter: Er steht auch in der Filterleiste als Zeitfilter („ein Filter, zwei
Ansichten“), und Abblenden oder Ausblenden der Filterleiste gilt für ihn.

## Abspielen

**Abspielen** schiebt den Bereich durch die Zeit, bei 1× einen Schritt je Sekunde. Im Menü zum
Abspielen stehen die Art (**Fenster wandert** behält die Breite des Bereichs, **Wächst an** hält
den Anfang fest), das Tempo (0,5×, 1×, 2×, 4×) und was am Ende geschieht (**Anhalten** oder
**Von vorn**). Ziehst du einen Knoten oder lädt der Explorer Nachbarn nach, hält das Abspielen
an. Wo es angehalten hat, ist ein Schritt im Verlauf der Ansicht; **Rückgängig** (Strg+Z) nimmt
ihn zurück.

## Dem Dashboard folgen

**Zeitraum des Dashboards folgen** in der genauen Eingabe macht den Bereich zum Zeitraum oben im
Dashboard (oder in Explore). Die Griffe sind dann fest.

## Wo die Leiste bleibt

- **Panel-Editor:** Einstellungen und Bereich der Leiste gehören dem Panel und werden mit dem
  Dashboard für alle gespeichert.
- **Dashboard ansehen:** Eine Änderung gilt nur für dich und bleibt für dich beim Panel, wie deine
  Filter. **Zurück zum Stand des Panels** im Menü der Zeichenfläche holt die des Panels zurück.
- **Explore:** Die Leiste gehört zur Auswertung auf dem Bildschirm und wird mit ihr gespeichert.

Öffentliche Links und Snapshots behalten nur die Properties, die die Zeitleiste liest.

## Tastatur und Screenreader

| Taste | Wirkung |
| --- | --- |
| T | Zeitleiste öffnen und schließen (auf der Zeichnung) |
| Links, Rechts | Bereich um einen Balken schieben |
| Umschalt+Links, Umschalt+Rechts | Ende des Bereichs versetzen |
| Alt+Links, Alt+Rechts | Anfang des Bereichs versetzen |
| Leertaste | Abspielen und anhalten |
| Pos1, Ende | Bereich an den Anfang, ans Ende |
| + und - | Zeitachse vergrößern und verkleinern |
| Esc | Bereich aufheben: alles |

T und danach ein Pfeil verschiebt weiter den Zeitraum des Dashboards. Jeder Griff ist ein Regler,
der seinen Tag nennt. Änderungen werden angesagt, sobald sie gemacht sind, etwa „Zeitbereich
1. März 2026 – 31. Mai 2026. 5 von 15 Kanten im Bereich.“; beim Abspielen höchstens alle zwei
Sekunden der Stand. **Als Tabelle zeigen** listet die Balken mit ihren Zahlen.

## Grenzen

Das Histogramm zeichnet höchstens 400 Balken, und ein Schritt beim Abspielen dauert mindestens
250 Millisekunden. Der Server-Admin kann beides unter **Verwaltung > Einstellungen > Graph**
ändern; eine Organisation kann sie in ihren eigenen Einstellungen nur enger stellen.
