## Improved

- **Administration > Outbound connections** collects how Kalzit reaches other systems: network
  profiles **Direct**, **System** (the proxy in the Kalzit service's environment or, on Windows,
  the machine's WinHTTP proxy) and **Manual** (an HTTP, HTTPS or SOCKS5 proxy with optional
  sign-in, exceptions and a CA certificate). Every save of new connection values checks the proxy
  first; a test that fails only at the optional target still lets you save.
- Each Kalzit service (plugin catalog, updates, certificates, backups to S3, map tiles, AI
  providers, alerting, single sign-on) picks its profile, with undo. Mail and LDAP always connect
  directly.
- Data sources and contact points can use a profile that server admins have shared with the
  organization; they connect directly by default. Contact points without their own choice follow
  the alerting profile. In provisioning files it is `settings.networkProfile`.
- Through a proxy Kalzit still connects only to the address it checked; addresses that are always
  refused (Kalzit's own server, metadata addresses) stay refused through every proxy.
- After a failed test because of a server's certificate, data sources over HTTP, Redis and
  ClickHouse (native) and webhook, Slack, Teams and Jira contact points offer **Trust this
  certificate…**, which keeps exactly that certificate: safer than turning the check off.
- A profile that is still in use cannot be deleted; the dialog lists each service, data source
  and contact point with a link to switch it.
- The former proxy settings under **Network** become the profile **Standard**, so nothing changes
  after the update until you change it. The section **Network** is now called **Network and
  HTTPS**.
- See [Outbound connections](../../guide/administration.md#outbound-connections).

## Checklist for Windows (manual)

- With no `HTTPS_PROXY`, `HTTP_PROXY` or `ALL_PROXY` set for the Kalzit service and a machine
  proxy set with `netsh winhttp set proxy proxy-server="<host>:<port>" bypass-list="<local>"`, a
  profile in **System** mode shows that proxy with the exceptions `<local>`; the test passes, the
  plugin catalog loads through it, and a host name without a dot (`intranet`) still connects
  directly. Reset with `netsh winhttp reset proxy`.
- Create a **Manual** profile with a SOCKS5 proxy (an SSH tunnel with `ssh -D`, say): saving it
  checks the proxy; test it against an https target, share it with an organization and pick it on
  a Prometheus data source: the test and a query pass, and the proxy's log shows the connection.
- Point an http JSON data source at an https server with a self-signed certificate: the test
  fails and offers **Trust this certificate…**; after trusting it and saving, the test passes.
- Delete a profile that a data source uses: Kalzit refuses and lists the data source with a link
  that opens it.
