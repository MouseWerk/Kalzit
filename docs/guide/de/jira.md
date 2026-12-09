[English](../jira.md) | Deutsch

# Jira

Kalzit liest Vorgänge aus Jira Cloud und aus Jira Data Center oder Server mit JQL, der
Abfragesprache von Jira. Jede Abfrage hat ein **Ergebnis**, und jedes Ergebnis hat eine feste
Form: **Vorgänge**, **Zeitreihe**, **Sprints** und **Arbeitsprotokolle** sind Tabellen
(`frame`), **Verknüpfungen** ein Graph (`graph`). Versionen und Vorgänge können außerdem als
Anmerkungen auf Dashboards erscheinen. Die Quelle liest nur; Kalzit legt über sie in Jira nie
etwas an und ändert nichts.

## Verbinden

Leg unter **Datenquellen** > **Datenquelle hinzufügen** eine Quelle der Art **Jira** an (Gruppe
**Vorgänge und Betrieb**).

| Einstellung | Bedeutung |
|---|---|
| Wo läuft euer Jira? | **Jira Cloud** (Adressen auf `.atlassian.net`) oder **Data Center / Server** |
| Adresse | Die Adresse, unter der du Jira öffnest, mit Kontextpfad, falls es einen hat (`https://intern.example/jira`); einfaches `http` geht auch, mit dem Hinweis, dass das Token unverschlüsselt übertragen wird |
| E-Mail des Jira-Kontos, API-Token | Cloud: die E-Mail des Kontos und ein API-Token aus deinem Atlassian-Konto (**Sicherheit** > **API-Token**); das Passwort funktioniert nicht |
| API-Token mit Bereichen | Cloud: an für ein Token mit Bereichen. Es braucht `read:jira-work` und `read:jira-user`, für Sprints dazu `read:board-scope:jira-software` und `read:sprint:jira-software`. Solche Token gehen nur über die API-Adresse von Atlassian; Kalzit schickt seine Anfragen dann an `api.atlassian.com` mit der Cloud-Id eurer Seite |
| Persönliches Zugriffstoken | Data Center: in Jira unter **Profil** > **Persönliche Zugriffstoken** (Jira 8.14 und neuer) |
| CA-Zertifikat | Data Center mit interner Zertifizierungsstelle: ihr Zertifikat als PEM |
| Zertifikat nicht prüfen | Data Center: nimmt jedes Zertifikat an (standardmäßig aus); siehe unten |
| Vorgänge je Abfrage | Standard 1.000; eine Abfrage kann bis 10.000 anheben |
| Personen in Arbeitsprotokollen ausblenden | Arbeitsprotokolle zeigen dann Zeiten je Vorgang und Tag, ohne Namen |

Token werden verschlüsselt gespeichert und nie wieder angezeigt. Für ein Zertifikat deiner
eigenen CA fügst du diese CA unter **CA-Zertifikat** ein: die Prüfung bleibt an. Wo du sie nicht
bekommst, nimmt **Zertifikat nicht prüfen** das Zertifikat des Servers ungeprüft an; die
Verbindung bleibt verschlüsselt, aber das Token geht an den, der unter der Adresse antwortet.
Siehe [Zertifikate und http ohne TLS](data-sources.md#zertifikate-und-http-ohne-tls).

**Verbindung testen** liest die Angaben des Servers, das Konto und seine Projekte. Der Test nennt
Bereitstellung und Version, das Konto und wie viele Projekte es sieht, und warnt, wenn das Konto
auch schreiben darf (ein Konto nur mit Leserechten ist besser), wenn Jira Software (Boards und
Sprints) fehlt und wenn ein Data Center älter ist als die Versionen, mit denen Kalzit getestet ist
(10.3 LTS und neuer). Findet der Test die andere Bereitstellung als gewählt, sagt er es am Feld.

**Wer was sieht.** Wer die Quelle abfragen darf, sieht, was ihr Jira-Konto sieht. Kalzit prüft
seine eigenen Rechte an der Quelle; Jiras Rechte je Person kennt es nicht. Gib dem Konto nur die
Projekte, die in Kalzit sichtbar sein sollen. Betrachter führen nur die gespeicherten Abfragen von
Dashboards aus; eigene JQL braucht das Recht, Datenquellen abzufragen.

## Abfragen

Wähl das Ergebnis und schreib dann JQL:

```
project = SHOP AND issuetype = Bug AND $__timeFilter(created) ORDER BY created DESC
```

- **Vorgänge**: eine Zeile je Vorgang. Vorn steht der Schlüssel; **Felder** wählt die Spalten
  (Standard: Zusammenfassung, Status, Priorität, Zugewiesen und Erstellt; eigene Felder auch).
  Zeiten sind Zeiten, Zahlen Zahlen, Listenfelder wie Labels Listen in der Zelle, Personen stehen
  mit Namen da. **Höchstens** begrenzt die Vorgänge; leer gilt die Grenze der Quelle.
- **Zeitreihe**: erstellt, erledigt und offener Bestand je Stunde, Tag oder Woche. Jira kennt keine
  Zeitreihen; Kalzit holt deshalb nur die beiden Zeitfelder der Treffer und zählt auf dem Server,
  in der Zeitzone des Jira-Kontos. Trifft die JQL mehr als 10.000 Vorgänge, bricht die Abfrage mit
  einem Satz ab, statt eine halbe Kurve zu zeichnen.
- **Sprints**: eine Zeile je Sprint eines Boards (neueste zuerst) mit Zustand, Daten und der Zahl
  der Vorgänge und der erledigten. Eine JQL zählt nur ihre Treffer. Braucht Jira Software.
- **Arbeitsprotokolle**: eine Zeile je Eintrag, der im Zeitraum beginnt: Vorgang, Person, Beginn,
  Dauer in Sekunden und Kommentar.

- **Verknüpfungen**: ein Graph. Vorgänge sind Knoten mit dem Vorgangstyp als Label und den
  gewählten Feldern als Eigenschaften; Verknüpfungen sind gerichtete Kanten mit ihrem Namen aus
  Jira (`blocks`), Eltern und Unteraufgaben eigene Kanten (`parent of`). Verknüpfte Vorgänge, die
  die JQL nicht trifft, zeigen, was Jira in der Verknüpfung mitliefert (Schlüssel,
  Zusammenfassung, Status, Priorität, Typ), ohne weitere Anfrage; bei ihnen ist die Eigenschaft
  `outside` gleich `true`, und sie erscheinen mit gestricheltem Rand, solange keine Stilregel einen
  Rand setzt. Jede Art von Kante und die Nachbarn lassen sich abschalten. Höchstens 500 Vorgänge aus der JQL und 2.000 Knoten. Der
  Graph bekommt alles, was die Zeichenfläche kann: Layouts, Stilregeln, Algorithmen und Pfade,
  Filter.

**Zeitraum und Variablen.** `$__timeFilter(created)` setzt den Zeitraum für ein Datumsfeld ein,
`$__from` und `$__to` seine Grenzen, als JQL-Daten in der Zeitzone des Jira-Kontos. Variablen
werden immer als maskierter JQL-Text eingesetzt, nie roh: `labels in ($team)` wird für eine
Variable mit zwei Werten zu `labels in ("web", "shop")`. In Anführungszeichen nimmt eine Variable
einen Wert. `currentUser()` ist immer das Jira-Konto der Quelle, nie die Person vor dem
Bildschirm.

**Grenzen.** Kalzit liest in Seiten zu 100 Vorgängen. Bremst Jira, wartet Kalzit so lange, wie
Jira es vorgibt, und sagt es unter dem Ergebnis. Wird ein Ergebnis an der Grenze gekürzt, steht
darüber ein Hinweis, wie viele Vorgänge es etwa sind.

**Anfrage zeigen** im Inspektor zeigt die Anfragen, die Kalzit an Jira geschickt hat, mit
eingesetztem Zeitraum und eingesetzten Variablen; das Token steht nie dort, nicht in Fehlern und
nicht im Audit-Log.

## Anmerkungen aus Jira

In den Dashboard-Einstellungen unter **Anmerkungen** beginnt eine Anmerkungsabfrage auf einer
Jira-Quelle mit einer von zwei Vorlagen:

- **Versionen (Releases)**: die Versionen eines Projekts, veröffentlichte oder alle mit Datum, als
  Punkte am Veröffentlichungsdatum. Text `{name}: {description}`, Schlagwörter `release` und der
  Projektschlüssel.
- **Vorgänge per JQL**: etwa `project = OPS AND issuetype = Störung AND $__timeFilter(created)`,
  als Spannen von Erstellt bis Erledigt; offene laufen bis jetzt. Text `{key} {summary}`,
  Schlagwörter die Labels und die Priorität des Vorgangs.

Die **Zuordnung** darunter sagt, welches Feld Zeit und Ende ist, den Text (ein Feld in
geschweiften Klammern setzt seinen Wert ein) und die Schlagwörter; die Vorlage füllt sie vor, und
du kannst sie ändern. Ein Datum ohne Uhrzeit ist ein Punkt um 00:00 in der Zeitzone des
Dashboards, mit „ganztägig“. Höchstens 200 Anmerkungen im Zeitraum, wenn die Abfrage nichts
anderes sagt. Eine geöffnete Anmerkung zeigt Text, Schlagwörter und einen Link nach Jira; ändern
lässt sie sich nur in Jira. Betrachter sehen die Anmerkungen, weil die Abfrage zum gespeicherten
Dashboard gehört.

## Nur lesend

Die Quelle ruft nur eine feste Liste lesender Endpunkte auf: Suche, Felder, Projekte, Versionen,
Boards, Sprints, Arbeitsprotokolle und die Angaben des eigenen Kontos. Die Abfrage hat keinen eigenen Pfad
und keine eigene Methode. Meldungen nach Jira gehen über einen Kontaktpunkt in Alerting mit
eigenem Zugang, nie über das Token dieser Quelle.

## Alerts als Jira-Vorgänge

Ein Kontaktpunkt der Art **Jira** (Alerting > Kontaktpunkte) legt einen Vorgang an, wenn ein
Alert feuert. Er hat einen eigenen Zugang zum Schreiben: ein Konto, das im Zielprojekt Vorgänge
anlegen, kommentieren und weiterschalten darf, sonst nichts. Auf Jira Cloud sind das die E-Mail
des Kontos und ein API-Token, auf Data Center ein persönliches Zugriffstoken. Vorerst braucht der
Kontaktpunkt ein klassisches API-Token der Seite; API-Token mit Bereichen gehen für die
Datenquelle, hier noch nicht. Die Adresse beginnt mit `https://`; einfaches `http://` geht auch, mit Warnung. **Zertifikat nicht prüfen**
gilt wie bei Webhooks; zum Ändern gibst du das Token erneut ein. Das Token wird
verschlüsselt gespeichert und nie wieder angezeigt. **Aus Datenquelle** übernimmt von einer
Jira-Quelle nur Adresse, Bereitstellung und CA-Zertifikat, nie ihr Token.

1. Gib Adresse und Zugang ein, dann **Aus Jira laden**: Projekte, Vorgangstypen, Prioritäten und
   Status. Ohne Verbindung bleiben gespeicherte Werte stehen und sind als Text änderbar.
2. Wähl Projekt und Vorgangstyp, die Zusammenfassung (mit Platzhaltern wie `{group}`, `{count}`
   und `{label.severity}`), eine freiwillige Einleitung und die Labels.
3. Ordne bei Bedarf die Werte eines Labels (etwa `severity`) Jira-Prioritäten zu, die höchste
   zuerst.
4. Wähl, was beim Beheben passiert: Kommentar schreiben (Standard), Übergang in einen Status
   ausführen und kommentieren, oder nichts.
5. Verlangt der Vorgangstyp Felder, die Kalzit nicht füllt, leg für sie feste Werte fest.
6. **Prüfen** liest Jira und schreibt nichts: Projekt, Vorgangstyp, die Rechte des Kontos, den
   Status und die Pflichtfelder. **Testvorgang anlegen** legt einen echten Vorgang mit dem Label
   `kalzit-test` an; Kalzit schließt ihn nicht.

Ein Alert, ein Vorgang: Kalzit setzt ein Label `kalzit-<Fingerabdruck>` an den Vorgang und
erkennt ihn daran wieder. Solange der Vorgang offen ist, kommen neue oder behobene Instanzen und
Eskalationen als Kommentar dazu, eine Wiederholung ohne Änderung bringt nichts. Ist er
geschlossen, legt das nächste Feuern einen neuen Vorgang an, der den alten nennt. Der Vorgang
enthält, was auch Slack und Mail enthalten: Labels, reduzierte Werte und Bedingungen, nie
Rohdaten.

Der Verlauf zeigt den Vorgangsschlüssel mit einem Link nach Jira, aber nur Personen, die die
Quelle der Regel lesen dürfen. Zustellungen folgen denselben Regeln wie bei den anderen
Kontaktpunkten: Wiederholungen, Grenzen und der Ausgangs-Proxy.

## Wenn Jira nicht erreichbar ist

Nur die Panels dieser Quelle zeigen einen ruhigen Hinweis; das Dashboard, andere Quellen und
Alerting laufen weiter. Alert-Regeln auf einer Jira-Quelle gehen in den Zustand **Fehler**, wie
bei jeder Quelle. Kalzit lädt nichts von Atlassian nach: keine Schriften, Bilder oder Skripte.

## Versionen

Jira Cloud sowie Jira Data Center 10.3 LTS, 11.3 LTS und neuer. Ältere Versionen werden nicht
abgelehnt; der Test sagt, dass Kalzit mit ihnen nicht getestet ist.
