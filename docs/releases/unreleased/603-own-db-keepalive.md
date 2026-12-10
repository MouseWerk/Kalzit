## Fixed

- Kalzit's connections to its own PostgreSQL survive firewalls, NAT routers and load balancers that drop idle connections: the database sends TCP keepalive probes after 60 idle seconds, and unused connections close after 3 minutes (`database.keepalive_secs`, `database.idle_timeout_secs`).
- When the notification connection between several servers is closed, it comes back at once with one calm line in the log instead of a warning, and no change of another server is missed; only repeated failed reconnects warn.
- Slow queries of data sources (a PostgreSQL result read page by page, for example) no longer write a warning with the query's text into the server log; slow statements on Kalzit's own database still warn after 2 seconds.
- The SOCKS5 proxy client no longer writes five lines with the target address for every connection; it logs warnings only.
- A data source or other service that fails or answers too late (`502`, `503`, `504`) is logged as a warning with its reason code, not as a server error; a failed connection test of unsaved settings says why in the log (for example `query.timeout`).
