# Shell API: search, stars, pins, recently viewed dashboards, preferences, about

What the app shell needs per user: the command palette's search, starred and recently viewed
dashboards for the start page, and personal preferences. Implemented in
`server/src/routes/{home,preferences}.rs`, stored by migrations 0008, 0011 (pins) and 0038 (tips). The conventions of
`docs/api/access.md` ("Conventions") apply: paths under `/api`, `Page<T>` lists with `limit` and
`cursor`, `422 validation` with `field`, unknown fields and query parameters refused.

## Who sees what

Every answer is decided by the caller's access at the time of the request (role, team roles and
grants, the rule of `authz::check_resource`):

- a dashboard needs `dashboards:read` on it, a folder `folders:read`, a data source
  `datasources:read` (a `query` grant includes reading);
- inside a restricted folder only grants there count, unless the caller holds
  `folders:permissions`;
- a grant on a dashboard alone shows that dashboard with `folderId: null` and an empty `path`;
  the folder above stays unnamed. `path` stops at the first folder the caller cannot see;
- trashed folders, dashboards and data sources are left out.

A star or view of a dashboard the caller can no longer see stays stored but is left out of every
answer; it comes back if access returns. Purging a dashboard deletes its stars and views.

## Search

`GET /orgs/{orgId}/search?q=&kind=&limit=&cursor=` (member) answers `200 Page<SearchHit>`.

```ts
interface SearchHit {
  kind: "dashboard" | "folder" | "datasource";
  id: string;
  title: string;
  folderId: string | null;   // where a dashboard or folder lives, as the caller sees it
  path: string[];            // folder names from the top down to that folder
  datasourceKind?: string;   // data sources only, such as "postgres"
  score: number;             // higher is a better match
}
```

- `q` (at most 100 characters, no control characters) matches when its letters appear in the
  title in that order, in any case (Unicode lower case). `%`, `_` and `\` are letters, not
  wildcards. Without `q`, everything the caller sees.
- Ranking: the whole title (1000), a prefix (900 minus the extra length), a substring at a word
  start (800 minus its position), any substring (700 minus its position), the letters in order
  (at most 599, more for adjacent letters and word starts, less for gaps). Ties: dashboards,
  folders, data sources, then title and id. The UI ranks its own entries (sections, actions) with
  the same rules (`ui/src/shell/fuzzy.ts`).
- `kind` limits to one kind; anything else is `validation` `kind`.
- At most 10,000 dashboards and 10,000 data sources are considered per request. Dashboards in
  folders hidden from the caller are left out by the database before that limit, so hidden content
  never takes the place of visible matches; folders are read in full. An organization with more
  matching dashboards, or more data sources, gets the best matches among the first 10,000 by id.

## Stars

| Method and path | Answer |
|---|---|
| `GET /orgs/{orgId}/stars` | `200 Page<DashboardEntry>`, by title |
| `GET /orgs/{orgId}/dashboards/{dashboardId}/star` | `200 { "starred": boolean }` |
| `PUT /orgs/{orgId}/dashboards/{dashboardId}/star` | `204` |
| `DELETE /orgs/{orgId}/dashboards/{dashboardId}/star` | `204` |

```ts
interface DashboardEntry {
  id: string;
  title: string;
  folderId: string | null;
  path: string[];
  at: number;   // when it was starred, or last opened, in Unix milliseconds
}
```

`GET` and `PUT` answer `404` for a dashboard the caller cannot read. `PUT` again changes nothing;
a dashboard in the trash is `409 conflict`; at most 1000 stars per user and organization
(`validation`). `DELETE` removes the caller's own star and answers `204` whether or not there was
one. Stars are personal and not audited.

## Pins

Dashboards pinned to the sidebar, per user and organization, in the user's own order.

| Method and path | Answer |
|---|---|
| `GET /orgs/{orgId}/pins` | `200 Page<DashboardEntry>` in the user's order, `at` when pinned; one page, `nextCursor` null |
| `PUT /orgs/{orgId}/dashboards/{dashboardId}/pin` | `204`, pinned at the end |
| `DELETE /orgs/{orgId}/dashboards/{dashboardId}/pin` | `204` |
| `PUT /orgs/{orgId}/pins` `{ "dashboardIds": string[] }` | `200 Page<DashboardEntry>` in the new order |

`PUT .../pin` answers `404` for a dashboard the caller cannot read and `409 conflict` for one in
the trash; pinning again changes nothing. At most 10 pins the caller can read
(`validation`); pins of dashboards they lost access to, or in the trash, are left out of every
answer and do not count, and come back in their place with the access (the list then shows the
first 10). `DELETE` removes the caller's own pin and answers `204` whether or not there was one.
The order body names every pin the caller sees exactly once (else `validation` `dashboardIds`);
hidden pins keep their place after them. Pins are personal and not audited.

## Recently viewed

| Method and path | Answer |
|---|---|
| `POST /orgs/{orgId}/dashboards/{dashboardId}/views` | `204` |
| `GET /orgs/{orgId}/recents` | `200 Page<DashboardEntry>`, last opened first |

The UI records a view when a dashboard page opens (no body needed). `404` for a dashboard the
caller cannot read. The newest 50 per user and organization are kept. Not audited.

## Preferences

For any signed-in user (`Authenticated`).

```ts
interface Preferences {
  language: "de" | "en" | null;                          // null: see below
  theme: "system" | "light" | "dark" | "contrast" | null; // the mode; null: see below
  themeLight: "light" | "paper" | "calcite" | null;       // light variant; null: see below
  themeDark: "dark" | "graphite" | "night" | null;        // dark variant; null: see below
  timeZone: string | null;                                // IANA name; null: the browser's
  weekStart: "monday" | "sunday" | "saturday" | null;     // null: Monday (ISO 8601)
  regionalFormat: "iso" | "de" | "en-GB" | "en-US" | null; // null: the organization's default
  startDashboard: { orgId: string; dashboardId: string; title: string } | null;
  showTips: boolean;                                      // false once the user turns tips off
  seenTips: string[];                                     // tip ids already shown, oldest first
  defaults: { language: string; theme: string; themeLight: string; themeDark: string };
  // appearance.default_language, default_theme, default_theme_light, default_theme_dark
}
```

| Method and path | Answer |
|---|---|
| `GET /me/preferences` | `200 Preferences` |
| `PATCH /me/preferences` | `200 Preferences` |

**`PATCH /me/preferences`**: each field absent keeps it, `null` resets it, a value sets it.
`startDashboard` is sent as `{ "orgId", "dashboardId" }` and must be a dashboard the user can
open, not in the trash; another organization's, a hidden or an unknown dashboard are refused
alike. `timeZone` is checked for the shape of an IANA name only (`Europe/Berlin`, `UTC`); the
browser knows the zones. A variant belongs to its side only (`themeLight` never takes a dark
variant). Errors: `validation` with `field` `language`, `theme`, `themeLight`, `themeDark`,
`timeZone`, `weekStart`, `regionalFormat`, `startDashboard`, `showTips` or `seenTips`. Audit
`user.preferences_updated` with the changed field names.

**Tips.** The UI shows small, dismissible tips (`ui/src/help/tips.ts`), each once. `showTips:
false` turns them all off, `null` turns them on again. `seenTips` in a `PATCH` lists the tips seen
since: they are added to the stored list (each once, at most 200 per request; ids are lower case,
up to 64 characters of `a-z 0-9 . - _`). The list keeps the newest 200; `seenTips: null` empties it,
so every tip shows again. Stored by migration 0038.

**Theme variants** (board Themes, migration 0055). The theme is the mode (`theme`) and one light
and one dark variant, both always kept: Light shows the light variant, Dark the dark one, System
switches between the two with the device, High contrast has no variants. A variant changes only
the neutral surfaces, text, lines, focus and the monochrome chart colors. `<html>` carries the
mode in `data-theme` and the variants in `data-light` and `data-dark`; `public/theme-boot.js`
sets all three from the browser's storage before the first paint. On the pages before sign-in it
takes the variants from `kalzit.defaultThemeLight` and `kalzit.defaultThemeDark` instead: the
server's default variants as last seen there, a cache that is never a preference.

**Language and theme in the browser.** The UI decides in this order, for the language, the mode
and each variant alike:

1. the user's preference, when the server holds one;
2. otherwise, for the language and the mode only, an explicit choice made in this browser on the
   sign-in or setup page, before signing in (the variants are chosen only in the account
   settings; the pages before sign-in show the server's default variants);
3. otherwise the server's default (`defaults`), so `appearance.default_language`,
   `appearance.default_theme`, `appearance.default_theme_light` and
   `appearance.default_theme_dark` apply to everyone who has chosen nothing.

What the browser merely applied (an earlier user's preferences, the browser's own language list)
is never a choice. A choice of step 2 is kept apart from the applied values, belongs to the first
account that signs in after it (or the one that made it), is saved as that account's preference
where it has none (one `PATCH`) and is then forgotten; signing out forgets it as well. So on a
shared browser one user's language or theme never becomes the next user's preference. When a
session ends, or another account signs in, the UI drops everything it cached for the previous
account (its preferences are also kept per account id), so nothing of it applies to the next one.
**Time zone and week start** apply to every time the UI shows or works with: lists, tables,
tooltips, chart axes, the time range of dashboards and Explore (`now/d`, `now/w` and typed times
are resolved on the wall clock of the chosen zone, also across a daylight saving change), and the
day filter of the audit log.
**Regional format** decides how those times are written, apart from the UI language: `iso`
(2026-12-05 14:30), `de` (05.12.2026), `en-GB` (05/12/2026) or `en-US` (12/5/2026). Left `null`,
the organization's `appearance.regional_format` applies (`GET /orgs/{orgId}/appearance`, where
`browser` is the browser's own format). The order of day, month and year, the separators and the
clock come from the format; month and weekday names stay in the UI language. Numbers keep the UI
language.
A start dashboard that was trashed, purged or is no longer readable answers `null` without being
removed. The UI opens it when the user enters Kalzit at `/`; the start page stays reachable from
the navigation.

## About

`GET /about` (any signed-in user) answers what Settings, About shows about this server. Everyone
gets `version` (the crate version, such as "0.1.0") and `buildDate` (`YYYY-MM-DD`); server
administrators also get the build details:

```ts
interface About {
  version: string;
  buildDate: string;
  // Server administrators only:
  commit?: string;     // short commit id of the build, or "unknown" without one
  platform?: string;   // "windows", "linux", "macos"
  arch?: string;       // "x64", "arm64"
  database?: "sqlite" | "postgres";
  // Server administrators only, when there is one: what to change in the configuration.
  // "config.database_password_in_file": database.url in kalzit.toml holds the password.
  configWarnings?: string[];
}
```

Never paths, host names, settings or secrets. The commit and date are embedded by
`server/build.rs`. Commit: `KALZIT_BUILD_COMMIT`, else the checkout, else "unknown". Date:
`KALZIT_BUILD_DATE` (`YYYY-MM-DD`), else `SOURCE_DATE_EPOCH`, else the date of the commit, and only
without a checkout the day of the build. An invalid value is reported as a build warning and
ignored. The build watches HEAD, the branch ref and packed-refs, so a new commit updates the id.

**Third-party licenses.** `npm run build` first runs `ui/scripts/licenses.mjs`, which writes two
files into the bundle (not committed):

- `/third-party-licenses.json`: a list of `{ name, version, license, source }` with `source` `rust`
  or `npm`. A package with a license file instead of an SPDX expression has `license` "SEE LICENSE
  FILE". The page searches the list by name, version and license.
- `/THIRD-PARTY-NOTICES.txt`: the license texts the packages ship with, each distinct text once
  with the packages it belongs to (ASCII, served as UTF-8 text).

The Rust part comes from `cargo metadata --locked --filter-platform <host>`, following normal
dependencies of the `kalzit` package only (workspace members, dev and build dependencies and the
crates of other platforms are left out), with the license files from the crates' sources. The npm
part comes from the entries of `ui/package-lock.json` that are not dev-only, with the license
files from `node_modules`. Without cargo the build does not fail: it keeps the files of the last
full run or writes the npm packages only, with a warning. CI and release builds fail instead
(`CI` set, or `KALZIT_LICENSES_STRICT=1`; `KALZIT_LICENSES_STRICT=0` turns that off for jobs that
only check the UI).
