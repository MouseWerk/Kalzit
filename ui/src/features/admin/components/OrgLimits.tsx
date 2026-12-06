import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { isApiError } from "../../../api/client";
import { Button } from "../../../components/Button";
import { Card } from "../../../components/Card";
import { Field, Input } from "../../../components/Field";
import { useI18n } from "../../../i18n/i18n";
import { withBase } from "../../../lib/basePath";
import { isComposingKey } from "../../../lib/ime";
import { leavePage } from "../../../lib/leavePage";
import { errorReason } from "../../datasources/reasons";
import { startProviderConfirmation } from "../../security/api";
import { useConfirmedCalls } from "../../security/ConfirmFactorDialog";
import {
  adminKeys,
  deleteOrg,
  fetchOrgDeletion,
  fetchQuotas,
  type OrgScope,
  QUOTA_KINDS,
  type Quota,
  type QuotaKind,
  setQuota,
} from "../api";
import { errorText } from "../errors";
import { ConfirmDialog } from "./Dialog";
import { Notice, useNotice } from "./Notice";
import { LoadState } from "./Section";

/** Whether `typed` names the organization: case and spaces at the ends do not count (D2). */
export function nameMatches(name: string, typed: string): boolean {
  return name.trim().toLowerCase() === typed.trim().toLowerCase();
}

/** "21 von 50", or "21, ohne Grenze" (board Access084, frames 2 and 16). */
export function useQuotaText() {
  const { t } = useI18n();
  return (used: number, limit: number | null) =>
    limit === null
      ? t("admin.orgs.quota.unlimited", { used })
      : limit > 0 && used * 10 >= limit * 9
        ? t("admin.orgs.quota.nearlyFull", { used, limit })
        : t("admin.orgs.quota.usedOf", { used, limit });
}

/**
 * Deleting an organization with its typed name (board Access084, frame 4; RG-6, D2, D3): what it
 * takes, counted by the server when the dialog opens, then into the trash for the server's trash
 * period. The server asks for a fresh confirmation of the second factor where it needs one.
 */
export function DeleteOrgDialog({
  scope,
  orgId,
  onClose,
  onDeleted,
}: {
  scope: OrgScope;
  orgId: string;
  onClose: () => void;
  onDeleted: (name: string) => void;
}) {
  const { t } = useI18n();
  const deletion = useQuery({
    queryKey: [...adminKeys.server, scope, orgId, "deletion"],
    queryFn: () => fetchOrgDeletion(scope, orgId),
  });
  const [typed, setTyped] = useState("");
  const [mismatch, setMismatch] = useState(false);
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const confirmed = useConfirmedCalls();
  const info = deletion.data;
  const withPassword = info?.confirmWith === "password";
  // Without a second factor nothing asks for one: the password, or a sign-in at the provider
  // again, confirms (an owner without a factor would otherwise be asked for one they lack).
  const viaFactor = info?.confirmWith === "secondFactor" || info?.confirmWith === "serverAdmin";
  const waitsForSignIn = info?.confirmWith === "provider" && !info.signedInAgain;
  const remove = useMutation({
    mutationFn: (name: string) => {
      const call = () => deleteOrg(scope, orgId, name, withPassword ? password : undefined);
      return viaFactor ? confirmed.run(call) : call();
    },
    onSuccess: () => onDeleted(deletion.data?.name ?? ""),
    onError: (error) => {
      if (isApiError(error, "validation") && error.field === "name") {
        setMismatch(true);
      } else if (isApiError(error, "validation") && error.field === "password") {
        setPasswordError(t("admin.orgs.delete.passwordWrong"));
      }
    },
  });
  const signInAgain = useMutation({
    mutationFn: () => startProviderConfirmation(window.location.pathname),
    onSuccess: (url) => leavePage.go(url),
  });
  const formError = waitsForSignIn
    ? t("admin.orgs.delete.provider")
    : remove.error === null ||
        (isApiError(remove.error, "validation") &&
          (remove.error.field === "name" || remove.error.field === "password"))
      ? null
      : errorText(t, remove.error);
  return (
    <>
      <ConfirmDialog
        open
        title={
          info?.lastOrganization === true
            ? t("admin.orgs.delete.titleLast")
            : t("admin.orgs.delete.title", { name: info?.name ?? "" })
        }
        confirmLabel={t("admin.orgs.delete.confirm")}
        busy={remove.isPending}
        error={formError}
        confirmBlocked={waitsForSignIn}
        onClose={onClose}
        onConfirm={() => {
          if (info === undefined || remove.isPending || waitsForSignIn) {
            return;
          }
          if (!nameMatches(info.name, typed)) {
            setMismatch(true);
            return;
          }
          if (withPassword && password === "") {
            setPasswordError(t("admin.orgs.delete.passwordMissing"));
            return;
          }
          remove.mutate(typed);
        }}
      >
        {info === undefined ? (
          <LoadState error={deletion.error} onRetry={() => void deletion.refetch()} />
        ) : (
          <>
            {info.lastOrganization ? (
              <p>{t("admin.orgs.delete.last", { name: info.name })}</p>
            ) : null}
            <p>
              {t("admin.orgs.delete.takes", {
                dashboards: info.dashboards,
                datasources: info.datasources,
                alertRules: info.alertRules,
                reports: info.reports,
                teams: info.teams,
                serviceAccounts: info.serviceAccounts,
                tokens: info.tokens,
              })}
            </p>
            <p>
              {t("admin.orgs.delete.now", { publicLinks: info.publicLinks })}{" "}
              {t("admin.orgs.delete.members", {
                members: info.members,
                onlyHere: info.membersOnlyHere,
              })}
            </p>
            <p>{t("admin.orgs.delete.trash", { days: info.trashDays })}</p>
            <Field
              label={t("admin.orgs.delete.typeName")}
              error={mismatch ? t("admin.orgs.delete.mismatch", { name: info.name }) : undefined}
            >
              <Input
                value={typed}
                autoComplete="off"
                onChange={(event) => {
                  setTyped(event.target.value);
                  setMismatch(false);
                }}
              />
            </Field>
            {withPassword ? (
              <Field
                label={t("admin.orgs.delete.password")}
                hint={t("admin.orgs.delete.passwordHint")}
                error={passwordError ?? undefined}
              >
                <Input
                  type="password"
                  value={password}
                  autoComplete="current-password"
                  onChange={(event) => {
                    setPassword(event.target.value);
                    setPasswordError(null);
                  }}
                />
              </Field>
            ) : null}
            {waitsForSignIn ? (
              <p>
                <Button
                  aria-disabled={signInAgain.isPending}
                  onClick={() => {
                    if (!signInAgain.isPending) {
                      signInAgain.mutate();
                    }
                  }}
                >
                  {t("admin.orgs.delete.providerButton")}
                </Button>
              </p>
            ) : null}
          </>
        )}
      </ConfirmDialog>
      {confirmed.dialog}
    </>
  );
}

/**
 * The five quotas of an organization (board Access084, frame 16; RG-40). A server admin sets the
 * organization's limit (`server`; empty: the server's default, 0: no limit); the organization
 * lowers its own (`org`; empty: not lowered). Each change applies when the field is left, with
 * undo.
 */
export function QuotasPanel({ scope, orgId }: { scope: OrgScope; orgId: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const key = adminKeys.quotas(scope, orgId);
  const quotas = useQuery({ queryKey: key, queryFn: () => fetchQuotas(scope, orgId) });
  const notice = useNotice();
  const quotaText = useQuotaText();
  const save = useMutation({
    mutationFn: (input: { kind: QuotaKind; max: number | null; previous: number | null }) =>
      setQuota(scope, orgId, input.kind, input.max),
    onSuccess: (saved, input) => {
      queryClient.setQueryData(key, saved);
      notice.show({
        message: t("admin.orgs.quota.saved", { kind: t(`admin.orgs.quota.kind.${input.kind}`) }),
        undo: () => save.mutate({ kind: input.kind, max: input.previous, previous: input.max }),
      });
    },
    onError: (error) => {
      const reason = errorReason(error);
      notice.showError(
        reason?.reason === "orgs.quota_above_server"
          ? t("admin.orgs.quota.aboveServer", { limit: reason.params?.limit ?? "" })
          : errorText(t, error),
      );
    },
  });
  const rows = quotas.data;
  return (
    <div className="admin-quotas">
      <Notice notice={notice.notice} onDismiss={notice.clear} />
      {rows === undefined ? (
        <LoadState error={quotas.error} onRetry={() => void quotas.refetch()} />
      ) : (
        QUOTA_KINDS.map((kind) => {
          const quota = rows.find((row) => row.kind === kind);
          return quota === undefined ? null : (
            <QuotaRow
              key={kind}
              quota={quota}
              scope={scope}
              usage={quotaText(quota.used, quota.limit)}
              busy={save.isPending}
              onSave={(max) => {
                const previous = scope === "server" ? quota.serverMax : quota.orgMax;
                if (max !== previous) {
                  save.mutate({ kind, max, previous });
                }
              }}
            />
          );
        })
      )}
      <p className="admin-row__meta">
        {t(scope === "server" ? "admin.orgs.quota.serverHint" : "admin.orgs.quota.orgHint")}
      </p>
    </div>
  );
}

function QuotaRow({
  quota,
  scope,
  usage,
  busy,
  onSave,
}: {
  quota: Quota;
  scope: OrgScope;
  usage: string;
  busy: boolean;
  onSave: (max: number | null) => void;
}) {
  const { t } = useI18n();
  const stored = scope === "server" ? quota.serverMax : quota.orgMax;
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? (stored === null ? "" : String(stored));
  const parsed = value.trim() === "" ? null : Number(value);
  const invalid =
    parsed !== null && (!Number.isInteger(parsed) || parsed < (scope === "server" ? 0 : 1));
  function commit() {
    if (draft === null || invalid || busy) {
      return;
    }
    setDraft(null);
    onSave(parsed);
  }
  return (
    <Field
      label={`${t(`admin.orgs.quota.kind.${quota.kind}`)} · ${usage}`}
      hint={
        scope === "server"
          ? quota.serverDefault === null
            ? t("admin.orgs.quota.defaultNone")
            : t("admin.orgs.quota.default", { limit: quota.serverDefault })
          : undefined
      }
      error={invalid ? t("admin.orgs.quota.invalid") : undefined}
    >
      <Input
        inputMode="numeric"
        value={value}
        placeholder={
          scope === "server" ? t("admin.orgs.quota.useDefault") : t("admin.orgs.quota.notLowered")
        }
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !isComposingKey(event)) {
            commit();
          }
        }}
      />
    </Field>
  );
}

/**
 * At the end of Verwaltung > Organisation (board Access084, frames 3 and 16): the organization's
 * quotas, which its admins may lower, and for its owners the deletion into the trash.
 */
export function OrgLimitsCards({
  orgId,
  canRead,
  canDelete,
}: {
  orgId: string;
  canRead: boolean;
  canDelete: boolean;
}) {
  const { t } = useI18n();
  const [deleting, setDeleting] = useState(false);
  return (
    <>
      {canRead ? (
        <Card padded title={t("admin.orgs.quotas.title")}>
          <QuotasPanel scope="org" orgId={orgId} />
        </Card>
      ) : null}
      {canDelete ? (
        <Card padded title={t("admin.orgs.delete.cardTitle")}>
          <p>{t("admin.orgs.delete.cardText")}</p>
          <Button variant="danger" onClick={() => setDeleting(true)}>
            {t("admin.orgs.delete")}
          </Button>
        </Card>
      ) : null}
      {deleting ? (
        <DeleteOrgDialog
          scope="org"
          orgId={orgId}
          onClose={() => setDeleting(false)}
          // Every page reads its organization when it loads: deleting the current one starts over.
          onDeleted={() => leavePage.go(withBase("/"))}
        />
      ) : null}
    </>
  );
}
