English | [Deutsch](de/zabbix.md)

# Zabbix

Kalzit reads the history of Zabbix items through Zabbix's API (JSON-RPC, Zabbix 6.4 and later).
Each item becomes one time series in a **frame**, ready for time series, stat and table panels.
This is a light first source: it reads items and their history. Problems, events, hosts and maps
follow with the full Zabbix support of a later release.

## Connecting

Add a data source of the kind **Zabbix** under **Data sources** > **Add data source**.

| Setting | Meaning |
|---|---|
| Zabbix URL | The frontend, such as `https://zabbix.intern/zabbix`, or its `api_jsonrpc.php` |
| API token | A token from Zabbix (**Users** > **API tokens**); it is stored encrypted |
| CA certificate | A private CA in PEM, for HTTPS with a certificate of your own CA |
| Don’t verify certificate | Accepts any certificate (off by default); see below |

For a certificate of your own CA, paste that CA under **CA certificate**: the check stays on. Where
you cannot get it, **Don’t verify certificate** accepts the server's certificate unchecked; the
connection stays encrypted, but the token goes to whoever answers at that address. See
[Certificates and plain http](data-sources.md#certificates-and-plain-http). A plain `http://` URL
works too, with a warning that the token travels unencrypted.

**Test connection** reads the Zabbix version (without the token, as Zabbix asks) and then one item
with the token, so a wrong or expired token fails the test.

## Read-only

1. **The methods.** Kalzit calls only `apiinfo.version`, `item.get` and `history.get`. Any other
   method is refused in Kalzit before a request leaves the server, and a query cannot name one.
2. **The token.** Create the token for a Zabbix user whose role may only read (a user role with
   read access to the host groups to show). The token's rights in Zabbix decide which items Kalzit
   sees; Kalzit's own permissions apply on top.

## Queries

The query editor has these fields:

| Field | Meaning |
|---|---|
| Find the item by | **Item key** or **Item ID** |
| Item key | The key exactly as in Zabbix, such as `system.cpu.load[all,avg1]` |
| Host | The host name in Zabbix (not the visible name); empty: every host with this key |
| Item ID | The number from the item's page in Zabbix |
| History type | The item's own (default), or a fixed one: 0 float, 1 character, 2 log, 3 unsigned, 4 text |
| Only the latest value | Reads the newest value of each item, whatever the time range |

Without **Only the latest value**, Kalzit reads the history in the time range of the dashboard or
Explore, up to the row limit. With it, a stat panel shows the item's current value even when the
item is updated rarely.

Each item becomes one field named by the item, with `host`, `key`, `itemid` and the item's `unit`
as labels. Numeric items are numbers (very large unsigned values are kept as exact text); character,
log and text items are text. Binary items are skipped with a note. At most 100 items are read per
query. **Inspect** shows the `item.get` and `history.get` requests Kalzit sent (never the token).

### Variables

`$name` or `${name}` takes a dashboard variable in the item key, the host and the item ID:

- `system.cpu.load[all,$mode]` on the host `$host` reads one key per host.
- An item key or item ID that is one variable alone (`$items`) may hold several values; each
  becomes its own series.
- The host takes one name. A `$` that starts no name, such as `$1` in a key, stays as written.

## Troubleshooting

| Message | What to do |
|---|---|
| The data source refused the login | The token is wrong, expired or disabled; create a new one in Zabbix |
| The server answered, but not like the Zabbix API | Check the URL: the frontend's address or its `api_jsonrpc.php` |
| Zabbix redirected ... Kalzit does not follow it | Enter the address Zabbix redirects to, often `https://` instead of `http://` |
| A certificate error on HTTPS | Paste the CA that signed Zabbix's certificate under **CA certificate**, or, where you cannot get it, turn on **Don’t verify certificate** |
| No item matched the query | Check the key (exactly as in Zabbix) and the host name, and that the token's user may read the host |
