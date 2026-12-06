[English](../winget.md) | Deutsch

# winget: Anleitung für den Betrieb

Kalzits Windows-Installationsprogramm (das MSI-Paket) gibt es über winget als `MouseWerk.Kalzit`.
Windows-Administratoren installieren und aktualisieren es so:

```powershell
winget install MouseWerk.Kalzit
winget upgrade MouseWerk.Kalzit
```

winget führt dasselbe MSI-Paket aus, das es aus dem Release lädt (vorher prüft es die SHA-256),
mit den Vorgaben einer stillen Installation ([Installation](../../guide/de/installation.md#stille-installation)).
Einstellungen gibst du als MSI-Eigenschaften mit `--override` mit, zum Beispiel
`winget install MouseWerk.Kalzit --override "/qn PORT=8080 FIREWALL=1"`.

## Die Manifeste

- `packaging/winget/` enthält die Vorlagen: die Manifeste für Version, Installer und
  Standardsprache (en-US) nach winget-Schema 1.9.0, mit Platzhaltern für die Version, das
  Release-Datum sowie Adresse und SHA-256 des MSI-Pakets. `packaging/winget/render.sh` füllt sie aus.
- Der Release-Workflow (`.github/workflows/release.yml`, Job `publish`) erzeugt sie für jedes
  stabile Release (nicht für eine Vorabversion) mit der Adresse des MSI-Pakets in diesem Release
  und der SHA-256, die er geprüft hat, und hängt sie als `kalzit-<version>-winget.zip` an, schon
  in der Ordnerstruktur des Repositorys winget-pkgs (`manifests/m/MouseWerk/Kalzit/<version>/`).
- Eine Änderung am Text des Pakets (Beschreibung, Tags) gehört in die Vorlagen, damit das nächste
  Release sie mitbringt.

## Ein Release einreichen (Projektinhaber, von Hand)

Das Einreichen im Community-Repository `microsoft/winget-pkgs` bleibt ein Schritt von Hand, denn
es ist ein Pull Request in Microsofts Repository unter dem GitHub-Konto des Projektinhabers:

1. Lade `kalzit-<version>-winget.zip` aus dem GitHub-Release herunter und entpacke es.
2. Prüf die Manifeste auf einem Windows-Computer:
   `winget validate --manifest manifests\m\MouseWerk\Kalzit\<version>`, und für eine
   Testinstallation in einer VM oder in Windows Sandbox
   `winget settings --enable LocalManifestFiles` und
   `winget install --manifest manifests\m\MouseWerk\Kalzit\<version>`.
3. Kopier in einem Fork von `microsoft/winget-pkgs` den Ordner
   `manifests\m\MouseWerk\Kalzit\<version>` an dieselbe Stelle, committe ihn und öffne einen Pull
   Request (eine Version pro Pull Request). Statt des Forks öffnet
   `wingetcreate submit manifests\m\MouseWerk\Kalzit\<version>` (Windows Package Manager Manifest
   Creator) den Pull Request mit einem GitHub-Token.
4. Microsofts Prüfung installiert das Paket in einer Sandbox; sobald sie besteht, führt ein
   Maintainer den Pull Request zusammen. Die erste Einreichung kann länger dauern, weil die
   Paketkennung neu ist. Beantworte Fragen im Pull Request und korrigiere ein abgelehntes Manifest
   auch in den Vorlagen.

Ein unsigniertes MSI-Paket (ein Release ohne Code-Signatur) kann bei der Prüfung auffallen;
signierte Pakete bestehen zuverlässiger ([Code-Signatur](updates.md#code-signatur-für-windows-projektinhaber-einmal)).
