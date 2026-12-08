## Improved

- Intranet servers with a self-signed certificate work: every data source that connects over TLS
  has **Don’t verify certificate** (off by default, for data source admins). The connection stays
  encrypted, but the server is not verified; the form and the data source list say so, and the
  audit log records turning it on and off. A **CA certificate** remains the better way and the form
  says so. See [Certificates and plain http](../../guide/data-sources.md#certificates-and-plain-http).
- Webhook, Slack, Teams and Jira contact points have **Don’t verify certificate** too (off by
  default, for those who manage contact points), with a warning in the form, a mark in the list
  and an audit entry; Slack and Teams ask for the channel’s URL again to change it, Jira for its
  token.
- Plain `http://` works for every data source; the form warns that passwords and tokens are then
  sent unencrypted.

## Checklist for Windows (manual)

- Connect a data source (Prometheus, say) to an https server with a self-signed certificate: the
  test fails with a certificate error, passes with **Don’t verify certificate** (the form and the
  list show the warning), and passes again with the switch off and the server's certificate pasted
  under **CA certificate**.
- Add a webhook contact point to an https receiver with a self-signed certificate: **Send test**
  fails, passes with **Don’t verify certificate**, and the list shows **Certificate not verified**.
