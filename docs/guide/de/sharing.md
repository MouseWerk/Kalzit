[English](../sharing.md) | Deutsch

# Teilen

Zeige ein Dashboard Menschen ohne Konto: Ein **öffentlicher Link** zeigt es live, ein **Snapshot**
hält seine Panels so fest, wie sie gerade sind. API: [Teilen](../../api/sharing.md). Für
Menschen in deiner Organisation gibst du Zugriff oder kopierst die Adresse des Dashboards; sie
melden sich an und brauchen wie immer Leserechte (siehe [Dashboards](dashboards.md)).

Graph-Erkundungen teilst du genauso: **Erkundung** > **Teilen…** kopiert einen Link in der
Organisation, erstellt einen öffentlichen Link mit Ablauf oder einen Snapshot für die Organisation
oder öffentlich. Ein öffentlicher Link führt bei jedem Besuch die gespeicherten Schritte der
Erkundung mit deinen Rechten aus und zeigt nur, was die Erkundung zeigt; Namen der Quellen,
Abfragetext und Fehlertexte bleiben verborgen, und Notizen kommen ohne die Namen der Verfasser
mit, wenn du sie mitgibst. Besucher können den Graphen ansehen, verschieben und zoomen und die
angezeigten Eigenschaften lesen, aber keine weiteren Nachbarn laden und nichts speichern (siehe
[Graph-Erkundungen](graph-explorations.md)).

## Einschalten

Öffentliches Teilen ist aus, bis ein Server-Admin es einschaltet: **Einstellungen > Teilen**,
*Öffentliche Links und Snapshots* (`sharing.public_enabled`). Eine Organisation kann es für sich
wieder ausschalten (`sharing.org_public_enabled` unter **Einstellungen > Teilen in der
Organisation**). Im Abschnitt des Servers stehen auch die längste Laufzeit (Standard 365 Tage) und
die Höchstgröße eines Snapshots (Standard 10 MB). Änderungen gelten sofort: Ist Teilen aus, antwortet
kein öffentlicher Link und kein öffentlicher Snapshot mehr; nach dem Einschalten wieder.

Geteilt wird am Dashboard über **Teilen**. [**Verwaltung > Freigaben**](app:/admin/shares) zeigt den Admins der
Organisation jeden öffentlichen Link und Snapshot, mit Status und Grund, wenn einer ausgesetzt
ist; **Einstellungen > Meine Freigaben** zeigt die eigenen.

Öffentliche Links und Snapshots anlegen braucht das Recht `dashboards:public`. Admins und
Eigentümer haben es; eigene Rollen können es bekommen.

## Der Teilen-Dialog

**Teilen** am Dashboard öffnet drei Tabs:

- **Link in der Organisation** kopiert die Adresse, auf Wunsch mit dem Zeitraum (**Relativ** oder
  **Fest**), den Variablen oder **Nur dieses Panel**. Wer ihn öffnet, meldet sich an und sieht das
  Dashboard mit den eigenen Rechten; der Link gibt niemandem mehr Rechte.
- **Öffentlicher Link** legt das **Größte Zeitfenster** fest, womit der Link **Startet**, die
  **Variablen, fest** und den Ablauf, dann **Öffentlichen Link erstellen**. Die Adresse steht nur
  in diesem Moment da: Kalzit speichert sie nicht lesbar; geht sie verloren, erstell einen neuen
  Link.
- **Snapshot** nimmt einen **Namen**, **Wer ihn sehen darf** und den eingefrorenen Zeitraum, dann
  **Snapshot erstellen**.

Solange ein Dashboard aktive öffentliche Links hat, braucht auch das Speichern einer Änderung
`dashboards:public`, ebenso bei einem Bibliotheks-Panel oder einer gespeicherten Analyse, die es
nutzt; sonst wird das Speichern abgelehnt, und die Meldung nennt die Links. Die Links bleiben live.

## Öffentliche Links

Ein öffentlicher Link zeigt das Dashboard mit aktuellen Daten. Wer den Link hat, sieht das
Dashboard und darf einen Zeitraum innerhalb des Fensters wählen, das du festlegst (Standard: die
letzten 7 Tage); die Variablen bleiben auf den Werten, die du gewählt hast. Besucher können keine
eigenen Abfragen ausführen und sehen weder Abfragetexte noch Namen von Datenquellen,
Anmerkungen oder Links zu anderen Dashboards und Seiten.

- Ein Link läuft immer ab (Standard nach 30 Tagen, höchstens nach der längsten Laufzeit des
  Servers). Den Ablauf kannst du später ändern (**Ablauf ändern**).
- Die Abfragen der Panels laufen mit **deinen** Rechten in dem Moment, in dem jemand den Link
  öffnet. `Verlierst du das Recht `dashboards:public`, das Leserecht am Dashboard` oder das Abfragerecht an einer seiner
  Datenquellen, oder verlässt du die Organisation, ist der Link **ausgesetzt**; er geht wieder,
  sobald sich das ändert, bis er abläuft. Ausgesetzt ist er auch, solange das Dashboard im
  Papierkorb liegt oder öffentliches Teilen aus ist.
- Besucher eines Links, der nicht geht, sehen nur „Dieser Link ist nicht verfügbar.“, nie den Grund.
- **Zurückziehen** beendet einen Link endgültig. Zurückgezogene und abgelaufene Links bleiben 30
  Tage in der Liste.
- Jeder Link zählt seine Seitenaufrufe. Sonst wird nichts über Besucher gespeichert: keine
  Adresse, kein Browser.

## Snapshots

Ein Snapshot speichert die Ergebnisse aller Panels für einen Zeitraum und die gewählten Werte der
Variablen in Kalzits Datenbank, in ihrer eigenen Form (Tabelle, Dokumente oder Graph). Beim
Öffnen wird keine Datenquelle mehr abgefragt.

- Einen **internen** Snapshot sehen Mitglieder deiner Organisation, die das Dashboard lesen
  dürfen. Anlegen braucht das Recht, das Dashboard zu teilen (`dashboards:share`).
- Ein **öffentlicher** Snapshot hat einen Link wie ein öffentlicher Link, braucht
  `dashboards:public` und ist in denselben Fällen ausgesetzt.`
- Ein Snapshot darf höchstens so groß sein, wie der Server erlaubt (Standard 10 MB), und läuft
  immer ab: ein interner standardmäßig nach 7 Tagen, ein öffentlicher nach 30 Tagen.
- Eine Organisation hält höchstens 500 Snapshots mit zusammen 1 GB (beides legen die
  Server-Administratoren fest), und eine Person erstellt höchstens 10 Snapshots pro Minute (je
  Server, wenn Kalzit auf mehreren läuft). Zurückgezogene Snapshots zählen nicht: Zurückziehen
  löscht sofort, was sie gespeichert haben. Abgelaufene zählen, bis sie 30 Tage später gelöscht
  werden; zieh also die zurück, die niemand mehr braucht, um Platz zu schaffen.
- Öffnen viele Menschen gleichzeitig öffentliche Links deiner Organisation, wartet ein Panel
  vielleicht kurz, bis es dran ist; die Seite versucht es selbst noch einmal und sagt es, wenn der
  Server beschäftigt bleibt.

## Verwalten

Admins der Organisation sehen alle öffentlichen Links und Snapshots der Organisation mit ihrem
Status (aktiv, ausgesetzt mit Grund, abgelaufen, zurückgezogen), können den Ablauf ändern und sie
zurückziehen. Alle anderen sehen und verwalten ihre eigenen. Anlegen, Ablauf ändern und
Zurückziehen stehen im [Audit-Log](administration.md#audit-log).
