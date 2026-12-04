# Provisioning API

Provisioning sets (docs/guide/provisioning.md) and the Grafana dashboard import
(docs/guide/grafana-import.md). `kalzit provision` (its `import-grafana` also as `kalzit import grafana`) is the client of these
routes; the file format is described in the guide. All routes are under `/api/orgs/{orgId}/...`
and follow the API conventions (JSON in camelCase, times in Unix milliseconds, errors as
`{ error: { code, message, field?, reason?, params? } }`). The TypeScript types (`SetRequest`,
`Plan`, `ApplyResult`, `Provisioned`, `Export`, `ImportReport`, `GrafanaImportRequest`) are
generated into `ui/src/api/generated/shapes.ts`.

## Rights

| Permission | Built-in roles | Allows |
|---|---|---|
| `provisioning:read` | admin, owner | Listing the managed resources, planning a set, exporting |
| `provisioning:write` | admin, owner | Applying a set, unlocking a managed resource |

Planning and applying also need the permissions the API asks for each change: `datasources:write`
for data sources, `roles:write` and every permission a role holds (before and after) for roles,
`dashboards:write` on the dashboard and its folder (`dashboards:delete` to delete, `folders:write`
to make folders, `folders:permissions` to move across restricted folders) for dashboards,
`alerts:write` for rules, and `datasources:query` on every data source a dashboard or rule uses (a
source the same apply makes needs the organization-wide right). Exports leave out what the caller
may not read.

## Routes

| Route | Permission | Body | Answer |
|---|---|---|---|
| `GET /provisioning/resources` | `provisioning:read` | | `200 Page<Provisioned>`, one page, every set |
| `POST /provisioning/plan` | `provisioning:read` | `SetRequest` | `200 Plan` |
| `POST /provisioning/apply` | `provisioning:write` | `SetRequest` | `200 ApplyResult` |
| `GET /provisioning/export?set=` | `provisioning:read` | | `200 Export` |
| `POST /provisioning/resources/{kind}/{uid}/unlock` | `provisioning:write` | | `200 Provisioned` |
| `POST /dashboards/import/grafana` | member; `dashboards:write` where it goes, or on the dashboard it replaces | `GrafanaImportRequest` | `200 { report, model, dashboard \| null, previous \| null }` |
| `GET /dashboards/{dashboardId}/import-report` | member; `dashboards:read` on it | | `200 { source, sourceVersion, report, createdAt, createdBy }` |
| `GET /dashboards/by-uid/{uid}` | member; `dashboards:read` on the dashboard | | `200 { id }` for the live dashboard the uid names, in this order: a dashboard id, the uid of a provisioned dashboard, the Grafana `uid` of the newest import; `404` when none is live, the caller may not read it, or the uid is `.` or `..`. An import keeps no Grafana uid that already names a dashboard or a provisioned uid (its report notes `uid_not_kept`) |

```ts
interface SetRequest {
  set?: string;                       // default "default"; 1 to 64 letters, digits, . _ -
  files: { path: string; content: string }[];   // relative paths with "/", YAML or JSON
  prune?: boolean;                    // delete the set's resources whose files are gone
  secretValues?: Record<string, string>;        // values of the variables the files name
}
```

- The body may take up to 32 MiB; one file up to 4 MiB, a set up to 5000 files and 64 MiB once
  read. YAML aliases are refused. Paths are relative with `/`, no part starts with `.`, no `\` or
  `:`, YAML or JSON only, and no two differ only in case; exports follow the same rule.
- `plan` and `apply` first check that the caller holds the write permission of every kind the
  files hold (and, with `prune`, of every kind the set manages), then read every file, check it
  with the API's own rules, check the caller's rights per resource, and only then run the checks
  that may reach out (a plugin's settings check, the check on save). Folders are found among
  those the caller sees. All problems come at once (`422 validation`, reason
  `provisioning.invalid_files`, one problem per line in `message`).
- `apply` runs in one transaction under the organization's lock. When a managed resource or a
  record changed since the plan it made, it answers `409 conflict`, reason `provisioning.changed`,
  and nothing is applied. Afterwards it tests the connection of each data source it made or
  changed; a failure is a warning in `ApplyResult.warnings`, the apply stands.
- `secretValues` are only read for the `{ env: NAME }` (key `NAME`) and `{ fromFile: PATH }` (key
  `file:PATH`) references of the files; the server never reads its own environment or files for
  them, and refuses keys of Kalzit's own variables (`KALZIT_*`). `PATH` is relative to the set's
  folder or absolute; `..`, `~`, a drive-relative path, a network share, a device name, `/proc`,
  `/sys`, `/dev` and parts named like Kalzit are refused (`422`, reason
  `provisioning.invalid_files`). The server only checks the form, since it never reads these
  files: the command line reads an absolute path only inside a folder given with `--secret-dir`
  and follows a link only while it stays inside the set's folder or such a folder. They are
  stored encrypted like
  secrets entered in the interface, never in the answer, the log or the audit log. A record keeps
  an HMAC of them to see a change.
- `apply` also checks under the lock that each folder a dashboard goes into still exists outside
  the trash and every team space, and that no folder appeared where it makes one.
- `export` and `GET /provisioning/resources` leave out what the caller may not read: data
  sources without read rights, dashboards they may not read (through `check_resource`, which also
  records an org admin's look into a team space), and rules whose data source they may neither
  read nor query or whose linked dashboard they may not read. Left out of an export, such a
  resource is named by id and reason only.
- `unlock`: `{kind}` is `dashboard`, `datasource`, `role` or `alert_rule`. Audited as
  `provisioning.unlocked`; the next apply of the set overwrites the resource and locks it again.
- Normal changes of a managed, locked resource answer `409 conflict` with the reason
  `provisioning.read_only`: saving, moving, trashing, restoring and purging dashboards, changing
  their owner or restoring a version; renaming, moving, restricting, handing over, trashing and
  purging folders that hold them; changing, trashing, restoring, purging and the alerting opt-in
  of data sources; changing and deleting roles; changing and deleting alert rules. The check runs
  again inside the change's transaction under the organization's lock, which an apply holds.
  Outside the files, and so free to change: pausing and resuming a rule, silences, and a data
  source's AI access.

### Grafana import

```ts
interface GrafanaImportRequest {
  dashboard: unknown;                 // classic JSON (schema 6 and newer), { dashboard, meta },
                                      // or a v1 or v2 dashboard resource
  datasources: Record<string, string>; // Grafana reference (uid, name, "${DS_X}", "default") -> Kalzit id
  folderId?: string;
  dryRun: boolean;
  replace?: string;                   // save as a new version of this earlier import
  replaceVersion?: number;            // with replace: the version seen (previous.version)
  placeholder?: string;               // text left where a skipped panel was, with {title} and {type}
}
```

- The answer's `previous` names the newest earlier import of the same Grafana dashboard (its
  `uid`) the caller may read: `{ dashboardId, title, folderId, version, importedAt, canReplace }`.
  `replace` takes its id and saves a new version with the new report (the checks of
  `PUT /dashboards/{id}`; the dashboard keeps its id, folder, links and shares); without it the
  import makes a new dashboard. The rights on that dashboard are checked before the file is
  converted, for a dry run too; a file of another Grafana dashboard is refused
  (`dashboards.import_replace_other`): the file's `uid` must be the one the earlier import read,
  also when that import could not keep it for `/d/<uid>`, and a file without a `uid` replaces
  only an import without one. Imports made before 0.8.4 whose file's `uid` neither their kept
  address nor their report tells are replaced by naming them, with all other checks. With
  `replaceVersion` a dashboard saved since answers
  `409 version_conflict`. `canReplace` is false when the caller lacks `dashboards:write` on it,
  files manage it, or it has active public links and the caller lacks `dashboards:public`.
- A skipped panel leaves a text panel in its place, written from `placeholder` (English when
  absent, at most 500 characters; `{title}` and `{type}` are filled in and escaped).
- A Grafana schema newer than the import knows (42) converts with the note `schema_newer`. Data
  source variables stay variables: a target on `$ds` keeps `datasourceId: "$ds"`, and only the
  source the variable starts with needs a mapping. A mapping whose Kalzit kind does not fit the
  query is refused for that query with the note `source_kind_mismatch` (`default_kind` for the
  organization's default).

## Reasons

| Reason | Params | When |
|---|---|---|
| `provisioning.invalid_files` | `count`, `path`, `detail` | `422 validation`: files that do not read or do not pass their checks; `path` and `detail` name the first |
| `provisioning.changed` | | `409 conflict`: something the plan read changed before the apply took the lock |
| `provisioning.read_only` | `kind`, `set`, `uid`, `path` | `409 conflict`: the resource is managed by a provisioning set; change its file, or unlock it |

The organization's default data source is a setting outside the files: `PUT /datasources/{id}/default`
([data sources](datasources.md#default-data-source)) also works on a data source a set manages, and an
apply does not set it (a source an apply prunes to the trash loses it, as any source in the trash).
| `datasource.connection_failed` | | In `ApplyResult.warnings`: the connection test after the apply failed |
| `dashboards.import_unreadable` | `problem` and its own | `422 validation`: the Grafana JSON is not a dashboard the import reads. `problem` is `not_object`, `resource_kind` (`kind`), `schema_too_old` (`version`, `min`), `no_panels` or `model_check` (`detail`: the converted dashboard fails Kalzit's checks, a fault of the import) |
| `dashboards.import_replace_invalid` | | `422 validation` on `replace`: the dashboard was not made by an import |
| `dashboards.import_replace_other` | | `422 validation` on `replace`: the dashboard was imported from another Grafana dashboard (`uid`) than the file |
