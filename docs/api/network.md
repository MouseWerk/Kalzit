# Outbound connections

Network profiles say how Kalzit's own connections leave the server: its services (plugin
catalog, updates, ACME, AI providers, alerting, map images, backups, single sign-on), and data
sources and contact points that pick one. Board `Network086.dc.html`, handbook
[administration.md](../guide/administration.md#outbound-connections).

A profile is one of:

- `direct`: no proxy.
- `system`: the proxy the environment of the Kalzit service names: `HTTPS_PROXY`, else
  `ALL_PROXY`, else `HTTP_PROXY` (each also in lower case), with `NO_PROXY`; on Windows, when none
  is set, the machine's WinHTTP proxy (`netsh winhttp set proxy`). Read on each server of a
  cluster for itself. No PAC files.
- `manual`: one proxy, `http://`, `https://` or `socks5://` with host and port, its exceptions,
  a user name and password, extra root certificates, a pin of an `https://` proxy's certificate
  and a connect timeout (1 to 60 seconds, default 10).

Two profiles always exist. `direct` ("Direkt") cannot be changed and is open to every
organization. `standard` ("Standard") carries the outbound proxy of versions before 0.8.7: its
address, exceptions and user name are the settings `network.proxy_url`, `network.no_proxy` and
`network.proxy_username`, and its password stays where it was stored, so an update changes no
way out. Set through `KALZIT_SETTING_NETWORK_PROXY_*` or `kalzit.toml`, those settings lock it.

## How a request goes through a profile

Every target is resolved and checked by Kalzit first, through a proxy or not, with the rules of
data sources (no metadata address, the allow-list, not Kalzit itself). The proxy is then given
the checked address, never the name: plain `http://` requests through an `http://` proxy without
a pin carry the address in the request line and the name in `Host`; every other request opens a
tunnel (`CONNECT <address>` or SOCKS5 with the address) through a bridge on `127.0.0.1` that only
Kalzit can use, while the certificate is still checked against the name. A name whose answer
changes in between (DNS rebinding) therefore cannot lead the proxy elsewhere. A plain `http://`
target through an `https://` or pinned proxy is tunnelled too (`CONNECT <address>:80`), so a proxy
that allows `CONNECT` only to SSL ports (Squid's default) refuses it.

`resolveByProxy` hands the proxy the name instead, for networks where only the proxy resolves
names. Then Kalzit checks only what needs no lookup (address literals, the allow-list by name, the
exceptions), and the proxy must refuse private, loopback, link-local and metadata addresses
itself. Turning it on or off is audited on its own (`network.profile.resolve_by_proxy`).

The profile's certificates are trusted for the proxy (`https://`) and for every target reached
through it, for a proxy that inspects TLS. A profile has no "Don't verify certificate"; a pin
(`proxyPinSha256`) accepts exactly one proxy certificate instead. A data source's or contact
point's own "Don't verify certificate" never reaches the proxy: the TLS to an `https://` or
pinned proxy is always the bridge's, which verifies the proxy itself, so the switch applies only
to the target.

A profile that cannot be used (unknown, not released for the organization, a proxy address of
Kalzit itself, an error in `kalzit.toml`) fails the request; nothing goes out directly instead.

Each request leaves one debug line with the target `kalzit::net`: the service (`service`, such as
`datasource`, `alerting`, `ai`, `catalog`), the item (`item`: the data source, contact point or AI
provider id, empty for a service of its own), the profile, scheme and host, the way (`direct`,
`direct (exception)`, `proxy`, `tunnel`), the result and the time. No path, query or credentials.

## Routes

Each service has a route to a profile. Defaults: `oidc` goes `direct`, every other service
`standard`; `catalog` goes `direct` when `plugins.catalog_use_proxy` was turned off before 0.8.7.
An AI provider may have its own route `ai:<provider id>`; without one it takes the route of `ai`.
Mail (SMTP) and LDAP speak their own protocols and always go out directly.

Data sources and contact points carry their profile in their own settings (`networkProfile`):
none means directly for a data source and the route of `alerting` for a contact point. Only the
kinds in `sourceKinds` can go through a profile; kinds with a driver that connects by itself
refuse it (`settings.network_profile_unsupported`).

## Configuration

```toml
[[network.profile]]
id = "corp"
name = "Firmen-Proxy"
mode = "manual"                 # direct | system | manual
proxy = "http://proxy.corp.example:3128"
no_proxy = [".corp.example", "10.0.0.0/8"]
username = "kalzit"
password_env = "KALZIT_CORP_PROXY_PASSWORD"   # or password_file = "corp-proxy.pw"
ca_files = ["corp-root.pem"]
connect_timeout = "10s"
orgs = ["*"]                    # organization ids or names; "*" for all

[network.routes]
catalog = "corp"
"ai:local-ollama" = "direct"
```

`KALZIT_NETWORK_ROUTE_<KEY>` sets one route (`__` stands for `:`, so
`KALZIT_NETWORK_ROUTE_AI__LOCAL_OLLAMA=direct`). Profiles and routes from the file or the
environment win over stored ones and are shown locked.

## Server administrators

All routes below need a server administrator.

### `GET /admin/network`

`{ profiles, routes, services, system, sourceKinds }`. Each profile: `id`, `name`,
`description`, `mode`, `proxyUrl`, `resolveByProxy`, `noProxy`, `username`, `hasPassword` (a
password is stored for the current address), `passwordStale` (one is stored for another address
and is not sent), `caPem`, `proxyPinSha256`, `connectTimeoutSecs`, `shared` (`server`, `all`,
`some`), `orgs`, `origin` (`builtin`, `stored`, `file`), `locked`, `lockedBy`, `error`, `host`,
and `usage` (`routes`, `datasources`, `contactPoints`). Each route: `route`, `profile`, `origin`
(`stored`, `file`, `env`, `default`), `locked`, `lockedBy`. `system` is what the environment of
this server names for the mode `system` (`proxyUrl`, `noProxy`, `from`, `error`), or `null`.

### `POST /admin/network/test`

`{ profile, id?, target? }`: tests a profile as the form has it, before it is saved. `profile`
has the fields of a save; without a typed password the stored one of `id` is used (only for the
same proxy address). Steps: `system` (what the environment names), `connect`, `tls`, `sign-in`
(a SOCKS5 handshake, or a `CONNECT` to the proxy's own address whose `407` says the sign-in was
refused), and with `target` a `request` to that address through the profile. Answers
`{ ok, steps: [{ step, ok, ms, detail }], reason, message, proxyCertSha256 }`;
`proxyCertSha256` is the proxy's certificate for "Trust this certificate", also after a failed
check. Nothing of a test is remembered: a save runs the same steps itself (below). The
`target` must not be Kalzit itself (`network.target_kalzit`).

### `POST /admin/network/profiles`, `PUT /admin/network/profiles/{id}`

Body: `name`, `description`, `mode`, `proxyUrl`, `resolveByProxy`, `noProxy`, `username`,
`password` (left out: the stored one stays), `clearPassword`, `caPem`, `proxyPinSha256`,
`connectTimeoutSecs`. The server runs the proxy steps of the test (`connect`, `tls`,
`sign-in`) itself on every create, and on an update that changes the address, name resolution,
sign-in, certificates, pin, timeout or mode; nothing of an earlier test is remembered, so it
holds in a cluster and after a restart. Name, description and exceptions save without it. A
failed step refuses the save with `422 validation`, the step's `proxy.*` reason and `field`
`password` for a refused sign-in, `proxyUrl` for every other step; `params.proxyCertSha256`
carries the proxy's certificate when it could be read, for "Trust this certificate". The
settings of earlier versions that change `standard` (`network.proxy_url`, `network.proxy_username`
and `PUT /admin/network/proxy-password`) run the same check. `standard` writes its address, exceptions and user name to the
settings it keeps them in. Audited as `network.profile.created` and `network.profile.updated`
(never the password).

### `DELETE /admin/network/profiles/{id}`

Refused while a route, data source or contact point uses the profile (`network.profile_in_use`,
with the counts in `params`), and for `direct` and `standard`. Next to `error` the refusal carries
`current`: `{ routes, datasources: [{ id, name, orgId, orgName }], contactPoints: [...] }`, every
user by organization and name, so the dialog can link to each to switch it. Audited as `network.profile.deleted`.

### `PUT /admin/network/profiles/{id}/release`

`{ shared: "server" | "all" | "some", orgs? }`: who may pick the profile besides Kalzit's
services. Data sources and contact points of an organization that loses a profile stop
connecting until they pick another; they never go out another way. Audited as
`network.profile.released`.

### `PUT /admin/network/routes/{route}`, `DELETE /admin/network/routes/{route}`

`{ profile }` sets a route at once; `DELETE` brings the default back. Answers
`{ route, previousProfile, previousStored }`, which the UI's undo sends back. Audited as
`network.route.changed`.

## Organizations

### `GET /orgs/{orgId}/network/profiles`

Any member. The profiles released for the organization, `direct` always among them:
`{ profiles: [{ id, name, description, mode, host }], alertingDefault, sourceKinds }`.
`alertingDefault` is the id of the profile contact points without their own take (the UI names
`direct` and `standard` in its language), `alertingDefaultName` its name. No secret,
user name or certificate leaves.

## Reasons

| Reason | Code | When |
|---|---|---|
| `network.description_invalid` | `422 validation` on `description` | longer than 500 characters or control characters |
| `network.proxy_url_missing` | `422 validation` on `proxyUrl` | a manual profile without its proxy, or a password without an address |
| `network.proxy_url_unused` | `422 validation` on `proxyUrl` | an address on a `direct` or `system` profile |
| `network.proxy_url_invalid` | `422 validation` on `proxyUrl` | not `http://`, `https://` or `socks5://` with host and port only, or a metadata address |
| `network.proxy_url_own` | `422 validation` on `proxyUrl` | the address is one of Kalzit's own listeners or its database server, by name or address |
| `network.exceptions_too_many` | `422 validation` on `noProxy` | more than 500 exceptions |
| `network.exception_invalid` | `422 validation` on `noProxy` | not a host name, `.domain`, `*.domain`, address, network, `<local>` (every name without a dot) or `*` |
| `network.username_invalid` | `422 validation` on `username` | longer than 256 characters or control characters |
| `network.password_invalid` | `422 validation` on `password` | longer than 1024 characters or control characters |
| `network.ca_invalid` | `422 validation` on `caPem` | not PEM certificates, or larger than 256 KiB |
| `network.pin_invalid` | `422 validation` on `proxyPinSha256` | not 64 hex digits |
| `network.pin_needs_https` | `422 validation` on `proxyPinSha256` | a pin for a proxy that is not `https://` |
| `network.timeout_invalid` | `422 validation` on `connectTimeoutSecs` | outside 1 to 60 seconds |
| `network.target_invalid` | `422 validation` on `target` | the test's address is not a URL |
| `network.target_kalzit` | in a test's `reason` | the test's address is one of Kalzit's own listeners |
| `network.system_unreadable` | in a test's `reason` | the environment names a proxy Kalzit cannot read |
| `network.profile_name_taken` | `409 conflict` on `name` | another profile has the name |
| `network.profile_builtin` | `409 conflict` | changing `direct`, or deleting `direct` or `standard` |
| `network.profile_locked` | `409 conflict` | the profile comes from `kalzit.toml` or the environment (`lockedBy`) |
| `network.profile_in_use` | `409 conflict` | deleting a profile that a route, data source or contact point uses (`routes`, `datasources`, `contactPoints`) |
| `network.orgs_missing` | `422 validation` on `orgs` | `shared: some` without organizations |
| `network.org_unknown` | `422 validation` on `orgs` | an organization that does not exist |
| `network.route_locked` | `409 conflict` | the route comes from `kalzit.toml` or the environment (`lockedBy`) |
| `network.profile_unknown` | `422 validation` on `profile` | a route to a profile that does not exist |
| `network.profile_not_shared` | `422 validation` on `networkProfile` | a data source or contact point names a profile not released for its organization (`profile`) |
| `network.profile_unavailable` | `502 network_profile_unavailable`, or in a test, query or delivery | the profile cannot be used: unknown, no longer released, a proxy address of Kalzit itself, an error in `kalzit.toml` |
| `proxy.unreachable` | in a test, query or delivery | the proxy did not answer (refused, no route, timed out) |
| `proxy.unresolvable` | in a test, query or delivery | the proxy's name does not resolve |
| `proxy.metadata` | in a test, query or delivery | the proxy resolves to a link-local or cloud metadata address |
| `proxy.timeout` | in a test, query or delivery | the proxy took longer than the connect timeout |
| `proxy.tls` | in a test, query or delivery | TLS to the `https://` proxy failed: unknown certificate authority, wrong name, or not the pinned certificate |
| `proxy.auth_refused` | in a test, query or delivery | the proxy refused the sign-in (`407`, or SOCKS5 user and password) |
| `proxy.refused` | in a query or delivery | the proxy refused the tunnel to the target (its own rules) |
| `proxy.not_http` | in a test, query or delivery | the address does not answer as an HTTP proxy |
| `proxy.not_socks` | in a test, query or delivery | the address does not answer as a SOCKS5 proxy |
| `proxy.bad_answer` | in a test, query or delivery | the proxy's answer could not be read |
| `proxy.connection_lost` | in a test, query or delivery | the connection to the proxy broke |
