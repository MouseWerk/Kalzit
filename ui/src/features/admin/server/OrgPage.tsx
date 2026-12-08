import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link, useRouter } from "@tanstack/react-router";
import { lazy, type ReactNode, Suspense, useContext, useId, useState } from "react";
import { isApiError } from "../../../api/client";
import { orgQuery } from "../../../api/orgs";
import { Button } from "../../../components/Button";
import { Icon } from "../../../components/Icon";
import { List, Row } from "../../../components/List";
import { TabPanel, Tabs } from "../../../components/Tabs";
import { ToolbarMenu } from "../../../components/ToolbarMenu";
import { loadArea, type MessageKey, useI18n } from "../../../i18n/i18n";
import { isOrgGateCode, type OrgGateCode, OrgGatePageContext } from "../../../org/gateCodes";
import { switchOrg } from "../../../org/useOrg";
import { useConfirmedCalls } from "../../security/ConfirmFactorDialog";
import { type AdminOrgDetail, fetchOrgDetail } from "../accountsApi";
import { adminKeys, renameOrg, resetOrgSignInRules, restoreOrg } from "../api";
import { roleLabel } from "../catalog";
import { ConfirmDialog } from "../components/Dialog";
import { formatDateTime } from "../components/format";
import { NameDialog } from "../components/NameDialog";
import { Notice, useNotice } from "../components/Notice";
import { DeleteOrgDialog, QuotasPanel, useQuotaText } from "../components/OrgLimits";
import { LoadState, Section } from "../components/Section";
import { errorText } from "../errors";
import { MembersPage } from "../org/MembersPage";
import { RoleEditorPage } from "../org/RoleEditorPage";
import { RolesPage } from "../org/RolesPage";
import { TeamPage } from "../org/TeamPage";
import { TeamsPage } from "../org/TeamsPage";
import type { OrgTabKey } from "../routes";
import {
  type AdminLinks,
  type AdminScope,
  AdminScopeContext,
  type AdminTo,
  allowedWhen,
  useAdminAccess,
} from "../sections";
import { TeamGroupProvidersDialog } from "./OrgsPage";

// The audit tab names its entries with the server administration's texts, which load with it.
const AuditPage = lazy(() =>
  loadArea("serverAdmin").then(() =>
    import("../org/AuditPage").then((m) => ({ default: m.AuditPage })),
  ),
);

/** A tab of the organization detail (board Access084, frame 3; RG-2, D11): the route's list. */
export type OrgTab = OrgTabKey;

/** Every tab with its label, in the order shown; the type makes it name each tab of the route. */
const TAB_LABEL: Record<OrgTab, MessageKey> = {
  overview: "admin.orgPage.tab.overview",
  members: "admin.orgPage.tab.members",
  teams: "admin.orgPage.tab.teams",
  roles: "admin.orgPage.tab.roles",
  settings: "admin.orgPage.tab.settings",
  quotas: "admin.orgPage.tab.quotas",
  audit: "admin.orgPage.tab.audit",
};

const ORG_TABS = Object.keys(TAB_LABEL) as OrgTab[];

/** The tabs that work in the organization itself, through server-admin access (D5). */
const REACH_TABS: readonly OrgTab[] = ["members", "teams", "roles", "audit"];

// The route handle and the gate page come without imports of the app's start modules: a lazy
// page that imports those pulls them out of the first page load's chunk into chunks of their own.
// The shell hands the gate page down (`OrgGatePageContext`).
const appRoute = getRouteApi("/_app");

function Gate({ code, orgName }: { code: OrgGateCode; orgName: string }) {
  const GatePage = useContext(OrgGatePageContext);
  return GatePage === null ? null : <GatePage code={code} orgName={orgName} />;
}

const orgRoute = getRouteApi("/_app/admin/server/organizations/$orgId");
const orgTeamRoute = getRouteApi("/_app/admin/server/organizations/$orgId/teams/$teamId");
const orgRoleRoute = getRouteApi("/_app/admin/server/organizations/$orgId/roles/$roleId");

function orgPath(orgId: string): string {
  return `/admin/server/organizations/${encodeURIComponent(orgId)}`;
}

/** Where the organization pages link to inside the detail: its own tabs and sub-pages. */
function scopedLinks(orgId: string): AdminLinks {
  const base = orgPath(orgId);
  return {
    teams: `${base}/teams` as AdminTo,
    team: (teamId) => `${base}/teams/${encodeURIComponent(teamId)}` as AdminTo,
    roles: `${base}/roles` as AdminTo,
    role: (roleId) => `${base}/roles/${encodeURIComponent(roleId)}` as AdminTo,
  };
}

/**
 * The organization pages working on `orgId` through server-admin access: its permissions come
 * from `GET /api/orgs/{orgId}`, which refuses until the session confirmed its second factor (D5);
 * `gate` is that refusal.
 */
function useOrgScope(orgId: string, orgName: string, embedded: boolean) {
  const outer = useAdminAccess();
  const org = useQuery({ ...orgQuery(orgId), enabled: outer.isServerAdmin, retry: false });
  const granted = new Set<string>(org.data?.permissions ?? []);
  const scope: AdminScope = {
    access: {
      orgId,
      orgName,
      has: (permission) => granted.has(permission),
      isServerAdmin: outer.isServerAdmin,
      loaded: org.data !== undefined || org.isError,
    },
    links: scopedLinks(orgId),
    embedded,
  };
  const error = org.error;
  const gate = isApiError(error) && isOrgGateCode(error.code) ? error.code : undefined;
  return { scope, gate, outer };
}

/** The organization detail as a route; keyed, so moving between organizations starts fresh. */
export function OrgRoutePage() {
  const { orgId } = orgRoute.useParams();
  const { tab } = orgRoute.useSearch();
  return <OrgPage key={orgId} orgId={orgId} tab={tab ?? "overview"} />;
}

/**
 * One organization for server admins (board Access084, frame 3; RG-2, D11): seven tabs. Members,
 * teams and roles are the organization's own pages, working on it without switching the
 * workspace; "Organisation öffnen" switches into it for its content.
 */
function OrgPage({ orgId, tab }: { orgId: string; tab: OrgTab }) {
  const { dateLocale, t, timeZone } = useI18n();
  const access = useAdminAccess();
  const navigate = orgRoute.useNavigate();
  const router = useRouter();
  const { me } = appRoute.useRouteContext();
  const queryClient = useQueryClient();
  const notice = useNotice();
  const tabsId = useId();
  const confirmed = useConfirmedCalls();
  const detail = useQuery({
    queryKey: adminKeys.orgDetail(orgId),
    queryFn: () => fetchOrgDetail(orgId),
    enabled: access.isServerAdmin,
  });
  const data = detail.data;
  const { scope, gate } = useOrgScope(orgId, data?.name ?? "", true);
  const [renaming, setRenaming] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [teamGroups, setTeamGroups] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: adminKeys.server });
  const when = (ms: number) => formatDateTime(ms, dateLocale, timeZone);
  const resetRules = useMutation({
    mutationFn: () => confirmed.run(() => resetOrgSignInRules(orgId)),
    onSuccess: async () => {
      setResetting(false);
      await refresh();
      notice.show({ message: t("admin.orgs.rulesReset", { name: data?.name ?? "" }) });
    },
  });
  const restore = useMutation({
    mutationFn: () => restoreOrg(orgId),
    onSuccess: async (org) => {
      await refresh();
      notice.show({ message: t("admin.orgs.restored", { name: org.name }) });
    },
    onError: (error) => notice.showError(errorText(t, error)),
  });

  // Leaves the page first, so nothing unsaved is lost without its own question; then the app
  // starts over in the organization, with the band that says how the server admin works there.
  async function open() {
    if (data === undefined) {
      return;
    }
    await router.navigate({ to: "/" });
    if (router.state.location.pathname === "/") {
      switchOrg(me, orgId, me.orgs.some((org) => org.id === orgId) ? undefined : data.name);
    }
  }

  const inTrash = data?.deletedAt != null;
  const back = (
    <Link to="/admin/server/organizations" className="back-link">
      <Icon name="back" />
      {t("admin.orgPage.back")}
    </Link>
  );
  const lead =
    data === undefined
      ? undefined
      : [
          t("admin.orgPage.created", { date: when(data.createdAt) }),
          t(data.memberCount === 1 ? "admin.orgs.memberOne" : "admin.orgs.memberMany", {
            count: data.memberCount,
          }),
          t(data.ownerCount === 1 ? "admin.orgPage.ownerOne" : "admin.orgPage.ownerMany", {
            count: data.ownerCount,
          }),
          data.yourRole === null
            ? t("admin.orgPage.notMember")
            : t("admin.orgs.yourRole", { role: roleLabel(t, data.yourRole, undefined) }),
        ].join(" · ");
  const tabs = (inTrash ? (["overview"] as const) : ORG_TABS).map((key) => ({
    key,
    label: t(TAB_LABEL[key]),
  }));
  const shown: OrgTab = inTrash ? "overview" : tab;

  const actions =
    data === undefined ? undefined : inTrash ? (
      <Button
        aria-disabled={restore.isPending}
        onClick={() => {
          if (!restore.isPending) {
            restore.mutate();
          }
        }}
      >
        {t("admin.orgs.restore")}
      </Button>
    ) : (
      <>
        <Button variant="primary" onClick={() => void open()}>
          {t("admin.orgPage.open")}
        </Button>
        <ToolbarMenu
          label={t("admin.orgPage.more", { name: data.name })}
          icon="more"
          entries={[
            { key: "rename", label: t("admin.orgPage.rename"), onSelect: () => setRenaming(true) },
            {
              key: "rules",
              label: t("admin.orgs.resetRules"),
              onSelect: () => {
                resetRules.reset();
                setResetting(true);
              },
            },
            {
              key: "delete",
              label: t("admin.orgs.delete"),
              danger: true,
              onSelect: () => setDeleting(true),
            },
          ]}
        />
      </>
    );

  let body: ReactNode = null;
  if (data === undefined) {
    body = <LoadState error={detail.error} onRetry={() => void detail.refetch()} />;
  } else if (REACH_TABS.includes(shown) && gate !== undefined) {
    body = <Gate code={gate} orgName={data.name} />;
  } else if (shown === "overview") {
    body = <Overview org={data} onRename={() => setRenaming(true)} />;
  } else if (shown === "settings") {
    body = (
      <SettingsTab
        org={data}
        onReset={() => {
          resetRules.reset();
          setResetting(true);
        }}
        onTeamGroups={() => setTeamGroups(true)}
        onOpen={() => void open()}
        onDelete={() => setDeleting(true)}
      />
    );
  } else if (shown === "quotas") {
    body = <QuotasPanel scope="server" orgId={orgId} />;
  } else {
    body = (
      <AdminScopeContext.Provider value={scope}>
        {shown === "members" ? <MembersPage /> : null}
        {shown === "teams" ? <TeamsPage /> : null}
        {shown === "roles" ? <RolesPage /> : null}
        {shown === "audit" ? (
          <Suspense fallback={<p className="loading">{t("common.loading")}</p>}>
            <AuditPage />
          </Suspense>
        ) : null}
      </AdminScopeContext.Provider>
    );
  }

  return (
    <Section
      title="admin.orgs.title"
      heading={data?.name}
      back={back}
      leadText={lead}
      actions={actions}
      allowed={allowedWhen(access, access.isServerAdmin)}
      tabs={
        data === undefined ? undefined : (
          <Tabs
            label={t("admin.orgPage.tabs")}
            idBase={tabsId}
            tabs={tabs}
            value={shown}
            onChange={(next) => void navigate({ search: { tab: next }, replace: true })}
          />
        )
      }
    >
      <Notice notice={notice.notice} onDismiss={notice.clear} />
      {data === undefined ? (
        body
      ) : (
        <TabPanel idBase={tabsId} value={shown}>
          {body}
        </TabPanel>
      )}
      {confirmed.dialog}
      <ConfirmDialog
        open={resetting}
        title={t("admin.orgs.resetRulesTitle", { name: data?.name ?? "" })}
        confirmLabel={t("admin.orgs.resetRulesConfirm")}
        busy={resetRules.isPending}
        error={resetRules.error === null ? null : errorText(t, resetRules.error)}
        onClose={() => setResetting(false)}
        onConfirm={() => {
          if (!resetRules.isPending) {
            resetRules.mutate();
          }
        }}
      >
        {t("admin.orgs.resetRulesText")}
      </ConfirmDialog>
      {deleting ? (
        <DeleteOrgDialog
          scope="server"
          orgId={orgId}
          onClose={() => setDeleting(false)}
          onDeleted={async (name) => {
            setDeleting(false);
            await refresh();
            notice.show({ message: t("admin.orgs.deleted", { name }) });
          }}
        />
      ) : null}
      {teamGroups && data !== undefined ? (
        <TeamGroupProvidersDialog org={data} onClose={() => setTeamGroups(false)} />
      ) : null}
      {renaming && data !== undefined ? (
        <NameDialog
          open
          title={t("admin.orgs.renameTitle")}
          label={t("admin.orgs.name")}
          initial={data.name}
          submitLabel={t("admin.common.save")}
          onClose={() => setRenaming(false)}
          onSubmit={async (name) => {
            const before = data.name;
            await renameOrg(orgId, name);
            await refresh();
            notice.show({
              message: t("admin.orgs.renamed", { name }),
              undo: () => {
                void renameOrg(orgId, before)
                  .then(refresh)
                  .catch((error: unknown) => notice.showError(errorText(t, error)));
              },
            });
          }}
        />
      ) : null}
    </Section>
  );
}

/** A sign-in rule of the organization as a sentence; the server's rule where it inherits. */
function useSignInText() {
  const { t } = useI18n();
  return (org: AdminOrgDetail): string => {
    const password = org.signIn.localPassword === "off";
    const factor = org.signIn.twoFactorRequired;
    const parts = [
      password ? t("admin.orgPage.signIn.passwordOff") : t("admin.orgPage.signIn.passwordServer"),
      factor === "everyone"
        ? t("admin.orgPage.signIn.factorEveryone")
        : factor === "admins"
          ? t("admin.orgPage.signIn.factorAdmins")
          : t("admin.orgPage.signIn.factorServer"),
    ];
    return parts.join(", ");
  };
}

function Overview({ org, onRename }: { org: AdminOrgDetail; onRename: () => void }) {
  const { dateLocale, t, timeZone } = useI18n();
  const quotaText = useQuotaText();
  const signIn = useSignInText();
  const inTrash = org.deletedAt !== null;
  return (
    <List label={t("admin.orgPage.tab.overview")}>
      <Row
        title={t("admin.orgPage.name")}
        detail={org.name}
        actions={inTrash ? null : <Button onClick={onRename}>{t("admin.orgPage.rename")}</Button>}
      />
      {inTrash ? (
        <Row
          title={t("admin.orgPage.trash")}
          detail={t("admin.orgs.inTrash", {
            deleted: formatDateTime(org.deletedAt ?? 0, dateLocale, timeZone),
            purged: formatDateTime(org.purgeAt ?? org.deletedAt ?? 0, dateLocale, timeZone),
          })}
        />
      ) : null}
      <Row
        title={t("admin.orgPage.owners")}
        detail={
          org.owners.length === 0
            ? t("admin.orgPage.noOwner")
            : org.owners.map((owner) => owner.name).join(", ")
        }
      />
      <Row
        title={t("admin.orgPage.members")}
        detail={quotaText(org.memberCount, org.memberLimit)}
      />
      <Row
        title={t("admin.orgPage.content")}
        detail={t("admin.orgPage.contentText", {
          dashboards: org.dashboards,
          datasources: org.datasources,
          alertRules: org.alertRules,
          reports: org.reports,
        })}
      />
      <Row
        title={t("admin.orgPage.teamsAndRoles")}
        detail={t("admin.orgPage.teamsAndRolesText", {
          teams: org.teams,
          roles: org.customRoles,
          serviceAccounts: org.serviceAccounts,
        })}
      />
      <Row title={t("admin.orgPage.signIn")} detail={signIn(org)} />
      <Row
        title={t("admin.orgPage.publicLinks")}
        detail={t("admin.orgPage.publicLinksText", { count: org.publicLinks })}
      />
      <Row
        title={t("admin.orgPage.yourAccess")}
        detail={
          org.yourRole === null
            ? t("admin.orgPage.yourAccessReach")
            : t("admin.orgs.yourRole", { role: roleLabel(t, org.yourRole, undefined) })
        }
      />
    </List>
  );
}

/**
 * What only the server admin decides for the organization (board frame 3, tab "Einstellungen");
 * the organization's own switches stay in the organization, which "open" leads into.
 */
function SettingsTab({
  org,
  onReset,
  onTeamGroups,
  onOpen,
  onDelete,
}: {
  org: AdminOrgDetail;
  onReset: () => void;
  onTeamGroups: () => void;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const { t } = useI18n();
  const signIn = useSignInText();
  return (
    <>
      <List label={t("admin.orgPage.tab.settings")}>
        <Row
          title={t("admin.orgPage.settings.rules")}
          meta={t("admin.orgPage.settings.rulesText", { rules: signIn(org) })}
          actions={<Button onClick={onReset}>{t("admin.orgPage.settings.reset")}</Button>}
        />
        <Row
          title={t("admin.orgPage.settings.teamGroups")}
          meta={t("admin.orgPage.settings.teamGroupsText")}
          actions={<Button onClick={onTeamGroups}>{t("admin.orgs.teamGroups")}</Button>}
        />
        <Row
          title={t("admin.orgPage.settings.switches")}
          meta={t("admin.orgPage.settings.switchesText")}
          actions={
            <Button onClick={onOpen}>
              {t("admin.orgPage.settings.openIn", { name: org.name })}
            </Button>
          }
        />
      </List>
      <List label={t("admin.orgs.delete.cardTitle")}>
        <Row
          title={t("admin.orgs.delete.cardTitle")}
          meta={t("admin.orgPage.settings.deleteText")}
          actions={
            <Button variant="danger" onClick={onDelete}>
              {t("admin.orgs.delete")}
            </Button>
          }
        />
      </List>
    </>
  );
}

/** A team of the organization, from its detail (`Teams` tab), in the same scope. */
export function OrgTeamRoutePage() {
  const { orgId, teamId } = orgTeamRoute.useParams();
  return <ScopedPage key={`${orgId}/${teamId}`} orgId={orgId} kind={{ team: teamId }} />;
}

/** A role of the organization, from its detail (`Rollen` tab), in the same scope. */
export function OrgRoleRoutePage() {
  const { orgId, roleId } = orgRoleRoute.useParams();
  return <ScopedPage key={`${orgId}/${roleId}`} orgId={orgId} kind={{ role: roleId }} />;
}

function ScopedPage({ orgId, kind }: { orgId: string; kind: { team: string } | { role: string } }) {
  const access = useAdminAccess();
  const detail = useQuery({
    queryKey: adminKeys.orgDetail(orgId),
    queryFn: () => fetchOrgDetail(orgId),
    enabled: access.isServerAdmin,
  });
  const name = detail.data?.name ?? "";
  const { scope, gate } = useOrgScope(orgId, name, false);
  if (gate !== undefined) {
    return <Gate code={gate} orgName={name} />;
  }
  return (
    <AdminScopeContext.Provider value={scope}>
      {"team" in kind ? (
        <TeamPage teamId={kind.team} listPath={scope.links.teams} />
      ) : (
        <RoleEditorPage roleId={kind.role} />
      )}
    </AdminScopeContext.Provider>
  );
}
