import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, useRouter } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import { meQuery, type OrgMembership } from "../../../api/auth";
import { isApiError } from "../../../api/client";
import type { Permission } from "../../../api/generated/shapes";
import { MIN_PASSWORD_LENGTH, trimWhitespace } from "../../../auth/validation";
import { Badge } from "../../../components/Badge";
import { Button } from "../../../components/Button";
import { Field } from "../../../components/Field";
import { List, Row, useRowKeys } from "../../../components/List";
import { Page } from "../../../components/Page";
import { TextField } from "../../../components/TextField";
import { useI18n } from "../../../i18n/i18n";
import { useDocumentTitle } from "../../../lib/useDocumentTitle";
import { useTeamContext } from "../../../org/teamContext";
import { useCurrentOrg, useOrgPermissions } from "../../../org/useOrg";
import { PreferencesSection } from "../../../preferences/PreferencesSection";
import { errorReason } from "../../datasources/reasons";
import { fetchSecurity, securityKeys } from "../../security/api";
import { ConfirmFactorDialog } from "../../security/ConfirmFactorDialog";
import { WhyCanI } from "../access/WhyCanI";
import "../admin.css";
import { withBase } from "../../../lib/basePath";
import {
  adminKeys,
  changeMyPassword,
  leaveOrg,
  listMySessions,
  revokeOtherSessions,
  revokeSession,
  type Session,
  updateMyName,
} from "../api";
import { membershipRoleLabel, PERMISSION_GROUPS, PERMISSION_TEXT } from "../catalog";
import { ConfirmDialog } from "../components/Dialog";
import { formatDateTime } from "../components/format";
import { usePagedList } from "../components/lists";
import { Notice, useNotice } from "../components/Notice";
import { LoadState } from "../components/Section";
import { errorText } from "../errors";
import { nameMessage, newPasswordMessage } from "../validation";
import { EmailConfirmation } from "./EmailConfirmation";
import "./permissions.css";

const appRoute = getRouteApi("/_app");

/** The signed-in user's own account: name, password, sessions and permissions. */
export function AccountPage() {
  const { t } = useI18n();
  useDocumentTitle("admin.account.title");
  return (
    <Page title={t("admin.account.title")} lead={t("admin.account.lead")}>
      <AccountSections />
    </Page>
  );
}

/** The account's parts, also shown in the settings under "Profile and language". */
export function AccountSections() {
  return (
    <>
      <ProfileSection />
      <PreferencesSection />
      <PasswordSection />
      <SessionsSection />
      <PermissionsSection />
      <TeamsSection />
      <OrganizationsSection />
    </>
  );
}

function AccountSection({
  title,
  lead,
  id,
  children,
}: {
  title: string;
  lead?: string;
  /** The anchor other pages link to (`#sessions`). */
  id?: string;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section id={id} className="admin-section admin-account__section" aria-labelledby={titleId}>
      <div className="admin-section__heading">
        <h2 id={titleId}>{title}</h2>
        {lead === undefined ? null : <p className="admin-section__lead">{lead}</p>}
      </div>
      {children}
    </section>
  );
}

function ProfileSection() {
  const { t } = useI18n();
  const { me } = appRoute.useRouteContext();
  const router = useRouter();
  const queryClient = useQueryClient();
  const notice = useNotice();
  const [name, setName] = useState(me.name);
  const [error, setError] = useState<string | undefined>(undefined);
  const save = useMutation({
    mutationFn: (input: { next: string; previous: string; undo: boolean }) =>
      updateMyName(input.next),
    onSuccess: async (_, { next, previous, undo }) => {
      await queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
      // The shell reads the user from the route context, which the guard fills on navigation.
      await router.invalidate();
      setName(next);
      const message = t("admin.account.nameSaved");
      notice.show(
        undo
          ? { message }
          : { message, undo: () => save.mutate({ next: previous, previous: next, undo: true }) },
      );
    },
    onError: (failure) => notice.showError(errorText(t, failure)),
  });

  function commit() {
    const problem = nameMessage(name, "validation.nameRequired");
    setError(problem === undefined ? undefined : t(problem.key, problem.params));
    const next = trimWhitespace(name);
    if (problem === undefined && next !== me.name && !save.isPending) {
      save.mutate({ next, previous: me.name, undo: false });
    }
  }

  return (
    <AccountSection title={t("admin.account.profile")}>
      <Notice notice={notice.notice} onDismiss={notice.clear} />
      <div className="form admin-account__form">
        <TextField
          label={t("admin.account.name")}
          autoComplete="name"
          value={name}
          onValueChange={(value) => {
            setName(value);
            setError(undefined);
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            // Enter also confirms an input method candidate; that must not save.
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              commit();
            }
          }}
          error={error}
        />
        <Field label={t("admin.account.email")} hint={t("admin.account.emailHint")} readOnlyValue>
          <span>{me.email}</span>
        </Field>
        {me.emailConfirmed === false ? <EmailConfirmation email={me.email} /> : null}
      </div>
    </AccountSection>
  );
}

type PasswordField = "current" | "next" | "confirm";

/**
 * Changing the password is the one form here with an explicit save: the three fields depend on
 * each other and the server checks the current password with the new one.
 */
function PasswordSection() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const notice = useNotice();
  const empty = { current: "", next: "", confirm: "" };
  const [values, setValues] = useState(empty);
  const [errors, setErrors] = useState<Partial<Record<PasswordField, string>>>({});
  // With a second factor, a new password needs a fresh confirmation of it first.
  const [confirming, setConfirming] = useState(false);
  const security = useQuery({
    queryKey: securityKeys.status,
    queryFn: ({ signal }) => fetchSecurity(signal),
    enabled: confirming,
  });
  const refs = {
    current: useRef<HTMLInputElement>(null),
    next: useRef<HTMLInputElement>(null),
    confirm: useRef<HTMLInputElement>(null),
  };
  const change = useMutation({
    mutationFn: () => changeMyPassword({ current: values.current, new: values.next }),
    onSuccess: async () => {
      setValues(empty);
      notice.show({ message: t("admin.account.passwordChanged") });
      // The server ended every other session.
      await queryClient.invalidateQueries({ queryKey: adminKeys.sessions });
    },
    onError: (failure) => {
      if (isApiError(failure, "confirmation_required")) {
        setConfirming(true);
        return;
      }
      // A wrong current password is a validation error of the field "current".
      if (isApiError(failure, "validation") && failure.field === "current") {
        setErrors({ current: t("admin.account.currentWrong") });
        refs.current.current?.focus();
        return;
      }
      if (isApiError(failure, "validation") && failure.field === "new") {
        setErrors({ next: t("validation.serverRejected") });
        refs.next.current?.focus();
        return;
      }
      notice.showError(errorText(t, failure));
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (change.isPending) {
      return;
    }
    const found: Partial<Record<PasswordField, string>> = {};
    if (values.current === "") {
      found.current = t("validation.passwordRequired");
    }
    const problem = newPasswordMessage(values.next);
    if (problem !== undefined) {
      found.next = t(problem.key, problem.params);
    } else if (values.confirm !== values.next) {
      found.confirm = t("admin.account.confirmMismatch");
    }
    setErrors(found);
    const invalid = (["current", "next", "confirm"] as const).find((field) => found[field]);
    if (invalid !== undefined) {
      refs[invalid].current?.focus();
      return;
    }
    notice.clear();
    change.mutate();
  }

  function edit(field: PasswordField) {
    return (value: string) => {
      setValues({ ...values, [field]: value });
      setErrors({ ...errors, [field]: undefined });
    };
  }

  return (
    <AccountSection title={t("admin.account.password")} lead={t("admin.account.passwordLead")}>
      <Notice notice={notice.notice} onDismiss={notice.clear} />
      <form className="form admin-account__form" noValidate onSubmit={submit}>
        <TextField
          ref={refs.current}
          label={t("admin.account.currentPassword")}
          type="password"
          autoComplete="current-password"
          value={values.current}
          onValueChange={edit("current")}
          error={errors.current}
        />
        <TextField
          ref={refs.next}
          label={t("admin.account.newPassword")}
          hint={t("admin.users.passwordHint", { count: MIN_PASSWORD_LENGTH })}
          type="password"
          autoComplete="new-password"
          value={values.next}
          onValueChange={edit("next")}
          error={errors.next}
        />
        <TextField
          ref={refs.confirm}
          label={t("admin.account.confirmPassword")}
          type="password"
          autoComplete="new-password"
          value={values.confirm}
          onValueChange={edit("confirm")}
          error={errors.confirm}
        />
        <div className="form__actions">
          <Button type="submit" variant="primary" loading={change.isPending}>
            {t("admin.account.changePassword")}
          </Button>
        </div>
      </form>
      {confirming && security.data !== undefined ? (
        <ConfirmFactorDialog
          open
          title={t("security.dialog.confirmTitle")}
          confirmLabel={t("admin.account.changePassword")}
          status={security.data}
          onClose={() => setConfirming(false)}
          action={async () => {
            setConfirming(false);
            change.mutate();
          }}
        >
          {t("security.dialog.passwordText")}
        </ConfirmFactorDialog>
      ) : null}
    </AccountSection>
  );
}

function SessionsSection() {
  const { dateLocale, t, timeZone } = useI18n();
  const queryClient = useQueryClient();
  const notice = useNotice();
  const sessions = usePagedList(adminKeys.sessions, (cursor) => listMySessions(cursor));
  const [confirming, setConfirming] = useState(false);
  const list = sessions.items ?? [];
  const keys = useRowKeys(list.length);
  const refresh = () => queryClient.invalidateQueries({ queryKey: adminKeys.sessions });

  const revoke = useMutation({
    mutationFn: (session: Session) => revokeSession(session.id),
    onSuccess: async () => {
      await refresh();
      notice.show({ message: t("admin.account.sessionRevoked") });
    },
    onError: (failure) => notice.showError(errorText(t, failure)),
  });
  const revokeOthers = useMutation({
    mutationFn: revokeOtherSessions,
    onSuccess: async () => {
      setConfirming(false);
      await refresh();
      notice.show({ message: t("admin.account.othersRevoked") });
    },
  });
  const others = list.filter((session) => !session.current);

  return (
    <AccountSection
      id="sessions"
      title={t("admin.account.sessions")}
      lead={t("admin.account.sessionsLead")}
    >
      <Notice notice={notice.notice} onDismiss={notice.clear} />
      {sessions.items === undefined ? (
        <LoadState error={sessions.query.error} onRetry={() => void sessions.query.refetch()} />
      ) : (
        <List label={t("admin.account.sessions")} {...keys.listProps}>
          {list.map((session, index) => {
            const created = formatDateTime(session.createdAt, dateLocale, timeZone);
            return (
              <Row
                key={session.id}
                {...keys.rowProps(index)}
                title={t("admin.account.sessionCreated", { date: created })}
                meta={t("admin.account.sessionTimes", {
                  seen: formatDateTime(session.lastSeenAt, dateLocale, timeZone),
                  expires: formatDateTime(session.expiresAt, dateLocale, timeZone),
                })}
                actions={
                  session.current ? (
                    <Badge>{t("admin.account.thisBrowser")}</Badge>
                  ) : (
                    <Button
                      aria-label={t("admin.account.revokeNamed", { date: created })}
                      loading={revoke.isPending}
                      onClick={() => {
                        if (!revoke.isPending) {
                          revoke.mutate(session);
                        }
                      }}
                    >
                      {t("admin.account.revoke")}
                    </Button>
                  )
                }
              />
            );
          })}
        </List>
      )}
      {sessions.hasMore ? (
        <Button onClick={sessions.loadMore}>{t("admin.common.showMore")}</Button>
      ) : null}
      {others.length === 0 ? null : (
        <div className="form__actions">
          <Button
            onClick={() => {
              revokeOthers.reset();
              setConfirming(true);
            }}
          >
            {t("admin.account.revokeOthers")}
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={confirming}
        title={t("admin.account.revokeOthersTitle")}
        confirmLabel={t("admin.account.revokeOthersConfirm")}
        busy={revokeOthers.isPending}
        error={revokeOthers.error === null ? null : errorText(t, revokeOthers.error)}
        onClose={() => setConfirming(false)}
        onConfirm={() => revokeOthers.mutate()}
      >
        {t("admin.account.revokeOthersText")}
      </ConfirmDialog>
    </AccountSection>
  );
}

/**
 * The user's organizations, each of which they may leave on their own; only the last owner of an
 * organization stays (`members.last_owner`).
 */
function OrganizationsSection() {
  const { t } = useI18n();
  const { me } = appRoute.useRouteContext();
  const router = useRouter();
  const queryClient = useQueryClient();
  const notice = useNotice();
  const current = useCurrentOrg();
  const [leaving, setLeaving] = useState<OrgMembership | null>(null);
  const keys = useRowKeys(me.orgs.length);
  const leave = useMutation({
    mutationFn: (org: OrgMembership) => leaveOrg(org.id),
    onSuccess: async (_, org) => {
      setLeaving(null);
      // Every page reads its organization when it loads: leaving the current one starts over.
      if (org.id === current?.id) {
        window.location.assign(withBase("/"));
        return;
      }
      await queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
      await router.invalidate();
      notice.show({ message: t("admin.account.orgLeft", { name: org.name }) });
    },
  });
  if (me.orgs.length === 0) {
    return null;
  }
  const leaveError =
    leave.error === null
      ? null
      : errorReason(leave.error)?.reason === "members.last_owner"
        ? t("admin.account.orgLastOwner")
        : errorText(t, leave.error);
  return (
    <AccountSection
      id="organizations"
      title={t("admin.account.orgs")}
      lead={t("admin.account.orgsLead")}
    >
      <Notice notice={notice.notice} onDismiss={notice.clear} />
      <List label={t("admin.account.orgs")} {...keys.listProps}>
        {me.orgs.map((org, index) => (
          <Row
            key={org.id}
            {...keys.rowProps(index)}
            title={org.name}
            meta={membershipRoleLabel(t, org)}
            actions={
              <Button
                aria-label={t("admin.account.orgLeaveNamed", { name: org.name })}
                onClick={() => {
                  leave.reset();
                  setLeaving(org);
                }}
              >
                {t("admin.account.orgLeave")}
              </Button>
            }
          />
        ))}
      </List>
      <ConfirmDialog
        open={leaving !== null}
        title={t("admin.account.orgLeaveTitle")}
        confirmLabel={t("admin.account.orgLeaveConfirm")}
        busy={leave.isPending}
        error={leaveError}
        onClose={() => setLeaving(null)}
        onConfirm={() => {
          if (leaving !== null) {
            leave.mutate(leaving);
          }
        }}
      >
        {t("admin.account.orgLeaveText", { name: leaving?.name ?? "" })}
      </ConfirmDialog>
    </AccountSection>
  );
}

/**
 * The teams the user belongs to in the current organization, read-only. The team context lists
 * them (also every other team for org admins, which are left out here).
 */
function TeamsSection() {
  const { t } = useI18n();
  const org = useCurrentOrg();
  const { context, settled } = useTeamContext();
  if (org === undefined || !settled) {
    return null;
  }
  const teams = context.teams.filter((team) => team.member);
  return (
    <AccountSection
      title={t("admin.account.teams")}
      lead={t("admin.account.teamsLead", { org: org.name })}
    >
      {teams.length === 0 ? (
        <p className="admin-empty">{t("admin.account.noTeams", { org: org.name })}</p>
      ) : (
        <List label={t("admin.account.teams")}>
          {teams.map((team) => (
            <Row
              key={team.id}
              title={team.name}
              meta={
                team.maintainer
                  ? t("admin.teams.teamRole.maintainer")
                  : t("admin.teams.teamRole.member")
              }
            />
          ))}
        </List>
      )}
    </AccountSection>
  );
}

/**
 * One right as a row: the plain-language name as the title, its key as quiet mono meta, and
 * "Warum?" at the row's end, in line with every other row's.
 */
function PermissionRow({ permission, held }: { permission: Permission; held: boolean }) {
  const { t } = useI18n();
  return (
    <Row
      className="admin-permission-row"
      title={t(PERMISSION_TEXT[permission])}
      meta={<code className="admin-permission-key">{permission}</code>}
      actions={<WhyCanI permission={permission} held={held} />}
    />
  );
}

/** The user's role and permissions in the current organization, each with where it comes from. */
function PermissionsSection() {
  const { t } = useI18n();
  const org = useCurrentOrg();
  const permissions = useOrgPermissions();
  if (org === undefined) {
    return null;
  }
  const all = PERMISSION_GROUPS.flatMap((group) => group.permissions);
  const held = all.filter((permission) => permissions.has(permission));
  const missing = all.filter((permission) => !permissions.has(permission));
  return (
    <AccountSection
      title={t("admin.account.permissions")}
      lead={t("admin.account.permissionsLead", {
        org: org.name,
        role: membershipRoleLabel(t, org),
      })}
    >
      {!permissions.loaded ? null : held.length === 0 ? (
        <p className="admin-empty">{t("admin.account.noPermissions")}</p>
      ) : (
        <List label={t("admin.account.permissions")}>
          {held.map((permission) => (
            <PermissionRow key={permission} permission={permission} held />
          ))}
        </List>
      )}
      {/* What is missing, each with the roles that would give it (RG-45). */}
      {!permissions.loaded || missing.length === 0 ? null : (
        <details className="admin-permission-missing">
          <summary>{t("admin.account.missingPermissions", { count: missing.length })}</summary>
          <List label={t("admin.account.missingPermissions", { count: missing.length })}>
            {missing.map((permission) => (
              <PermissionRow key={permission} permission={permission} held={false} />
            ))}
          </List>
        </details>
      )}
    </AccountSection>
  );
}
