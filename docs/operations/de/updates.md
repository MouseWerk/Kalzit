[English](../updates.md) | Deutsch

# Updates: Anleitung für den Betrieb

Wie Kalzit neue Versionen findet, prüft, installiert und zu einer früheren zurückkehrt, und was der
Projektinhaber einmal einrichtet, um Releases zu signieren. Der Entwurf steht in
docs/ARCHITECTURE.md, „Updates“, die API in docs/api/updates.md.

## Wem Kalzit vertraut

Jedes Release auf GitHub (MouseWerk/Kalzit) enthält `kalzit-<version>-manifest.json`, dessen
abgetrennte Signatur `kalzit-<version>-manifest.json.sig`, ein Binary je Plattform und ein
Offline-Paket (`.kalzit-update`) je Binary. Die Archive des Container-Images im Release
(`kalzit-<version>-image-*.tar.gz`) gehören nicht zum Update: Der Updater beachtet sie nicht, und
sie werden stattdessen mit ihrer eigenen, mit cosign signierten Prüfsummendatei geprüft
([Installation](../../guide/de/installation.md#das-image-aus-dem-release-laden)). Das Manifest
nennt jedes Binary mit Größe und SHA-256, und jeder Eintrag ist zusätzlich einzeln signiert.
Kalzit prüft die Signaturen mit Ed25519 gegen die öffentlichen Schlüssel, die in das Programm
einkompiliert sind; eine Signatur mit einem anderen Schlüssel, eine veränderte Datei, ein Paket für
eine andere Plattform oder eine ältere Version wird abgelehnt, und nichts wird installiert. Keine
Einstellung kann zur Laufzeit einen vertrauenswürdigen Schlüssel hinzufügen.

Kalzit fragt GitHub nur, wenn du suchst, oder einmal am Tag, wenn „Automatisch suchen“ an ist
(standardmäßig aus). Die Anfrage geht an `api.github.com`; Dateien kommen von `github.com` und den
Datei-Hosts von GitHub (`objects.githubusercontent.com`, `release-assets.githubusercontent.com`),
über HTTPS. Kein anderer Host wird kontaktiert, auch nicht über eine Weiterleitung, und nichts über
den Server wird gesendet.

## Online installieren

1. Verwaltung > Updates: „Jetzt suchen“ (oder auf die tägliche Suche warten).
2. „Herunterladen“: Das Paket landet in `<data dir>/updates/staging` und wird dort geprüft.
3. „Jetzt installieren“, oder „Heute … planen“ bzw. „Morgen … planen“ (etwa 02:00) für das
   Wartungsfenster (Verwaltung > Updates, „Ändern“; Ortszeit des Admins, der es plant).

Beim Installieren sichert Kalzit die SQLite-Datenbank (`<data dir>/updates/backups`), behält das
laufende Binary (`<data dir>/updates/versions/<version>/`), setzt das neue Binary ein und startet
neu. Der erste Start der neuen Version ist ein Probestart: Sie muss innerhalb von
`updates.health_timeout_secs` (standardmäßig 60 s) auf `/readyz` antworten und Verbindungen
annehmen. Tut sie das nicht, stürzt sie ab oder schlägt ihre Datenbankmigration fehl, setzt Kalzit
von selbst das vorherige Binary und die Sicherung wieder ein und startet die vorherige Version; der
Verlauf und das Audit-Log sagen, warum. Änderungen aus den wenigen Sekunden eines fehlgeschlagenen
Probestarts gehen mit ihm verloren.

### Wo Kalzit selbst installiert

Automatisches Installieren braucht einen Neustart, den Kalzit sicher selbst ausführen kann:

- **Linux unter systemd**, wenn das Dienstkonto das Binary ersetzen darf. Kalzit beendet sich
  geordnet und ersetzt seinen Prozess durch das neue Binary; die Prozess-ID bleibt, und systemd
  überwacht ihn weiter. Installiere das Binary dort, wo das Dienstkonto schreiben darf, zum
  Beispiel:

  ```ini
  [Service]
  User=kalzit
  ExecStart=/opt/kalzit/kalzit serve
  Restart=on-failure
  StateDirectory=kalzit
  StateDirectoryMode=0700
  ConfigurationDirectory=kalzit
  ```

  mit `sudo install -d -o kalzit -m 0755 /opt/kalzit` und dem Binary im Besitz von `kalzit`.
  `Restart=on-failure` lässt systemd Kalzit wieder starten, wenn eine neue Version während ihres
  Probestarts abstürzt; dieser Start kehrt zur vorherigen Version zurück. Ein Binary im Besitz von
  root (`/usr/local/bin`) bleibt manuell, was manche Admins vorziehen.
- **Windows als Kalzit-Dienst** (das MSI-Paket oder `kalzit service install`, siehe
  docs/guide/installation.md, „Windows“), installiert mit `SELFUPDATE=1` (`--self-update 1`;
  standardmäßig aus, lies vorher den Hinweis der Anleitung zu seinem Risiko): Das Dienstkonto darf
  `kalzit.exe` im Programmordner ersetzen. Kalzit beendet sich geordnet, setzt das neue Binary ein
  und beendet den Dienst mit der Bitte um Neustart; die Wiederherstellungsaktionen des Dienstes
  starten ihn zwei Sekunden später wieder, jetzt mit der neuen Version, für denselben Probestart
  wie unter Linux. Ein fehlgeschlagener Probestart kehrt auf demselben Weg zurück. Mit dem
  Standard `SELFUPDATE=0` bleibt der Programmordner nur für Administratoren, und du installierst
  mit dem nächsten MSI-Paket oder über die Befehlszeile (nächster Abschnitt). Ein Kalzit, das unter
  Windows in einer Konsole gestartet wurde, installiert ebenfalls über die Befehlszeile.
- **Container**: nie; aktualisiere das Image.
- **deb- und rpm-Pakete**: nie, und auch `kalzit update apply` und `kalzit update rollback`
  lehnen ab: Der Paketmanager besitzt `/usr/bin/kalzit` (Markierung `/usr/lib/kalzit/package`),
  und ein Binary, das an ihm vorbei ersetzt wird, ließe die Paketdatenbank auf der alten Version
  stehen und würde vom nächsten Paket überschrieben. Die Seite Updates zeigt das Release mit seinen
  Notes und den Befehl für den Prozessor des Servers (`sudo apt install
  ./kalzit-<version>-linux-x64.deb`, `sudo dnf install ./kalzit-<version>-linux-x64.rpm`, `arm64`
  statt `x64` auf ARM); das Paket startet den Dienst neu. Sichere vorher `/var/lib/kalzit`. Zurück
  geht es mit dem älteren Paket (`apt install ./kalzit-<older>.deb --allow-downgrades`,
  `dnf downgrade ./kalzit-<older>.rpm`) und der vor dem Update angelegten Sicherung, denn eine
  ältere Version kann keine Datenbank öffnen, die eine neuere migriert hat
  (docs/guide/installation.md, „Debian, Ubuntu, Fedora, RHEL“).

Die Seite Updates sagt, warum ein Server nicht selbst installiert (`mode`).

Die deb- und rpm-Pakete eines Release stehen in seinem signierten Manifest unter `installers`,
jedes mit Größe, SHA-256 und eigener Signatur wie ein Paket; Server installieren sie nicht, und
ältere Server übergehen das Feld. `kalzit-sign verify ... --installer <file>` prüft ein
heruntergeladenes.

## Über die Befehlszeile installieren

Wenn das Release heruntergeladen oder hochgeladen ist (es zeigt „bereit zur Installation“):

```
# Linux: systemctl stop kalzit        Windows: Stop-Service Kalzit (PowerShell als Administrator)
kalzit update status
kalzit update apply                    # PostgreSQL: nach pg_dump --acknowledge-no-backup anhängen
# Linux: systemctl start kalzit       Windows: Start-Service Kalzit
```

Nimm dieselbe `--config` oder `KALZIT_CONFIG` wie der Dienst. `kalzit update apply` lehnt ab,
solange ein Server auf dem Datenordner läuft. Der nächste Start ist derselbe Probestart mit
derselben automatischen Rückkehr.

Der Befehl läuft meist mit mehr Rechten als der Dienst (root, ein Administrator), und nichts, was
er aus dem Datenordner liest, den das Dienstkonto beschreiben kann, gilt dafür als vertrauenswürdig:

- Das bereitgelegte Paket wird einmal geöffnet, in den eigenen Ordner des Binarys kopiert (den das
  Dienstkonto nicht beschreiben kann) und dort gegen das signierte SHA-256 des Release geprüft;
  nur diese Kopie läuft für den Smoke-Test (mit leerer Umgebung) und ersetzt das Binary.
- Unter Linux, als root auf einem Datenordner eines anderen Kontos ausgeführt, erledigt der Befehl
  alles im Datenordner (Sperre, Datenbank, Sicherung, behaltene Versionen, Plan) mit der Benutzer-
  und Gruppen-ID dieses Kontos und wechselt nur zurück zu root, um in den Ordner des Binarys zu
  kopieren, den Smoke-Test auszuführen und umzubenennen. Dateien, die er im Datenordner anlegt,
  gehören dem Dienstkonto.
- Dateien aus dem Datenordner werden nur als normale Dateien geöffnet, nie über einen Link.
- Unter Windows wird vor der Nutzung geprüft, dass die Ordner unter `updates/` keine Links oder
  Junctions sind. Die Kopie in den Ordner des Binarys und ihre Hash-Prüfung schützen das Binary
  selbst. Das Dienstkonto könnte einen solchen Ordner zwischen dieser Prüfung und seiner Nutzung
  trotzdem gegen eine Junction tauschen; lass das Dienstkonto deshalb ein virtuelles Konto
  (`NT SERVICE\Kalzit`, wie es der Installer einrichtet), das sonst nichts nutzt; ein Dienst mit
  eingeschaltetem Selbst-Update installiert selbst als dieses Konto.

## Offline-Installationen

Für Server ohne Internetzugang:

1. Lade auf einem Computer mit Zugang `kalzit-<version>-<platform>-<arch>.kalzit-update` aus dem
   GitHub-Release herunter (`windows-x64`, `linux-x64` oder `linux-arm64`).
2. Bring die Datei hinüber und lege sie unter Verwaltung > Updates, „Offline-Update“ ab. Kalzit
   prüft sie genau wie einen Download. Es läuft immer nur ein Upload, und nur, wenn auf dem
   Laufwerk des Datenordners Platz für die doppelte Größe ist.
3. Installiere wie oben.

Die drei einzelnen Dateien (Manifest, Signatur, Binary) lassen sich stattdessen über die API
hochladen (docs/api/updates.md). Ein Vorschau-Release wird abgelehnt, solange der Kanal „Stabil“
ist.

## Zu einer früheren Version zurückkehren

Kalzit behält die letzten `updates.keep_versions` (3) vorherigen Binarys mit der Sicherung der
Datenbank, die beim Verlassen jeder Version angelegt wurde, dem SHA-256 jedes behaltenen Binarys
und dem signierten Manifest jedes Release, das es installiert hat. Im Verlauf setzt „Zu dieser
Version zurückkehren“ eine davon wieder ein, nachdem ihre Kopie zu diesem Hash gepasst hat:

- hat sich das Datenbankschema seitdem nicht geändert, wechselt nur das Binary, und deine Daten
  bleiben;
- sonst ersetzt die Sicherung von damals die Datenbank, und alles, was sich seitdem geändert hat,
  geht verloren. Kalzit fragt vorher.

Über die Befehlszeile: `kalzit update rollback <version>` (mit `--restore-database`, wenn danach
gefragt wird), bei gestopptem Kalzit. Die Befehlszeile kehrt nur zu Versionen zurück, die über ein
Update installiert wurden (im Verlauf aufgeführt) und deren signiertes Manifest behalten wurde; zu
einer von Hand installierten Version kehrst du über die Seite zurück. Auf PostgreSQL braucht eine
Rückkehr über eine Schemaänderung hinweg dein eigenes `pg_restore` eines Dumps aus dieser Zeit.

### Wenn eine neue Version nicht gesund ist

Der erste Start einer neuen Version muss sich innerhalb von `updates.health_timeout_secs` (15 bis
1800 s) als gesund melden. Tut sie das nicht, stürzt sie ab oder lehnt sie die Konfiguration ab
(`kalzit.toml` oder `KALZIT_*`-Variablen, die sie nicht annimmt), stellt Kalzit die Sicherung und
das vorherige Binary wieder her (geprüft gegen dessen gespeichertes SHA-256) und startet die
vorherige Version.

- Linux ersetzt den Prozess sofort durch das vorherige Binary.
- Windows: Schlägt die Gesundheitsprüfung oder der Start fehl, beendet sich der Server und startet
  das vorherige Binary (der Dienst: über einen Neustart durch den Dienststeuerungs-Manager). Läuft
  die Zeit ab, während der Server hängt, beendet er sich nur; die Rückkehr geschieht beim nächsten
  Start, den beim Dienst dessen Wiederherstellungsaktionen wenige Sekunden später ausführen und den
  du in einer Konsole selbst ausführst.
- Eine `plan.json`, die diese Version nicht lesen kann (beschädigt oder in einem neueren Format
  geschrieben), wird als `plan-<time>.unreadable.json` beiseitegelegt, mit einem Fehler im Log:
  Prüfe, welches Binary eingesetzt ist, und stelle bei Bedarf eine Sicherung aus `updates/backups`
  wieder her.

## PostgreSQL

Kalzit kann eine PostgreSQL-Datenbank nicht sichern. Führe vor dem Installieren `pg_dump` aus und
bestätige es auf der Seite (oder gib `--acknowledge-no-backup` an); eine geplante Installation
fragt beim Planen nach derselben Bestätigung, und eine ohne sie geplante wird nicht installiert
und erscheint im Verlauf.

Bringt die neue Version Datenbankmigrationen mit, kehrt Kalzit auf PostgreSQL nicht zurück, sobald
ihr Probestart begonnen hat: Die Migrationen sind vielleicht gelaufen oder teilweise gelaufen, und
das vorherige Binary könnte auf dem neueren Schema nicht starten. Eine fehlgeschlagene neue Version
läuft weiter, das Log sagt es, und der Plan wird als `plan-<time>.kept-new.json` beiseitegelegt.
Um zurückzugehen, stelle deinen Dump wieder her und installiere die vorherige Version von Hand.
Eine neue Version ohne neue Migrationen kehrt wie auf SQLite zurück.

## Sicherungen

Sicherungen sind SQLite-Dateien (`VACUUM INTO`, konsistent, während der Server läuft), unter Linux
nur für das Dienstkonto lesbar (Modus 0600). Sie enthalten Passwort-Hashes, Sitzungen und die
verschlüsselten Secrets der Datenquellen, aber nicht den Schlüssel, der sie entschlüsselt
(docs/ARCHITECTURE.md, „Backups“). „Jetzt sichern“ legt eine manuelle Sicherung an; die neuesten
`updates.keep_versions` manuellen Sicherungen werden behalten. Downloads werden im Audit-Log
festgehalten.

Um von SQLite zu PostgreSQL zu wechseln, stoppe den Server und führe `kalzit db copy` aus: Es
kopiert die SQLite-Datenbank in eine neue, leere PostgreSQL-Datenbank mit demselben Schema, nur in
eine Richtung, und vergleicht die Zeilen jeder Tabelle
([Mehrere Server](high-availability.md#von-sqlite-zu-postgresql-wechseln)). Updates auf PostgreSQL
brauchen danach dein eigenes `pg_dump` (oben).

## Code-Signatur für Windows (Projektinhaber, einmal)

Der Release-Workflow signiert `kalzit.exe` und das MSI-Paket mit Authenticode in zwei kleinen Jobs,
die die GitHub-Umgebung `windows-signing` nutzen und sonst nichts
(`.github/workflows/release.yml`, `packaging/windows/sign.ps1`); das MSI wird dazwischen in einem
Job ohne Secrets gebaut. Lege die Umgebung `windows-signing` an (Settings, Environments), mit dir
als erforderlichem Reviewer und nur für Tags `v*`, und wähle dann einen Weg:

1. **Microsoft Artifact Signing** (früher Azure Trusted Signing; empfohlen: Öffentliche
   Zertifizierungsstellen stellen keine Code-Signatur-Zertifikate mit exportierbarem Schlüssel mehr
   aus, und hier bleibt der Schlüssel im HSM von Microsoft). Lege in Azure ein Artifact-Signing-Konto
   und ein Zertifikatsprofil an, und eine App-Registrierung in Entra ID mit der Rolle „Artifact
   Signing Certificate Profile Signer“ auf dem Profil. Setze in `windows-signing` die Variablen
   `KALZIT_ARTIFACT_SIGNING_ENDPOINT` (etwa `https://weu.codesigning.azure.net`),
   `KALZIT_ARTIFACT_SIGNING_ACCOUNT` und `KALZIT_ARTIFACT_SIGNING_PROFILE` sowie die Secrets
   `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` und `AZURE_CLIENT_SECRET`. Der Signier-Client wird von
   NuGet geladen, festgelegt auf Version und SHA-256.
2. **Eine PFX-Datei** mit exportierbarem Schlüssel: die Secrets `KALZIT_WINDOWS_CERT` (die PFX in
   Base64, `[Convert]::ToBase64String([IO.File]::ReadAllBytes("cert.pfx"))`) und
   `KALZIT_WINDOWS_CERT_PASSWORD`. Das Zertifikat wird für das Signieren in den Benutzerspeicher
   des Runners importiert und danach samt Schlüssel entfernt; das Passwort steht nie in einer
   Befehlszeile.

Der Zeitstempel-Server ist der von DigiCert für eine PFX und der von Microsoft für Artifact
Signing; die Variable `KALZIT_WINDOWS_TIMESTAMP_URL` ersetzt ihn. Ohne einen der beiden Wege
bleiben die Dateien unsigniert, und die Release Notes sagen das.

## Release-Schlüssel (Projektinhaber, einmal)

Der Signierschlüssel verlässt nie den Computer des Inhabers und den Secret-Speicher der
Release-Umgebung; niemand committet ihn, und der Build erzeugt keinen.

1. Erzeuge das Schlüsselpaar lokal (ein Checkout des Repositorys mit installiertem Rust):

   ```
   cargo run --release -p kalzit-release --bin kalzit-sign -- keygen --out kalzit-release.key
   ```

   Es nimmt 32 Bytes aus der Zufallsquelle des Betriebssystems, schreibt den privaten Schlüssel
   (Base64) in die neue Datei `kalzit-release.key`, die nur du lesen kannst (Modus 0600 unter
   Linux und macOS, unter Windows eine ACL nur für dein Konto), und gibt den öffentlichen
   Schlüssel und seine Schlüssel-ID aus.
2. Erzeuge auf dieselbe Weise ein **zweites** Schlüsselpaar (`kalzit-release-backup.key`) und
   bewahre es nur offline auf (ein verschlüsselter USB-Stick in einem Tresor). Es kommt nie zu
   GitHub. Wenn sein öffentlicher Schlüssel ebenfalls eingetragen ist, kannst du den ersten
   Schlüssel mit einem vom zweiten signierten Release widerrufen, falls der erste bekannt wird.
3. Lege die Umgebung `release` an (GitHub, MouseWerk/Kalzit, Settings, Environments, New
   environment, Name `release`): Trag dich (und alle anderen, die Releases freigeben dürfen) als
   erforderliche Reviewer ein, schalte „Prevent self-review“ ein, wenn mehr als eine Person
   Releases erstellt, und beschränke „Deployment branches and tags“ auf Tags, die zu `v*` passen.
4. Speichere den ersten privaten Schlüssel als Secret der Umgebung: in der Umgebung `release`
   über Add environment secret, Name `KALZIT_RELEASE_SIGNING_KEY`, Wert: der Inhalt von
   `kalzit-release.key` (oder `gh secret set KALZIT_RELEASE_SIGNING_KEY --env release <
   kalzit-release.key`). Bewahre ihn nicht als Repository-Secret auf.
5. Schütze die Release-Tags: Settings, Rules, Rulesets, New tag ruleset, Ziel-Tags `v*`,
   Durchsetzung aktiv, Regeln „Restrict creations“, „Restrict updates“ und „Restrict deletions“,
   mit nur den Admins des Repositorys (oder einem Release-Team) in der Bypass-Liste. Dann können
   nur sie einen `v*`-Tag pushen, und ein veröffentlichter Tag lässt sich nicht verschieben.
   Für Patch-Releases, die statt auf `main` auf dem geschützten Branch `release/<version>`
   getaggt werden, ist ein Branch-Ruleset auf `release/**` Voraussetzung: Durchsetzung aktiv,
   Regeln „Require a pull request before merging“, „Require status checks to pass“ (die
   CI-Prüfungen unter Windows und Linux) und „Restrict creations“, und eine leere Bypass-Liste. Der
   Release-Workflow liest die Regeln des Branches mit seinem nur lesenden Token und lehnt einen Tag
   auf einem Release-Branch ab, wenn eine dieser drei Regeln fehlt oder ein Ruleset umgangen
   werden kann.
6. Trag beide öffentlichen Schlüssel in einem Pull Request in `server/src/updates/signing.rs` ein:
   füge `const RELEASE_KEY_2026: &str = "<first public key>";` und
   `const RELEASE_KEY_2026_OFFLINE: &str = "<second public key>";` hinzu und setze
   `COMPILED_KEYS = &[RELEASE_KEY_2026, RELEASE_KEY_2026_OFFLINE]` anstelle von
   `RELEASE_KEY_PLACEHOLDER`. Bis dahin vertrauen Builds keinem Schlüssel und lehnen jedes Update
   ab; die Seite Updates sagt das. Mit den Schlüssel-IDs auf der Seite Updates (`trustedKeys`)
   können Admins sie mit denen vergleichen, die du veröffentlichst.
7. Bewahre Offline-Kopien beider Dateien auf und lösche sie dann vom Arbeitscomputer.

Optional kompiliert der Release-Workflow auch die Repository-Variable `KALZIT_UPDATE_PUBLIC_KEYS`
(öffentliche Schlüssel, durch Kommas getrennt) ein, für einen Schlüssel, dem ohne Codeänderung
vertraut werden soll; der normale Ort ist die einkompilierte Liste.

## Ein Release veröffentlichen

1. Setze `version` in `server/Cargo.toml`, schreibe `docs/releases/v<version>.md` (seine Zeilen
   unter „## New“, „## Improved“, „## Fixed“ und „## Security“ werden zu den Höhepunkten auf der
   Seite Updates) und merge.
2. Tagge den gemergten Commit von `main` (bei einem Patch-Release: von seinem geschützten Branch
   `release/<version>`): `git tag v<version> && git push origin v<version>`. Ein Tag mit
   Vorabteil (`v0.3.0-rc.1`) wird ein Pre-Release auf GitHub und nur im Kanal „Vorschau“
   angeboten.
3. `.github/workflows/release.yml` lehnt einen Tag ab, der nicht auf `main` oder
   `release/<version>` liegt, baut die Binarys für Windows x64 und Linux x64 und arm64 mit der
   Oberfläche, prüft, dass jedes läuft und seine Version nennt, und wartet dann auf einen Reviewer
   der Umgebung `release`. Nach der Freigabe baut es nur die kleine Crate `kalzit-release`,
   signiert das Manifest mit `KALZIT_RELEASE_SIGNING_KEY`, prüft seine eigene Ausgabe und legt die
   Binarys, das Manifest, die Signatur und die Offline-Pakete in ein GitHub-Release im Entwurf.
   Danach pusht es das Container-Image nach ghcr.io, signiert es mit cosign und fügt das signierte
   Image dem Entwurf als `kalzit-<version>-image-linux-amd64.tar.gz` und `-linux-arm64.tar.gz`
   hinzu, mit `kalzit-<version>-image-SHA256SUMS` und dessen cosign-Signatur
   `kalzit-<version>-image-SHA256SUMS.sigstore.json` (für `docker load` und `podman load`; die
   Update-Suche beachtet sie nicht, und das signierte Manifest nennt sie nicht, siehe
   [Installation](../../guide/de/installation.md#das-image-aus-dem-release-laden)). Der letzte Job,
   `release-publish`, prüft, dass jede Datei vollständig hochgeladen ist, und veröffentlicht erst
   dann das Release; ab da sehen die Server es. Bis dahin trägt das Image nur seinen Versions-Tag;
   der Job `image-tags` setzt `<major>.<minor>` und `latest` nach dem Veröffentlichen darauf (bei
   einem stabilen Release, und nur vorwärts: Er entscheidet anhand der veröffentlichten Releases
   direkt vor dem Taggen, auch bei einem erneuten Lauf, und liest jeden gesetzten Tag zurück).
   Nach dem Veröffentlichen kommt nichts mehr zum Release hinzu, daher dürfen die unveränderlichen
   Releases von GitHub für dieses Repository an sein. Ein Lauf, der vorher fehlschlägt, hinterlässt
   einen Entwurf: Ein erneuter Lauf des Jobs `image-archive-publish` überspringt Archivdateien, die
   schon unverändert im Entwurf liegen; ein halb fertiger Upload (Asset-Zustand `starter` oder
   `open` statt `uploaded`) muss vor dem erneuten Lauf von Hand aus dem Entwurf gelöscht werden.
   Ein erneuter Lauf des ganzen Workflows braucht vorher einen gelöschten Entwurf. Jede Action
   darin ist auf einen Commit festgelegt; aktualisiere diese Festlegungen bewusst, nachdem du die
   Änderung gelesen hast.
4. Reiche bei einem stabilen Release `kalzit-<version>-winget.zip` aus dem Release bei winget ein
   ([winget](winget.md)).

## Schlüsselwechsel

1. Erzeuge ein neues Schlüsselpaar (`keygen`, Schritt 1 oben).
2. Füge den neuen öffentlichen Schlüssel vor dem alten in `COMPILED_KEYS` ein und veröffentliche
   eine Version, die mit dem **alten** Schlüssel signiert ist. Server, die sie installieren,
   vertrauen beiden Schlüsseln.
3. Ersetze das Secret der Umgebung durch den neuen privaten Schlüssel; ab jetzt werden Releases
   damit signiert. Server mit dem Release aus Schritt 2 nehmen sie an.
4. Wenn die meisten Server aktualisiert haben, entferne den alten Schlüssel in einem späteren
   Release aus `COMPILED_KEYS`. Server, die älter sind als Schritt 2, installieren dieses Release
   offline erst, nachdem sie zuvor auf das Release aus Schritt 2 aktualisiert haben (setze bei
   Bedarf `minimumVersion` im Manifest).

Wird der Online-Schlüssel bekannt: Signiere mit dem Offline-Schlüssel ein Release, das den
bekannt gewordenen öffentlichen Schlüssel aus `COMPILED_KEYS` entfernt (und ein neues Paar
hinzufügt), veröffentliche es sofort und bitte die Admins, die Schlüssel-IDs auf der Seite Updates
zu prüfen. Die Server vertrauen dem Offline-Schlüssel bereits, also installieren sie es.
