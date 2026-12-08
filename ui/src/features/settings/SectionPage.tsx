import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link, Navigate, useLocation, useParams } from "@tanstack/react-router";
import { type ReactNode, useEffect, useLayoutEffect, useState } from "react";
import { ApiError } from "../../api/client";
import { Card } from "../../components/Card";
import { EmptyState } from "../../components/EmptyState";
import { Icon } from "../../components/Icon";
import { LazyPiece, type PieceSource, pieceSource } from "../../components/LazyPiece";
import { loadArea, useI18n } from "../../i18n/i18n";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { useCurrentOrg } from "../../org/useOrg";
import { PREFERENCES_KEY } from "../../preferences/preferences";
import { ShortcutsList } from "../../shell/ShortcutsHelp";
import { AccountSections } from "../admin/account/AccountPage";
import {
  adminKeys,
  listOrgSettings,
  listServerSettings,
  type Setting,
  updateOrgSetting,
  updateServerSetting,
} from "../admin/api";
import { OrgLimitsCards } from "../admin/components/OrgLimits";
import { LoadState } from "../admin/components/Section";
import { ConflictDialog, useSettingChanges } from "../admin/components/Settings";
import { SignInSection } from "../admin/sso/SignInSection";
import { AiOrgSection } from "../ai/admin/AiOrgSection";
import { AiServerSection } from "../ai/admin/AiServerSection";
import { errorReason } from "../datasources/reasons";
import { OrgPluginsSection } from "../plugins/OrgPluginsSection";
import { PluginsSection } from "../plugins/PluginsSection";
import { useConfirmedCalls } from "../security/ConfirmFactorDialog";
import { PolicyOverview } from "../security/PolicyOverview";
import { SecuritySection } from "../security/SecuritySection";
import { AboutSection } from "./AboutSection";
import { AcmeSection } from "./AcmeSection";
import { AppearanceSection } from "./AppearanceSection";
import { resetSetting } from "./api";
import { MailSection } from "./MailSection";
import { usePasswordOffWarning } from "./PasswordOffWarning";
import { QueryCacheCard } from "./QueryCacheCard";
import { type Changes, SettingRow } from "./rows";
import { SectionActionsSlot } from "./SectionActions";
import { sectionLabel, useSettingsAccess } from "./SettingsLayout";
import { findSection, rowId, SECTIONS, type SectionDef, UPDATES_PAGE_KEYS } from "./sections";
import { TransferSection } from "./TransferSection";
import "./settings.css";

// The sections of 0.7.5 load with their texts when they are opened, so the settings pages and
// the language stay as light as before. Pieces (LazyPiece): drawn at once when their code is
// already there, and a chunk that does not arrive leaves the page with a way to try again.
type NoProps = Record<never, never>;
const CORS_SECTION = pieceSource<NoProps>(() =>
  loadArea("serverAdmin")
    .then(() => import("./CorsSection"))
    .then((m) => ({ default: m.CorsSection })),
);
const REGISTRATION_SECTION = pieceSource<NoProps>(() =>
  loadArea("serverAdmin")
    .then(() => import("./RegistrationSection"))
    .then((m) => ({ default: m.RegistrationSection })),
);
const ACCOUNT_RULES_SECTION = pieceSource<NoProps>(() =>
  loadArea("serverAdmin")
    .then(() => import("./AccountRulesSection"))
    .then((m) => ({ default: m.AccountRulesSection })),
);
const OUTBOUND_SECTION = pieceSource<NoProps>(() =>
  loadArea("serverAdmin")
    .then(() => import("./OutboundSection"))
    .then((m) => ({ default: m.OutboundSection })),
);
const MAP_SECTION = pieceSource<NoProps>(() =>
  loadArea("map")
    .then(() => import("./MapSection"))
    .then((m) => ({ default: m.MapSection })),
);
const BACKUPS_SECTION = pieceSource<NoProps>(() =>
  loadArea("serverAdmin")
    .then(() => import("./BackupsSection"))
    .then((m) => ({ default: m.BackupsSection })),
);
const ORG_APPS_SECTION = pieceSource<NoProps>(() =>
  loadArea("apps")
    .then(() => import("../plugins/apps/OrgAppsSection"))
    .then((m) => ({ default: m.OrgAppsSection })),
);

/** A settings section that loads on first use; exported for its test. */
export function LazySection({ source }: { source: PieceSource<NoProps> }) {
  const { t } = useI18n();
  return (
    <LazyPiece
      source={source}
      props={{}}
      pending={
        <p className="loading" role="status">
          {t("common.loading")}
        </p>
      }
      failed={(retry) => (
        <LoadState error={new ApiError("network", 0, "chunk failed to load")} onRetry={retry} />
      )}
    />
  );
}

/** The second factor's policy, on the local tab of the sign-in section. */
const TWO_FACTOR_KEYS = ["security.two_factor_required", "security.two_factor_methods"] as const;

/** The row the address names (`#appearance.accent`), marked for a moment after a jump. */
export function useFoundRow(): string | null {
  const { hash } = useLocation();
  const [found, setFound] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (hash === "") {
      return;
    }
    const id = decodeURIComponent(hash.replace(/^#/, ""));
    setFound(id);
  }, [hash]);
  useEffect(() => {
    if (found === null) {
      return;
    }
    const element = document.getElementById(found);
    if (element !== null) {
      element.scrollIntoView?.({ block: "center" });
      // A locked value's control is turned off and cannot take the focus: then the row takes it
      // (rows have tabIndex -1), so the jump still ends where the value is.
      const control = element.querySelector<HTMLElement>(
        [
          ".settings-row__control input:not(:disabled)",
          ".settings-row__control select:not(:disabled)",
          ".settings-row__control textarea:not(:disabled)",
          ".settings-row__control button:not(:disabled)",
          ".settings-row__control output",
          "[data-found-control]:not(:disabled)",
        ].join(", "),
      );
      (control ?? element).focus({ preventScroll: true });
    }
    const timer = window.setTimeout(() => setFound(null), 2400);
    return () => window.clearTimeout(timer);
  }, [found]);
  return found;
}

export function SettingsIndex() {
  const access = useSettingsAccess();
  const first = SECTIONS.find((section) => section.visible(access) && section.group !== "footer");
  if (!access.permissions.loaded || first === undefined) {
    return null;
  }
  return <Navigate to="/settings/$section" params={{ section: first.id }} replace />;
}

export function SectionPage() {
  const { t } = useI18n();
  const { section: id } = useParams({ from: "/_app/settings/$section" });
  const access = useSettingsAccess();
  const org = useCurrentOrg();
  const section = findSection(id);
  useDocumentTitle(section?.label ?? "settings.title");
  const [actions, setActions] = useState<HTMLElement | null>(null);
  if (section === undefined || (access.permissions.loaded && !section.visible(access))) {
    return (
      <EmptyState icon="lock" title={t("admin.forbidden.title")}>
        {t("settings.noAccess")}
      </EmptyState>
    );
  }
  if (!access.permissions.loaded) {
    return null;
  }
  return (
    <section className="settings-section" aria-labelledby="settings-section-title">
      {/* data-layout: the layout rules of the e2e checks (e2e/support/layout-rules.ts). */}
      <header className="settings-section__header" data-layout="header">
        <div className="settings-section__heading" data-layout-part="title">
          <h2 id="settings-section-title">{sectionLabel(t, section, org?.name)}</h2>
          <p className="settings-section__lead">{t(section.lead)}</p>
        </div>
        <div
          className="settings-section__actions"
          ref={setActions}
          data-layout="row"
          data-layout-part="actions"
        />
      </header>
      <SectionActionsSlot value={actions}>
        <SectionBody section={section} />
      </SectionActionsSlot>
    </section>
  );
}

const appRoute = getRouteApi("/_app");

// Loaded with its texts when the section is opened: most people never share in public.
const MY_SHARES = pieceSource<Record<never, never>>(() =>
  loadArea("sharing")
    .then(() => import("../sharing/SharesPage"))
    .then((module) => ({ default: module.MySharesSection })),
);

/** The organization's quotas and, for its owners, its deletion (board Access084). */
function OrgLimitsSection() {
  const access = useSettingsAccess();
  if (access.orgId === undefined) {
    return null;
  }
  return (
    <OrgLimitsCards
      orgId={access.orgId}
      canRead={access.permissions.has("settings:read")}
      canDelete={access.permissions.has("org:delete")}
    />
  );
}

function SectionBody({ section }: { section: SectionDef }) {
  const { me } = appRoute.useRouteContext();
  switch (section.kind) {
    case "appearance":
      return <ServerSettings section={section} />;
    case "settings":
      return section.group === "org" ? (
        section.id === "organization" ? (
          <>
            <OrgSettings section={section} />
            <OrgLimitsSection />
          </>
        ) : (
          <OrgSettings section={section} />
        )
      ) : section.id === "datasources" ? (
        <>
          <ServerSettings section={section} />
          <QueryCacheCard />
        </>
      ) : (
        <ServerSettings section={section} />
      );
    case "network":
      return (
        <>
          <ServerSettings section={section} />
          <OutboundLink />
          <AcmeSection />
        </>
      );
    case "outbound":
      return <LazySection source={OUTBOUND_SECTION} />;
    case "signin":
      return (
        <SignInSection
          twoFactor={
            <ServerSettings
              section={{ ...section, keys: TWO_FACTOR_KEYS }}
              after={<PolicyOverview />}
            />
          }
        />
      );
    case "mail":
      return (
        <>
          <MailSection />
          <ServerSettings section={section} />
        </>
      );
    case "accountSecurity":
      return <SecuritySection email={me.email} />;
    case "cors":
      return <LazySection source={CORS_SECTION} />;
    case "registration":
      return <LazySection source={REGISTRATION_SECTION} />;
    case "accountRules":
      return <LazySection source={ACCOUNT_RULES_SECTION} />;
    case "backups":
      return <LazySection source={BACKUPS_SECTION} />;
    case "map":
      return <LazySection source={MAP_SECTION} />;
    case "appsOrg":
      return <LazySection source={ORG_APPS_SECTION} />;
    case "ai":
      return <AiServerSection section={section} />;
    case "aiOrg":
      return <AiOrgSection section={section} />;
    case "plugins":
      return <PluginsSection />;
    case "pluginsOrg":
      return <OrgPluginsSection />;
    case "updates":
      return (
        <>
          <UpdatesPlaceholder />
          <ServerSettings
            section={{
              ...section,
              keys: (section.keys ?? []).filter((key) => !UPDATES_PAGE_KEYS.includes(key)),
            }}
          />
        </>
      );
    case "profile":
      return (
        <div className="settings-profile">
          <AccountSections />
        </div>
      );
    case "shortcuts":
      return (
        <Card padded>
          <ShortcutsList />
        </Card>
      );
    case "myShares":
      return (
        <LazyPiece
          source={MY_SHARES}
          props={{}}
          pending={<LoadState error={null} onRetry={() => undefined} />}
          // The section's code or texts did not arrive: said here, with a way to try again.
          failed={(retry) => (
            <LoadState error={new ApiError("network", 0, "chunk failed to load")} onRetry={retry} />
          )}
        />
      );
    case "transfer":
      return <TransferSection />;
    case "about":
      return <AboutSection />;
  }
}

/**
 * The way to the Updates page (`/admin/server/updates`), where channel, daily check and window
 * are set; a search for one of them goes straight there.
 */
function UpdatesPlaceholder() {
  const { t } = useI18n();
  return (
    <Card padded>
      <div className="settings-planned">
        <Icon name="activity" />
        <div>
          <h3 className="settings-row__title">{t("settings.updates.text")}</h3>
          <Link to="/admin/server/updates" className="settings-planned__link">
            {t("settings.updates.open")}
          </Link>
        </div>
      </div>
    </Card>
  );
}

/**
 * The way from Netzwerk und HTTPS to Ausgehende Verbindungen, where the outbound proxy now lives
 * as network profiles (board Network086, D1).
 */
function OutboundLink() {
  const { t } = useI18n();
  return (
    <Card padded>
      <div className="settings-planned">
        <Icon name="network" />
        <div>
          <h3 className="settings-row__title">{t("settings.outbound.text")}</h3>
          <Link
            to="/settings/$section"
            params={{ section: "outbound" }}
            className="settings-planned__link"
          >
            {t("settings.outbound.open")}
          </Link>
        </div>
      </div>
    </Card>
  );
}

function SettingsCard({
  settings,
  section,
  changes,
  canWrite,
  inheritable,
  before,
  after,
}: {
  settings: readonly Setting[];
  section: SectionDef;
  changes: Changes;
  canWrite: boolean;
  inheritable: boolean;
  before?: ReactNode;
  /** More of the same card under the rows (the second factor per organization). */
  after?: ReactNode;
}) {
  const found = useFoundRow();
  const byKey = new Map(settings.map((setting) => [setting.key, setting]));
  return (
    <Card>
      {before}
      {(section.keys ?? []).map((key) => {
        const setting = byKey.get(key);
        if (setting === undefined) {
          return null;
        }
        const id = rowId(section, key);
        return (
          <SettingRow
            key={key}
            setting={setting}
            rowId={id}
            changes={changes}
            canWrite={canWrite}
            inheritable={
              inheritable &&
              (key.startsWith("appearance.") || key === "security.two_factor_required")
            }
            found={found === id}
          />
        );
      })}
      {after}
      <ConflictDialog
        conflict={changes.conflict}
        onKeepStored={changes.keepStored}
        onOverwrite={changes.overwrite}
      />
    </Card>
  );
}

/** After a change, the brand and look the app applies are read again, so the change shows at once. */
export function refreshLook<T>(queryClient: QueryClient, saved: T): T {
  void queryClient.invalidateQueries({ queryKey: ["branding"] });
  void queryClient.invalidateQueries({ queryKey: ["appearance"] });
  // Users without a theme of their own get the default through their preferences.
  void queryClient.invalidateQueries({ queryKey: [PREFERENCES_KEY] });
  return saved;
}

function ServerSettings({ section, after }: { section: SectionDef; after?: ReactNode }) {
  const queryKey = adminKeys.serverSettings;
  const settings = useQuery({ queryKey, queryFn: listServerSettings });
  const queryClient = useQueryClient();
  // Changing the second factor's rule asks for a fresh confirmation first.
  const confirmed = useConfirmedCalls();
  const changes = useSettingChanges({
    queryKey,
    patch: async (key, value, version) =>
      refreshLook(queryClient, await confirmed.run(() => updateServerSetting(key, value, version))),
    reset: async (key, version) =>
      refreshLook(
        queryClient,
        await confirmed.run(() => resetSetting({ kind: "server" }, key, version)),
      ),
  });
  if (settings.data === undefined) {
    return <LoadState error={settings.error} onRetry={() => void settings.refetch()} />;
  }
  if (section.kind === "appearance") {
    return <AppearanceSection settings={settings.data} changes={changes} />;
  }
  return (
    <SettingsCard
      settings={settings.data}
      section={section}
      changes={changes}
      canWrite
      inheritable={false}
      before={confirmed.dialog}
      after={after}
    />
  );
}

function OrgSettings({ section }: { section: SectionDef }) {
  const { t } = useI18n();
  const access = useSettingsAccess();
  const orgId = access.orgId ?? "";
  const queryKey = adminKeys.orgSettings(orgId);
  const queryClient = useQueryClient();
  const settings = useQuery({
    queryKey,
    queryFn: () => listOrgSettings(orgId),
    enabled: orgId !== "",
  });
  const confirmed = useConfirmedCalls();
  // Turning password sign-in off names the owners and admins it would shut out, first.
  const passwordOff = usePasswordOffWarning(orgId);
  const changes = useSettingChanges({
    queryKey,
    patch: async (key, value, version) => {
      await passwordOff.check(key, value);
      return refreshLook(
        queryClient,
        await confirmed.run(() => updateOrgSetting(orgId, key, value, version)),
      );
    },
    reset: async (key, version) =>
      refreshLook(
        queryClient,
        await confirmed.run(() => resetSetting({ kind: "org", orgId }, key, version)),
      ),
    reasonText: (error) => orgRuleRefusal(t, error),
  });
  if (settings.data === undefined) {
    return <LoadState error={settings.error} onRetry={() => void settings.refetch()} />;
  }
  return (
    <SettingsCard
      settings={settings.data}
      section={section}
      changes={changes}
      canWrite={access.permissions.has("settings:write")}
      inheritable
      before={
        <>
          {confirmed.dialog}
          {passwordOff.dialog}
        </>
      }
    />
  );
}

/**
 * Why an organization's sign-in rule was not saved: it would lock people, or the admin saving it,
 * out of the organization (docs/api/access.md, "Organization sign-in rules").
 */
function orgRuleRefusal(t: ReturnType<typeof useI18n>["t"], error: unknown): string | undefined {
  const reason = errorReason(error);
  if (reason?.reason === "sso.org_local_off_blocked") {
    return t(
      reason.params?.check === "selfViaProvider"
        ? "settings.orgRules.signInFirst"
        : "settings.orgRules.noProvider",
    );
  }
  if (reason?.reason === "second_factor.setup_first") {
    return t("settings.orgRules.setupFirst");
  }
  return undefined;
}
