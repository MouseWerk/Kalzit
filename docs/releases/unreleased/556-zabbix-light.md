## Improved

- New data source Zabbix (6.4 and later): reads the history of items through Zabbix's API with an
  API token, by item key and host or by item ID, optionally only the latest value, as time
  series. Kalzit calls only Zabbix's reading methods; a CA certificate can be set for an internal
  CA. See [Zabbix](../../guide/zabbix.md).

## Checklist for Windows (manual)

- Add a Zabbix data source with an API token against a Zabbix over HTTPS with an internal CA:
  **Test connection** fails without the CA certificate and shows the Zabbix version with it.
