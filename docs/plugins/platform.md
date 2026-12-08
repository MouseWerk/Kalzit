# Kalzit plugin platform (concept, M9)

Status: approved by the owner on 2026-12-08 with every recommended option (D1 to D22). Nothing
here is built yet; building starts in M9 (docs/PLAN.md, section 10). The board is
`docs/design/blueprint/PluginPlatform.dc.html`; its last frame lists the decisions D1 to D22 as
taken, the same list as "Decisions" at the end of this page.

The owner decided on 2026-12-08 that M9 brings an own service in the style of Modrinth or
CurseForge, not only a Git registry: sign-in with GitHub, plugin pages with versions, changelogs,
screenshots and compatibility, uploads, search and filters, downloads with counts, author and
organization pages, a review queue with moderation, reports, and an API that Kalzit uses. The
signed catalog stays the trust anchor: Kalzit installs only plugins that were reviewed and signed.
The address is settled (owner decision): the service runs at `plugins.kalzit.dev`; Kalzit's
catalog address is `https://plugins.kalzit.dev/v1/catalog.json` and the API lives under
`https://plugins.kalzit.dev/v1/`. Kalzit itself stays fully usable offline: the platform is
optional, and installing from a file always works.

## Contents

1. [Where we start](#1-where-we-start)
2. [Goals and non-goals](#2-goals-and-non-goals)
3. [What other platforms do](#3-what-other-platforms-do)
4. [Roles](#4-roles)
5. [From upload to Kalzit: publish, review, sign, catalog](#5-from-upload-to-kalzit-publish-review-sign-catalog)
6. [Security model](#6-security-model)
7. [How Kalzit uses the platform](#7-how-kalzit-uses-the-platform)
8. [Architecture and hosting](#8-architecture-and-hosting)
9. [Data model](#9-data-model)
10. [API sketch](#10-api-sketch)
11. [Privacy](#11-privacy)
12. [Legal](#12-legal)
13. [Migration from the Git registry](#13-migration-from-the-git-registry)
14. [Phases inside M9](#14-phases-inside-m9)
15. [Decisions](#15-decisions)
16. [Sources](#16-sources)

## 1. Where we start

What exists today and stays valid (details in docs/api/plugins.md and docs/plugins/authoring.md):

- **Package.** A zip with `kalzit-plugin.toml` (`manifest = 1`): id in reverse domain notation,
  kind (`datasource`, `panel`, `app`), version, `min_kalzit`, shapes, network targets, app
  capabilities, platform binaries (`windows-x64`, `linux-x64`, `linux-arm64`) and a SHA-256 for
  every file. Kalzit refuses packages with extra files or links.
- **Signature.** Ed25519 over the manifest in its own signature context. Kalzit trusts its own
  compiled-in plugin keys (main key `581c30a0d8384cfd`, offline backup key `df87ab1649696788`) and
  publisher keys an administrator adds. An id is bound to its key; a new key needs a signed
  hand-over. Unsigned packages only behind an admin switch that is off by default; an invalid
  signature is always refused.
- **Catalog in Kalzit.** Off by default, without a preset address (`plugins.catalog_url` is empty;
  docs/api/plugins.md says the project's address is set once hosting is decided, which it now is).
  The tests already use `plugins.kalzit.dev` as their sample host
  (`server/src/outbound.rs`, `ui/src/features/plugins/catalog.test.tsx`, `test/fakeCatalog.ts`),
  so nothing there has to change; M9 adds the address as the suggestion of D19. A signed index (format 1) with
  a sequence number and an expiry (rollback and freeze protection), revocations, and per entry the
  package URL, SHA-256, size, signing key id, network targets and categories. A catalog install
  downloads the package, checks it against the entry and then takes the same path as a file
  install, including the approval of network targets and app capabilities before anything runs.
  Today a catalog package must be signed by a key the administrator already trusts, so a community
  plugin also needs its publisher key added by hand.
- **Sandbox.** Data source processes run without own network (Linux: Landlock, seccomp,
  namespaces; Windows: AppContainer, restricted token, job object) and reach only declared
  targets through Kalzit's connector. Panels and app pages run in `sandbox="allow-scripts"`
  iframes without network. App backends are not part of manifest version 1 yet.
- **Registry repository** `MouseWerk/kalzit-plugins`. Plugins stay in their authors' repositories;
  a pull request adds `plugins/<id>/plugin.toml` with release URL, SHA-256, size, key id and
  network targets. CI checks every new package without running it; `pull_request_target` flags
  what needs the owner's eye; the owner reviews and merges; the catalog is built key-free, signed
  in the protected `catalog-signing` environment after the owner approves the run, verified with
  Kalzit's own parser and published on GitHub Pages together with `store.json`. The catalog key
  itself is still an owner to-do.
- **Website.** `MouseWerk/kalzit-website` builds store pages (`src/store-routes`, `src/lib/store.ts`)
  from `store.json` at build time, now visible with an "Im Aufbau" note.
- **SDKs.** Rust (`kalzit-plugin-sdk`), TypeScript and Go, all `AGPL-3.0-only` today. The UI kit
  is to be published as `@kalzit/ui` in M9 so app plugins look like Kalzit.

The weak points the platform has to fix: no accounts or uploads (everything is a pull request),
no search beyond the website build, no per-version pages or changelogs, no counts, no review queue
or reports, community plugins need a manual key step in every Kalzit, and native binaries are
reviewed only by their metadata.

## 2. Goals and non-goals

Goals:

- A place where people find, judge and install Kalzit plugins, and where authors publish them
  without knowing Git internals: GitHub sign-in, upload in the browser or from CI, version pages
  with changelogs, compatibility (Kalzit versions, Windows and Linux) and permissions in plain
  words.
- One chain of trust from the author's build to the running plugin: attested build, publisher
  signature, review countersignature, signed catalog, checks in Kalzit. A compromised web server
  alone must not be able to get code into any Kalzit.
- Kalzit gets everything it needs through a small, versioned, cache-friendly API, and through
  files for installations without internet.
- Calm, honest pages: no invented numbers, no dark patterns, the same design rules as Kalzit
  (tokens, no accent borders or glows for selected states, focus only on `:focus-visible`),
  German with "du" and English.
- Little to operate: one maintainer must be able to run it next to Kalzit.

Non-goals (for M9):

- Paid plugins, ads, sponsored placement (D16).
- Tracking of people or installations; active-install counts that need Kalzit to phone home.
- Running plugin code on the platform beyond the sandboxed start check (D17); hosting plugin
  backends or data.
- A Kalzit cloud offering; the platform never sees anyone's dashboards, data or queries.
- Star ratings and written reviews (D15).
- Themes, dashboards or other content types; the data model leaves room for them later.

## 3. What other platforms do

Seven platforms compared on trust, review, compatibility, licensing, money and API. What
Kalzit takes and avoids, below the table, feeds the security model and the decisions.

Research as of 2026-12-08. Numbers in brackets point to section 16. Points marked "unverified"
had no primary source.

| Platform | Signing and trust | Review | Compatibility | License rule | Money | API |
|---|---|---|---|---|---|---|
| Modrinth | No signing; SHA-1/SHA-512 hashes only [3][4]. Must disclose uploads of data to remote servers [5]. | Human review of a project before it goes public; per-version review not documented [5][9]. | `game_versions`, `loaders`, typed dependencies per version [8]. | SPDX `license_id` on every project [9]. | Ad revenue, 75 % to creators [11]. | Public REST, 300 requests/min per IP, scoped tokens and OAuth, facet search, lookup by file hash [3][4][7]. |
| CurseForge | No signing (unverified whether it came after 2023). After fractureiser: database-wide detection, more automated tests, updated manual review [15]. | Automated scans and static analysis, manual review of new, reported or changed projects, mostly the page; reports [16]. | Game version and loader per file [17]. | Author's choice (unverified). | Rewards points from a shared pool [18]. | Key on application only; search, files, fingerprint matching [17]. |
| VS Code Marketplace | The marketplace signs every extension, VS Code checks it; multi-engine malware scans and rescans, secret scanning; a blocklist uninstalls bad extensions; "trust publisher" prompt [19][20]. Verified publisher by DNS TXT plus history [21], criticized as weak [22]. | Automated only [20]. | `engines.vscode` range, per-platform packages [21]. | None found (unverified). | None. | No documented public API (unverified). |
| Open VSX | Registry signs (`.sigzip`, key per registry) [25]; publisher agreement [24]; namespaces must be claimed [23]. Leaked tokens led to malware in 2025: shorter, prefixed tokens and scanning followed [26]. | Since early 2026 pre-publish checks (impersonation, secrets, malicious patterns) with quarantine and human review of flagged uploads [27][28]. | As VS Code. | A license is required; non-OSI allowed [24]. | None. | Public REST with rate limits [29]. |
| Grafana catalog | Signed `MANIFEST.txt` with SHA-256 per file, checked against a built-in key; levels private, community, commercial [30][31]; build provenance attestation in the review [32]. Plugins may not collect usage data [31]. | Every submission, new or update, gets automated checks and a manual review with source and test install [35]. | `grafanaDependency` semver range, required [34]. | OSI list (AGPL, Apache, BSD, GPL, LGPL, MIT) for community plugins [31]. | Commercial signature only [31]. | `grafana.com/api/plugins/{id}` JSON [33]; the rest undocumented [36]. |
| Home Assistant (Apps, HACS) | Apps (renamed from add-ons in 2026 [40]): a 1 to 8 security rating from declared access, shown before install [37]; Cosign signing possible but not checked [38]. HACS: no signing [41]. | HACS: checks and a pull request for inclusion; later releases not reviewed (unverified) [41][42]. | Apps: minimum Core version, architectures, `breaking_versions` that stop automatic updates [39]. | HACS: an OSI license GitHub detects [41]. | None. | Git only. |
| JetBrains Marketplace | Author signs, then the marketplace countersigns; CA root offline, intermediate in a cloud KMS; the IDE warns on unknown signers; own CA for custom repositories [43]. | Every new plugin and every new version: automated checks, then manual review; Plugin Verifier on every upload [44][45]. | `since-build`/`until-build` [44]. | Author's EULA; open source must link the source [45]. | Paid plugins, about 15 % commission [46][47]. | Upload with a bearer token, channels [48][49]; `updatePlugins.xml` for own repositories, works mirrored and offline [50]. |

Supply chain references: Sigstore keyless signing with short-lived certificates and a
transparency log, offline-verifiable bundles [51][52]; SLSA build levels [53]; npm provenance and
trusted publishing, which also says provenance does not prove the code is benign [54]; PyPI
trusted publishing exchanges a CI OIDC token for a 15-minute token [55]; The Update Framework's
roles root, targets, snapshot and timestamp with expiry and version numbers against freeze and
rollback, and delegations [56][57]. None of the seven uses TUF-style metadata as far as we found.

**What Kalzit takes:**

- Grafana's core: a signed manifest with a hash per file, checked offline against a built-in key
  (Kalzit has this since M4), and a review of every version with the source (D8).
- JetBrains' double signature with an offline root and a countersigning online key (D3, D4).
- TUF's ideas without its full machinery: an offline root that delegates expiring online keys,
  sequence and expiry against rollback and freeze (Kalzit's catalog has the last two already).
- VS Code's kill switch, as a signed revocation with a "blocked" severity (D13).
- Home Assistant's idea of showing access before install, in words and enforced at run time
  (Kalzit's sandbox and network connector already enforce it), and its guard against automatic
  updates across breaking versions.
- Modrinth's API shape: facet search, lookup by file hash, scoped tokens, a User-Agent rule.
- Build provenance (Grafana, npm) and trusted publishing over OIDC (PyPI, npm) (D5, D11).

**What Kalzit avoids:**

- Hash-only catalogs (Modrinth, HACS) and signing nobody checks (Home Assistant's Cosign).
- Review only at first approval: Modrinth's 2024 incident came in a later version of an approved
  project [6].
- Antivirus as the only gate: fractureiser got through [10][15]; scans only prepare a human review.
- Long-lived upload tokens (Open VSX 2025) [26].
- Badges that sound like quality but prove only a domain [22]: "Verifiziert" on Kalzit's platform
  says exactly what it proves and nothing more (D12).
- Downloads counted by stored IP addresses (Modrinth's policy [12][13][14]) and ad or points
  money, which rewards download botting.

## 4. Roles

| Role | Who | May |
|---|---|---|
| Visitor | anyone, no account | Search, read plugin, version, author and organization pages, download files, report a legal problem through the notice form. |
| Signed-in person | GitHub account | All of the above, report a plugin or version, follow a plugin for update mails (opt-in), create an organization. |
| Author | signed-in person who owns a namespace | Create plugins in their namespace, upload versions, write texts, changelogs and screenshots, manage API tokens and trusted publishing, answer review notes, withdraw own versions. |
| Organization member | invited by an organization owner | Roles inside one organization: owner (members, namespace, keys, delete), maintainer (plugins and versions), member (drafts only). |
| Reviewer | appointed by an admin | Work the review queue: approve, ask for changes or reject a version; handle reports; cannot approve a first version of a new publisher or a version with new native code from a new publisher alone (D9). |
| Admin | the owner and whom the owner appoints | Everything a reviewer does, plus first versions of new publishers, revocations and blocks, publisher verification overrides, policies, reviewers, and the approval of every signing run. |

Signing keys belong to no role on the service: the service never holds them (section 6.2).

## 5. From upload to Kalzit: publish, review, sign, catalog

```text
author's repository             plugins.kalzit.dev                   signing (GitHub env)         Kalzit
-------------------             ------------------                   --------------------         ------
tag v1.2.0                      
build in GitHub Actions  ─────► upload (web, token or OIDC)
artifact attestation            1 checks: format, signature,
publisher signature               attestation, manifest, sizes
                                2 scans: malware, secrets, OSV,
                                  sandboxed start check (Win, Linux)
                                3 review queue (human)  ─ changes ─► author
                                4 approved ───────────────────────► review countersignature
                                                                     catalog index (sequence,
                                5 published ◄────────────────────── expiry, revocations), signed
                                  pages, API, files, ledger commit                      ─────────► catalog fetch / file
                                                                                                  checks, approval, sandbox
```

1. **Upload.** An author uploads a signed package (`.zip` as `kalzit-plugin package` makes it)
   with its changelog. Three ways: the web form, the API with a scoped token, or trusted
   publishing from the author's GitHub workflow with an OIDC token instead of a stored secret
   (D11). A first upload of an id creates the plugin as a draft; the id must lie in a namespace
   the author or their organization owns (D12).
2. **Automatic checks** (seconds): Kalzit's own validator (`kalzit-plugin-api`) on the manifest,
   every file hash, the publisher signature with the key registered for the namespace, the id's
   key binding and hand-overs, the version higher than every published one, sizes, the panel and
   app bundle rules Kalzit applies at serve time, and the build attestation (D5): the package's
   files come from a GitHub Actions run of the named public repository at a tag. Failures come
   back at once with the same reason codes Kalzit uses.
3. **Scans** (minutes, isolated workers without network, D18): malware signatures and rules on
   every file, a secret scan of bundles and the attested source, known vulnerabilities in the
   attested source's lockfiles, and the sandboxed start check on Windows and Linux (D17): the
   plugin is started in Kalzit's own sandbox without any network and must answer the handshake,
   `Describe` and `Health` within the limits. Results are attached to the version for the
   reviewer; a malware hit blocks the version and opens an admin case.
4. **Review** (human, D8): the reviewer sees what changed against the last approved version: the
   permission diff (network targets, app capabilities, platforms), the source diff between the
   two attested commits with the file list, scan results, bundle sizes and the texts. Approve,
   ask for changes (a note the author sees) or reject with a reason from a fixed list plus text.
   First versions of a new publisher and anything with a new or changed native binary from a
   publisher without approved history need an admin (D9).
5. **Sign.** An approval queues the version for the next signing run. The run is a GitHub Actions
   workflow in the protected `catalog-signing` environment, which the owner approves (as today).
   It takes the approved set from the ledger (section 8.1), checks every package hash again,
   writes the review countersignature per version and the new catalog index, signs both with the
   online keys that the offline root key delegated (D4), and verifies the result with Kalzit's own
   parser before it is published.
6. **Publish.** The service takes the signed index and countersignatures, puts the version live
   (pages, API, file downloads), and the ledger records the commit. Kalzit installations with the
   catalog on see the update within their refresh interval (default 24 hours, or at once on
   "Jetzt laden").

Batching: signing runs every time the owner approves one, at most a few times a day; the index
is re-signed at least every 14 days so its 30-day expiry never hits. A version is never live
before its countersignature exists.

Withdrawing and revoking (section 6.6) take the same signing path, so they reach Kalzit only
signed.

## 6. Security model

### 6.1 Threats

| Threat | Example | Answer |
|---|---|---|
| Malicious author | A useful plugin that later ships a stealer. | Every version reviewed, source diff between attested commits, scans, sandbox in Kalzit with declared targets only, permission diff and re-approval in Kalzit, revocation with kill switch. |
| Taken-over author account | Stolen GitHub session or token uploads a new version. | Publisher signature with a key the service does not hold, attestation tied to the repository and workflow, GitHub 2FA required, short-lived scoped tokens, new-device and new-token mails, review. |
| Stolen publisher key | The key leaks from a CI secret. | Upload also needs the account and an attested build from the bound repository; review; key revocation and hand-over flow. |
| Compromised service | Attacker controls plugins.kalzit.dev. | The service holds no signing key. Kalzit accepts only indexes signed by delegated keys and packages with publisher signature plus countersignature; a changed package fails its hash. Rollback and freeze stopped by sequence and expiry. |
| Compromised signing run | Attacker changes the workflow or the signer. | Signing only from main, every run approved by the owner, pinned actions, a minimal signer crate, verification with Kalzit's parser, delegated keys expire, the root stays offline and can replace them. |
| Typosquatting and impersonation | `dev.kalzit-redis` or the name "Kalzit Redis". | Ids only in owned namespaces, `io.kalzit.` and `dev.kalzit.` reserved, names checked for confusables against existing names and Kalzit's own sources, "Kalzit" in names only for Kalzit's own plugins. |
| Dependency attack | A compromised crate or npm package in a plugin. | OSV scan of the attested lockfile at review and again daily for published versions; findings open a case and can lead to a revocation. |
| Abuse of the platform | Spam, illegal content, harassment. | Reports, moderation queue, rate limits on uploads and reports, policies and takedown (section 12). |

### 6.2 Keys and their custody (D4)

A small version of The Update Framework's roles, fitted to what Kalzit already has:

- **Root** = Kalzit's compiled-in plugin keys (main and offline backup). The private halves stay
  offline (an encrypted file on offline media plus a paper backup with the owner; never in CI).
  The root signs only delegation statements, a few times a year.
- **Catalog key** (online). Signs catalog indexes. Delegated by the root with an expiry (one year
  proposed) in a statement Kalzit verifies: `kalzit-delegation-v1`, role, public key, valid from,
  valid until, signed by the root. The statement travels with the index, so a key rotation needs
  no Kalzit release and no administrator action. Kalzit refuses a catalog key without a valid
  delegation unless an administrator trusted it by hand (as today, for private mirrors).
- **Review key** (online). Signs review countersignatures (section 6.3). Delegated the same way,
  never the same key as the catalog key, so the two duties can be revoked apart.
- **Publisher keys** (authors). Ed25519 as today; registered per namespace on the service; the
  catalog lists them with the namespace they may sign, signed by the catalog key.

Custody: the catalog and review keys live only as secrets in the `catalog-signing` GitHub
environment (owner decision: signing keys only in GitHub environments), each run needs the
owner's approval, and nothing but the small signer runs next to them. The web service never
holds a private signing key; it may hold only the public keys and the signed results. A lost or
leaked online key is replaced by a new delegation from the root plus a revocation of the old key
in the next index.

### 6.3 What Kalzit checks for a community plugin (D3)

A package from the platform carries three things: the publisher signature (as today), the
review countersignature, and the catalog entry or, for a file, the signed release file
(section 7.2). Kalzit installs it without any manual key step when:

1. the catalog index (or the release file) is signed by a delegated catalog key whose delegation
   chains to the compiled-in root and is valid now;
2. the catalog lists the publisher key with a namespace that covers the plugin id;
3. the package's manifest is signed by that publisher key;
4. the review countersignature, by a delegated review key, covers the manifest's exact SHA-256,
   the plugin id and version, and the network targets and capabilities;
5. the version is not revoked in the newest index Kalzit has.

Then the usual path follows: hash checks, the approval of network targets and capabilities by
an administrator before anything runs, the sandbox. Kalzit's own plugins and publisher keys an
administrator adds by hand keep working as today. An administrator can still turn the platform's
trust off (catalog off), and a server that never enables the catalog never trusts the platform's
keys for anything but release files it is handed.

### 6.4 Builds and source (D5, D6)

A reviewer can read source, not machine code. So a version with native binaries (data source
plugins, later app backends) is listed only when:

- its source is public under an OSI-approved license (D6),
- every binary and bundle in the package comes with a GitHub artifact attestation (SLSA build
  provenance, Sigstore-signed) that names the plugin's bound repository, a workflow file in it,
  a tag and the commit,
- the platform verifies the attestation at upload, keeps the bundle, and shows the commit and
  workflow on the version page.

Reproducible builds are welcome but not required in M9: Rust builds on Windows are hard to make
bit-identical, and the attestation already ties the binary to a commit and a workflow run on
GitHub's runners. Panels and app pages are JavaScript bundles; they need the attestation too, and
the reviewer reads the bundle's source map or the source at the commit.

### 6.5 Scanning (D18)

All scanners run on the platform's own workers, isolated, without network, never executing
plugin code except the start check in Kalzit's sandbox:

- malware signatures (ClamAV) and YARA rules kept by the project (known stealer and miner
  patterns, obfuscated loaders, embedded executables in bundles);
- secret scanning of bundles and the attested source (keys, tokens, private key blocks);
- known vulnerabilities of dependencies (OSV data, mirrored) from the lockfiles at the attested
  commit, at review and daily for every published version;
- structural checks: unexpected file types, oversized bundles, `eval`-like constructs in panel
  bundles are flagged for the reviewer, not refused.

No package is uploaded to third-party scanning services; the platform may look up a hash only
(D18, option B).

### 6.6 Revocation and kill switch (D13)

Revocations already travel in the signed index. M9 adds a severity:

- **Zurückgezogen / Withdrawn**: a bug, a security fix in a later version, a license problem.
  Kalzit offers no new installs of those versions and shows the reason on installed plugins with
  the update next to it.
- **Gesperrt / Blocked (malicious)**: confirmed malware or a compromised key. Kalzit stops the
  plugin at its next index load, keeps it stopped, tells the administrators (bell and mail), and
  starts it again only after the administrator removes it or installs an unblocked version. An
  administrator may override only by turning the catalog off and confirming, which is audited.

Kalzit learns of revocations only while the catalog is on or when an administrator imports a
catalog file (section 7.3). The index expiry makes sure a cut-off installation notices that its
knowledge is old.

### 6.7 Accounts and access on the service

- Sign-in with GitHub only (OAuth app, least scopes: identity and e-mail; no repository access)
  (D10). Publishing needs two-factor authentication on the GitHub account; the service checks it
  at sign-in where GitHub reports it, otherwise asks for a confirmation.
- Sessions in secure, HTTP-only cookies, short idle time for reviewers and admins, a fresh sign-in
  before key, namespace, organization and token changes.
- API tokens: hashed, scoped (`versions:upload`, `plugins:write`, `reports:read`), per plugin or
  organization, with expiry (at most one year), shown once. Trusted publishing (OIDC) needs no
  token at all: the author binds a repository and workflow to the plugin, and the service takes
  GitHub's short-lived token from exactly that workflow.
- Every security-relevant action in an audit log the person can read (their own) and admins can
  read (all), kept one year.
- Rate limits per account, token and address for uploads, reports and search.

### 6.8 Permissions shown before install

The permission manifest Kalzit shows before install (board frames 9 and 10) has one source: the
verified package, never only the listing's text. It shows, in plain words: what kind of plugin,
where it runs (process in the sandbox, frame in the browser), the network targets one by one
("Verbindet sich mit Hosts aus den Einstellungen der Datenquelle, Port 6379"), app capabilities
("Liest Dashboards, die die angemeldete Person lesen darf"), platforms, publisher with
verification, review date and reviewer role, source commit, license, and on an update the
difference to the installed version with new items marked in words ("neu"), never only by
color. New targets or capabilities wait for an administrator's approval as today.

## 7. How Kalzit uses the platform

### 7.1 Catalog

- The catalog stays off by default (offline first). The first visit to Verwaltung > Plugins >
  Katalog offers to turn it on with `https://plugins.kalzit.dev/v1/catalog.json` filled in (D19);
  turning it on is one confirmation with a sentence on what Kalzit sends (its version, nothing
  else).
- Kalzit fetches the index and its signature (format 2, below), keeps it, and installs from it as
  today. Format 2 adds, per entry: `minKalzit`, platforms, shapes, capabilities, changelog URL,
  review countersignature, license, and per publisher its key and namespace; per revocation the
  severity; at the top the delegation statements. Kalzit up to 0.8 keeps reading format 1, which
  the platform keeps publishing beside format 2 for one year.
- Detail texts, screenshots and changelogs Kalzit loads from the API only when someone opens a
  plugin page in Verwaltung, through the outbound proxy as configured, with images from the
  platform's own host only. Without the platform the plugin page in Kalzit shows what the
  package itself says.
- Updates: Kalzit compares installed versions with the index, shows "Update verfügbar" with the
  changelog and the permission diff, never updates by itself, and holds updates that need new
  approvals as today. Optional later: automatic updates without new permissions (not in M9).

### 7.2 Offline install from a file

- A plain package (`.zip`) installs as today: an administrator-trusted publisher key or the
  unsigned switch.
- A **release file** from the platform (`<id>-<version>.kalzit-plugin`, D20) is a zip of the
  package plus `release.json`: the catalog entry, the publisher key with its namespace, the review
  countersignature and the delegation statement, signed by the catalog key. Kalzit checks it the
  same way as a catalog install (section 6.3) without any network, so a reviewed plugin installs
  on an air-gapped server without adding keys by hand.

### 7.3 Installations without internet

- **Catalog file import**: Verwaltung > Plugins > Katalog > "Aus Datei laden" takes
  `catalog.json` and `catalog.json.sig` (or one `catalog.kalzit-catalog` zip) from a USB stick.
  The same checks apply (signature, delegation, sequence, expiry), so an offline server gets
  revocations and the update list, and can install release files that match.
- A private mirror (a folder served over HTTPS inside the network) keeps working: the catalog
  address can point at any host the target rules allow.

## 8. Architecture and hosting

### 8.1 Architecture options (D1)

| Option | What | Effort (builder weeks, rough) | Running cost | Trade-offs |
|---|---|---|---|---|
| **A: Own service in front, Git registry as the public ledger behind it (recommended)** | A Rust service (axum, sqlx, PostgreSQL, Kalzit's plugin crates) for accounts, uploads, scans, review queue, pages and API. Approved state is written as commits to `MouseWerk/kalzit-plugins` (one file per version with hashes, review and attestation); the existing publish workflow signs from there. | 10 to 14 | small VPS plus object storage | Everything the owner asked for; signing and public history stay where they are proven today; every approval is a public, append-only Git record anyone can audit. Two moving parts. |
| B: Own service as the only source of truth | Same service; it keeps the state in its database and triggers signing with an export. The registry repository is archived after the migration. | 9 to 12 | same | One system less; loses the public audit trail unless the service builds its own transparency log. |
| C: Adapt an existing platform | Modrinth's backend (Labrinth, Rust, AGPL) or Open VSX (Java, Eclipse license). | 12+ and ongoing merges | larger (search and analytics services) | Mature features, but built for other packages and much heavier (separate search engine, cache, analytics database); every Kalzit specific is a fork. |
| D: Stay with the Git registry and static pages | Today's model plus nicer pages. | 2 to 3 | none | No accounts, uploads, queue or counts: does not meet the owner's decision. |

Recommended shape of A:

- **One binary** `kalzit-platform` (working name, in a new public repository
  `MouseWerk/kalzit-platform`, AGPL-3.0), reusing `kalzit-plugin-api` for every package and
  catalog check, so the platform and Kalzit can never disagree.
- **PostgreSQL** for everything, including search (full text plus trigram, enough for thousands of
  plugins; no separate search engine).
- **Object storage** (S3-compatible) for packages, release files, screenshots and signed indexes;
  files are immutable and named by their hash; served through the service's download route (which
  counts, section 11) with redirects to the storage or a CDN.
- **Workers** for scans and start checks: a Linux worker in the service host's sandbox and, for
  Windows, a job on a GitHub-hosted Windows runner started by the service with the package only
  (no secrets); results come back signed with a worker key.
- **Pages** rendered on the server (HTML first, small islands of script), using the website's
  frame and Kalzit's tokens; the store pages move from the website to `plugins.kalzit.dev` and
  the website links there (D21).
- **Ledger and signing** as described: approved versions become commits in the registry
  repository through a GitHub App of the service that may only open and merge pull requests in
  `ledger/` (branch protection keeps the owner's approval for everything else); the publish
  workflow signs on the owner's approval.

### 8.2 Hosting options (D2)

Prices are rough list prices for small sizes at the time of writing and must be checked when
ordering.

| Option | What | Cost per month, rough | Effort | Notes |
|---|---|---|---|---|
| **A: Rented VPS in the EU plus S3-compatible object storage (recommended)** | One VM (4 vCPU, 8 GB) with the service, PostgreSQL and the Linux worker; object storage for files; nightly encrypted backups to a second provider. | about 15 to 30 EUR | Low, deployed like the website | EU data protection, predictable cost, no lock-in. One machine is a single point of failure; Kalzit does not depend on it. |
| B: The owner's own server next to the website | Same layout on existing hardware. | none extra | Low | Cheapest; availability and bandwidth depend on the owner's line; risky for downloads. |
| C: Platform as a service (container host plus managed PostgreSQL) | Managed runtime and database. | about 40 to 100 EUR | Lowest operations | Higher cost, provider lock-in for the database, often outside the EU by default. |
| D: Edge functions with edge database and storage | Serverless functions, managed key-value or SQLite-style database, object storage. | low at small scale | High (rewrite for the runtime) | Fast downloads, but no Rust axum service and Kalzit's crates only through WebAssembly. |

The domain stays `plugins.kalzit.dev` in every option; the catalog address in Kalzit is
`https://plugins.kalzit.dev/v1/catalog.json`, so the host behind it can change.

## 9. Data model

Main tables (PostgreSQL; ids are UUIDv7 unless noted):

| Table | Fields (main) |
|---|---|
| `accounts` | id, github_id (unique), login, display_name, avatar_hash, email (private), locale, two_factor_seen_at, created_at, blocked_at |
| `organizations` | id, slug (unique), name, description, url, verified_at, created_at |
| `org_members` | org_id, account_id, role (`owner`, `maintainer`, `member`) |
| `namespaces` | prefix (e.g. `io.github.anna`, `dev.example`), owner (account or org), proof (`github`, `dns`), verified_at, last_checked_at |
| `publisher_keys` | key_id (16 hex), public_key, owner, namespaces, added_at, retired_at, handover_to |
| `plugins` | id (the reverse-domain id), namespace, owner, kind, name, summary {en,de}, description {en,de} (Markdown, sanitized), category, tags, license (SPDX), source_url, homepage_url, donation_url, bound_repository, bound_workflow, state (`draft`, `listed`, `unlisted`, `blocked`), created_at |
| `versions` | plugin_id, version (semver), state (`uploaded`, `checking`, `in_review`, `changes_requested`, `approved`, `published`, `rejected`, `withdrawn`, `blocked`), changelog {en,de}, min_kalzit, platforms, shapes, network, capabilities, package_sha256, package_size, manifest_sha256, attestation (bundle ref), source_commit, uploaded_by, uploaded_via (`web`, `token`, `oidc`), published_at |
| `files` | sha256 (key), size, media_type, storage_key, kind (`package`, `release`, `screenshot`, `index`) |
| `screenshots` | plugin_id, file, alt {en,de}, position, theme |
| `scan_results` | version, scanner, scanner_version, verdict (`clean`, `flag`, `block`), findings (JSON), ran_at |
| `reviews` | version, reviewer, decision (`approve`, `changes`, `reject`), reason_code, note, created_at |
| `reports` | id, target (plugin, version, account, org), reason (`malware`, `security`, `broken`, `license`, `impersonation`, `spam`, `illegal`, `other`), text, reporter (account or none for legal notices), contact (legal notices only), state, handled_by, outcome, statement_of_reasons |
| `revocations` | plugin_id, versions (semver range), severity (`withdrawn`, `blocked`), reason, created_by, signed_in_index |
| `catalog_indexes` | sequence, format, published_at, expires_at, sha256, signature, delegation |
| `download_counts` | plugin_id, version, day, channel (`web`, `catalog`, `api`), count |
| `tokens` | id, owner, name, scopes, plugins, hash, expires_at, last_used_day |
| `audit` | id, actor, action, target, at, params (no secrets) |

## 10. API sketch

Public, read-only, versioned under `/v1`, JSON, no authentication for reads, cache headers on
everything, rate limited per address. Kalzit uses only the first group.

```text
# For Kalzit (stable, small)
GET  /v1/catalog.json                 signed index, format 2 (format 1 at /v1/catalog-v1.json)
GET  /v1/catalog.json.sig             its signature
GET  /v1/catalog.kalzit-catalog       index, signature and delegations as one file
GET  /v1/plugins/{id}                 texts, screenshots, publisher, license, links
GET  /v1/plugins/{id}/versions/{v}    changelog, compatibility, permissions, review, attestation
GET  /v1/files/{sha256}               package, release file or screenshot (counts downloads)

# Public pages and other tools
GET  /v1/search?q=&kind=&category=&shape=&platform=&kalzit=&license=&verified=&sort=&page=
     -> { hits: [...], facets: { kind: {...}, category: {...}, ... }, total }
GET  /v1/plugins/{id}/versions        list, newest first, with state and compatibility
GET  /v1/publishers/{slug}            account or organization page data
GET  /v1/lookup/sha256/{hash}         which plugin and version a file is

# Authors (session or token; scopes in brackets)
POST /v1/plugins                                  create draft          [plugins:write]
PATCH /v1/plugins/{id}                            texts, links, screenshots [plugins:write]
POST /v1/plugins/{id}/versions                    multipart: package, changelog [versions:upload]
POST /v1/plugins/{id}/versions/{v}/withdraw       own version          [plugins:write]
POST /v1/oidc/github/upload                       trusted publishing, GitHub OIDC token instead of a secret
GET|POST|DELETE /v1/me/tokens, /v1/me/keys, /v1/orgs/{slug}/members, /v1/namespaces

# Everyone signed in
POST /v1/reports                                  target, reason, text

# Reviewers and admins
GET  /v1/review/queue?state=&kind=&flag=
GET  /v1/review/versions/{id}/{v}                 diff, scans, start checks, attestation
POST /v1/review/versions/{id}/{v}                 approve | changes | reject
GET|POST /v1/moderation/reports, /v1/moderation/revocations, /v1/moderation/blocks
```

Errors use the same shape as Kalzit (`{ reason, message, params }`) and Kalzit's reason codes for
package problems, so an author sees the same words in Kalzit, the CLI and the platform.

`kalzit-plugin publish` (the existing packaging tool) gets a `publish` command that uploads
through the API with a token or, in GitHub Actions, with OIDC.

## 11. Privacy

- No tracking, no analytics scripts, no third-party fonts, images or scripts on the pages; one
  session cookie only after sign-in, so no consent banner is needed.
- **Download counts without tracking** (D14): the download route increments a counter per
  plugin, version, day and channel. To count a repeated download from the same place once per
  day, it keeps a keyed hash of address, user agent and version in memory only, with a key that
  is replaced every day; nothing that identifies a person or an installation is written to disk.
  Logs keep addresses for at most 7 days for abuse handling, then drop them.
- Counts are shown as totals and as the last 30 days, never as active installations. Kalzit sends
  no installation id; its requests carry only its version.
- Accounts: GitHub id, login, display name, avatar (copied, served from the platform), e-mail
  (private, for review notes and security mails only). Deleting an account deletes all personal
  data; published versions stay under the plugin with "gelöschtes Konto" unless the organization
  owns them.
- Follow mails are opt-in, one click to stop.
- Reports: the reporter is never shown to the author. Legal notices keep the contact needed to
  answer them, for as long as the law requires.

## 12. Legal

- **The service** is AGPL-3.0 and public, like Kalzit; its operator is the owner (imprint and
  privacy policy on `kalzit.dev`).
- **SDK licenses (D7).** The Rust, TypeScript and Go SDKs, `kalzit-plugin-api` and the planned
  `@kalzit/ui` are AGPL-3.0-only today. A plugin that links them has to be AGPL-compatible, which
  rules out permissive or proprietary plugins and surprises many authors. Recommended: release
  the SDKs, the plugin API crate and `@kalzit/ui` under Apache-2.0 before M9 opens to authors (the
  server stays AGPL). This needs every contributor to those directories to agree; today that is
  the owner.
- **Plugin licenses (D6).** Every listed plugin names an SPDX license from the OSI list and has
  public source at the attested commit. Plugins without that can still be installed from a file
  with the author's own key, outside the platform.
- **Terms for authors**: authors keep their rights, grant the platform a license to host,
  distribute, scan and show the plugin and its texts, confirm they may publish it, and accept the
  content and security rules. No transfer of copyright.
- **Takedown and moderation**: a public notice form for legal claims (copyright, trademark,
  illegal content) that works without an account; reports from signed-in people for everything
  else; a statement of reasons to the author for every restriction, with one appeal; counter
  notices; a yearly short transparency note (numbers of reports, removals, revocations). This
  follows the EU Digital Services Act's duties for hosting services, which apply to the platform
  as a hosting service in the EU.
- **Trademarks**: "Kalzit" and the mark are not for plugin names or icons except Kalzit's own
  plugins; logos of other products in plugin icons only as their owners allow.
- **Export and sanctions**: no special handling planned; to be checked with the hosting provider's
  terms.

## 13. Migration from the Git registry

1. **Keep the registry running** until the platform has been live for one full Kalzit release.
   Its catalog address on GitHub Pages keeps working and gets a redirect notice in its README.
2. **Catalog key first** (owner to-do today): create the root delegation and the online catalog
   and review keys (D4) instead of a single catalog key, so the first index the platform signs is
   already in the new chain. Kalzit 0.9 (first M9 release) learns delegations, format 2, release
   files, countersignatures and severities.
3. **Import**: the platform reads `plugins/*/plugin.toml`, `publishers/`, `revocations.toml` and
   the published catalog; every existing plugin and version is created with its history, marked
   "aus dem Git-Register übernommen", and the publishers get an invitation to claim their
   namespace by GitHub sign-in (their GitHub account is the one that owns `source`).
4. **Countersign the existing versions** in one signing run after a review pass by the owner, so
   they install without the manual key step in Kalzit 0.9.
5. **Switch**: Kalzit 0.9's catalog suggestion points at `plugins.kalzit.dev`; the GitHub Pages
   catalog keeps being signed for one year for older Kalzit versions, then ends with a final index
   that says where to go.
6. **Pull requests become optional**: authors may keep submitting by pull request in the first
   phase; the registry then becomes the ledger only (section 8.1), written by the platform.

## 14. Phases inside M9

Each phase ends with something usable; the boards are approved before UI work.

| Phase | Content | Done when |
|---|---|---|
| 9.0 Groundwork | Owner decisions on this page; SDK license change (D7); root delegation and online keys; `kalzit-plugin-api`: catalog format 2, delegation statements, release files, countersignatures, severities; Kalzit 0.9 reads them (with tests against recorded files). | Kalzit installs a countersigned plugin from a file without a manual key. |
| 9.1 Read-only platform | Service skeleton, PostgreSQL, object storage, import of the registry, plugin, version and publisher pages, search with filters, file downloads with counts, the Kalzit API, catalog format 1 and 2 published from the platform. Website links over. | Kalzit 0.9 uses `plugins.kalzit.dev` end to end; pages pass the UI test kit at all widths. |
| 9.2 Authors | GitHub sign-in, namespaces (GitHub and DNS proof), organizations, publisher keys, upload in the browser and by token, trusted publishing (OIDC), attestation checks, drafts, texts and screenshots, `kalzit-plugin publish`. | An outside author publishes a new plugin without a pull request (to the queue). |
| 9.3 Review and moderation | Scanners and start checks (Linux, Windows), review queue with diffs, ledger commits, signing runs from the queue, reports, revocations with severity, kill switch in Kalzit, policies and notice form. | A version goes from upload to Kalzit with every check, and a test revocation stops a test plugin. |
| 9.4 Polish and launch | Catalog file import and release files in Kalzit's UI, follow mails, transparency page, `@kalzit/ui` published, documentation for authors, two security reviews of the platform, load test of downloads. | Release of the M9 Kalzit version with the platform live. |

## 15. Decisions

Taken by the owner on 2026-12-08: every recommended option. The board's last frame shows the same
list.

| # | Question | Decided | Not chosen |
|---|---|---|---|
| D1 | Architecture | Own Rust service in front; the Git registry stays as the public, append-only ledger and the place where signing runs. | Service as the only source of truth, registry archived · Adapt Modrinth's or Open VSX's code · Stay with Git and static pages |
| D2 | Hosting | Rented VPS in the EU plus S3-compatible object storage and off-site backups (about 15 to 30 EUR a month). | The owner's own server · Platform as a service with managed PostgreSQL · Edge functions with edge storage |
| D3 | Trust chain for community plugins | Publisher signature plus a review countersignature; the signed catalog vouches for the publisher key and its namespace, so no manual key step in Kalzit. | Administrators add every publisher key by hand (today) · The registry re-signs every package with its own key only |
| D4 | Keys and custody | Kalzit's compiled-in keys become the offline root; they delegate expiring online catalog and review keys, kept only in the `catalog-signing` GitHub environment, every run approved by the owner. | One catalog key compiled into Kalzit · A hardware security module or cloud KMS on the service |
| D5 | Builds | Every binary and bundle needs a GitHub artifact attestation from the bound public repository at a tag. | Attestation optional, shown as a badge · The platform builds every plugin from source itself |
| D6 | Source and license | Public source and an OSI-approved license (SPDX) for every listed plugin; others only by file install. | Any license, closed binaries reviewed by behaviour · Only AGPL-compatible licenses |
| D7 | SDK and kit license | SDKs, `kalzit-plugin-api` and `@kalzit/ui` under Apache-2.0; the server stays AGPL. | Keep AGPL, plugins must be AGPL-compatible · AGPL with a plugin linking exception |
| D8 | Review depth | Every version gets a human approval; automation prepares the permission and source diff and flags. | First version human, later versions automatic unless flagged · Every version with a full source read |
| D9 | Who reviews | Owner and appointed reviewers; first versions of new publishers and new native code from them need an admin. | Owner alone · Any reviewer for everything |
| D10 | Sign-in | GitHub only, two-factor authentication on GitHub required to publish. | GitHub plus e-mail accounts · GitHub plus GitLab and Codeberg |
| D11 | Upload paths | Web upload, scoped API tokens and trusted publishing from GitHub Actions (OIDC). | Web upload only · Pull requests only, as today |
| D12 | Ids and verified publishers | Namespaces: `io.github.<login>` by sign-in, own domains by DNS TXT record; "Verifiziert" means the namespace is proven, nothing more. | Manual verification by an admin · No verification badge |
| D13 | Revocation and kill switch | Two severities: withdrawn (warning, no new installs) and blocked (Kalzit stops the plugin at once and tells the admins). | Warning only, admins decide · Stop on every revocation |
| D14 | Download counts | Anonymous counts per version and day, no personal data stored, shown publicly as total and last 30 days. | Visible to authors only · No counts |
| D15 | Ratings and comments | None in M9; a link to the source's issues; reports always possible. | Follows and stars · Written reviews with moderation |
| D16 | Money | No paid plugins; one optional donation link per plugin. | No money links at all · Paid plugins later (licensing, payments, taxes) |
| D17 | Compatibility | Kalzit range from `min_kalzit` and the API versions, platforms from the binaries, plus a sandboxed start check on Windows and Linux before review. | Static checks only, author declares · Full end-to-end test per Kalzit release |
| D18 | Malware scanning | Own scanners in isolated workers (malware signatures, rules, secrets, OSV); no third-party uploads. | Plus hash lookups at a third-party service · Plus uploads to a third-party service |
| D19 | Catalog default in Kalzit | Stays off; the first visit to the catalog offers to turn it on with `plugins.kalzit.dev` filled in. | On by default · Off without a suggested address (today) |
| D20 | Air-gapped installs | Signed release files and a catalog file import, both checked like the catalog. | Plain package files only (today) |
| D21 | Store pages | Served by the platform at `plugins.kalzit.dev`; the website links there and drops its store pages. | Website renders the store from the API at build time · Both |
| D22 | Words | "Plugin" for a listing (not "Projekt"), "Version", "Herausgeber" for the account or organization, "Prüfung" for review, "Zurückgezogen" and "Gesperrt" for the severities. | "Projekt" as on Modrinth · "Erweiterung" |

## 16. Sources

Retrieved 2026-12-08. The numbering starts at 3 to match the research notes.

- [3] Modrinth API overview: https://docs.modrinth.com/api/
- [4] Modrinth, version from hash: https://docs.modrinth.com/api/operations/versionfromhash/
- [5] Modrinth content rules: https://modrinth.com/legal/rules
- [6] Modrinth, Windows Borderless malware disclosure (2024): https://modrinth.com/news/article/windows-borderless-malware-disclosure
- [7] Modrinth, search facets: https://docs.modrinth.com/api/operations/searchprojects/
- [8] Modrinth, version fields: https://docs.modrinth.com/api/operations/createversion/
- [9] Modrinth, project fields: https://docs.modrinth.com/api/operations/createproject/
- [10] fractureiser investigation: https://github.com/fractureiser-investigation/fractureiser
- [11] Modrinth creator monetization: https://modrinth.com/legal/cmp-info
- [12] Modrinth, download adjustment: https://modrinth.com/news/article/download-adjustment
- [13] Modrinth privacy policy: https://modrinth.com/legal/privacy
- [14] Modrinth analytics overhaul (2026): https://modrinth.com/news/article/analytics-overhaul
- [15] CurseForge malware incident report: https://blog.curseforge.com/safeguarding-our-community-curseforge-fighting-malware-incident-report/
- [16] CurseForge moderation: https://docs.curseforge.com/docs/capabilities/moderation/overview
- [17] CurseForge Core API: https://docs.curseforge.com/rest-api/
- [18] CurseForge rewards FAQ: https://support.curseforge.com/support/solutions/articles/9000197902
- [19] Microsoft, security and trust in the Visual Studio Marketplace: https://developer.microsoft.com/blog/security-and-trust-in-visual-studio-marketplace/
- [20] VS Code extension runtime security: https://code.visualstudio.com/docs/configure/extensions/extension-runtime-security
- [21] VS Code, publishing extensions: https://code.visualstudio.com/api/working-with-extensions/publishing-extension
- [22] OX Security on the verified badge: https://www.ox.security/blog/can-you-trust-that-verified-symbol-exploiting-ide-extensions-is-easier-than-it-should-be/
- [23] Open VSX, publishing extensions: https://github.com/eclipse/openvsx/wiki/Publishing-Extensions
- [24] Open VSX registry FAQ: https://eclipse.org/legal/open-vsx-registry-faq
- [25] Open VSX signing tool: https://github.com/filiptronicek/node-ovsx-sign
- [26] Open VSX security update, October 2025: https://blogs.eclipse.org/post/mikaël-barbero/open-vsx-security-update-october-2025
- [27] Open VSX pre-publish checks: https://blogs.eclipse.org/post/christopher-guindon/strengthening-supply-chain-security-open-vsx
- [28] The Hacker News on the Open VSX checks (2026): https://thehackernews.com/2026/02/eclipse-foundation-mandates-pre-publish.html
- [29] Open VSX rate limiting: https://github.com/eclipse/openvsx/pull/509
- [30] Grafana, sign a plugin: https://grafana.com/developers/plugin-tools/publish-a-plugin/sign-a-plugin
- [31] Grafana plugin policies: https://grafana.com/legal/plugins/
- [32] Grafana build automation and provenance: https://grafana.com/developers/plugin-tools/publish-a-plugin/build-automation
- [33] Grafana catalog JSON example: https://grafana.com/api/plugins/grafana-clock-panel
- [34] Grafana plugin.json reference: https://grafana.com/developers/plugin-tools/reference/plugin-json
- [35] Grafana, publish a plugin: https://grafana.com/developers/plugin-tools/publish-a-plugin/publish-a-plugin
- [36] AWS, Grafana plugin API: https://docs.aws.amazon.com/grafana/latest/userguide/v12-Grafana-API-Plugin.html
- [37] Home Assistant app security rating: https://contributors.home-assistant.io/apps/reference/security-rating/
- [38] Home Assistant app security: https://contributors.home-assistant.io/apps/guides/security/
- [39] Home Assistant app configuration: https://contributors.home-assistant.io/apps/reference/configuration/
- [40] Add-ons renamed to apps: https://frenck.dev/renaming-home-assistant-add-ons-to-apps/
- [41] HACS inclusion: https://hacs.xyz/docs/publish/include/
- [42] HACS removal: https://hacs.xyz/docs/publish/remove/
- [43] JetBrains plugin signing: https://plugins.jetbrains.com/docs/intellij/plugin-signing.html
- [44] JetBrains build number ranges: https://plugins.jetbrains.com/docs/intellij/build-number-ranges.html
- [45] JetBrains Marketplace approval guidelines: https://plugins.jetbrains.com/docs/marketplace/jetbrains-marketplace-approval-guidelines.html
- [46] JetBrains revenue sharing: https://plugins.jetbrains.com/docs/marketplace/revenue-sharing-and-fees.html
- [47] JetBrains developer agreement 1.3: https://www.jetbrains.com/legal/docs/plugins_site/developer-agreement/1.3/1.3.pdf
- [48] JetBrains plugin upload API: https://plugins.jetbrains.com/docs/marketplace/plugin-upload.html
- [49] JetBrains API reference: https://plugins.jetbrains.com/docs/marketplace/api-reference.html
- [50] JetBrains custom plugin repository: https://plugins.jetbrains.com/docs/intellij/custom-plugin-repository.html
- [51] Sigstore cosign signing: https://docs.sigstore.dev/cosign/signing/overview/
- [52] Sigstore cosign verification: https://docs.sigstore.dev/cosign/verifying/verify/
- [53] SLSA build levels: https://slsa.dev/spec/v1.0/levels
- [54] npm provenance: https://docs.npmjs.com/generating-provenance-statements
- [55] PyPI trusted publishers: https://docs.pypi.org/trusted-publishers/
- [56] TUF metadata: https://theupdateframework.io/docs/metadata/
- [57] TUF overview: https://theupdateframework.io/docs/overview/
