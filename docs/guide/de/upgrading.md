[English](../upgrading.md) | Deutsch

# Aktualisieren

Wie du einen Kalzit-Server auf ein neues Release bringst, je nachdem, wie er installiert wurde. Die
Einzelheiten des eingebauten Updaters (Signaturen, der Probestart, die Rückkehr zu einer früheren
Version, Offline-Pakete) stehen in der [Anleitung zu Updates](../../operations/de/updates.md); mehrere
Server auf einer Datenbank werden nacheinander aktualisiert
([Anleitung für den Betrieb](../../operations/de/high-availability.md#updates-server-für-server)).

## Vor jedem Update

1. **Lies die Release Notes** jeder Version zwischen deiner und der neuen
   ([docs/releases](../../releases)). Ein Release, dessen Notes „stop every server“ sagen, darf
   nicht neben einer älteren Version auf derselben Datenbank laufen. **Verwaltung** > **Server** > **Über
   Kalzit** zeigt die Release Notes der laufenden Version und der früheren auch ohne Internet; die
   einer neueren Version stehen auf GitHub.
2. **Sichere** die Datenbank, den Secrets-Schlüssel und den Datenordner
   ([Sichern und wiederherstellen](backup.md)). Der eingebaute Updater sichert eine
   SQLite-Datenbank selbst; die Pakete, das MSI und ein neues Container-Image tun das nicht, und
   PostgreSQL sichert Kalzit nie.
3. **Wähle eine ruhige Zeit.** Kalzit startet neu, was alle kurz unterbricht; Verwaltung > Server > Updates
   zeigt, wie viele Personen in den letzten 30 Minuten aktiv waren.

Die neue Version migriert die Datenbank bei ihrem ersten Start. Ein Release kann eine
Mindestversion nennen, von der aus aktualisiert werden darf; auf einem älteren Server lehnt der
Updater ein solches Release ab. Eine ältere Version kann keine Datenbank öffnen, die eine neuere
migriert hat: Zurück geht es nur mit der vorher angelegten Sicherung oder mit der eigenen Rückkehr
des Updaters (unten).

## Nach Installationsart

| Installiert mit | Aktualisieren mit |
|---|---|
| deb- oder rpm-Paket | Dem neuen Paket für denselben Prozessor: `sudo apt install ./kalzit-<version>-linux-x64.deb` oder `sudo dnf install ./kalzit-<version>-linux-x64.rpm` (`arm64` auf ARM). Das Paket startet den Dienst neu. Verwaltung > Server > Updates zeigt den Befehl, installiert aber nie selbst ([Installation](installation.md#updates)) |
| MSI unter Windows | Dem neuen MSI über dem installierten; Einstellungen und Daten bleiben, und der Dienst startet wieder. Mit `SELFUPDATE=1` kann Verwaltung > Server > Updates selbst installieren ([Installation](installation.md#updates-2)) |
| Container-Image | Den neuen Tag ziehen und den Container neu erstellen (`docker compose pull && docker compose up -d`, nach `docker login ghcr.io` mit Zugriff auf das Paket), oder das Image-Archiv des neuen Release laden, geprüft mit seiner signierten Prüfsummendatei, und den Container mit dieser Version neu erstellen ([Installation](installation.md#das-image-aus-dem-release-laden)); der Updater ersetzt nie das Programm eines Containers ([Installation](installation.md#updates-1)) |
| Einfaches Binary unter Linux | Stoppen, Binary ersetzen, starten; oder Verwaltung > Server > Updates installieren lassen, wenn das Binary dem Konto gehört, unter dem der Dienst läuft ([Linux ohne Paket](linux-binary.md#updates)) |
| Aus dem Quellcode gebaut | Den neuen Tag bauen und das Binary bei gestopptem Dienst ersetzen |

## Mit dem eingebauten Updater

Wo Kalzit sein eigenes Programm ersetzen darf (ein einfaches Binary, das dem Konto gehört, unter
dem der Dienst läuft, oder der Windows-Dienst mit `SELFUPDATE=1`), unter **Verwaltung** > **Server** > **Updates**:

1. **Jetzt suchen**, dann **Herunterladen**: Das Release wird gegen den Release-Schlüssel von
   Kalzit geprüft, bevor irgendetwas anderes passiert.
2. **Jetzt installieren**, oder für das Wartungsfenster planen.
3. Kalzit sichert eine SQLite-Datenbank, behält die laufende Version, startet die neue und wartet,
   bis sie sich als gesund meldet (standardmäßig 60 Sekunden). Tut sie das nicht, kehrt Kalzit von
   selbst zur vorherigen Version und zur Sicherung zurück; der Verlauf sagt, warum.

Der Verlauf bietet für die behaltenen Versionen **Zu dieser Version zurückkehren** an
([Rückkehr zu einer früheren Version](../../operations/de/updates.md#zu-einer-früheren-version-zurückkehren)).
Server ohne Internetzugang bekommen dasselbe signierte Release als Offline-Paket
([Offline-Installationen](../../operations/de/updates.md#offline-installationen)).

## Nach dem Update

- Verwaltung > Server > Updates (und bei mehreren Servern Verwaltung > Server > Instanzen) zeigt die neue Version.
- Öffne ein Dashboard und führe in Explore eine Abfrage aus; prüfe, ob Plugins noch laufen
  (Verwaltung > Server > Plugins).
- Arbeite die „Checklist for Windows (manual)“ der Release Notes durch, soweit sie dich betrifft.
