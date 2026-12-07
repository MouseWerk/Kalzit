# Glossar / Glossary

Ein Begriff pro Konzept, überall gleich: in der Oberfläche, in der Doku, in Release Notes und
Fehlermeldungen. Die deutschen Texte sprechen mit „du“ an. Die Spalte „Nicht verwenden“ wird vom
Übersetzungstest geprüft (`ui/src/i18n/i18n.test.ts`): diese Wörter dürfen in keinem Katalog
vorkommen.

One term per concept, everywhere: UI, docs, release notes and error messages. The "Avoid" column is
checked by the translation test (`ui/src/i18n/i18n.test.ts`): these words must not appear in any
catalog.

## Begriffe / Terms

| Deutsch | English | Bedeutung / Meaning | Nicht verwenden / Avoid |
|---|---|---|---|
| Organisation | Organization | Oberste Einheit einer Installation; besitzt Teams, Datenquellen, Dashboards. Eine Installation hat mehrere. | Mandant, Tenant, Organisierung |
| Team | Team | Gruppe von Benutzern in einer Organisation; erhält Rechte gemeinsam. | Gruppe (für Teams), Group (for teams) |
| Benutzer | User | Ein Konto, das sich anmelden kann; Name der Liste aller Konten unter Verwaltung > Benutzer und Wort für den Login einer Datenquelle oder eines Mailservers. | Nutzer, Anwender |
| Person | Person | Ein Mensch, der Kalzit nutzt. In Texten über Menschen „Person“ statt „Benutzer“: Grenzen pro Person, „für alle Personen“, nie je Person gezählt. | |
| Konto | Account | Die Anmeldedaten und das Profil eines Benutzers. | Account (im Deutschen) |
| Login (Datenbank-Login) | Login (database login) | Benutzername und Passwort, mit denen Kalzit sich bei einer Datenquelle anmeldet; nie das Kalzit-Konto. „Login“ allein nur bei Datenquellen, sonst „Datenbank-Login“. | Konto (für die Datenbank), Account (für die Datenbank) |
| Rolle | Role | Satz von Rechten: Betrachter, Bearbeiter, Admin, Eigentümer oder eine eigene Rolle. | |
| Betrachter | Viewer | Feste Rolle: darf lesen. | Leser |
| Bearbeiter | Editor | Feste Rolle: darf Dashboards und Auswertungen ändern. | Redakteur |
| Admin | Admin | Feste Rolle: verwaltet die Organisation. | |
| Eigentümer | Owner | Feste Rolle: volle Rechte, auch über Admins. | Besitzer |
| Recht | Permission | Einzelne Erlaubnis wie `dashboards:write`. | Berechtigung (als Name eines Rechts) |
| Server-Admin | Server admin | Verwaltet die ganze Installation über alle Organisationen hinweg. | Superuser, Root |
| Datenquelle | Data source | Verbindung zu einer Datenbank oder einem Dienst, den Kalzit abfragt. | Datasource, Datenbankquelle, Connector |
| Abfrage | Query | Eine Anfrage an eine Datenquelle (SQL, Pipeline, Cypher, PromQL, ...). | Query (im Deutschen) |
| Nutzung | Usage | Stündliche Zähler je Dashboard, Panel und Datenquelle (Aufrufe, Läufe, Abfragen, Dauer, Fehler) unter Verwaltung > Nutzung; nie je Person. | Nutzungsstatistik (als Name) |
| Abfrage-Cache | Query cache | Antworten von Abfragen, die der Server pro Person eine Zeit lang behält; „Aktualisieren“ fragt immer die Datenquelle. Kurz „Cache“, wo der Zusammenhang klar ist (Abschnitt einer Datenquelle, „Cache leeren“). | Zwischenspeicher (als Name), Puffer, Server-Cache (im Deutschen), server cache (in English) |
| Dashboard | Dashboard | Seite mit Panels, abgelegt in Ordnern, mit Verlauf. | Übersichtsseite, Board |
| Ordner | Folder | Enthält Dashboards; Rechte am Ordner gelten für seinen Inhalt. | Verzeichnis |
| Team-Bereich | Team space | Ordner ganz oben, der einem Team gehört; nur das Team sieht ihn, bis es ihn freigibt. | Teamraum, Team-Space, Teamordner |
| Eigentümer-Team | Owner team | Das Team, dem ein Ordner oder Dashboard gehört; nur es (und Freigaben) bearbeitet ihn. | Besitzerteam, Owner-Team |
| Sichtbarkeit | Visibility | Wer Inhalte eines Teams außer dem Team sieht: alle mit Zugriff (nur lesen) oder „Nur Team“. | |
| Panel | Panel | Eine Visualisierung in einem Dashboard. | Kachel, Widget |
| Karten | Cards | Die Darstellung einer Liste, etwa der Dashboards, als Karten mit Vorschau statt als Tabelle; die Karten sind keine Panels. | Kacheln (für diese Ansicht), Tiles (in English) |
| Bibliothekspanel | Library panel | Ein Panel, das an einer Stelle gepflegt und in mehrere Dashboards eingefügt wird; verknüpfte Kopien übernehmen jede Änderung. | Bibliotheks-Panel (im Deutschen) |
| Schwellenwert | Threshold | Ein Wert, ab dem ein Panel eine andere Farbe oder Stufe zeigt. | Schwellwert (im Deutschen) |
| Achse | Axis | Die Werteachse eines Diagramms (Gruppe „Achsen“): Platzierung (Auto, Links, Rechts, Aus), Beschriftung, Breite, Gitterlinien, Achsenlinie, Skala, Null in der Mitte und weiche Grenzen. | |
| Skala | Scale | Wie eine Achse Werte verteilt: Linear, Logarithmisch (Basis 2 oder 10) oder „Log um null“, das nahe null linear und darüber logarithmisch ist und auch negative Werte zeichnet. | |
| Weiche Untergrenze / Obergrenze | Soft minimum / maximum | Die Achse reicht mindestens bis hier und wächst, wenn Werte darüber liegen; feste Grenzen sind Min und Max. | |
| Rechnung | Calculation | Was eine Reihe auf einen Wert bringt (Letzter, Summe, Perzentil, Anzahl, …); ein Name je Rechnung, gleich in Legende, Tabellen-Fußzeile, Schritt „Reduzieren“ und Overrides. Die gewählten heißen in der Legende „Werte“. | |
| Variable | Variable | Ein Platzhalter wie `$host` in Abfragen und Titeln, gesetzt in der Leiste über dem Dashboard oder durch einen Klick auf eine Zeile, ein Dokument oder einen Knoten; geht als Parameter an die Datenbank, nie als Text in die Abfrage. | |
| Anmerkung | Annotation | Eine Markierung an einem Zeitpunkt oder Zeitraum in Zeitreihen, mit Text, im Team sichtbar; von Hand oder aus einer Anmerkungsabfrage. | Annotation (im Deutschen), Notiz (für Anmerkungen) |
| Papierkorb | Trash | Gelöschte Dashboards, Ordner, Auswertungen und Datenquellen liegen hier eine Zeit lang und lassen sich wiederherstellen. | Mülleimer, Trash (im Deutschen) |
| Datenform | Result shape | Die Form eines Ergebnisses: `frame` (Tabelle oder Zeitreihe), `documents` (Dokumente) oder `graph` (Knoten und Kanten) oder `trace` (Spans eines Traces). Bleibt erhalten; umgewandelt wird nur in einem sichtbaren Schritt. | Ergebnisform (im Deutschen), Datentyp (für die Form) |
| Explore | Explore | Ad-hoc-Abfragen ohne Dashboard, mit Verlauf. Name der Funktion, nicht übersetzt. | Erkunden |
| Auswertung | Analysis | Gespeicherte Abfrage mit Schritten und Ansicht, teilbar im Team. | Analyse (als Name), Report |
| Dokument | Document | Ein Eintrag aus einer Dokumentdatenbank (MongoDB), als Baum. | Datensatz (für Dokumente) |
| Feldpfad | Field path | Pfad zu einem Wert in einem Dokument, z. B. `address.city`. | |
| Knoten | Node | Ein Element eines Graphen (Neo4j, Memgraph, TigerGraph). In der UI immer „Knoten“, auch wenn die Quelle selbst einen anderen Begriff verwendet. | Vertex, Ecke |
| Kante | Edge | Eine Beziehung zwischen zwei Knoten. | Relation, Verbindung (für Kanten) |
| Anheften, angeheftet, Lösen | Pin, pinned, Release | Ein angehefteter Knoten bleibt, wo er steht oder hingezogen wurde: das Layout rechnet ihn nicht mehr um, und er bleibt, wenn sein Explorer-Schritt zurückgenommen wird. Ziehen heftet an; Lösen (Taste P) gibt ihn dem Layout zurück. | Fixieren, Festpinnen |
| Ausblenden, Einblenden | Hide, Show | Knoten oder Kanten aus der Ansicht nehmen und wieder zeigen; Zählung, Schritte und Export rechnen weiter mit dem ganzen Ergebnis. | Verstecken (für Knoten und Kanten) |
| Filterleiste | Filter bar | Die Leiste unter den Werkzeugen eines Graph-Panels: Filter auf Properties der Knoten eines Labels oder der Kanten eines Typs, im Browser auf dem geladenen Ergebnis; „und“ zwischen Filtern. Die Abfrage bleibt unverändert. | Filterpanel, Facetten |
| Abblenden | Dim | Was die Filter nicht durchlassen, bleibt an seinem Platz, blass und ohne Namen (Standard der Filterleiste); das Gegenstück ist Ausblenden. | Ausgrauen, Dimmen |
| Werte-Liste | Value list | Die Karte eines Text-Filters: die Werte mit ihrer Häufigkeit zum Anhaken, „oder“ zwischen den gewählten. | Werteliste, Facettenliste |
| Info-Karte | Info card | Die kleine Karte, die beim Darüberfahren oder mit I Beschriftung, Labels und bis zu vier Properties eines Knotens oder einer Kante zeigt. | |
| Lasso | Lasso | Freihand gezogene Fläche auf der Zeichenfläche, die die Knoten darin wählt; daneben das Rechteck. | |
| Minikarte | Minimap | Die verkleinerte Übersicht des ganzen Graphen unten rechts auf der Zeichenfläche, mit dem sichtbaren Ausschnitt. | Übersichtskarte |
| Verlauf (einer Ansicht) | History (of a view) | Die Schritte, mit denen eine Ansicht verändert wurde (Verschieben, Anheften, Ausblenden, Explorer-Schritte, Gruppen), höchstens 50; Rückgängig und Wiederholen gehen durch ihn. Zoom, Ausschnitt und Auswahl gehören nicht dazu. | |
| Stil | Style | Die Regeln für Farbe, Größe, Form, Icon, Rahmen, Beschriftung und Abzeichen von Knoten und Kanten in einem Panel („Stilregeln“). Nicht die Darstellung (Hell, Dunkel) der Oberfläche. | |
| Schritt | Step | Ein sichtbarer, abschaltbarer Rechenschritt auf dem Ergebnis der Abfragen, gespeichert mit dem Panel. | Transformation (in der Oberfläche) |
| Regel (Stil) | Rule (style) | Ein Eintrag im Stil: wann (immer, Bedingung, je eindeutigem Wert), für welches Label oder welchen Kantentyp, dann was. Die untere Regel gewinnt auf demselben Ziel. Bei Alerts heißt „Regel“ die Alert-Regel. | |
| Grundlage | Basis | Farbe, Größe und Form aus den Optionen des Graph-Panels (nach Label, nach Grad, je Label); gilt überall, wo keine Regel das Ziel setzt. | |
| Zweites Zeichen | Second cue | Ein weiteres Merkmal neben der Farbe (Form, Abzeichen, Icon, Strichart), damit eine Aussage nicht nur an der Farbe hängt. | |
| N von M | N of M | Ehrliche Mengenangabe, wo nicht alles gezeigt wird („12 von 48 Werten“), mit dem Grund. | |
| Berechnetes Feld | Calculated field | Ein neues Feld aus einem Ausdruck über die Felder einer Tabelle. | Formelfeld |
| Projektion | Projection | Sichtbarer Schritt, der eine Datenform in eine andere umwandelt. | Konvertierung |
| Verlauf | History | Frühere Versionen oder Abfragen, wiederherstellbar. | Historie |
| Einrichtung | Setup | Der erste Start: erste Organisation und erstes Konto anlegen. | Installation (für diesen Schritt), Onboarding |
| Einrichtungscode | Setup code | Einmaliger Code aus `setup-token.txt` im Datenordner des Servers. | Setup-Token, Einrichtungstoken, Setup token |
| Datenordner | Data folder | Ordner des Servers mit Datenbank, Schlüsseln, ACME-Zertifikaten, Plugins und `setup-token.txt`; die Einstellung heißt `paths.data_dir`. | Datenverzeichnis, data directory (in English) |
| Anmelden | Sign in | Sich mit E-Mail-Adresse und Passwort beim Server ausweisen. | Einloggen, Login (als Verb), Log in |
| Abmelden | Sign out | Die Sitzung beenden. | Ausloggen, Log out |
| Sitzung | Session | Die Anmeldung im Browser, bis zum Abmelden oder Ablauf. | |
| Anbieter | Provider | Der Dienst, über den sich Personen mit SSO anmelden (OpenID Connect, SAML), oder ein LDAP-Verzeichnis; auf der Anmeldeseite „Mit … anmelden“. | Identity Provider (im Deutschen), Provider (im Deutschen) |
| Einladung | Invitation | Ein Link an die E-Mail-Adresse einer Person, mit dem sie einer Organisation beitritt, mit Rolle und auf Wunsch Team; gilt sieben Tage und einmal. | Invite (im Deutschen) |
| Registrierung | Registration | Personen erstellen ihr Konto selbst, mit einer Adresse einer zugelassenen Domain; nur wenn die Server-Einstellung „Registrierung“ sie einschaltet, auf Wunsch mit Freigabe durch Admins. | Sign-up (im Deutschen) |
| Zweiter Faktor | Second factor | Was nach dem Passwort bestätigt, dass du es bist: Passkey, Authenticator-App oder Wiederherstellungscode. | Zwei-Faktor-Code |
| Zertifikat | Certificate | Das HTTPS-Zertifikat des Servers: aus eigenen Dateien oder über ACME (Let’s Encrypt oder eine andere Zertifizierungsstelle) bestellt und erneuert. | Cert |
| Secrets-Schlüssel | Secrets key | Der Schlüssel, mit dem Kalzit gespeicherte Passwörter, Tokens, KI-Schlüssel und ACME-Dateien in der Datenbank und im Datenordner verschlüsselt. Er kommt aus `KALZIT_SECRETS_KEY`, systemd credentials (Linux) oder DPAPI (Windows), zuletzt aus `secrets.key` im Datenordner. | Master-Key, Masterschlüssel |
| Kalzit-Server | Kalzit server | Ein laufendes Kalzit-Programm. Mehrere teilen sich eine PostgreSQL-Datenbank hinter einem Load Balancer; SQLite trägt genau einen. | Knoten (für Server), Node (für Server) |
| Instanzen | Instances | Name der Seite Verwaltung > Instanzen, die die Kalzit-Server auf einer Datenbank zeigt. Ein einzelner Eintrag heißt „Server“. | Instanz (im Deutschen), Cluster-Knoten |
| Leitender Server | Leader | Der Kalzit-Server, der die Aufgaben ausführt, die nur einmal laufen dürfen (Aufräumen, Katalog, Update-Prüfung, Zertifikate); stoppt er, übernimmt ein anderer. | Master, Primärserver |
| Wartungsfenster | Maintenance window | Die Zeit am Tag, in der geplante Updates laufen dürfen. | Wartungszeitraum |
| Passkey | Passkey | Anmeldung mit Fingerabdruck, Gesicht, Geräte-PIN oder Sicherheitsschlüssel (WebAuthn). | Hauptschlüssel |
| Wiederherstellungscode | Recovery code | Einmal gültiger Code, der den zweiten Faktor ersetzt, wenn das Gerät fehlt. | Backup-Code, Notfallcode |
| Team-Admin | Team admin | Rolle in einem Team: darf das Team umbenennen, seine Rollen setzen (nur solche, deren Rechte die Person selbst hat) und Mitglieder hinzufügen und entfernen. | Betreuer, Maintainer |
| Gesperrt | Locked | Ein Konto, das sich nicht anmelden kann, bis ein Server-Admin es entsperrt. Nur für diese Sperre durch Admins; Wartezeiten nach Fehlversuchen heißen „Pause“. | Deaktiviert, Disabled (in English) |
| Pause | Pause | Die Wartezeit nach zu vielen Fehlversuchen beim Anmelden, beim Code des zweiten Faktors oder beim Einrichtungscode; endet von selbst, die Seite nennt die Zeit. Das Konto ist dabei nicht gesperrt. | vorübergehend gesperrt (im Deutschen), temporarily locked (in English) |
| E-Mail-Adresse | Email address | Kennung zum Anmelden. | Mail-Adresse, E-mail |
| Verwaltung | Administration | Bereich für Organisationen, Teams, Benutzer und Rollen. | Administration (im Deutschen), Admin-Bereich |
| Darstellung | Theme | Der Modus (System, Hell, Dunkel, Hoher Kontrast) mit je einer hellen und einer dunklen Variante. | Thema, Design (für das Theme) |
| Variante (Darstellung) | Variant (theme) | Hell, Papier oder Kalzit auf der hellen Seite, Dunkel, Graphit oder Nacht auf der dunklen; „System“ wechselt zwischen den beiden gewählten. Papier, Kalzit, Graphit und Nacht sind Eigennamen (Paper, Calcite, Graphite, Night). Die deutsche Variante „Kalzit“ heißt nach Entscheidung des Inhabers bewusst wie das Produkt (Entwurf „Themes“, Entscheidung 5): Sie benennt das Mineral und behält den Namen auch bei einem eigenen Produktnamen. | |
| Computer | Computer | Das Gerät, auf dem der Browser oder der Server läuft. | Rechner |
| KI | AI | Die eingebauten Funktionen, die ein Sprachmodell nutzen; standardmäßig aus. | AI (im Deutschen), Künstliche Intelligenz |
| KI-Anbieter | AI provider | Der Dienst, der die Antworten liefert: eine OpenAI-kompatible API (auch lokal, etwa Ollama) oder Anthropic. | Provider (im Deutschen), LLM-Anbieter |
| Schlüssel (KI) | API key | Der Zugangsschlüssel eines KI-Anbieters; nur verschlüsselt gespeichert, nie angezeigt. | API-Key (im Deutschen), Token (für den Schlüssel) |
| Fragen | Ask | Der Chat über die eigenen Daten (Beta): die KI liest Schemas und führt lesende Abfragen und Panels mit den Rechten der fragenden Person aus. Name der Funktion. | |
| Plugin | Plugin | Eine Erweiterung aus einem signierten Paket: ein Datenquellen-Typ (eigener Prozess in einer Sandbox), ein Panel-Typ (im abgeschotteten Rahmen im Browser) oder eine App. | |
| App | App | Plugin-Art: eigene Seiten im abgeschotteten Rahmen, nur lesend und immer mit den Rechten der angemeldeten Person; Admins einer Organisation sperren eine App oder beschränken sie auf Rollen (Einstellungen > Apps). | |
| Herausgeber | Publisher | Wer ein Plugin veröffentlicht, wie es das Manifest nennt; bestätigt wird nur der Schlüssel, der es signiert. | |
| Katalog | Catalog | Die signierte Liste von Plugins zum Installieren; standardmäßig aus. | |
| Freigabe | Share | Ein geteilter Link oder Snapshot eines Dashboards oder einer Erkundung; Admins sehen sie unter Verwaltung > Freigaben. | Share (im Deutschen) |
| Bericht | Report | Ein Dashboard oder ausgewählte Panels als PDF oder CSV per Mail, nach Zeitplan; „Berichte“ in der Navigation. | Report (im Deutschen) |
| Kontingent | Quota | Eine Obergrenze je Organisation für Mitglieder, Dashboards, Datenquellen, Dienstkonten oder API-Tokens; Organisationen dürfen sie nur senken. | Quota (im Deutschen) |
| Kontaktpunkt | Contact point | Wohin eine Alarmmeldung geht: Mail, Webhook, Slack oder Teams. | |
| Stummschaltung | Silence | Hält Meldungen passender Alarme für eine Zeit zurück; gilt als Bestätigung. | |
| Dienstkonto | Service account | Ein Konto für Skripte und andere Systeme in einer Organisation, mit einer Rolle; arbeitet nur mit API-Tokens und meldet sich nie an. | Servicekonto |
| API-Token | API token | Der Zugang eines Dienstkontos: einmal angezeigt, nur als Hash gespeichert, läuft spätestens nach einem Jahr ab. | Zugangstoken, Personal access token |
| Umfang | Scope | Wie viel vom Graphen eine Exportdatei oder ein Bild enthält: Sichtbarer Ausschnitt, Ganzer Graph oder nur die Auswahl. | |
| Sichtbarer Ausschnitt | Visible part | Umfang „so, wie das Panel es gerade zeigt“, am Rand abgeschnitten, mit den Beschriftungen, die es zeigt. | |
| Ganzer Graph | Whole graph | Umfang „alle sichtbaren Knoten“, auch die, die die Kamera ausgelassen hat, in die Bildgröße eingepasst. | |
| Knoten-CSV, Kanten-CSV | Nodes CSV, edges CSV | Die beiden Listen eines Graphen als CSV-Dateien; im Export-Menü „CSV: Knoten“ und „CSV: Kanten“. | |
| Muster | Pattern | Die gezeichnete Frage an eine Graph-Quelle: Knoten, Kanten, Bedingungen. | |
| Muster-Baukasten, Baukasten | Pattern builder, builder | Die Zeichenfläche für ein Muster mit Seitenleiste und erzeugter Abfrage; zweite Art des Abfrage-Editors bei Graph-Quellen. | |
| Bedingung | Condition | Property, Vergleich und Wert an einem Element eines Musters. | |
| Pfadlänge | Path length | Wie viele Kanten eine gezeichnete Kante überbrücken darf, von–bis, mit Obergrenze. | |
| Optional, fest | Optional, required | Ein Teil eines Musters, der fehlen darf; das Gegenteil. | |
| Treffer | Match | Eine Belegung des ganzen Musters. Nicht „Ergebnis“ (das ist der Graph). | |
| Erzeugte Abfrage | Generated query | Der Cypher- oder GSQL-Text, den das Muster schreibt; so läuft es. | |
| Als Muster öffnen | Open as pattern | Der Rückweg aus dem Text in den Baukasten. | |
| Nicht als Baukasten darstellbar | Cannot be shown in the builder | Die Abfrage läuft, lässt sich aber nicht zeichnen. | |
| Suchvorlage | Search template | Gespeicherte Abfrage mit Eingaben, ausführbar mit Leserecht, auch von Betrachtern. | |
| Eingabe | Input | Eine Variable einer Suchvorlage, wie die Person sie sieht. | |
| Probewert | Sample value | Wert einer Variable für einen Lauf in Explore. | |
| Werte einfügen | Paste values | Viele Werte auf einmal als Liste einer Variable. | |
| Aus einer Stichprobe | From a sample | Ein Schema, das aus gelesenen Daten abgeleitet ist. | |
| Abfrageplan, Plan | Query plan, plan | Wie die Datenbank eine Abfrage abarbeitet, als Baum. | |
| Nur planen, Mit Messung | Plan only, With measurement | EXPLAIN und PROFILE in einfacher Sprache; „Mit Messung“ führt die Abfrage aus. | |
| Zugriffe | Database hits | Wie oft ein Schritt des Plans in die Daten greift (Neo4j). | |
| Durchsichtig | Transparent | Hintergrund eines Bildes ohne Farbe (PNG, SVG); in PDF-Dateien ohne Hintergrundfläche. | |
| Radial | Radial | Graph-Layout: Ringe um die gewählten Knoten, nach Entfernung. Ohne Auswahl steht der Knoten mit den meisten Kanten in der Mitte. | Strahlenförmig, Sternförmig |
| Kreis | Circular | Graph-Layout: alle Knoten auf einem Kreis, geordnet nach Label, Name oder Zahl der Kanten. | Zirkulär |
| Raster | Grid | Graph-Layout: Zeilen und Spalten, geordnet wie beim Kreis. | Gitter |
| Koordinaten | Coordinates | Graph-Layout: zwei Zahl-Properties oder ein `point` bestimmen den Platz; Knoten ohne Wert stehen in einem Streifen. | Positionen |
| Zeitachse | Timeline | Graph-Layout: Knoten nach einer Zeit-Property, je Label eine Bahn. | Timeline (im Deutschen) |
| Neu anordnen | Arrange again | Ordnet die Knoten neu (Kräfte: anderer Start; Radial: um die aktuelle Auswahl); nur dort, wo das Ergebnis anders ausfallen kann. | Neu berechnen, Mischen |
| Handbuch | Handbook | Kalzits Anleitung in der App: im Programm enthalten, durchsuchbar, nur zum Lesen; Hilfe > Handbuch und „Hilfe zu dieser Seite“. Die Dateien im Repository (`docs/guide`) heißen weiter „Anleitung“ / “guide”. | |
| Logs | Logs | Die Ansicht und das Panel für Logzeilen aus Loki, Elasticsearch, OpenSearch und Dokument-Quellen. Eine Ansicht auf die Datenform `documents`, die Zeit, Text und Level liest; keine eigene Datenform und keine Projektion. In beiden Sprachen „Logs“. | Protokolle |
| Logzeile | Log line | Ein Eintrag in der Logs-Ansicht: ein Dokument mit Zeitpunkt, Text und, wenn vorhanden, Level. | Protokollzeile |
| Level | Level | Die Schwere einer Logzeile, in jeder Quelle auf sieben Werte gebracht: Kritisch, Fehler, Warnung, Info, Debug, Trace, unbekannt (Critical, Error, Warning, Info, Debug, Trace, unknown). Als Punkt und Wort gezeigt, nie nur als Farbe. | Schweregrad |
| Volumen je Level | Volume by level | Das gestapelte Balkendiagramm über der Logs-Liste: Anzahl der Logzeilen je Level über den ganzen Zeitraum; aus einer Zählabfrage der Quelle, sonst aus den geladenen Zeilen und dann so beschriftet. | |
| Umgebung zeigen | Show context | Die Logzeilen direkt vor und nach einer Zeile im selben Strom, ohne die Textfilter der Abfrage; eine neue Abfrage, braucht `datasources:query`. | |
| Freie Filter | Ad hoc filters | Variablen-Art: Filter aus Feld, Vergleich und Wert, die als Chips in der Variablenleiste stehen und für alle Panels einer Datenquelle gelten; der Server baut sie in die Abfrage ein, Werte als Parameter. | |
| Danach filtern / Herausfiltern | Filter for / Filter out | Aktionen an einem Wert in einem Panel oder einer Logzeile: nur Zeilen mit diesem Wert behalten oder sie weglassen. In Explore ändert das die Abfrage sichtbar, auf einem Dashboard setzt es einen Chip der Freien Filter. | |
| Schalter (Variable) | Switch (variable) | Variablen-Art: an oder aus, mit je einem Wert, als Schalter in der Variablenleiste. | |
| Datenquelle (Variable) | Data source (variable) | Variablen-Art: wählt die Datenquelle aller Panels, die sie nutzen; zeigt jeder Person nur Quellen, die sie abfragen darf. | |
| „Alle“ | “All” | Der Eintrag einer Auswahl-Variable, der alle Werte meint: geht als Liste aller Werte an die Datenquelle, oder als ein eigener Wert für „Alle“, immer als Parameter. | |
| Abfrage-Optionen | Query options | Die Zeile über den Abfragen im Panel-Editor: Höchstzahl Datenpunkte, kleinstes Intervall, eigener Zeitraum, Zeitverschiebung, Zeitangabe ausblenden. | |
| Besonderer Wert | Special value | Art einer Wertzuordnung für Null, NaN, Leer, Wahr und Falsch. | |
| Fußzeile | Footer | Die Zeile unter einer Tabelle mit einer Rechnung je Spalte (Summe, Mittel, Anzahl, …); sagt, worüber sie rechnet. | |
| Trend (Panel) | Trend (panel) | Panel wie die Zeitreihe, dessen X-Achse ein Zahlfeld mit aufsteigenden Werten ist statt der Zeit. | |
| Trendlinie | Trend line | Schritt, der eine Trendlinie durch die Werte legt; heißt nicht „Trend“, damit er sich vom Panel „Trend“ unterscheidet. | Trend (für den Schritt) |
| XY-Diagramm | XY chart | Panel, das zwei Zahlfelder gegeneinander stellt: jede Zeile ein Punkt, wahlweise verbunden. | |
| Ebene (Karte) | Layer (map) | Eine Art, Orte auf der Karte zu zeichnen: Punkte, Dichte, Flächen, Linien (Points, Density, Areas, Lines); höchstens vier je Karte. | |
| Ort (Karte) | Place (map) | Woher die Karte die Lage einer Zeile nimmt: Koordinaten, Geohash oder Nachschlagen eines Länder- oder Regionscodes; Zeilen „ohne Ort“ werden gezählt und genannt. | |
| Kartenbild | Map image | Ein Bild eines Kartendienstes, das Karten (Karten-Panel, Graph-Layout „Karte“) blass unter ihre Daten legen; optional und standardmäßig aus, immer über den Kalzit-Server geladen. Ohne Kartenbilder zeichnet die Karte die mitgelieferten Umrisse. | Kachel |
| Felder ordnen und umbenennen | Arrange and rename fields | Schritt: Reihenfolge und Namen der Felder, ein- und ausblenden. | |
| Felder nach Name filtern | Filter fields by name | Schritt: nur Felder behalten, deren Name passt. | |
| Typ umwandeln | Convert type | Schritt: Text zu Zahl, Zeit oder Wahrheitswert. | |
| Felder herauslösen | Extract fields | Schritt: neue Felder aus JSON oder Schlüssel=Wert in einem Textfeld. | |
| Text formatieren / Zeit formatieren | Format text / Format time | Schritte: Text groß, klein, gekürzt; Zeitpunkt als Text in einem Muster. | |
| Zeilen filtern | Filter rows | Schritt: Zeilen nach Werten behalten oder weglassen. | |
| Sortieren / Begrenzen | Sort / Limit | Schritte: Zeilen nach Feldern ordnen; nur die ersten N Zeilen behalten. | |
| Nach Labels verknüpfen | Join by labels | Schritt: Serien über ihre Labels zu einer Tabelle verbinden. | |
| Untereinander stellen / Nebeneinander stellen | Stack tables / Place side by side | Schritte: Tabellen mit gleichen Feldern zu einer machen; alle Felder aller Abfragen in eine Tabelle stellen. | |
| Nachschlagen | Look up | Schritt, der Werte aus einer Liste ergänzt (etwa Land zu Code); auch die Art, wie die Karte einen Ort aus einem Code findet. | |
| Serien zu Zeilen / Zeilen zu Feldern / Labels zu Feldern | Series to rows / Rows to fields / Labels to fields | Schritte, die eine Tabelle umformen, ohne Werte zu ändern. | |
| Transponieren | Transpose | Schritt: Zeilen und Spalten tauschen. | |
| Zur Matrix gruppieren | Group to matrix | Schritt: zwei Felder als Zeile und Spalte, eines als Wert. | |
| Nach Werten aufteilen | Split by values | Schritt: eine Tabelle je Wert eines Feldes. | |
| Zeitreihen vorbereiten | Prepare time series | Schritt: lange Tabelle zu einer Serie je Wert und zurück. | |
| Verschachtelte Tabellen | Nested tables | Schritt: Gruppen als Zeilen, die sich aufklappen. | |
| Reduzieren | Reduce | Schritt: jede Serie auf einen Wert bringen (Letzter, Summe, Mittel, …). | |
| Histogramm (Schritt) / Heatmap berechnen | Histogram (step) / Calculate heatmap | Schritte: Werte in Klassen zählen; Klassen über Zeit und Wert. | |
| Optionen aus Abfrageergebnis | Options from query result | Schritt: Min, Max, Einheit und Schwellenwerte eines Panels aus einer Abfrage setzen. | |

## Schreibweise / Style

- Deutsch: „…“ als Anführungszeichen, ’ als Apostroph, Auslassungspunkte direkt am Wort bei
  Aktionen, die einen Dialog öffnen („Exportieren…“), Tastennamen wie auf der deutschen Tastatur
  (Strg, Umschalt, Eingabe, Entf, Pos1, Ende, Bild auf, Bild ab, Esc).
- English: sentence case for labels and buttons, curly quotes “…” and the apostrophe ’ (data
  source’s), keys Ctrl, Shift, Enter, Del, Home, End, PgUp, PgDn, Esc.
