import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { type FormEvent, useDeferredValue, useId, useState } from "react";
import { Button } from "../../../components/Button";
import { Field, Input } from "../../../components/Field";
import { Icon } from "../../../components/Icon";
import { List, Row } from "../../../components/List";
import { Notice as KitNotice } from "../../../components/Notice";
import { Select } from "../../../components/Select";
import { ToolbarMenu } from "../../../components/ToolbarMenu";
import { useI18n } from "../../../i18n/i18n";
import { useConfirmedCalls } from "../../security/ConfirmFactorDialog";
import { SecondFactorBadge } from "../../security/ResetDialog";
import {
  type AdminUser,
  addMember,
  adminKeys,
  changeMemberRole,
  endUserSession,
  endUserSessions,
  fetchUser,
  listOrgs,
  listUserSessions,
  MAX_PAGE_SIZE,
  removeMember,
  type UserOrg,
} from "../api";
import { ConfirmDialog, Dialog } from "../components/Dialog";
import { formatDateTime } from "../components/format";
import { usePagedList } from "../components/lists";
import { Notice, useNotice } from "../components/Notice";
import { PagedSelect } from "../components/PagedSelect";
import { LoadState, Section } from "../components/Section";
import { errorText } from "../errors";
import { MEMBER_ERRORS } from "../errorTexts";
import { allowedWhen, useAdminAccess } from "../sections";
import { roleText } from "./UsersPage";

const userRoute = getRouteApi("/_app/admin/server/users/$userId");

/** The roles a server admin gives when adding someone to an organization. */
const ADD_ROLES = ["viewer", "editor", "admin", "owner"] as const;

/** One account as a route; keyed, so moving between accounts starts with fresh state. */
export function UserRoutePage() {
  const { userId } = userRoute.useParams();
  return <UserPage key={userId} userId={userId} />;
}

/**
 * One account for server admins (board Access084, frame 4): what it is, the organizations it
 * belongs to with a way to add it to another one directly (D4), and its sessions with a sign-out.
 */
function UserPage({ userId }: { userId: string }) {
  const { t, language, timeZone } = useI18n();
  const access = useAdminAccess();
  const queryClient = useQueryClient();
  const notice = useNotice();
  const confirmed = useConfirmedCalls();
  const user = useQuery({
    queryKey: adminKeys.user(userId),
    queryFn: () => fetchUser(userId),
    enabled: access.isServerAdmin,
  });
  const sessions = usePagedList(
    adminKeys.userSessions(userId),
    (cursor) => listUserSessions(userId, cursor),
    access.isServerAdmin,
  );
  const [adding, setAdding] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  // The membership being removed ("Aus Organisation entfernen"; the account stays, RG-8).
  const [removing, setRemoving] = useState<UserOrg | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: adminKeys.server });
  const when = (ms: number) => formatDateTime(ms, language, timeZone);

  const endAll = useMutation({
    mutationFn: () => confirmed.run(() => endUserSessions(userId)),
    onSuccess: async (ended) => {
      setSigningOut(false);
      await refresh();
      notice.show({ message: t("admin.userPage.signedOut", { count: ended }) });
    },
  });
  const endOne = useMutation({
    mutationFn: (sessionId: string) => confirmed.run(() => endUserSession(userId, sessionId)),
    onSuccess: async () => {
      await refresh();
      notice.show({ message: t("admin.userPage.sessionEnded") });
    },
    onError: (error) => notice.showError(errorText(t, error)),
  });

  // A role change applies at once, with undo; the server's member guards decide (RG-8).
  const changeRole = useMutation({
    mutationFn: (input: { org: UserOrg; role: string; undo: boolean }) =>
      changeMemberRole(input.org.id, userId, input.role),
    onSuccess: async (_, { org, undo }) => {
      await refresh();
      const message = t("admin.userPage.roleChanged", { org: org.name });
      notice.show(
        undo
          ? { message }
          : { message, undo: () => changeRole.mutate({ org, role: org.role, undo: true }) },
      );
    },
    onError: (error) => notice.showError(errorText(t, error, MEMBER_ERRORS)),
  });
  const remove = useMutation({
    mutationFn: (org: UserOrg) => removeMember(org.id, userId),
    onSuccess: async (_, org) => {
      setRemoving(null);
      await refresh();
      notice.show({
        message: t("admin.userPage.removed", { name: user.data?.name ?? "", org: org.name }),
      });
    },
  });

  const data = user.data;
  const back = (
    <Link to="/admin/server/users" className="back-link">
      <Icon name="back" />
      {t("admin.userPage.back")}
    </Link>
  );
  const rows = sessions.items ?? [];
  return (
    <Section
      title="admin.users.title"
      heading={data?.name}
      back={back}
      allowed={allowedWhen(access, access.isServerAdmin)}
    >
      <Notice notice={notice.notice} onDismiss={notice.clear} />
      {data === undefined ? (
        <LoadState error={user.error} onRetry={() => void user.refetch()} />
      ) : (
        <>
          <div className="admin-subsection">
            <h3>{t("admin.userPage.account")}</h3>
            <List label={t("admin.userPage.account")}>
              <Row title={t("admin.userPage.email")} detail={data.email} />
              <Row title={t("admin.userPage.created")} detail={when(data.createdAt)} />
              <Row
                title={t("admin.userPage.lastActive")}
                detail={
                  data.lastActiveAt == null ? t("admin.users.neverActive") : when(data.lastActiveAt)
                }
              />
              <Row
                title={t("admin.userPage.signIn")}
                detail={data.signInProvider ?? t("admin.userPage.password")}
              />
              <Row
                title={t("admin.users.serverAdmin")}
                detail={t(data.isServerAdmin ? "admin.userPage.yes" : "admin.userPage.no")}
              />
              <Row
                title={t("admin.users.lockedLabel")}
                detail={t(data.disabled ? "admin.userPage.yes" : "admin.userPage.no")}
              />
              <Row
                title={t("admin.userPage.secondFactor")}
                actions={<SecondFactorBadge summary={data.secondFactor} />}
              />
            </List>
          </div>

          <div className="admin-subsection">
            <div className="admin-subsection__header">
              <h3>{t("admin.userPage.orgs")}</h3>
              {data.disabled ? null : (
                <Button onClick={() => setAdding(true)}>{t("admin.userPage.addToOrg")}</Button>
              )}
            </div>
            {(data.orgs ?? []).length === 0 ? (
              <p className="admin-empty">{t("admin.users.noOrg")}</p>
            ) : (
              <List label={t("admin.userPage.orgs")}>
                {(data.orgs ?? []).map((org) => (
                  <Row
                    key={org.id}
                    title={org.name}
                    meta={t("admin.userPage.joined", { date: when(org.joinedAt) })}
                    actions={
                      <>
                        <Select
                          aria-label={t("admin.userPage.roleIn", { org: org.name })}
                          value={org.role}
                          disabled={changeRole.isPending}
                          onChange={(role) => {
                            if (role !== org.role) {
                              changeRole.mutate({ org, role, undo: false });
                            }
                          }}
                        >
                          {/* A custom role stays as it is; built-in ones can be picked. */}
                          {ADD_ROLES.some((role) => role === org.role) ? null : (
                            <option value={org.role}>{roleText(t, org)}</option>
                          )}
                          {ADD_ROLES.map((role) => (
                            <option key={role} value={role}>
                              {t(`admin.role.${role}`)}
                            </option>
                          ))}
                        </Select>
                        <ToolbarMenu
                          label={t("admin.userPage.orgActions", { org: org.name })}
                          icon="more"
                          entries={[
                            {
                              key: "remove",
                              label: t("admin.userPage.removeFromOrg"),
                              onSelect: () => {
                                remove.reset();
                                setRemoving(org);
                              },
                            },
                          ]}
                        />
                      </>
                    }
                  />
                ))}
              </List>
            )}
          </div>

          <div className="admin-subsection">
            <div className="admin-subsection__header">
              <h3>{t("admin.userPage.sessions")}</h3>
              {rows.length === 0 ? null : (
                <Button
                  onClick={() => {
                    endAll.reset();
                    setSigningOut(true);
                  }}
                >
                  {t("admin.userPage.signOutAll")}
                </Button>
              )}
            </div>
            {sessions.items === undefined ? (
              <LoadState
                error={sessions.query.error}
                onRetry={() => void sessions.query.refetch()}
              />
            ) : rows.length === 0 ? (
              <p className="admin-empty">{t("admin.userPage.noSessions")}</p>
            ) : (
              <List label={t("admin.userPage.sessions")}>
                {rows.map((session) => (
                  <Row
                    key={session.id}
                    title={t("admin.userPage.sessionSince", { date: when(session.createdAt) })}
                    meta={t("admin.userPage.sessionSeen", { date: when(session.lastSeenAt) })}
                    detail={methodText(t, session.signInMethod)}
                    actions={
                      <Button
                        aria-label={t("admin.userPage.endSessionNamed", {
                          date: when(session.createdAt),
                        })}
                        aria-disabled={endOne.isPending}
                        onClick={() => {
                          if (!endOne.isPending) {
                            endOne.mutate(session.id);
                          }
                        }}
                      >
                        {t("admin.userPage.endSession")}
                      </Button>
                    }
                  />
                ))}
              </List>
            )}
            {sessions.hasMore ? (
              <Button onClick={sessions.loadMore}>{t("admin.common.showMore")}</Button>
            ) : null}
          </div>
        </>
      )}
      <ConfirmDialog
        open={removing !== null}
        title={t("admin.userPage.removeTitle", {
          name: data?.name ?? "",
          org: removing?.name ?? "",
        })}
        confirmLabel={t("admin.userPage.removeConfirm")}
        busy={remove.isPending}
        error={remove.error === null ? undefined : errorText(t, remove.error, MEMBER_ERRORS)}
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          if (removing !== null && !remove.isPending) {
            remove.mutate(removing);
          }
        }}
      >
        {t("admin.userPage.removeText")}
      </ConfirmDialog>
      {adding && data !== undefined ? (
        <AddToOrgDialog
          user={data}
          run={confirmed.run}
          onClose={() => setAdding(false)}
          onAdded={async (org) => {
            setAdding(false);
            await refresh();
            notice.show({ message: t("admin.userPage.added", { name: data.name, org }) });
          }}
        />
      ) : null}
      <Dialog
        open={signingOut}
        role="alertdialog"
        title={t("admin.userPage.signOutTitle")}
        onClose={() => setSigningOut(false)}
        footer={
          <Button
            variant="danger"
            loading={endAll.isPending}
            onClick={() => {
              if (!endAll.isPending) {
                endAll.mutate();
              }
            }}
          >
            {t("admin.userPage.signOutAll")}
          </Button>
        }
      >
        <p>{t("admin.userPage.signOutText", { name: data?.name ?? "" })}</p>
        {endAll.error === null ? null : (
          <KitNotice tone="danger" role="alert">
            {errorText(t, endAll.error)}
          </KitNotice>
        )}
      </Dialog>
      {confirmed.dialog}
    </Section>
  );
}

/** How a session signed in, as text. */
function methodText(t: ReturnType<typeof useI18n>["t"], method: string): string {
  switch (method) {
    case "password":
      return t("admin.userPage.method.password");
    case "break_glass":
      return t("admin.userPage.method.breakGlass");
    case "directory":
      return t("admin.userPage.method.directory");
    case "provider":
      return t("admin.userPage.method.provider");
    default:
      return t("admin.userPage.method.unknown");
  }
}

/**
 * Adds the account to an organization it is not in, directly (D4): no invitation, a mail tells
 * the person. Runs through server-admin access, which confirms the second factor once.
 */
function AddToOrgDialog({
  user,
  run,
  onClose,
  onAdded,
}: {
  user: AdminUser;
  run: <T>(call: () => Promise<T>) => Promise<T>;
  onClose: () => void;
  onAdded: (org: string) => void;
}) {
  const { t } = useI18n();
  // The server searches the names, so every organization can be found, not only a first page.
  const [search, setSearch] = useState("");
  const q = useDeferredValue(search.trim());
  // Page by page: beyond the first 200 matches "Show more" loads the next ones into the select.
  const orgs = usePagedList(
    [...adminKeys.orgs, "all", q],
    (cursor) => listOrgs(cursor, MAX_PAGE_SIZE, q),
    true,
    true,
  );
  const orgFieldId = useId();
  const member = new Set((user.orgs ?? []).map((org) => org.id));
  const options = orgs.items?.filter((org) => !member.has(org.id));
  const [orgId, setOrgId] = useState("");
  const [role, setRole] = useState<(typeof ADD_ROLES)[number]>("viewer");
  const chosen = options?.find((org) => org.id === orgId) ?? options?.[0];
  const add = useMutation({
    mutationFn: (target: { id: string; name: string }) =>
      run(() => addMember(target.id, { email: user.email, role })),
    onSuccess: (_, target) => onAdded(target.name),
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (chosen !== undefined && !add.isPending) {
      add.mutate(chosen);
    }
  }

  return (
    <Dialog
      open
      title={t("admin.userPage.addTitle", { name: user.name })}
      onClose={onClose}
      onSubmit={submit}
      footer={
        options === undefined || options.length === 0 ? undefined : (
          <Button
            variant="primary"
            type="submit"
            aria-disabled={add.isPending || chosen === undefined}
          >
            {t("admin.userPage.addSubmit")}
          </Button>
        )
      }
    >
      {options === undefined ? (
        <LoadState error={orgs.query.error} onRetry={() => void orgs.query.refetch()} />
      ) : options.length === 0 && q === "" && !orgs.hasMore ? (
        <p>{t("admin.userPage.inEveryOrg")}</p>
      ) : (
        <>
          <Field label={t("admin.userPage.orgSearch")}>
            <Input
              type="search"
              value={search}
              autoComplete="off"
              data-autofocus
              onChange={(event) => setSearch(event.target.value)}
            />
          </Field>
          {options.length === 0 && !orgs.hasMore ? (
            <p role="status">{t("admin.userPage.noOrgFound")}</p>
          ) : (
            <Field label={t("admin.userPage.org")} id={orgFieldId}>
              <PagedSelect
                id={orgFieldId}
                value={chosen?.id ?? ""}
                onChange={setOrgId}
                options={options.map((org) => ({ id: org.id, label: org.name }))}
                error={orgs.query.error}
                onRetry={() => void orgs.query.refetch()}
                hasMore={orgs.hasMore}
                onMore={orgs.loadMore}
                loadingMore={orgs.loadingMore}
              />
            </Field>
          )}
          <Field label={t("admin.userPage.role")} hint={t("admin.userPage.addHint")}>
            <Select
              value={role}
              onChange={(next) => setRole(ADD_ROLES.find((option) => option === next) ?? "viewer")}
            >
              {ADD_ROLES.map((option) => (
                <option key={option} value={option}>
                  {t(`admin.role.${option}`)}
                </option>
              ))}
            </Select>
          </Field>
          {add.error === null ? null : (
            <KitNotice tone="danger" role="alert">
              {errorText(t, add.error)}
            </KitNotice>
          )}
        </>
      )}
    </Dialog>
  );
}
