English | [Deutsch](de/administration.md)

# Administration (Verwaltung)

Organizations, members, teams, roles, the audit log, server settings and updates. Sections appear
only to those who may open them. API: [access](../api/access.md),
[settings and dashboards](../api/settings-dashboards.md) and [updates](../api/updates.md).

**Administration** in the **Organization** group of the sidebar has two levels: **Organization**
(for the organization you work in, `/admin/org/<section>`) and **Server** (for server admins,
`/admin/server/<section>`). Your own settings are under **Account** (`/account/<section>`), which
opens from the account menu at the bottom of the sidebar.

- Organization: **Members**, **Teams**, **Roles**, **Service accounts**, **General**, **Sharing**,
  **Alerting**, **Reports**, **AI**, **Graph**, **Plugins**, **Apps**, **Shares**
  ([Sharing](sharing.md)), **Provisioning** ([Provisioning as code](provisioning.md)), **Audit
  log** and **Usage**.
- Server: **Users**, **Organizations**, the server settings (see [Settings](#settings)),
  **Updates**, **Instances** ([several servers](../operations/high-availability.md)), **Audit log**,
  **Usage**, **Export and import** and **About Kalzit**.

## Your account

Open your name at the bottom of the sidebar, then **Your account** (it opens **Account** >
**Profile and language**):

- **Profile**: your name; the email address is changed by a server admin.
- **Password**: **Current password**, **New password**, **Repeat new password**. Changing it signs
  you out everywhere else.
- **Sessions**: browsers where you are signed in, **End this session** and **Sign out everywhere
  else...**.
- **Your permissions**: what your role allows in the current organization.
- **Your teams**: the teams you belong to in the current organization, with your role in each
  (member or team admin). Read-only; admins and team admins manage teams.
- **Your organizations**: the organizations you belong to; **Leave…** takes you out of one.
- **Preferences**: **Language**, **Theme** (mode System, Light, Dark or High contrast, with a
  light variant Light, Paper or Calcite and a dark variant Dark, Graphite or Night), **Time zone**
  (all times in Kalzit follow it), **Start dashboard**, **First day of the week**, **Regional
  format** and **Tips** (with **Show all tips again**). They apply at once, can be undone, and
  follow you to every browser.
- **Regional format** decides how dates and times are written, apart from the language: **Like the
  browser** (the default), **ISO 8601** (2026-12-05 14:30), **German** (05.12.2026), **English,
  UK** (05/12/2026) or **English, US** (12/05/2026). Every date and time follows it: chart hover
  and axes, tables, the graph time bar, lists, annotations and audit logs. Month and weekday names
  stay in your language, so the English interface can write 05.12.2026 or 2026-12-05. Left
  at **Default**, you get your organization's format.

![Your account: the sessions of the signed-in account and the permissions of your role](../screenshots/account.png)

## Organizations

A server can hold several organizations. Server admins create and rename them under
**Administration** > **Server** > **Organizations** (**New organization…**, with a first owner who manages it).
The list searches, filters (**Mine**, **Near the quota**, **In the trash**) and sorts. Each
organization opens to an overview with the tabs **Members**, **Teams**, **Roles**, **Settings**,
**Quotas** and **Audit log**. The organization card at the top of the sidebar switches between the
organizations you belong to.

Server admins work in every organization with full access without joining it, once their session
has a confirmed second factor: **All organizations** in the organization card opens any of them,
a band says when you are not a member there, and what you do there is in that organization's
audit log, marked as done by a server admin.

Owners and server admins can delete an organization: type its name and confirm with your second
factor (without one, with your password). It rests in the trash for 30 days (**Administration** > **Server** >
**Rules for accounts**), where nobody reaches it; server admins restore it under **In the trash**.
Quotas for members, dashboards, data sources, service accounts and tokens are set under
**Administration** > **Server** > **Quotas** and per organization; an organization may only lower its own.

## Members

**Members** lists the people of the organization and their roles.

![Members: the people of the organization with role, team, sign-in method, second factor and last activity](../screenshots/admin-members.png)

- **Invite** invites people by email address, with a role and, if you may change teams, a team
  (see "Invitations" below). Needs the `users:invite` permission (admins and owners).
- **Add member...** adds an existing account by email address and role. The person needs an
  account on this server; a server admin creates accounts under **Users**.
- Change a role in the list; **Remove...** takes a member out of the organization (their account
  stays and they lose access at once).
- An organization always keeps at least one owner. You can only give a role, change or remove a
  member whose permissions you hold yourself.
- The menu of a member (**More for ...**) has **Send password link**: the member gets the same
  mail as with **Forgot password?**. It needs a mail server.
- The list shows where each membership comes from (an invitation, added by hand, SCIM or a group
  of a sign-in provider) and marks server admins and technical accounts (**Technical**). **With
  removed people** lists people removed by hand who are still in a provider's group, with
  **Readmit**.
- Editors read the member list and the teams on read-only pages of their own; viewers see the teams
  and the names of members in their own teams.

### Invitations

**Invite** takes one or several email addresses (separated by comma, space or Enter), a role and
an optional team. Each invitation link works for seven days and once.

- With a mail server (Administration > Server > Email), Kalzit sends each person a mail in their language (or the
  server's default language) with the link; nothing in it tracks the reader.
- Without a mail server, **Invitation created** shows each link to pass on yourself, for example
  in a chat.
- **Open invitations** above the members shows every invitation that is not accepted yet: role
  and team, who invited, until when it is valid and how its mail went (**Delivered**, or
  **Refused** with the mail server's answer). **Copy link** copies a pending link again; **Send
  again** makes a new link (the old one stops working) and starts the seven days again;
  **Revoke** withdraws it. Expired invitations can be invited again or removed.
- Links point to the server's public address (`server.public_url` in `kalzit.toml` or
  `KALZIT_SERVER_PUBLIC_URL`); without it Kalzit makes no links and says so.
- Every invitation, resend, revoke, copied link, refused mail and acceptance is in the audit log;
  links themselves never are.

## Teams

**Teams** are groups of members that receive roles and access together.

- **New team...**, rename and delete. A team member is a **Member** or a **Team admin** (who can add
  and remove members of that team).
- A team's page has **Open team space** and a **Settings** card: name, **Contact email**, and a
  **Start dashboard** and **Time zone** for members who chose none themselves.
- **Team roles**: every member gets the permissions of these roles on top of their own
  (at most 20; never the owner role).
- Teams can be given access to folders, dashboards and data sources like individual users.
- A team can own **team spaces**, folders and dashboards (see
  [Dashboards](dashboards.md#team-spaces-and-team-ownership)). Adding members to such a team is for
  its team admins and admins; an admin doing it is recorded in the audit log.
- Deleting a team asks who takes over what it owns: another team, or the organization. Handed to
  the organization, team-only content stays hidden from everyone but admins and grants, until an
  admin decides otherwise.

## Roles and permissions

**Roles** are sets of permissions. The built-in roles cannot be changed:

| Role | Can |
|---|---|
| Viewer | Open dashboards, folders and saved analyses and see their data through the stored queries; see alert states and teams |
| Editor | Everything a viewer can, plus create, change, delete and share dashboards, manage folders, run own queries in Explore and read data sources, save analyses, export data, annotate, write alert rules and silences, create reports, see members |
| Admin | Everything except deleting the organization and letting API tokens change rights (`rights:automate`) |
| Owner | Everything |

Custom roles (**New role**) combine permissions as you need them, grouped as Dashboards and folders,
Data sources and analyses, Alerting, Reports, People and roles, Organization and Other. Examples of
permissions: `dashboards:read`, `dashboards:write`, `dashboards:share`, `folders:permissions`,
`datasources:query`, `datasources:write`, `data:export`, `annotations:write`, `audit:read`,
`settings:write`. You can only give permissions you hold yourself, and the owner-only permissions
cannot be part of a custom role. A role that is still given to members cannot be deleted.

Beyond roles, **Access...** on a folder, dashboard or data source gives users, teams or roles
**Can view / Can edit / Can manage** (data sources: **Can query / Can edit / Can manage**). A
folder marked **Restricted** hides itself and everything in it from everyone without access; the
nearest restricted folder above a resource decides. For everyone else it does not exist ("not
found").

Every request is checked on the server for every resource.

## Service accounts

**Service accounts** are accounts for scripts and other systems, each with a role in this
organization (never the owner role). **Create service account**, then **Create token**: a token
is shown once, expires after 90 days unless you choose 1 to 365 days, and can be limited to
**Allowed IPs**. **Lock** stops all tokens of a service account at once; **Revoke** ends one
token. A token changes members, roles, teams, access and invitations only when the service
account's role holds the permission to automate rights (`rights:automate`, owners by default).
The page needs `serviceaccounts:write` (admins and owners). Tokens are used by
[provisioning](provisioning.md), the [TypeScript SDK](sdk-typescript.md) and the
[Go SDK](sdk-go.md).

## Audit log

**Audit log** answers who changed what and when in the organization: sign-ins, changes to
dashboards, folders, data sources, members, roles, settings, exports and more. Filter by **Person**,
**Action** or area and a date range; page with **Newer** and **Older**. Events about restricted
folders you cannot see are left out. Events are deleted after the retention time (365 days by
default, setting `audit.retention_days`). Server admins also have a server-wide audit log under
**Server**.

**Export...** under the list saves every event that matches the filters, not only the page you
see, as **CSV** (for Excel and other spreadsheets, with German or English separators) or
**JSON**. Times are in UTC; text that a spreadsheet would read as a formula gets a leading `'`.
Exporting needs the same right as reading the log, and each export is recorded in the log itself
(**Audit log exported**, with the format, the filters and the number of events). One file holds
at most 100,000 events; for more, choose a shorter date range or a filter.

## Usage

**Administration** > **Organization** > **Usage** (**Verwaltung** > **Organisation** > **Nutzung**) shows how your organization uses
Kalzit, for the last 24 hours, 7, 30 or 90 days:

- **Totals of the period**: dashboard views, panel runs (loads and live refreshes), data source
  queries, the share of failed queries and of answers from the query cache, and a **Trend** per hour
  or day.
- **Most viewed dashboards**, **Slowest panels** (median and 95th percentile of their run time),
  **Panels with errors** (by the share of failed runs) and **Data sources** with their queries,
  errors (timeouts, refused, source errors), run times and cache hit rate. Each dashboard, panel
  and data source links to itself.
- **Unused dashboards**: dashboards nobody opened in the last 30 or 90 days, never opened ones
  first.

Organization admins and owners (anyone with the audit log permission) find it in the
organization's sections and see their organization. Server admins find it under **Server** and
choose one organization or **All organizations**; rows of another organization than the current
one name it and do not link. Viewers and editors do not see the page.

**Privacy**: Kalzit counts per dashboard, panel and data source and per hour only, never per
person. It stores no user, session or address for these counts, so nobody, server admins
included, can tell from them who opened or queried what. Counts are kept for 90 days by default.
Under **Administration** > **Server** > **Storage and retention** server admins turn **Record usage** off (at once,
with undo) and set **Usage retention (days)** (1 to 90). Details:
[usage insights API](../api/usage.md).

## Users (server admins)

**Administration** > **Server** > **Users** lists every account on the server: create users, rename, set a
password, make a user a server admin, **Lock** and unlock (a locked user is signed out and cannot
sign in). The last server admin and the last owner who can sign in are protected.

The list searches and filters (**Server admins**, **Locked**, **Without organization**,
**Inactive for 90 days**, sign-in by password or a provider) and shows each account's
organizations, last activity, sign-in and second factor. Each account has a page with its
organizations and sessions: add it to an organization, end its sessions, change its email address
(the person confirms the new one through a link valid for 24 hours; until then the old one
applies), mark it as a **Technical account**, or **Delete account** (type its email address and
choose who takes over its content in each organization). Making someone a server admin, creating
a server admin and setting another person's password ask for your second factor, confirmed within
the last 10 minutes. New accounts made by a server admin join the organization and role set under
**Administration** > **Server** > **Rules for accounts**.

## Settings

The settings are sections of **Administration** (for the **Server** and your **Organization**)
and of **Account** (personal), with a **Search settings** box that finds a setting by its German
or English name, description or key and jumps to it; every section and setting has its own
address.

- Changes apply at once and can be undone.
- Values from `kalzit.toml` or the environment show as **locked** with their source: the control
  is turned off, a line with a lock says where the value is set, and there is nothing to undo.
  Listener addresses, TLS, trusted reverse proxies, sessions, sign-in limits and log settings are
  read-only here (the outbound proxy is not): they are set in `kalzit.toml` or the environment
  only, so a wrong value can never lock you out.
- A long value in a list (a time zone, for example) ends in "..." when the list is closed; point
  at it to read it whole.
- **Administration** > **Server**: Sign-in (OpenID Connect, SAML, LDAP, password sign-in and the
  second factor), Registration, Sessions and security, Rules for accounts, General, Appearance and
  brand, Network and HTTPS, Outbound connections ([HTTPS](https.md),
  [reverse proxy](reverse-proxy.md)), CORS, Email, Data sources and targets, Graph, Map, Sharing,
  Alerting, Reports, AI ([AI](ai.md)), Plugins ([Plugins](plugins.md)), Storage and retention,
  Quotas, Backups ([Backup and restore](backup.md)), Updates, Export and import and About Kalzit.
  **Administration** > **Organization**: General, Sharing, Alerting, Reports, AI, Graph, Plugins
  and Apps. **Account**: Profile and language, Sign-in and security
  ([Sign-in and security](account-security.md)), Keyboard shortcuts and My shares.

![Administration > Server > Appearance and brand](../screenshots/settings-dark.png)

### Email (mail server)

**Administration** > **Server** > **Email** (Verwaltung > Server > E-Mail) sets the mail server Kalzit sends invitations and
password links with. Without one, invitations appear as links to copy and admins set passwords
under **Users**.

- **Set up mail server**, then enter **Server** (host and port), **Encryption** (STARTTLS, usually
  port 587, TLS, usually port 465, or **No encryption**, usually port 25), **User** and
  **Password** if the server wants a sign-in, **Sender name**, **Sender address** and optionally
  **Reply to**.
- **No encryption** is plain SMTP, for example to an internal mail relay in your network; Kalzit
  never switches to STARTTLS there. Mails and the server address travel unencrypted, and so does
  the password when you enter a user, which the page says next to the choice. Use it only for a
  trusted relay in your own network.
- The fields depend on each other, so they are saved together: **Send test mail** sends one mail
  with the values in the form and shows what the server answered, how long it took, the TLS
  version and until when its certificate is valid. **Save** waits for a successful test mail with
  these values, then checks the connection and sign-in once more; a problem is shown at its field
  (for example "535: sign-in refused" at Password, or "port 465 speaks TLS directly" at Port).
  Until then the previous settings apply.
- The password is stored encrypted with the secrets key and never shown again; leave the field
  empty to keep it. Changing the server or user needs the password again.
- The mail server is a target like a data source: the allowed targets apply, and metadata
  addresses and Kalzit's own address and database are refused. With STARTTLS or TLS, credentials
  only go over TLS, and the server's certificate must be trusted by the computer Kalzit runs on.
- `[smtp]` in `kalzit.toml` or `KALZIT_SMTP_HOST`, `KALZIT_SMTP_PORT`, `KALZIT_SMTP_SECURITY`,
  `KALZIT_SMTP_USERNAME`, `KALZIT_SMTP_PASSWORD`, `KALZIT_SMTP_FROM_NAME`,
  `KALZIT_SMTP_FROM_ADDRESS` and `KALZIT_SMTP_REPLY_TO` set the mail server instead; then the page
  shows it read-only with its source, and the test mail still works. Give the password in the
  environment rather than the file. `security = "none"` there is the same plain SMTP as **No
  encryption** on the page.
- **Remove mail server** goes back to links to copy. Every change is in the audit log.

### Appearance and brand

Through checked options, never custom CSS: **Default mode** with a default light and dark
variant, **Accent color** (eight checked
colors, or **Custom...** as `#rrggbb` when its contrast is high enough: 3:1 against the light and
the dark page and 4.5:1 for the label), **Product name**, **Logo** (PNG, JPEG or WebP, at most 256
KiB; in the sidebar, on the sign-in page and as the browser tab icon; upload, replace and remove
can be undone), density (Compact, Balanced, Comfortable), font size, start page, time zone and
first day of the week and regional format, with a live preview. An organization can set its own
accent, density, font size, start page, time zone, week start and regional format or follow the
server (**Like the server**); only organization admins change it, and each person may still choose
their own format on the account page.

The **Sign-in page** can show your own **Welcome text** (up to 280 characters) and a **Notice**
(up to 2000), with bold, italic and links.

On screens from 1024 px wide, a panel stands next to the sign-in form. It shows a picture: a
calcite crystal with the lines of a table, a document and a graph, which are faint behind the
crystal and clear and double inside it, the way calcite shows what lies behind it twice. The
picture is drawn in the text color of the theme, stands still, and is part of Kalzit itself, so
nothing is loaded from elsewhere. After a successful sign-in a light runs over the crystal's edges
once; with reduced motion set in the operating system, nothing moves. **Picture next to the
sign-in form** turns the picture off; the panel then stays a plain surface with your notice or
the line about the product. The change applies at once and can be undone. On a server with its
own product name or logo the picture is drawn fainter. Narrow screens, the high-contrast theme and
the forced colors of the operating system never show it.

### Outbound connections

**Outbound connections** (under the server's basics, after **Network and HTTPS**) sets the proxies
Kalzit uses to reach the network. Kalzit needs no proxy: **Direct** is enough for everything, and
nothing on this page is required to work offline.

**Profiles.** A profile says how a connection leaves the server:

- **Direct**: no proxy. Built in and fixed; data sources and sign-in with OpenID Connect use it
  unless you change that.
- **Standard**: built in; it holds the proxy of earlier versions and is what Kalzit's own services
  use: the plugin catalog and its packages, update checks and downloads, Let's Encrypt (ACME), the
  AI providers, alert webhooks, Slack, Teams and Jira, map images and backups to S3.
- Your own profiles, each with a **Mode**: **Direct**, **System** (the proxy the Kalzit service
  finds in its environment, `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY` and `NO_PROXY`; on Windows,
  when they are empty, the machine's WinHTTP proxy) or **Manual** with one proxy address:
  `http://`, `https://` or `socks5://` with host and port. A second proxy is a second profile.

Each profile has **Exceptions** (hosts, `.domain`, addresses and networks reached directly;
`<local>` is every name without a dot, as in Windows' proxy settings; `*` means the profile never
uses its proxy), a **Connect timeout** (1 to 60 s, default 10 s), a user
and password for the proxy (stored encrypted, never shown again and used only with the address it
was set for), **Additional root certificates** for a proxy that inspects TLS and re-signs, and for
an `https://` proxy a **fingerprint** instead of a CA. With `http://` or `socks5://` the user and
password travel to the proxy unencrypted (the page says so); use `https://` when you do not trust
the network in between.

**Test and save.** The fields of a profile depend on each other, so a profile is saved once,
with one **Save**. **Test** shows each step with its time: connection, TLS to the proxy and the
sign-in. An optional **Target** fetches one address through the profile (never Kalzit itself);
when only the target fails, you can still save. Without a target the test makes no call to the
internet. Every save of new connection values runs the same steps on the server again, so what is
stored has always just passed; a failed step names its field. Name, description and exceptions
save without it. When the proxy's certificate is not trusted, **Trust this certificate…** keeps
its fingerprint. A profile in use cannot be deleted; the
dialog names what uses it.

**Routing.** One row per Kalzit service picks its profile; a change applies at once, with Undo,
and requests already running keep their way. An AI provider can have its own route. Email (SMTP)
and LDAP always go directly. Routes and profiles from `kalzit.toml` (`[[network.profile]]`,
`[network.routes]`) or `KALZIT_NETWORK_ROUTE_<SERVICE>` stand locked with their source.

**Data sources and contact points.** A source picks its profile under **Connect via** in its
connection; the default is Direct. Every source over HTTP can use a profile, and Redis and
ClickHouse (native) through SOCKS5 or HTTP CONNECT; kinds with their own driver (PostgreSQL,
MySQL, SQL Server, Oracle, MongoDB, Neo4j and Memgraph, Gremlin) show the field turned off with the
reason. A webhook, Slack, Teams or Jira contact point follows Alerting unless it picks a profile.
Organizations pick only among the profiles a server administrator shared with them (**Share with
organizations**: server only, all, or selected); they never see the proxy's user or password.

**How a request goes out.** Kalzit resolves and checks every target itself (never a metadata
address, never Kalzit itself or its database, the allowed targets of data sources), then sends
the proxy to the **checked address**: `CONNECT 203.0.113.7:443` or SOCKS5 with the address, and
for plain http the address in the request line with the name in `Host`. TLS is then checked
against the name. A name whose answer changes between the check and the connection (DNS
rebinding) cannot reach another address this way. Through an `https://` or pinned proxy a plain
http target is tunnelled too (`CONNECT 203.0.113.7:80`), so a proxy that allows `CONNECT` only to
SSL ports (Squid's default) refuses it. The proxy itself may stand in a private network, but never
be Kalzit's own listener or the server of its own database.

**Resolve names: Proxy.** For networks without their own DNS, where only the proxy resolves
names, a profile can let the proxy resolve them. Kalzit then checks only the name (address
literals, allowed targets by name, exceptions) and gives it to the proxy, so **the proxy must
refuse private (RFC 1918), loopback, link-local and cloud metadata addresses, and the Kalzit
server's own addresses, itself**. The switch is recorded in the audit log. For squid, for example:

```
acl to_private dst 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 127.0.0.0/8 169.254.0.0/16 100.64.0.0/10 ::1 fc00::/7 fe80::/10
acl kalzit dst 203.0.113.10
http_access deny to_private
http_access deny CONNECT to_private
http_access deny CONNECT kalzit
```

A proxy that allows targets by name only sees an address while Kalzit resolves; allow those
targets by address, or use **Resolve names: Proxy** for that profile.

Details: [network profiles](../api/network.md).

### Map

**Map** sets the source of map images for every map on the server: the map panel and graphs laid
out as **Map**. It is off after installation; then maps draw their places on country and region
outlines that ship with Kalzit, and nothing is asked of a map service. Switching it on opens one
form: **Address of the map images** (an `https://` address with `{z}`, `{x}` and `{y}`, and
`{key}` where the service wants an access key; plain `http` only to this computer),
**Attribution** (required, shown on every map), **Highest zoom level**, an optional **Access
key** (stored encrypted, never sent to a browser), and the size and duration of the cache.
**Test map images** loads one picture; **Save** tests again and stores only when that picture
loaded. Switching off applies at once, with undo, and empties the cache.

Browsers only ever ask Kalzit (`/api/map/tiles/{z}/{x}/{y}`), with a session or a working public
link that shows a map; the Kalzit server checks the numbers against the highest zoom level, takes
the picture from its cache or fetches it, through its route under [outbound connections](#outbound-connections) when one
is set, and limits how many pictures one person or one public link may make it fetch. When the
source fails, maps draw the outlines and say so, and this page shows the last failure. Details:
[map images](../api/map.md).

### Export and import settings

**Administration** > **Server** > **Export and import** (for organization admins without server
rights: **Administration** > **Organization** > **Export and import**) downloads the server's
settings, or those of one organization, as a JSON file; only settings you may change are exported and never secrets. **Import** shows every
change ("Will change", "Unchanged", "Locked", "Refused", "Unknown here") before anything is
applied, applies all of them together and can be undone.

### Data and retention settings

Under **Data sources and targets**: the allowed folders for SQLite and file sources, an optional
list of allowed targets, the query time limit (30 s), the row limit (100,000) and the query cache
with its memory limit and **Empty cache** ([Performance and caching](performance.md)). Under **Storage
and retention**: the audit log retention, how many dashboard versions are kept (100; 0 keeps
every version), how many days deleted data sources stay in the trash (30; fewer days apply only
to sources deleted afterwards, more days also to those already in the trash), whether usage is
recorded and for how long ([Usage](#usage)), and the plugin folder, read-only there because it
is set in `kalzit.toml` ([Plugins](plugins.md#plugin-folder)). Settings can also come from `KALZIT_SETTING_<KEY>` variables; every key is listed
in [settings and dashboards](../api/settings-dashboards.md#settings).

## Updates

**Administration** > **Server** > **Updates** (server admins). Kalzit installs only releases signed with its
built-in key; an older version, a changed file or a package for another platform is refused. The
full operator guide, including the release key, command line and recovery, is
[docs/operations/updates.md](../operations/updates.md).

![Updates](../screenshots/updates.png)

### Online

1. **Check now** (or **Check automatically**, daily, off by default; **Channel** Stable or
   Preview). A new version shows with its release notes, size and verified signature. Channel,
   daily check and maintenance window are set only here, apply at once and can be undone;
   the settings below on the same page keep the number of kept versions and the health
   timeout.
2. **Download**, then **Install now**, or plan it: **Plan for today ...** or **Plan for tomorrow
   ...** starts in the **Maintenance window** (02:00 to 04:00 unless you change it).
3. Kalzit backs up its database, replaces itself, restarts and checks that it is healthy. If it
   is not healthy within the timeout (60 s by default), it returns to the previous version and
   database on its own.

Online installation is automatic on Linux under systemd (when the service account may replace the
binary). Elsewhere, such as Windows, Kalzit downloads and verifies the release and shows the
command to run with Kalzit stopped (`kalzit update apply`); the next start checks itself and
returns on its own when it is not healthy. In a container, update the image.

### Offline

For servers without internet access: download the `.kalzit-update` package from the GitHub release
of `MouseWerk/Kalzit`, carry it over and drop it on the Updates page. It is verified (Ed25519
against the built-in key, the version must be newer) and then installed like an online update.

### Backups and rollback

- **Before the update** shows what is ready: a backup of the database (with its size), free disk
  space, and the number of active users who will see a short interruption. With PostgreSQL as
  Kalzit's own database, Kalzit makes no backup: use `pg_dump` and confirm it.
- **Backups** lists them, **Back up now** adds a manual one, each can be downloaded (the download
  is audited). Backups contain password hashes and encrypted secrets: keep downloads safe.
  Older backups are removed automatically.
- **History** lists every update with who started it, how long it took and how it ended
  (**Succeeded**, **Returned** or **Stopped, nothing changed**). **Return to this version** puts
  back a kept earlier version; if the database schema changed since, the backup taken when that
  version was left replaces the database and later changes are lost, which Kalzit asks about first.
  From the command line, `kalzit update rollback <version>` with Kalzit stopped.
- Back up the secrets key along with the database; see
  [Backup and restore](backup.md).
