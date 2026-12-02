[English](../graph-patterns.md) | Deutsch

# Graph-Muster, Suchvorlagen, Schema und Plan

Für Neo4j, Memgraph und TigerGraph hat der Abfrage-Editor zwei Arten: **Muster**, um zu zeichnen,
wonach du suchst, und den Text (Cypher oder GSQL). Kalzit schreibt die Abfrage zum Muster und zeigt
sie immer. Ein Muster lässt sich als Suchvorlage speichern, die alle mit Leserecht mit eigenen
Werten ausführen, auch Betrachter. Neben dem Ergebnis zeigt der Reiter **Schema** die Labels und
Kantentypen der Quelle und der Reiter **Plan**, wie die Datenbank eine Cypher-Abfrage abarbeitet.
API: [Graph-Muster](../../api/datasources.md#graph-patterns).

## Ein Muster zeichnen

Wähl **Muster** über der Abfrage. Ein leeres Muster bietet die Labels der Quelle mit ihrer Anzahl
an; ein Klick fügt einen Knoten hinzu. Dann:

- **Kanten**: in der Zeichnung von einem Knoten zu einem anderen ziehen, oder **Kante von hier** in
  den Feldern des Knotens. Kantentypen, die es zwischen den beiden Labels gibt, stehen oben.
- **Richtung**: hin, zurück oder egal. **Länge**: genau eine Kante oder von–bis (eine Obergrenze ist
  Pflicht; den Höchstwert setzt der Server, 6, wenn ein Admin nichts ändert).
- **Optional**: ein gestrichelter Teil; Treffer kommen auch ohne ihn. GSQL kennt keine optionalen
  Teile: der Baukasten sagt es an der Kante und bietet an, den Teil fest zu machen.
- **Bedingungen**: Property, Vergleich und Wert. Die Vergleiche richten sich nach dem Datentyp aus
  dem Schema; ein Wert, der nicht passt, ist markiert, bevor etwas läuft. Mehrere Bedingungen an
  einem Element gelten alle oder eine davon; zwischen Elementen gilt immer „und“. Ein Zeitpunkt
  (Datum und Uhrzeit mit Zeitzone) kann **im Zeitraum des Dashboards** liegen: die Suche nimmt dann
  den Zeitraum, mit dem sie läuft (im Dashboard den des Dashboards, in Explore den gewählten). Das
  geht in Cypher, nicht in GSQL.
- **Nur diese Knoten**: die eigenen Ids der Datenbank als Liste einfügen.
- **Name im Muster**: so heißt das Element in der Abfrage.

Die Zeichnung ist für den Zeiger. Die **Liste** zeigt dasselbe Muster für Tastatur und
Screenreader, je Element eine Zeile in der Reihenfolge der Abfrage; auf schmalen Bildschirmen ist
sie der Standard. Tasten in der Liste: N neuer Knoten, E neue Kante, R Kante umdrehen, O optional
oder fest, B Bedingung, Entf entfernen, L Zeichnung oder Liste.

Unter der Zeichnung steht das Muster als Satz, und **Erzeugte Abfrage** zeigt den Text, den Kalzit
schreibt, schreibgeschützt; der Teil des gewählten Elements ist getönt. **In Cypher bearbeiten**
(oder GSQL) übernimmt ihn in den Text. Ab dann läuft der Text; **Als Muster öffnen** liest einen
Text zurück, wenn sich die ganze Abfrage zeichnen lässt, und sagt sonst, welchen Teil ein Muster
nicht ausdrücken kann.

Ein Muster zeigt höchstens 500 Treffer, wenn du nichts änderst. Ist die Grenze erreicht, sagt Kalzit
das, ohne zu zählen; **Treffer zählen** zählt sie mit einer zweiten Abfrage. Teile ohne Verbindung
lehnt Kalzit ab: zieh eine Kante zwischen ihnen oder entferne einen Teil.

## Variablen und eingefügte Werte

Tipp `$name` in ein Wertfeld oder wähl **Als Variable**, und der Wert wird zur Variable. In Explore
gibst du ihr einen Probewert; im Dashboard nimmt sie die Dashboard-Variable gleichen Namens. Werte
gehen immer als typisierte Parameter an die Datenbank, nie als Text in die Abfrage. **Werte
einfügen** macht aus einer Spalte einer Tabelle eine Liste: ein Wert je Zeile, Komma, Semikolon
oder Tabulator; Kalzit nennt Doppelte, leere Zeilen und Werte, die nicht zum Typ passen, und nach
dem Lauf, wie viele der Werte es in der Quelle gibt.

## Suchvorlagen

**Als Suchvorlage speichern** im Baukasten (oder das Speichern einer Cypher-Abfrage mit `$namen`)
fragt, was Personen eingeben: eine Beschriftung je Eingabe und für Text und Zahlen auf Wunsch eine
Auswahl aus den Werten einer Property (höchstens 200, mit Suche). Ein **fester Wert** fragt
niemanden: die Vorlage läuft immer mit dem gespeicherten Wert. Die Vorlage liegt bei den
Auswertungen und folgt ihren Ablagen und Rechten. Alle mit Leserecht, auch Betrachter, öffnen sie
unter **Gespeichert** (die Art **Suchvorlagen** zeigt nur sie, mit ihren Eingaben), geben die
Eingaben ein und führen sie aus; sie führen genau die gespeicherte Abfrage aus und ändern nur die
Eingaben. **Über diese Suche** zeigt, was sie tut: den Satz, das Muster, die Abfrage, wie Kalzit
sie beim Speichern geschrieben hat, und wann sie geändert wurde.

Ein Panel kann eine Suchvorlage als Abfrage nehmen: im Panel-Editor **Aus gespeicherter Auswertung**
wählen und die Vorlage verknüpfen. Unter **Aus Suchvorlage** steht dann je Eingabe, woher ihr Wert
kommt: aus der Dashboard-Variable gleichen Namens, aus einer anderen Dashboard-Variable oder als
fester Wert. Ändert jemand die Vorlage, folgt das Panel.

## Das Schema lesen

Der Reiter **Schema** (und **Schema der Quelle** im Baukasten) zeichnet Labels als Knoten und
Kantentypen als Kanten mit ihrer Anzahl oder listet sie je Label mit dem Datentyp jeder Property.
Darunter sagt Kalzit, woher das Schema kommt: aus der Statistik der Datenbank (Neo4j, Memgraph mit
Schema-Info), aus einer Stichprobe (Memgraph ohne Schema-Info: seltene Labels können fehlen) oder
aus dem Schema von TigerGraph ohne Anzahlen, wo **Zählen** ein Label auf Wunsch zählt. **Im Muster
verwenden** fügt ein Label als Knoten hinzu.

## Einen Plan lesen

Der Reiter **Plan** zeigt, wie Neo4j oder Memgraph eine Cypher-Abfrage abarbeitet, als Baum, von
unten nach oben gelesen: jeder Schritt als Satz, der Name des Operators daneben. **Nur planen**
führt die Abfrage nicht aus; **Mit Messung** führt sie nach einer Rückfrage einmal aus, nur lesend
und in den Grenzen der Quelle. Einige Hinweise in einfacher Sprache sagen, was helfen kann, etwa ein
Index für einen Filter nach dem Lesen eines Labels; Kalzit legt keine Indizes an. TigerGraph hat für
GSQL keinen allgemeinen Plan, und der Reiter sagt das.
