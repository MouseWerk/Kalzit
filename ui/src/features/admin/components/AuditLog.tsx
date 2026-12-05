import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Button } from "../../../components/Button";
import { Field, Input } from "../../../components/Field";
import { type Language, useI18n } from "../../../i18n/i18n";
import { type AuditEvent, type AuditFilter, adminKeys, listAudit } from "../api";
import { AUDIT_AREAS, auditActionLabel, knownAuditActions } from "../catalog";
import { AuditExportDialog } from "./AuditExport";
import { formatDateTime, formatSummary, startOfDay, startOfNextDay } from "./format";
import { PagedSelect, type PickerOption } from "./PagedSelect";
import { useRowKeys } from "./rows";
import { LoadState } from "./Section";
import "../admin.css";
import { Select } from "../../../components/Select";

/** A list to filter by (people, organizations), loaded page by page. */
export interface PickerSource {
  options: readonly PickerOption[] | undefined;
  error: unknown;
  onRetry: () => void;
  hasMore: boolean;
  onMore: () => void;
  loadingMore: boolean;
}

interface FilterInput {
  actor: string;
  action: string;
  from: string;
  to: string;
  orgId: string;
  /** "", "yes" (only through server-admin reach) or "no". */
  via: string;
}

const NO_FILTER: FilterInput = { actor: "", action: "", from: "", to: "", orgId: "", via: "" };

/** The day filter covers whole days in the user's time zone. */
function toFilter(input: FilterInput, zone: string | null): AuditFilter {
  return {
    actor: input.actor === "" ? undefined : input.actor,
    action: input.action === "" ? undefined : input.action,
    from: startOfDay(input.from, zone),
    to: startOfNextDay(input.to, zone),
    orgId: input.orgId === "" ? undefined : input.orgId,
    viaServerAdmin: input.via === "" ? undefined : input.via === "yes",
  };
}

/**
 * The audit log of an organization, or of the server when `orgId` is null: newest first, filtered
 * by who, what (one action or a whole area, the server filters by prefix) and when, one page at a
 * time. Filters apply as they change.
 */
export function AuditLog({
  orgId,
  actors,
  orgs,
  action = "",
}: {
  orgId: string | null;
  /** People to filter by; without them the person filter is not offered. */
  actors: PickerSource | undefined;
  /** Server audit log: organizations to narrow it to. */
  orgs?: PickerSource | undefined;
  /** The action or area filter to start with (`plugins.` from the plugins page). */
  action?: string;
}) {
  const { t, language, timeZone } = useI18n();
  const ids = {
    actor: useId(),
    action: useId(),
    from: useId(),
    to: useId(),
    org: useId(),
    via: useId(),
  };
  const [input, setInput] = useState<FilterInput>({ ...NO_FILTER, action });
  const [exporting, setExporting] = useState(false);
  // Cursors of the pages before the current one; the last entry is the current page's cursor.
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const filter = toFilter(input, timeZone);
  const backwards =
    filter.from !== undefined && filter.to !== undefined && filter.from >= filter.to;
  const cursor = cursors.at(-1);
  const page = useQuery({
    queryKey: [...adminKeys.audit(orgId, filter), cursor ?? ""],
    queryFn: () => listAudit(orgId, filter, cursor),
    placeholderData: keepPreviousData,
    enabled: !backwards,
  });
  const events = page.data?.items ?? [];
  const keys = useRowKeys(events.length);
  const actions = knownAuditActions();

  function change(field: keyof FilterInput, value: string) {
    setInput({ ...input, [field]: value });
    setCursors([undefined]);
  }

  const toErrorId = `${ids.to}-error`;
  return (
    <div className="admin-audit">
      {/* biome-ignore lint/a11y/useSemanticElements: jsdom, which the tests run in, does not know the search element yet; the role gives the same landmark. */}
      <div role="search" className="admin-filters" aria-label={t("admin.audit.filters")}>
        {actors === undefined ? null : (
          <div className="field">
            <label className="field__label" htmlFor={ids.actor}>
              {t("admin.audit.actor")}
            </label>
            <PagedSelect
              id={ids.actor}
              value={input.actor}
              onChange={(value) => change("actor", value)}
              anyLabel={t("admin.audit.anyone")}
              {...actors}
            />
          </div>
        )}
        {orgs === undefined ? null : (
          <div className="field">
            <label className="field__label" htmlFor={ids.org}>
              {t("admin.serverAudit.orgFilter")}
            </label>
            <PagedSelect
              id={ids.org}
              value={input.orgId}
              onChange={(value) => change("orgId", value)}
              anyLabel={t("admin.serverAudit.anyOrg")}
              {...orgs}
            />
          </div>
        )}
        <div className="field">
          <label className="field__label" htmlFor={ids.action}>
            {t("admin.audit.action")}
          </label>
          <Select id={ids.action} value={input.action} onChange={(next) => change("action", next)}>
            <option value="">{t("admin.audit.anyAction")}</option>
            <optgroup label={t("admin.audit.areas")}>
              {Object.entries(AUDIT_AREAS).map(([prefix, label]) => (
                <option key={prefix} value={prefix}>
                  {t(label)}
                </option>
              ))}
            </optgroup>
            <optgroup label={t("admin.audit.actions")}>
              {actions.map((action) => (
                <option key={action} value={action}>
                  {auditActionLabel(t, action)}
                </option>
              ))}
            </optgroup>
          </Select>
        </div>
        {/* What server admins did here without being members (RG-4). */}
        <Field id={ids.via} label={t("admin.audit.via")}>
          <Select value={input.via} onChange={(next) => change("via", next)}>
            <option value="">{t("admin.audit.viaAll")}</option>
            <option value="yes">{t("admin.audit.viaServerAdmin")}</option>
            <option value="no">{t("admin.audit.viaMembers")}</option>
          </Select>
        </Field>
        <Field id={ids.from} label={t("admin.audit.from")}>
          <Input
            type="date"
            value={input.from}
            onChange={(event) => change("from", event.currentTarget.value)}
          />
        </Field>
        <div className="field">
          <label className="field__label" htmlFor={ids.to}>
            {t("admin.audit.to")}
          </label>
          <input
            id={ids.to}
            type="date"
            className="input"
            value={input.to}
            aria-invalid={backwards ? true : undefined}
            aria-describedby={backwards ? toErrorId : undefined}
            onChange={(event) => change("to", event.currentTarget.value)}
          />
          {backwards ? (
            <p className="field__error" id={toErrorId}>
              {t("admin.audit.toBeforeFrom")}
            </p>
          ) : null}
        </div>
      </div>

      {backwards ? null : page.data === undefined ? (
        <LoadState error={page.error} onRetry={() => void page.refetch()} />
      ) : events.length === 0 ? (
        <p className="admin-empty">{t("admin.audit.empty")}</p>
      ) : (
        <ul className="admin-list" aria-label={t("admin.audit.events")} {...keys.listProps}>
          {events.map((event, index) => (
            <li key={event.id} className="admin-row admin-row--audit" {...keys.rowProps(index)}>
              <AuditRow
                event={event}
                orgName={
                  orgId === null
                    ? (id) => orgs?.options?.find((option) => option.id === id)?.label ?? id
                    : undefined
                }
                language={language}
              />
            </li>
          ))}
        </ul>
      )}

      <div className="admin-pager">
        <Button disabled={cursors.length <= 1} onClick={() => setCursors(cursors.slice(0, -1))}>
          {t("admin.audit.newer")}
        </Button>
        <Button
          disabled={backwards || page.data?.nextCursor === null || page.data === undefined}
          onClick={() => {
            const next = page.data?.nextCursor;
            if (next !== null && next !== undefined) {
              setCursors([...cursors, next]);
            }
          }}
        >
          {t("admin.audit.older")}
        </Button>
        <Button disabled={backwards} onClick={() => setExporting(true)}>
          {t("admin.audit.export.button")}
        </Button>
      </div>
      {exporting ? (
        <AuditExportDialog orgId={orgId} filter={filter} onClose={() => setExporting(false)} />
      ) : null}
    </div>
  );
}

function AuditRow({
  event,
  orgName,
  language,
}: {
  event: AuditEvent;
  /** Server audit log: the name of an event's organization. */
  orgName: ((id: string) => string) | undefined;
  language: Language;
}) {
  const { t, timeZone } = useI18n();
  // An actor id without a name is an account deleted since (RG-7): the entry stays, the name goes.
  const name =
    event.actorName ??
    (event.actorUserId == null ? t("admin.audit.system") : t("admin.audit.deletedAccount"));
  const token = event.actorTokenPrefix;
  const actor =
    token === undefined || token === null
      ? name
      : t("admin.audit.actorWithToken", { name, token: `${token}…` });
  const resource =
    event.resourceType === null
      ? null
      : t("admin.audit.resource", { type: event.resourceType, id: event.resourceId ?? "" }).trim();
  const summary = formatSummary(event.summary);
  return (
    <>
      <div className="admin-row__main">
        <span className="admin-row__title" title={event.action}>
          {auditActionLabel(t, event.action)}
        </span>
        <span className="admin-row__meta">
          {event.actorAddress === null
            ? actor
            : t("admin.audit.actorFrom", { name: actor, address: event.actorAddress })}
        </span>
      </div>
      <div className="admin-row__detail">
        {resource === null ? null : <span className="admin-row__meta">{resource}</span>}
        {summary === "" ? null : <span className="admin-row__meta">{summary}</span>}
        {orgName !== undefined && event.orgId !== null ? (
          <span className="admin-row__meta">
            {t("admin.serverAudit.org", { name: orgName(event.orgId) })}
          </span>
        ) : null}
      </div>
      <time className="admin-row__meta" dateTime={new Date(event.createdAt).toISOString()}>
        {formatDateTime(event.createdAt, language, timeZone)}
      </time>
    </>
  );
}
