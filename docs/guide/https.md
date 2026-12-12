English | [Deutsch](de/https.md)

# HTTPS and certificates

Kalzit serves HTTPS itself (TLS 1.2 and 1.3, HTTP/2) when `server.https_addr` is set in
`kalzit.toml` or `KALZIT_SERVER_HTTPS_ADDR`. The certificate comes from one of two places:

- **your own files**: `tls.cert_file` and `tls.key_file` (PEM). Kalzit reloads them when their
  content changes, without a restart (`tls.reload_interval_secs`). It compares the content, not
  the modification time, so a renewed file that keeps the old time or a copy with an older time is
  picked up, and a file rewritten with the same content is not loaded again;
- **ACME**: without certificate files, Kalzit orders the certificate itself from Let's Encrypt or
  any other certificate authority that offers ACME, and renews it. Until the first one is issued,
  HTTPS serves a temporary self-signed certificate, which browsers warn about.

HTTPS without certificate files starts only when ACME is on: otherwise Kalzit refuses to start
and says which files are missing, so a mistyped configuration never ends up serving a self-signed
certificate for good. To switch an existing server to ACME, turn ACME on with HTTP-01 while HTTPS
is still off (Kalzit orders and stores the certificate over HTTP), then set `server.https_addr`
and restart: HTTPS starts with the stored certificate.

Behind a reverse proxy that terminates TLS (nginx, Caddy, Traefik, IIS), Kalzit needs neither: the
proxy holds the certificate.

Kalzit closes a connection without a request in progress after 75 seconds. A proxy that keeps
connections to Kalzit open for reuse should close idle ones sooner, or it may send a request into a
connection Kalzit is just closing and answer 502. The default of nginx (`keepalive_timeout 60s`
in an `upstream` block) fits; for Caddy, Traefik and others, set the upstream idle or keep-alive
timeout below 75 seconds ([reverse proxy](reverse-proxy.md) has examples). Add the proxy's address to `security.trusted_proxies`: it is then exempt from the
limit of 256 connections per client address, which otherwise all its connections would share.

### Client address, scheme and host behind a proxy

Kalzit reads what a proxy says about the original request only when the connection comes from an
address in `security.trusted_proxies`; from anyone else these headers are ignored. Which header
it reads is your choice in `security.forwarded_headers` (`kalzit.toml` or
`KALZIT_SECURITY_FORWARDED_HEADERS`), and it reads only that one:

- `x-forwarded` (the default): `X-Forwarded-For`, `X-Forwarded-Proto` and `X-Forwarded-Host`.
  `Forwarded` is ignored completely.
- `forwarded`: the standard `Forwarded` header (RFC 7239). The `X-Forwarded-*` headers are ignored
  completely.

Set the one your proxy writes, and make sure the proxy **replaces or removes that header when a
client sends it**. Most proxies (nginx, IIS ARR, Traefik, HAProxy) pass headers they do not write
through unchanged, and many append to a forwarding header instead of replacing it. Kalzit copes
with appending (see below), but a header the proxy neither writes nor removes is the client's to
fill: with the wrong setting, a client could choose its own address, which sign-in limits, IP
allow lists and the audit log rely on.

- **Several proxies.** Kalzit reads the list from the right: each entry counts while the proxy
  that wrote it is trusted. The client is the first address that is not in
  `security.trusted_proxies`; entries a client put in front are never read. With `Forwarded`,
  scheme and host come from the element of the first untrusted address. With `X-Forwarded-Proto`
  and `X-Forwarded-Host`, only the last value counts, the one the proxy next to Kalzit set; values
  in front of it are never matched to addresses, because a proxy that appends to
  `X-Forwarded-For` but not to these headers would let a client's own values line up. List every
  proxy of yours in the chain.
- **`X-Forwarded-Proto` and `X-Forwarded-Host`.** The proxy next to Kalzit **must set both
  headers on every request and overwrite** whatever the client sent, with the scheme and the host
  the client used (nginx: `proxy_set_header X-Forwarded-Proto $scheme;` and
  `proxy_set_header X-Forwarded-Host $host;`), not pass them through. Instead of setting
  `X-Forwarded-Host`, the proxy may remove it and pass the `Host` header through unchanged. Kalzit
  takes a trusted
  proxy's word for both: the scheme decides whether session cookies are marked `Secure` and
  whether the request counts as HTTPS; the host is used for the cross-origin check when
  `server.public_url` is not set, for links in mails and for sign-in redirects. Check your
  proxy's documentation; one that only adds a header when it is missing is not enough. A proxy
  that passes a client's header through unchanged lets the client claim HTTPS or another host. A
  forwarded host that is not a plain `host` or `host:port` is ignored, and the `Host` header
  counts instead.
- **`Forwarded` values.** Quoted values, ports (`for="203.0.113.5:4711"`,
  `for="[2001:db8::7]:443"`) and several header lines are understood. A request without the
  header counts as the proxy's own (a health check). A request whose header does not lead to a
  client address is refused with `400` and a warning in the log (once a minute per proxy, with the
  number of refused requests): an entry of a trusted proxy that
  does not parse, lacks `for` or names no address (`for=unknown`, an obfuscated name such as
  `for=_proxy1`). Counted as the proxy instead, it would share the sign-in and rate limits of
  everyone behind it.

Example for nginx with `security.forwarded_headers = "forwarded"`, replacing whatever the client
sent: `proxy_set_header Forwarded "for=\"$remote_addr\";proto=$scheme;host=$host";`. With the
default, `proxy_set_header X-Forwarded-For $remote_addr;` replaces the client's value
(`$proxy_add_x_forwarded_for` appends to it, which works as well).

## Before you turn ACME on

1. **Names in DNS.** Every name the certificate is for must resolve to this server from the
   internet (for an internal CA: from the CA).
2. **Listeners.** In `kalzit.toml`:

   ```toml
   [server]
   http_addr = "0.0.0.0:80"
   https_addr = "0.0.0.0:443"
   public_url = "https://kalzit.example.com"
   ```

   Ports below 1024 need the right to bind them; the deb and rpm service has it
   ([Installation](installation.md#debian-ubuntu-fedora-rhel-deb-and-rpm)). Behind a router or a
   container port mapping, forward 80 and 443 from outside to the ports Kalzit listens on.
3. **No certificate files.** `tls.cert_file` and `tls.key_file` must not be set; files always win.

## Set it up

As a server administrator, open **Administration** (Verwaltung) > **Server** > **Network and HTTPS**
(Netzwerk und HTTPS). Below the addresses are two cards: the certificate in use, and
**Automatic certificates (ACME)** (Automatische Zertifikate). The fields depend on each other, so
they apply only with **Save** (Speichern), never one by one:

| Field | What it does |
|---|---|
| Order certificates automatically | Turns ACME on or off. Off, the last certificate stays in use until it expires |
| Certificate authority | **Let's Encrypt**; **Let's Encrypt staging** (Test) for trying the setup, with generous limits but certificates no browser trusts; or **Other** |
| ACME address | Only for Other: the `https://` address of the CA's ACME directory, for example `https://ca.internal.example/acme/acme/directory` for step-ca |
| CA certificate | Only for Other, optional: the PEM certificate of an internal CA, trusted for that address in addition to the system's certificates |
| Names | One per line, up to 100. Wildcards (`*.example.com`) need DNS validation, which Kalzit does not offer |
| Contact email | Optional; the CA writes here before a certificate expires or when something is wrong |
| Validation | **HTTP-01**: the CA fetches a token from `http://<name>/.well-known/acme-challenge/` on port 80, answered by Kalzit's HTTP listener even when it redirects everything else to HTTPS. **TLS-ALPN-01**: the CA connects to port 443 and Kalzit's HTTPS listener answers; no port 80 needed |
| Accept the terms of service | Required: the CA issues certificates only when its terms are accepted |

**Test connection** (Verbindung testen) checks without saving: the ACME address answers as an
ACME directory, every name resolves, and it links the CA's terms. It warns when the listener of
the chosen validation is not on the port the CA connects to (80 or 443), which is fine when a
router forwards that port. **Save** runs the same checks; the first problem is shown at its
field. Start with **Let's Encrypt staging** until a certificate is issued, then switch to Let's
Encrypt: the staging limits are much higher, and a failed attempt does not count against the
production limits.

## Ordering and renewal

After a save, Kalzit orders a certificate in the background when none matches the settings
(other names, another CA). The card **HTTPS certificate** shows its state, the names, the
issuer, until when it is valid and when it will be renewed. The new certificate is served from
the next connection on, without a restart.

Kalzit renews once two thirds of the lifetime have passed: 30 days before the end of a 90-day
certificate. A failed attempt is retried after 5 minutes, then 15 minutes, 1, 3 and 6 hours, then
every 12 hours, so the CA's rate limits are respected; the card shows the reason and the next
attempt. **Renew now** (Jetzt erneuern) orders at once, for example after the certificate was
revoked. It is refused during the pause after a failed attempt (change the settings to try again
sooner) and while the certificate in use is younger than a third of its lifetime and matches the
settings, because every certificate counts against the CA's limits. A certificate that was issued
but could not be stored stays in use, the card shows why, and storing is tried again after a pause;
renewal goes on when it is due.

ACME cannot be turned off while HTTPS has no certificate files: Kalzit would not start HTTPS
again. Set `tls.cert_file` and `tls.key_file`, or remove `server.https_addr`, first.

Every save of the settings (`tls.acme_changed`), every certificate issued
(`tls.certificate_issued`) and every failed attempt (`tls.certificate_failed`, with the reason)
is in the server's audit log (**Administration** > **Server** > **Audit log**). A renewal you start
yourself is recorded as `tls.certificate_requested`.

## Storage and the secrets key

The ACME account key and the certificate with its private key are stored in the data folder's
`acme` folder, encrypted with the secrets key like data source passwords
([Installation](installation.md#secrets-key)). `kalzit secrets rotate` re-encrypts them with the
database. A backup of the data folder therefore needs the secrets key to restore the
certificate; without it, Kalzit simply orders a new one. Staging and production keep separate
accounts.

## When it does not work

| What you see | What to check |
|---|---|
| "does not resolve" | The name's DNS record; the check uses this server's resolver |
| "could not validate the names" with *Connection refused* or *Timeout* | Port 80 (HTTP-01) or 443 (TLS-ALPN-01) is not reachable from the internet: firewall, router forwarding, or another program on the port |
| "could not validate the names" with *unauthorized* | The name points to another server, or a proxy in front answers `/.well-known/acme-challenge/` itself |
| "rate limit was reached" | Too many certificates or failures; wait for the next attempt, and use staging while trying |
| "Certificate files are set in kalzit.toml" | Remove `tls.cert_file` and `tls.key_file` and restart |
| The browser warns about a self-signed certificate | No certificate yet: see the card's state and last error |

With several Kalzit servers on one PostgreSQL database behind a load balancer, the leading server
orders and renews the certificate and every server serves it; HTTP-01 validations are answered
by whichever server the certificate authority reaches. Prefer HTTP-01 there: TLS-ALPN-01 needs
the balancer to pass port 443 through as plain TCP. See
[Several Kalzit servers](../operations/high-availability.md).
