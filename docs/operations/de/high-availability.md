[English](../high-availability.md) | Deutsch

# Mehrere Kalzit-Server: Anleitung für den Betrieb

Betreibe zwei oder mehr Kalzit-Server hinter einem Load Balancer auf einer PostgreSQL-Datenbank,
damit ein Server stoppen kann (ein Absturz, ein Update des Hosts, eine neue Kalzit-Version),
während die anderen weiter antworten. Wie das innen funktioniert, steht in docs/ARCHITECTURE.md,
„Several servers on one database“; die API der Instanzen-Ansicht in
docs/api/settings-dashboards.md, „Instances“.

Kalzit macht seine eigenen Server redundant. PostgreSQL selbst bleibt deine Aufgabe: ein Primary
mit einem Standby (Streaming Replication mit Patroni, eine verwaltete Datenbank oder das Failover
deiner Plattform) hinter einer Adresse, die immer auf den Primary zeigt. Kalzit verbindet sich
nach einem Failover neu; die Anfragen, die gerade liefen, antworten einmal mit `503` und können
noch einmal gesendet werden.

SQLite trägt genau einen Server. Ein zweiter Server, der auf derselben SQLite-Datenbank startet,
stoppt sofort mit „another Kalzit server is already running on the SQLite database ...“ (der
erste hält `kalzit.db.lock` neben der Datenbankdatei, bis die Datenbank geschlossen ist; die
Sperre endet mit seinem Prozess, auch nach einem Absturz). Die Sperre ist eine Dateisperre des
Betriebssystems, genommen über den Pfad: Sie sieht dieselbe Datenbank nicht, wenn sie über einen
Hardlink unter einem anderen Namen erreicht wird, und Dateifreigaben, die Sperren nicht zwischen
Host und Container weitergeben (CIFS-Freigaben, manche Bind Mounts von Docker Desktop), verbergen
sie; lass den Datenordner auf einer lokalen Platte des einen Computers. Um von SQLite zu mehreren
Servern zu kommen, wechsle zuerst mit `kalzit db copy` zu PostgreSQL („Von SQLite zu PostgreSQL
wechseln“ unten).

## Was jeder Server braucht

- **Dieselbe Datenbank-URL** (`database.url` oder `KALZIT_DATABASE_URL`), die auf den Primary
  zeigt. Der Datenbank-Login braucht `LISTEN`/`NOTIFY`, das jeder PostgreSQL-Benutzer hat. Schütze
  die Zugangsdaten der Datenbank wie die eines Server-Admins: Wer in Kalzits Datenbank schreiben
  darf, kann Admins anlegen, und Admins dürfen Plugins installieren; ein solcher Zugang gilt
  deshalb als volle Kontrolle über jeden Server.
- **Denselben Secrets-Schlüssel** (`KALZIT_SECRETS_KEY` oder dieselbe systemd credential).
  Passwörter von Datenquellen, Schlüssel von KI-Anbietern, das ACME-Konto und das Zertifikat sowie
  die Cookies bekannter Geräte sind damit verschlüsselt oder signiert. Ein Server mit einem anderen
  Schlüssel kann sie nicht lesen; er schreibt ins Log, welche gespeicherten Secrets er nicht nutzen
  kann. Eine Schlüsseldatei in jedem Datenordner gilt nur für ihren Computer und funktioniert hier
  nicht.
- **Einen eigenen Datenordner.** Nichts darin wird geteilt: Logs, entpackte Plugin-Pakete,
  Update-Downloads und Sicherungen bleiben pro Server. Leg den Datenordner nicht auf geteilten
  Speicher. Ein zweiter Server, der mit einem Datenordner startet, den schon ein anderer nutzt,
  stoppt sofort (`kalzit-server.lock`). Der Datenordner enthält die Kennung des Servers
  (`kalzit-node-id`), angelegt beim ersten Start: Ein neu gestarteter Server wird an ihr erkannt,
  nicht an seinem Hostnamen oder Pfad. Kopiere keinen Datenordner, um einen weiteren Server
  einzurichten; starte den neuen stattdessen mit einem leeren Datenordner.
- **Dieselbe Version**, abgesehen von den Minuten eines Updates Server für Server (unten).
- Uhren, die per NTP gestellt sind. Kalzit entscheidet anhand der Uhr der Datenbank, wer leitet
  und wann Aufgaben fällig sind; eine falsche Uhr am Host stört das nicht, verschiebt aber die
  Zeiten in Logs und bei den Anmeldegrenzen.

## Load Balancer

- **Sticky Sessions sind nicht nötig.** Sitzungen, Einstellungen, Rechte und alles, was die
  Oberfläche ändert, liegen in der Datenbank; jeder Server beantwortet jede Anfrage.
  Live-Aktualisierungen (WebSocket) und KI-Antworten (gestreamt) bleiben auf dem Server, auf dem
  sie begonnen haben, wie es eine Verbindung ohnehin tut.
  Einige Verwaltungsseiten zeigen den Server, der geantwortet hat, nicht alle: Updates (Downloads,
  Sicherungen und Verlauf sind pro Server), Prozessstatus und Log eines Plugins und die Zähler des
  Abfrage-Caches. Verwaltung > Instanzen zeigt, welcher Server geantwortet hat („Dieser Server“).
  Wenn diese Seiten beim Hinschauen auf einem Server bleiben sollen, schalte für die Verwaltung
  Cookie-Stickiness ein; nichts hängt davon ab.
- **Health Checks:** `GET /readyz` antwortet mit `200`, solange der Server die Datenbank erreicht,
  und mit `503`, wenn nicht; nutze es für die Checks des Load Balancers (alle 5 s, raus nach 2
  Fehlschlägen). `GET /healthz` sagt nur, dass der Prozess antwortet (Liveness für
  Container-Plattformen).
- **Weitergeleitete Adressen:** Trag den Load Balancer in `security.trusted_proxies` ein, damit
  Anmeldegrenzen und Audit-Log die Adresse des Clients sehen, nicht die des Balancers.
- **Timeouts:** Erlaube lang laufende Verbindungen für `/api/orgs/*/live` (WebSocket) und
  gestreamte KI-Antworten, mindestens 10 Minuten ohne Aktivität.
- **Einen Server stoppen:** Kalzit nimmt sofort keine neuen Verbindungen mehr an und gibt offenen
  Anfragen 10 s. Nimm ihn zuerst am Balancer aus dem Verkehr (oder lass den fehlschlagenden
  `/readyz` ihn herausnehmen), dann merkt niemand den Stopp.

## Der leitende Server

Ein Server leitet. Er führt aus, was für alle Server nur einmal laufen darf: Audit-Ereignisse,
Explore-Verlauf und KI-Chats nach ihrer Aufbewahrungszeit löschen, beendete Sitzungen entfernen,
den Papierkorb der Datenquellen leeren, den Plugin-Katalog auffrischen, die tägliche
Update-Prüfung und das Bestellen und Erneuern des HTTPS-Zertifikats. Jede andere Aufgabe
(Sitzungen auffrischen, Live-Aktualisierungen, Abfragen, Exporte) läuft auf dem Server, der die
Anfrage hat.

Der leitende Server hält eine Lease in der Datenbank und erneuert sie alle 5 Sekunden; sie gilt 15
Sekunden. Ein Server, der sauber stoppt, gibt die Lease sofort ab, und der nächste leitet innerhalb
von 5 Sekunden. Nach einem Absturz oder einer Netzwerktrennung übernimmt ein anderer Server, sobald
15 Sekunden vergangen sind. Jede einmalige Aufgabe, das Auffrischen des Katalogs, die
Update-Prüfung und jede Zertifikatsbestellung beanspruchen ihren Lauf außerdem in der Datenbank, in
einer Anweisung, die dort auch die Lease prüft: Ein Wechsel des leitenden Servers führt eine
Aufgabe nie zweimal in ihrem Intervall aus, und ein Server, der angehalten war (eine eingefrorene
virtuelle Maschine), handelt nicht auf eine Lease, die inzwischen abgelaufen ist. Verwaltung >
Instanzen zeigt den leitenden Server und seit wann er leitet.

## Wie Änderungen die anderen Server erreichen

Einstellungen, Rechte (und mit ihnen der Abfrage-Cache), Datenquellen, Plugins, Zertifikate und die
Ersteinrichtung, die auf einem Server geändert werden, werden über die Datenbank angekündigt: eine
Zeile in `cluster_events` und ein PostgreSQL-`NOTIFY`. Einstellungen, Plugin-Änderungen,
Änderungen an Zertifikat und Challenge sowie die Einrichtung schreiben die Zeile in derselben
Transaktion wie die Änderung, die Ankündigung gibt es also genau dann, wenn es die Änderung gibt;
Rechteänderungen werden geschrieben, bevor die Anfrage antwortet. Die anderen Server übernehmen sie
innerhalb einer Sekunde. Wenn die Benachrichtigungsverbindung unterbrochen ist (ein Neuverbinden,
ein Pooler, der `LISTEN` nicht durchreicht), liest jeder Server die Zeilen stattdessen jede Sekunde
(alle 5 Sekunden, solange Benachrichtigungen funktionieren).

Dieselbe Transaktion erhöht auch einen Zähler je Bereich (`cluster_versions`: Einstellungen,
Rechte, Plugins, Zertifikate, Challenge-Antworten, Einrichtung). Jeder Server vergleicht diese
wenigen Zähler sowie Anzahl und neueste Änderungszeit der Datenquellen alle 5 Sekunden mit einem
eigenen Timer, unabhängig von den Benachrichtigungen; ein Bereich, dessen Zähler sich bewegt hat,
wird übernommen, auch wenn seine Zeile verpasst wurde. Der Vergleich beginnt beim Moment, bevor der
Server bei seinem Start irgendetwas geladen hat, sodass auch eine Änderung während eines Starts
nicht verloren geht. Was das garantiert:

- Eine Änderung gilt auf dem Server, der sie gemacht hat, sobald er geantwortet hat.
- Ein anderer Server übernimmt sie spätestens nach etwa 5 Sekunden, meist in unter einer Sekunde.
  Das gilt für Einstellungen, Rechte (den Abfrage-Cache), Plugins (welche laufen, ihre Schlüssel,
  die Sperren der Organisationen mit den Verbindungen, die sie hatten, die Schalter), das
  Zertifikat, Challenge-Antworten, Datenquellen und die Einrichtung, auch wenn die Ereigniszeile
  verpasst wurde.
- Eine Rechteänderung gilt für die behaltenen Antworten ihrer Organisation. Nur wenn ein Server
  ihre Zeile verpasst hat und bloß den Zähler sich bewegen sieht, ist die Organisation nicht
  bekannt, und dieser Server leert einmal seinen ganzen Abfrage-Cache. Vorher wartet er einen
  weiteren Vergleich, ein Abfrageintervall (standardmäßig 5 s), auf die Zeile, damit eine Zeile,
  die bloß noch nicht gelesen war, den Cache nicht leert.
- Nicht erfasst: eine Änderung, die nach ihrem Commit angekündigt wird (Rechteänderungen, der Pool
  einer Datenquelle, der geleerte Abfrage-Cache) und deren Ankündigung verloren geht, weil der
  Prozess dazwischen endet. Datenquellen werden trotzdem über ihre Zeilen verglichen; bei Rechten
  bleiben so behaltene Antworten bis zu ihrer Cache-Zeit erhalten, nie an einer Rechteprüfung
  vorbei, denn Rechte werden bei jeder Anfrage geprüft.
- Sitzungen, Rechte und ihre Zuweisungen sowie KI-Anbieter werden bei jeder Anfrage aus der
  Datenbank gelesen, eine widerrufene Sitzung oder ein entzogenes Recht wird also sofort auf
  jedem Server abgelehnt.
- Ein Plugin, das auf einem Server nicht starten kann (sein Paket nicht entpackt, eine abgelehnte
  Prüfung), wird nach 5 Sekunden erneut versucht, dann mit wachsender Pause bis zu 5 Minuten.
- Ein Server, der die Ereignisse fast eine Stunde lang nicht lesen konnte, verwirft alles, was er
  im Speicher behält, und liest es neu. Vergleiche, die immer wieder fehlschlagen, werden als
  Warnungen ins Log geschrieben.
- Der Abfrage-Cache behält Antworten pro Server. Eine Änderung der Rechte oder einer Datenquelle
  beendet die behaltenen Antworten auf jedem Server; Rechte werden bei jeder Anfrage vor dem Cache
  geprüft, eine Antwort geht also nie an jemanden, der sie nicht mehr sehen darf.
Connection Pooler: Ein Pooler zwischen Kalzit und PostgreSQL muss im Session-Modus laufen
(PgBouncer `pool_mode = session`), oder Kalzit verbindet sich direkt. Beim Start halten die
Datenbankmigrationen und das Auffrischen der Sortierschlüssel einen Advisory Lock auf einer
Verbindung, den der Transaktionsmodus nicht hält; der Session-Modus reicht außerdem `LISTEN` durch,
sodass Änderungen per Benachrichtigung ankommen statt über das Abfragen jede Sekunde, das als
Rückfall bleibt.

## Was pro Server bleibt

- **Anmelde- und Anfragegrenzen** werden pro Server gezählt. Mit N Servern hinter einem
  Round-Robin-Balancer bekommt jemand, der Passwörter rät, bis zu N-mal so viele Fehlversuche pro
  Zeitfenster, bevor ein Konto pausiert wird. Senke `security.login_max_failures` entsprechend
  (zum Beispiel 5 statt 10 bei zwei Servern), oder behalte Stickiness nach Client-Adresse. Die
  Grenzen für KI-Aufrufe und parallele Abfragen gelten ebenfalls pro Server.
- **Plugins** laufen als Prozesse auf jedem Server. Ein Paket, das über einen Server installiert
  wird, liegt in der Datenbank; jeder andere Server entpackt es mit denselben Prüfungen und startet
  das Plugin, wenn die Änderung ihn erreicht. Log und Status eines Plugins zeigen den Server, der
  geantwortet hat. Jeder Server prüft die Unversehrtheit des Pakets gegen die gemeinsame
  Vertrauensliste in der Datenbank: das Archiv gegen seine gespeicherte SHA-256, das Manifest
  gegen das installierte, die Signatur gegen die dort vertrauten Herausgeber-Schlüssel und den bei
  der Installation festgehaltenen Signierer, und nur einen Paketordnernamen, den Kalzit anlegt.
  Ein Paket, das durchfällt, wird auf diesem Server nicht gestartet und als
  `plugins.package_refused` festgehalten. Diese Prüfungen erkennen ein beschädigtes oder
  verändertes Archiv, einen widerrufenen Schlüssel und einen Pfad außerhalb des Paketordners; sie
  schützen nicht vor jemandem, der in die Datenbank schreiben darf, denn der gilt als Server-Admin
  (oben).
- **TLS-Zertifikatsdateien** (`tls.cert_file`, `tls.key_file`) werden von der Platte jedes Servers
  gelesen: Verteile dieselben Dateien auf jeden Server, oder beende TLS am Load Balancer.
  Zertifikate, die Kalzit über ACME bestellt, werden über die Datenbank geteilt (verschlüsselt mit
  dem Secrets-Schlüssel): Der leitende Server bestellt und erneuert, jeder Server liefert dasselbe
  Zertifikat aus, und ein Server, der die Ankündigung verpasst hat, übernimmt es beim nächsten
  Lesen. Während eine Bestellung läuft, wartet der leitende Server, bis jeder laufende Server
  bestätigt, dass er die Challenge-Antworten ausliefert (höchstens 30 Sekunden), bevor die
  Zertifizierungsstelle prüft; jeder Server behält die Antworten im Speicher, sodass
  HTTP-01-Prüfungen von dem Server beantwortet werden, den die Zertifizierungsstelle gerade
  erreicht. Für TLS-ALPN-01 muss der Load Balancer Port 443 als TCP durchreichen (dort keine
  TLS-Terminierung); nimm hinter einem Balancer lieber HTTP-01.
- **Das Programm** ersetzt Kalzit nicht selbst, solange andere Server auf der Datenbank laufen
  oder solange ein Server auf PostgreSQL sie noch nicht zählen konnte (direkt nach seinem Start
  oder während die Datenbank nicht antwortet): „Jetzt installieren“ und geplante Updates werden
  abgelehnt (Verwaltung > Updates zeigt, warum), siehe unten. Ein Server, der allein neu startet,
  zählt als allein; sein eigener früherer Lauf zählt nicht mit.

## Updates Server für Server

Aktualisiere einen Server nach dem anderen mit seinem Paket (deb, rpm, MSI oder das
Container-Image):

1. Lies die Release Notes. Ein Release, dessen Notes „stop every server“ sagen, ändert die
   Datenbank so, dass ältere Versionen sie nicht nutzen können; dann stoppe alle Server,
   aktualisiere einen, starte ihn, danach die anderen.
2. Sichere die Datenbank (`pg_dump`). Kalzit kann PostgreSQL nicht selbst sichern.
3. Nimm den ersten Server aus dem Balancer, aktualisiere ihn
   (`apt install ./kalzit-<version>-linux-x64.deb`, `dnf install ...`, das MSI oder ein neuer
   Container) und warte, bis `/readyz` mit `200` antwortet. Sein Start führt die
   Datenbankmigrationen aus.
4. Nimm ihn wieder auf und mach dann dasselbe mit dem nächsten Server.

Solange beide Versionen laufen, arbeiten die älteren Server auf der migrierten Datenbank weiter,
lassen sich aber nicht erneut starten: Ein Server lehnt eine Datenbank ab, die eine neuere Version
migriert hat. Schließ das Update aller Server zügig ab. Verwaltung > Instanzen listet die Version
jedes Servers und warnt, solange sie sich unterscheiden.

`kalzit update apply` (auf der Befehlszeile, bei gestopptem Server) funktioniert ebenfalls pro
Server.

Listen sortieren nach Schlüsseln, die der Server neben jedem Titel und Namen speichert. Ein
Release mit einer neuen Sortierregel (Collator) berechnet sie bei seinem ersten Start neu, in
Portionen, ein Server nach dem anderen: Ein Server, der neu berechnet oder darauf wartet, dass ein
anderer fertig wird, beantwortet `/readyz` erst, wenn er fertig ist, während Server, die schon
laufen, weiter antworten. Ein älterer Server würde für das, was er speichert, weiter Schlüssel in
seiner eigenen Reihenfolge schreiben, und ein Start repariert nur fehlende Schlüssel; deshalb sagen
die Release Notes eines solchen Release „stop every server“: Stoppe alle Server, aktualisiere
einen, starte ihn, danach die anderen. Auf großen Installationen kann dieser erste Start länger
dauern als sonst; erhöhe `updates.health_timeout_secs` vor einem Selbst-Update, wenn die Notes
darum bitten.

## Server hinzufügen und entfernen

Starte Kalzit mit derselben Datenbank-URL und demselben Secrets-Schlüssel auf einem anderen
Computer und nimm ihn in den Balancer auf; er meldet sich selbst an. Ein Server, der gestoppt hat,
steht einen Tag lang als gestoppt in der Liste und wird dann entfernt. Um einen Server endgültig
wegzunehmen, musst du nichts tun.

## Von SQLite zu PostgreSQL wechseln

`kalzit db copy` kopiert alles aus Kalzits SQLite-Datenbank in eine neue, leere
PostgreSQL-Datenbank. Das geht nur in eine Richtung: Es gibt keine Kopie zurück nach SQLite, und
Kalzit hat kein MySQL/MariaDB-Backend.

1. Installiere die Version, die du auf PostgreSQL betreiben willst, und starte sie einmal auf
   SQLite, damit das Schema aktuell ist. Beide Datenbanken müssen dasselbe Schema haben; die
   Kopie sagt, welche Version du nehmen musst, wenn sie sich unterscheiden.
2. Stoppe den Server. Die Kopie verweigert sich, solange ein Server auf der SQLite-Datenbank
   läuft, und kein Server startet darauf, solange die Kopie läuft.
3. Leg eine leere PostgreSQL-Datenbank an (oder ein leeres Schema, das der `search_path` der URL
   nennt) und einen Benutzer, der darin Tabellen anlegen darf. Ein Ziel, das schon Tabellen hat,
   wird abgelehnt.
4. Auf dem Computer des Servers, mit seiner Konfiguration, damit die Kopie die SQLite-Datenbank
   und den Secrets-Schlüssel findet:

   Lass das Passwort aus der URL weg und tippe es an einer verdeckten Eingabe in `PGPASSWORD`,
   das die Kopie liest wie die PostgreSQL-Werkzeuge; so bleibt es aus der Befehlszeile und dem
   Shell-Verlauf heraus:

   ```sh
   read -rsp 'PostgreSQL password: ' PGPASSWORD; echo; export PGPASSWORD
   KALZIT_DB_COPY_TARGET='postgres://kalzit@db.example/kalzit' kalzit db copy
   unset PGPASSWORD
   ```

   Unter Windows, in einer PowerShell 7 mit Administratorrechten:

   ```powershell
   $env:PGPASSWORD = Read-Host -MaskInput 'PostgreSQL password'
   $env:KALZIT_DB_COPY_TARGET = 'postgres://kalzit@db.example/kalzit'
   kalzit db copy --config "$env:ProgramData\Kalzit\kalzit.toml"
   Remove-Item Env:PGPASSWORD
   ```

   Eine Passwortdatei funktioniert ebenso (`~/.pgpass`, unter Windows
   `%APPDATA%\postgresql\pgpass.conf`). `--to <URL>` nimmt die URL als Argument; schreib nie ein
   Passwort hinein, andere Benutzer des Computers können die Befehlszeile sehen. Die Ausgabe zeigt
   das Passwort nie.
5. Die Kopie legt das Schema an und schreibt jede Tabelle mit ihren IDs, Zahlen, Bytes und Zeiten
   in einer Transaktion, vergleicht dann die Anzahl der Zeilen in jeder Tabelle und gibt sie aus.
   Jeder Unterschied endet mit einem Exit-Code ungleich null, und das Ziel bleibt leer.
6. Setze `database.url` (oder `KALZIT_DATABASE_URL`) auf die PostgreSQL-URL und starte den Server.
   Behalte die SQLite-Datei, bis du sicher bist; Änderungen nach der Kopie gibt es nur in
   PostgreSQL.

Gespeicherte Secrets (Passwörter von Datenquellen, Schlüssel von Anbietern, Schlüssel für den
zweiten Faktor) werden verschlüsselt kopiert, so wie sie sind. Die Kopie prüft zuerst, dass der
Secrets-Schlüssel dieses Computers sie lesen kann, und verweigert sich sonst; der Server auf
PostgreSQL braucht denselben Schlüssel. Eine Schlüsseldatei im Datenordner funktioniert weiter für
einen Server mit diesem Datenordner; mehrere Server brauchen den Schlüssel aus
`KALZIT_SECRETS_KEY` oder einer systemd credential („Was jeder Server braucht“).

## Firewalls und ruhende Verbindungen

Firewalls, NAT-Router und Load Balancer zwischen Kalzit und PostgreSQL trennen oft eine
TCP-Verbindung, die einige Minuten ruhte, ohne einer Seite Bescheid zu geben. Das gilt für einen
Server auf PostgreSQL genauso wie für mehrere. Kalzit hält seine Verbindungen am Leben:

- **Keepalive.** Jede Verbindung zu Kalzits eigener PostgreSQL bittet die Datenbank, nach 60
  ruhigen Sekunden TCP-Keepalive-Proben zu senden, danach alle 10 Sekunden (`tcp_keepalives_idle`
  und `tcp_keepalives_interval` für diese Verbindung). Die Proben und ihre Antworten passieren die
  Firewall und halten die Verbindung dort bekannt. Lehnt eine Datenbank oder ein Pooler das ab,
  bleibt die Verbindung, wie sie war. Hinter einem Pooler wie PgBouncer im Transaktionsmodus
  erreicht die Einstellung die eigene Verbindung des Poolers zur Datenbank; die Verbindung von
  Kalzit zum Pooler halten dessen Keepalive-Einstellungen am Leben (PgBouncer: `tcp_keepalive`,
  `tcp_keepidle`).
- **Ruhende Verbindungen schließen.** Der Pool schließt eine Verbindung, die 180 Sekunden nicht
  benutzt wurde, nutzt eine Verbindung höchstens 30 Minuten und prüft sie, bevor er sie herausgibt.
- **Die Benachrichtigungsverbindung** (`LISTEN`) wird sofort ersetzt, wenn sie endet; solange liest
  der Server die Änderungen jede Sekunde, und nach dem Neuaufbau liest er nach, was in der Zwischenzeit
  kam, sodass keine Änderung verloren geht. Eine Verbindung, die endet und wiederkommt, ist eine
  INFO-Zeile („the notification connection to the database was closed ...; connected again“). Erst
  drei gescheiterte Versuche in Folge sind eine Warnung, und die Zeile danach sagt, wann es wieder
  geht.

Beide Werte lassen sich in `kalzit.toml` oder über die Umgebung setzen; SQLite übergeht sie:

```toml
[database]
keepalive_secs = 60       # KALZIT_DATABASE_KEEPALIVE_SECS; 0 lässt die Einstellung der Datenbank, sonst 10 bis 7200
idle_timeout_secs = 180   # KALZIT_DATABASE_IDLE_TIMEOUT_SECS; 10 bis 86400
```

Zeigt das Log weiter in festem Abstand, dass die Benachrichtigungsverbindung geschlossen wurde,
setz `keepalive_secs` unter das Ruhelimit der Firewall, oder erhöhe dieses Limit.

Langsame Anweisungen auf Kalzits eigener Datenbank (2 Sekunden oder mehr) sind eine Warnung mit dem
Text der Anweisung, nie mit ihren Werten. Die Anweisungen von Datenquellen sind Abfragen von
Menschen, bei denen langsam normal ist: Sie stehen nur auf DEBUG im Log, ihr Text nie auf INFO
oder höher.

## Fehlersuche

| Was du siehst | Was du prüfst |
|---|---|
| „another Kalzit server is already running on the SQLite database“ | Ein zweiter Server auf einer SQLite-Datei: Stoppe ihn, oder wechsle zu PostgreSQL |
| Instanzen zeigt „Kein Lebenszeichen“ für einen Server | Der Prozess hängt oder erreicht die Datenbank nicht; seine Lease läuft nach 15 s ab, und ein anderer Server leitet |
| „Änderungen kommen an: Durch Abfragen“ | Die Benachrichtigungsverbindung ist unterbrochen, oder ein Pooler blockiert `LISTEN`; Änderungen kommen trotzdem innerhalb einer Sekunde an |
| „the notification connection to the database was closed“ in festem Abstand | Eine Firewall trennt ruhende Verbindungen; siehe „Firewalls und ruhende Verbindungen“ |
| Ein Plugin läuft nur auf einem Server | Die Logzeile „the plugin's package is refused“ auf diesem Server (und `plugins.package_refused` im Audit-Log) nennt den Grund; installiere das Plugin erneut |
| Datenquellen schlagen auf einem Server mit „not loaded“-Schlüsseln fehl | Dieser Server hat einen anderen Secrets-Schlüssel |
| `kalzit db copy` sagt „the stored secrets are encrypted with keys ...“ | Führ es mit dem Secrets-Schlüssel des Servers aus, der die SQLite-Datenbank geschrieben hat |
