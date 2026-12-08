import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Button } from "../../../components/Button";
import { CutText } from "../../../components/CutText";
import { Field } from "../../../components/Field";
import { useI18n } from "../../../i18n/i18n";
import type { DateLocale } from "../../../lib/regionalFormat";
import { type AuditEvent, type AuditFilter, adminKeys, listAudit } from "../api";
import { AUDIT_AREAS, auditActionLabel, knownAuditActions } from "../catalog";
import { AuditExportDialog } from "./AuditExport";
import { auditDetails } from "./auditDetails";
import { DateField, isBadDay } from "./DateField";
import { formatDateTime, startOfDay, startOfNextDay } from "./format";
import { PagedSelect, type PickerOption } from "./PagedSelect";
import { useRowKeys } from "./rows";
import { LoadState } from "./Section";
import "../admin.css";
import "./auditLog.css";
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
    // A day still being typed, or one that does not exist (2026-02-30), filters nothing yet; its
    // field says what is wrong.
    from: isBadDay(input.from) ? undefined : startOfDay(input.from.trim(), zone),
    to: isBadDay(input.to) ? undefined : startOfNextDay(input.to.trim(), zone),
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
  const { t, dateLocale, timeZone } = useI18n();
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
        <DateField
          id={ids.from}
          label={t("admin.audit.from")}
          pickLabel={t("serverAdmin.audit.pickFrom")}
          value={input.from}
          onChange={(value) => change("from", value)}
        />
        <DateField
          id={ids.to}
          label={t("admin.audit.to")}
          pickLabel={t("serverAdmin.audit.pickTo")}
          value={input.to}
          onChange={(value) => change("to", value)}
          error={backwards ? t("admin.audit.toBeforeFrom") : undefined}
        />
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
                dateLocale={dateLocale}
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
  dateLocale,
}: {
  event: AuditEvent;
  /** Server audit log: the name of an event's organization. */
  orgName: ((id: string) => string) | undefined;
  /** The rows render again when it changes. */
  dateLocale: DateLocale;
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
  const details = auditDetails(t, event, dateLocale, timeZone);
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
        {details.about === null ? null : <span className="admin-row__meta">{details.about}</span>}
        {details.facts.length === 0 ? null : (
          <span className="admin-row__meta">{details.facts.join(" · ")}</span>
        )}
        {orgName !== undefined && event.orgId !== null ? (
          <span className="admin-row__meta">
            {t("admin.serverAudit.org", { name: orgName(event.orgId) })}
          </span>
        ) : null}
      </div>
      <time className="admin-row__meta" dateTime={new Date(event.createdAt).toISOString()}>
        {formatDateTime(event.createdAt, dateLocale, timeZone)}
      </time>
      {details.raw.length === 0 ? null : (
        // The ids and the rest a person rarely needs: folded, one cut line each, whole in the title.
        <details className="admin-audit__raw">
          <summary>{t("serverAdmin.audit.details")}</summary>
          <div className="admin-audit__raw-lines">
            {details.raw.map((line) => (
              <CutText key={line} className="admin-table__mono truncate" text={line} />
            ))}
          </div>
        </details>
      )}
    </>
  );
}
