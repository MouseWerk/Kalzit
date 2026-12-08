## Improved

- **Administration > Outbound connections** collects how Kalzit reaches other systems: network
  profiles **Direct**, **System** (the server's own proxy settings) and **Manual** (an HTTP, HTTPS
  or SOCKS5 proxy with optional sign-in, exceptions and a CA certificate). Every profile is tested before it is saved; a test that fails
  only at the optional target still lets you save.
- Each Kalzit service (plugin catalog, updates, certificates, backups to S3, map tiles, AI
  providers, alerting, single sign-on) picks its profile, with undo. Mail and LDAP always connect
  directly.
- Data sources and contact points can use a profile that server admins have shared with the
  organization; they connect directly by default. Contact points without their own choice follow
  the alerting profile.
- Through a proxy Kalzit still connects only to the address it checked; addresses that are always
  refused (Kalzit's own server, metadata addresses) stay refused through every proxy.
- The former proxy settings under **Network** become the profile **Standard**, so nothing changes
  after the update until you change it. The section **Network** is now called **Network and
  HTTPS**.
- See [Outbound connections](../../guide/administration.md#outbound-connections).

## Checklist for Windows (manual)

- With a proxy set in the Windows internet settings (WinHTTP or the user's settings), a profile in
  **System** mode shows the proxy it found, the test passes, and the plugin catalog loads
  through it.
- Create a **Manual** profile with a SOCKS5 proxy (an SSH tunnel with `ssh -D`, say), test it
  against an https target, share it with an organization and pick it on a Prometheus data source:
  the test and a query pass, and the proxy's log shows the connection.
- Delete a profile that a data source uses: Kalzit refuses and names the data source.
