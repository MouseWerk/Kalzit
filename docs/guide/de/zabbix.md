[English](../zabbix.md) | Deutsch

# Zabbix

Kalzit liest den Verlauf von Zabbix-Items über die API von Zabbix (JSON-RPC, Zabbix 6.4 und neuer).
Jedes Item wird eine Zeitreihe in einem **Frame**, bereit für Zeitreihen-, Kennzahl- und
Tabellen-Panels. Dies ist eine leichte erste Quelle: Sie liest Items und ihren Verlauf. Probleme,
Ereignisse, Hosts und Karten folgen mit der vollen Zabbix-Unterstützung einer späteren Version.

## Verbinden

Lege unter **Datenquellen** > **Datenquelle hinzufügen** eine Datenquelle der Art **Zabbix** an.

| Einstellung | Bedeutung |
|---|---|
| Zabbix-URL | Das Frontend, etwa `https://zabbix.intern/zabbix`, oder seine `api_jsonrpc.php` |
| API-Token | Ein Token aus Zabbix (**Benutzer** > **API-Token**); es wird verschlüsselt gespeichert |
| CA-Zertifikat | Eine eigene CA in PEM, für HTTPS mit einem Zertifikat deiner CA |
| Zertifikat nicht prüfen | Nimmt jedes Zertifikat an (standardmäßig aus); siehe unten |

Für ein Zertifikat deiner eigenen CA fügst du diese CA unter **CA-Zertifikat** ein: die Prüfung
bleibt an. Wo du sie nicht bekommst, nimmt **Zertifikat nicht prüfen** das Zertifikat des Servers
ungeprüft an; die Verbindung bleibt verschlüsselt, aber das Token geht an den, der unter der Adresse
antwortet. Siehe [Zertifikate und http ohne TLS](data-sources.md#zertifikate-und-http-ohne-tls).
Eine `http://`-URL geht auch, mit dem Hinweis, dass das Token unverschlüsselt übertragen wird.

**Verbindung testen** liest die Version von Zabbix (ohne Token, wie Zabbix es verlangt) und danach
ein Item mit dem Token, sodass ein falsches oder abgelaufenes Token den Test scheitern lässt.

## Nur lesen

1. **Die Methoden.** Kalzit ruft nur `apiinfo.version`, `item.get` und `history.get` auf. Jede
   andere Methode lehnt Kalzit ab, bevor eine Anfrage den Server verlässt, und eine Abfrage kann
   keine nennen.
2. **Das Token.** Leg das Token für einen Zabbix-Benutzer an, dessen Rolle nur lesen darf (eine
   Benutzerrolle mit Lesezugriff auf die Hostgruppen, die du zeigen willst). Die Rechte des Tokens
   in Zabbix entscheiden, welche Items Kalzit sieht; Kalzits eigene Rechte gelten zusätzlich.

## Abfragen

Der Abfrage-Editor hat diese Felder:

| Feld | Bedeutung |
|---|---|
| Item finden über | **Item-Key** oder **Item-ID** |
| Item-Key | Der Key genau wie in Zabbix, etwa `system.cpu.load[all,avg1]` |
| Host | Der Hostname in Zabbix (nicht der sichtbare Name); leer: jeder Host mit diesem Key |
| Item-ID | Die Zahl von der Seite des Items in Zabbix |
| Verlaufstyp | Der des Items (Standard) oder ein fester: 0 Gleitkomma, 1 Zeichen, 2 Log, 3 ohne Vorzeichen, 4 Text |
| Nur der neueste Wert | Liest den neuesten Wert jedes Items, unabhängig vom Zeitraum |

Ohne **Nur der neueste Wert** liest Kalzit den Verlauf im Zeitraum des Dashboards oder von Explore,
bis zum Zeilenlimit. Mit **Nur der neueste Wert** zeigt ein Kennzahl-Panel den aktuellen Wert des Items, auch wenn das Item
selten aktualisiert wird.

Jedes Item wird ein Feld mit dem Namen des Items, mit `host`, `key`, `itemid` und der Einheit des
Items (`unit`) als Labels. Numerische Items sind Zahlen (sehr große Werte ohne Vorzeichen bleiben als
exakter Text erhalten); Zeichen-, Log- und Text-Items sind Text. Binäre Items werden mit einem
Hinweis übersprungen. Pro Abfrage werden höchstens 100 Items gelesen. **Inspect** zeigt die
Anfragen `item.get` und `history.get`, die Kalzit gesendet hat (nie das Token).

### Variablen

`$name` oder `${name}` übernimmt eine Dashboard-Variable im Item-Key, im Host und in der Item-ID:

- `system.cpu.load[all,$mode]` auf dem Host `$host` liest einen Key pro Host.
- Ein Item-Key oder eine Item-ID, die nur aus einer Variablen besteht (`$items`), darf mehrere
  Werte enthalten; jeder wird eine eigene Reihe.
- Der Host nimmt einen Namen. Ein `$`, mit dem kein Name beginnt, etwa `$1` in einem Key, bleibt
  wie geschrieben.

## Fehlersuche

| Meldung | Was zu tun ist |
|---|---|
| Die Datenquelle hat die Anmeldung abgelehnt | Das Token ist falsch, abgelaufen oder deaktiviert; leg in Zabbix ein neues an |
| Der Server hat geantwortet, aber nicht wie die API von Zabbix | Prüf die URL: die Adresse des Frontends oder seine `api_jsonrpc.php` |
| Zabbix hat ... umgeleitet. Kalzit folgt dem nicht | Trag die Adresse ein, auf die Zabbix umleitet, oft `https://` statt `http://` |
| Ein Zertifikatsfehler bei HTTPS | Füg die CA, die das Zertifikat von Zabbix ausgestellt hat, unter **CA-Zertifikat** ein, oder schalte, wo du sie nicht bekommst, **Zertifikat nicht prüfen** ein |
| Kein Item passt zur Abfrage | Prüf den Key (genau wie in Zabbix) und den Hostnamen und ob der Benutzer des Tokens den Host lesen darf |
