import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useId, useState } from "react";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { Card } from "../../components/Card";
import { Checkbox } from "../../components/Checkbox";
import { Dialog } from "../../components/Dialog";
import { Field, Input, Textarea } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { List, Row } from "../../components/List";
import { Notice } from "../../components/Notice";
import { SegmentedControl } from "../../components/SegmentedControl";
import { Select } from "../../components/Select";
import { type MessageKey, type Translate, useI18n } from "../../i18n/i18n";
import { showToast } from "../../lib/toasts";
import { switchOrg, useCurrentOrg } from "../../org/useOrg";
import { listOrgs } from "../admin/api";
import { LoadState } from "../admin/components/Section";
import { errorText } from "../admin/errors";
import { errorReason, reasonText } from "../datasources/reasons";
import {
  bodyOf,
  connectionOf,
  createProfile,
  DIRECT,
  deleteProfile,
  draftOf,
  EMPTY_DRAFT,
  getNetwork,
  type NetworkMode,
  type NetworkOverview,
  type NetworkProfileUser,
  type NetworkProfileUsers,
  type NetworkProfileView,
  type NetworkRoute,
  type NetworkShared,
  type NetworkTestResult,
  networkKey,
  type ProfileDraft,
  profileUsersOf,
  proxyHost,
  releaseProfile,
  STANDARD,
  setRoute,
  testProfile,
  updateProfile,
} from "./networkApi";
import "./settings.css";
import "./settings075.css";
import "./outbound.css";

const appRoute = getRouteApi("/_app");

/** The Kalzit services in the order of the routing table (board Network086, frame 6). */
const SERVICE_ORDER = ["catalog", "updates", "acme", "ai", "alerting", "map", "backups", "oidc"];

/** The text of a failed request: its reason in the UI's words, else the error. */
function failure(t: Translate, error: unknown): string {
  const reason = errorReason(error);
  return (reason === undefined ? undefined : reasonText(t, reason)) ?? errorText(t, error);
}

/** The name of a profile as lists show it: the built-in ones in the UI's language. */
function profileName(t: Translate, profile: { id: string; name: string }): string {
  if (profile.id === DIRECT) return t("serverAdmin.outbound.direct");
  if (profile.id === STANDARD) return t("serverAdmin.outbound.standard");
  return profile.name;
}

/** "Manuell · https://proxy:3128", "Ohne Proxy", "System". */
function wayText(t: Translate, profile: NetworkProfileView): string {
  if (profile.mode === "direct") return t("serverAdmin.outbound.way.direct");
  if (profile.mode === "system") return t("serverAdmin.outbound.way.system");
  if (profile.proxyUrl === "") return t("serverAdmin.outbound.way.direct");
  return t("serverAdmin.outbound.way.manual", { proxy: proxyHost(profile.proxyUrl) });
}

function serviceLabel(t: Translate, key: string): string {
  if (key.startsWith("ai:")) {
    return t("serverAdmin.outbound.service.aiProvider", { id: key.slice(3) });
  }
  return t(`serverAdmin.outbound.service.${key}` as MessageKey);
}

function usageText(t: Translate, profile: NetworkProfileView): string {
  const parts: string[] = [];
  const { routes, datasources, contactPoints } = profile.usage;
  if (routes.length > 0)
    parts.push(t("serverAdmin.outbound.usage.services", { count: routes.length }));
  if (datasources > 0) parts.push(t("serverAdmin.outbound.usage.sources", { count: datasources }));
  if (contactPoints > 0) {
    parts.push(t("serverAdmin.outbound.usage.contacts", { count: contactPoints }));
  }
  return parts.length === 0 ? t("serverAdmin.outbound.usage.none") : parts.join(", ");
}

/**
 * Where a locked profile or route is set, or null for a built-in profile: "Direkt" is fixed by
 * Kalzit itself and shows only its "fest" badge (board Network086, frame 3).
 */
export function lockText(t: Translate, origin: string, lockedBy: string | null): string | null {
  if (origin === "builtin") return null;
  if (origin === "file") return t("serverAdmin.outbound.locked.file");
  return t("serverAdmin.outbound.locked.env", { name: lockedBy ?? "" });
}

/**
 * Verwaltung > Ausgehende Verbindungen (board Network086, frames 3 to 6 and 10): the server's
 * network profiles, the profile each Kalzit service goes out through, and which organizations may
 * pick a profile for their data sources and contact points. A profile's save checks the proxy on
 * the server (D13); routes and releases apply at once, with undo.
 */
export function OutboundSection() {
  const { t } = useI18n();
  const network = useQuery({ queryKey: networkKey, queryFn: getNetwork });
  const [editing, setEditing] = useState<string | null>(null);
  if (network.data === undefined) {
    return <LoadState error={network.error} onRetry={() => void network.refetch()} />;
  }
  const overview = network.data;
  if (editing !== null) {
    const profile = overview.profiles.find((p) => p.id === editing);
    return (
      <ProfileEditor
        key={editing}
        profile={profile}
        overview={overview}
        onClose={() => setEditing(null)}
      />
    );
  }
  return (
    <div className="s75-wrap outbound">
      <p className="s75-muted">{t("serverAdmin.outbound.intro")}</p>
      <ProfileList overview={overview} onEdit={setEditing} />
      <Routing overview={overview} />
    </div>
  );
}

function ProfileList({
  overview,
  onEdit,
}: {
  overview: NetworkOverview;
  onEdit: (id: string) => void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const [deleting, setDeleting] = useState<NetworkProfileView | null>(null);
  // "Direkt" first, then "Standard", then the others by name.
  const profiles = [...overview.profiles].sort((a, b) => {
    const rank = (p: NetworkProfileView) => (p.id === DIRECT ? 0 : p.id === STANDARD ? 1 : 2);
    return rank(a) - rank(b) || a.name.localeCompare(b.name);
  });
  const onlyBuiltIn = profiles.every((p) => p.id === DIRECT || p.id === STANDARD);
  return (
    <Card aria-labelledby={titleId}>
      <div className="s75-card-head">
        <h3 className="s75-title" id={titleId}>
          {t("serverAdmin.outbound.profiles")}
        </h3>
        <Button onClick={() => onEdit("")}>{t("serverAdmin.outbound.add")}</Button>
      </div>
      <List label={t("serverAdmin.outbound.profiles")} flush>
        {profiles.map((profile) => (
          <Row
            key={profile.id}
            title={profileName(t, profile)}
            detail={
              <>
                {profile.description === "" ? null : (
                  <span className="outbound__description">{profile.description}</span>
                )}
                <span className="outbound__way">{wayText(t, profile)}</span>
              </>
            }
            meta={
              <span className="outbound__meta">
                {profile.id === DIRECT ? (
                  <Badge tone="quiet" icon="lock">
                    {t("serverAdmin.outbound.fixed")}
                  </Badge>
                ) : null}
                {profile.resolveByProxy ? (
                  <Badge tone="quiet">{t("serverAdmin.outbound.resolvesNames")}</Badge>
                ) : null}
                {profile.locked && lockText(t, profile.origin, profile.lockedBy) !== null ? (
                  <Badge tone="quiet" icon="lock">
                    {lockText(t, profile.origin, profile.lockedBy)}
                  </Badge>
                ) : null}
                {profile.error === null ? null : (
                  <Badge tone="outlined" icon="alert">
                    {t("serverAdmin.outbound.unusable")}
                  </Badge>
                )}
                {profile.shared !== "server" && profile.id !== DIRECT ? (
                  <Badge tone="quiet">
                    {profile.shared === "all"
                      ? t("serverAdmin.outbound.shared.allShort")
                      : t("serverAdmin.outbound.shared.someShort", { count: profile.orgs.length })}
                  </Badge>
                ) : null}
                <span className="outbound__usage">{usageText(t, profile)}</span>
              </span>
            }
            actions={
              profile.id === DIRECT ? null : (
                <>
                  <Button variant="ghost" onClick={() => onEdit(profile.id)}>
                    {t("serverAdmin.outbound.edit")}
                  </Button>
                  {profile.id === STANDARD || profile.origin === "file" ? null : (
                    <Button variant="ghost" onClick={() => setDeleting(profile)}>
                      {t("serverAdmin.outbound.delete")}
                    </Button>
                  )}
                </>
              )
            }
          />
        ))}
      </List>
      {onlyBuiltIn ? (
        <p className="s75-muted outbound__note">{t("serverAdmin.outbound.empty")}</p>
      ) : null}
      {deleting === null ? null : (
        <DeleteDialog profile={deleting} onClose={() => setDeleting(null)} />
      )}
    </Card>
  );
}

/**
 * Deletes a profile once nothing uses it (D14). A refusal names every service, data source and
 * contact point that still does, each with the way to switch it.
 */
function DeleteDialog({ profile, onClose }: { profile: NetworkProfileView; onClose: () => void }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const [users, setUsers] = useState<NetworkProfileUsers | null>(null);
  const remove = useMutation({
    mutationFn: () => deleteProfile(profile.id),
    onMutate: () => setProblem(null),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: networkKey });
      showToast({ message: t("serverAdmin.outbound.deleted", { name: profile.name }) });
      onClose();
    },
    onError: (error) => {
      const found = profileUsersOf(error);
      if (found === undefined) {
        setProblem(failure(t, error));
        return;
      }
      setUsers(found);
      void queryClient.invalidateQueries({ queryKey: networkKey });
    },
  });
  const inUse =
    profile.usage.routes.length > 0 ||
    profile.usage.datasources > 0 ||
    profile.usage.contactPoints > 0;
  return (
    <Dialog
      title={t("serverAdmin.outbound.deleteTitle", { name: profile.name })}
      onClose={onClose}
      size={users === null ? "small" : "medium"}
      footer={
        users === null ? (
          <Button variant="danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
            {t("serverAdmin.outbound.delete")}
          </Button>
        ) : null
      }
    >
      {users === null ? (
        <p>
          {inUse
            ? t("serverAdmin.outbound.deleteInUse", { usage: usageText(t, profile) })
            : t("serverAdmin.outbound.deleteText")}
        </p>
      ) : (
        <ProfileUsers users={users} onClose={onClose} />
      )}
      {problem === null ? null : <p className="s75-danger">{problem}</p>}
    </Dialog>
  );
}

/** Where a route's row is on this page, so the refusal can lead to it. */
const routeSelectId = (key: string) => `outbound-route-${key}`;

/** The services, data sources and contact points that keep a profile from being deleted. */
function ProfileUsers({ users, onClose }: { users: NetworkProfileUsers; onClose: () => void }) {
  const { t } = useI18n();
  const { me } = appRoute.useRouteContext();
  const navigate = useNavigate();
  const current = useCurrentOrg();
  const open = (user: NetworkProfileUser, to: string) => {
    if (user.orgId === current?.id) {
      onClose();
      void navigate({ to });
      return;
    }
    // Another organization: work in it from now on, then open the item there.
    const member = me.orgs.some((org) => org.id === user.orgId);
    switchOrg(me, user.orgId, member ? undefined : user.orgName, to);
  };
  const toRoute = (key: string) => {
    onClose();
    // After the dialog gave focus back, the route's choice takes it.
    requestAnimationFrame(() => {
      const select = document.getElementById(routeSelectId(key));
      select?.scrollIntoView?.({ block: "center" });
      select?.focus();
    });
  };
  const switchLabel = (user: NetworkProfileUser) =>
    user.orgId === current?.id
      ? t("serverAdmin.outbound.users.switch")
      : t("serverAdmin.outbound.users.switchIn", { org: user.orgName });
  const group = (title: string, items: ReactNode[]) =>
    items.length === 0 ? null : (
      <section className="outbound-users__group" aria-label={title}>
        <h4 className="outbound-users__title">{title}</h4>
        <List label={title} flush>
          {items}
        </List>
      </section>
    );
  return (
    <div className="outbound-users">
      <p>{t("serverAdmin.outbound.users.lead")}</p>
      {group(
        t("serverAdmin.outbound.users.routes"),
        users.routes.map((key) => (
          <Row
            key={key}
            title={serviceLabel(t, key)}
            actions={
              <Button variant="ghost" onClick={() => toRoute(key)}>
                {t("serverAdmin.outbound.users.toRoute")}
              </Button>
            }
          />
        )),
      )}
      {group(
        t("serverAdmin.outbound.users.sources"),
        users.datasources.map((user) => (
          <Row
            key={user.id}
            title={user.name}
            detail={user.orgName}
            actions={
              <Button variant="ghost" onClick={() => open(user, `/data-sources/${user.id}`)}>
                {switchLabel(user)}
              </Button>
            }
          />
        )),
      )}
      {group(
        t("serverAdmin.outbound.users.contacts"),
        users.contactPoints.map((user) => (
          <Row
            key={user.id}
            title={user.name}
            detail={user.orgName}
            actions={
              <Button variant="ghost" onClick={() => open(user, "/alerting/contact-points")}>
                {switchLabel(user)}
              </Button>
            }
          />
        )),
      )}
    </div>
  );
}

/** Frame 6: one row per Kalzit service, instant with undo; locked routes name their source. */
function Routing({ overview }: { overview: NetworkOverview }) {
  const { t } = useI18n();
  const titleId = useId();
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const change = useMutation({
    mutationFn: ({ route, profile }: { route: string; profile: string | null }) =>
      setRoute(route, profile),
    onMutate: () => setProblem(null),
    onSuccess: (changed) => {
      void queryClient.invalidateQueries({ queryKey: networkKey });
      const name = profileName(
        t,
        overview.profiles.find((p) => p.id === changed.route.profile) ?? {
          id: changed.route.profile,
          name: changed.route.profile,
        },
      );
      showToast({
        message: t("serverAdmin.outbound.routed", {
          service: serviceLabel(t, changed.route.route),
          profile: name,
        }),
        undo: () =>
          change.mutate({
            route: changed.route.route,
            profile: changed.previousStored ? changed.previousProfile : null,
          }),
      });
    },
    onError: (error) => setProblem(failure(t, error)),
  });
  const routes = new Map(overview.routes.map((route) => [route.route, route]));
  const services = [...overview.services].sort(
    (a, b) => SERVICE_ORDER.indexOf(a.key) - SERVICE_ORDER.indexOf(b.key),
  );
  const providers = overview.routes.filter((route) => route.route.startsWith("ai:"));
  const row = (
    route: NetworkRoute | undefined,
    key: string,
    defaultProfile: string,
    nested: boolean,
  ) => {
    const current = route?.profile ?? defaultProfile;
    const selectId = routeSelectId(key);
    return (
      <div
        key={key}
        className={nested ? "outbound-route outbound-route--nested" : "outbound-route"}
      >
        <label className="outbound-route__name" htmlFor={selectId}>
          {serviceLabel(t, key)}
          {route?.locked && lockText(t, route.origin, route.lockedBy) !== null ? (
            <span className="settings-lock">
              <Icon name="lock" />
              {lockText(t, route.origin, route.lockedBy)}
            </span>
          ) : null}
        </label>
        <Select
          id={selectId}
          value={current}
          disabled={route?.locked === true || change.isPending}
          onChange={(value) => change.mutate({ route: key, profile: value === "" ? null : value })}
        >
          {overview.profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.id === defaultProfile
                ? t("serverAdmin.outbound.defaultMark", { name: profileName(t, profile) })
                : profileName(t, profile)}
            </option>
          ))}
          {nested ? <option value="">{t("serverAdmin.outbound.likeService")}</option> : null}
        </Select>
      </div>
    );
  };
  return (
    <Card aria-labelledby={titleId}>
      <div className="s75-card-head">
        <h3 className="s75-title" id={titleId}>
          {t("serverAdmin.outbound.routing")}
        </h3>
      </div>
      <p className="s75-muted outbound__lead">{t("serverAdmin.outbound.routingLead")}</p>
      <div className="outbound-routes">
        {services.map((service) => (
          <div key={service.key}>
            {row(routes.get(service.key), service.key, service.defaultProfile, false)}
            {service.key === "ai"
              ? providers.map((route) => row(route, route.route, "ai", true))
              : null}
          </div>
        ))}
        <div className="outbound-route">
          <span className="outbound-route__name">{t("serverAdmin.outbound.service.mail")}</span>
          <span className="s75-muted">{t("serverAdmin.outbound.alwaysDirect")}</span>
        </div>
        <div className="outbound-route">
          <span className="outbound-route__name">
            {t("serverAdmin.outbound.service.datasources")}
          </span>
          <span className="s75-muted">{t("serverAdmin.outbound.perSource")}</span>
        </div>
      </div>
      {problem === null ? null : <p className="s75-danger outbound__note">{problem}</p>}
    </Card>
  );
}

/**
 * Frames 4, 5 and 10: one profile. The test is there to find out what works; the save checks the
 * proxy itself and refuses it on the field it is about (D13).
 */
function ProfileEditor({
  profile,
  overview,
  onClose,
}: {
  profile: NetworkProfileView | undefined;
  overview: NetworkOverview;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const initial = profile === undefined ? EMPTY_DRAFT : draftOf(profile);
  const [draft, setDraft] = useState<ProfileDraft>(initial);
  const [target, setTarget] = useState("");
  const [tested, setTested] = useState<{ values: string; result: NetworkTestResult } | null>(null);
  const [problem, setProblem] = useState<{
    field: string | undefined;
    text: string;
    /** The proxy's certificate a refused save could read, to trust it instead of a CA. */
    cert?: string | undefined;
  } | null>(null);
  const [replacing, setReplacing] = useState(false);
  const locked = profile?.locked === true || profile?.origin === "file";
  const lockNote =
    locked && profile !== undefined ? lockText(t, profile.origin, profile.lockedBy) : null;
  const standard = profile?.id === STANDARD;
  const values = connectionOf(draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const passed = tested !== null && tested.values === values && tested.result.proxyOk;
  const change = (patch: Partial<ProfileDraft>) => {
    setDraft((before) => ({ ...before, ...patch }));
    setProblem(null);
  };
  const test = useMutation({
    mutationFn: () => testProfile(bodyOf(draft), profile?.id, target),
    onMutate: () => setProblem(null),
    onSuccess: (result) => setTested({ values, result }),
    onError: (error) => setProblem({ field: errorFieldOf(error), text: failure(t, error) }),
  });
  const save = useMutation({
    mutationFn: () =>
      profile === undefined
        ? createProfile(bodyOf(draft))
        : updateProfile(profile.id, bodyOf(draft)),
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: networkKey });
      showToast({ message: t("serverAdmin.outbound.saved", { name: profileName(t, saved) }) });
      onClose();
    },
    onError: (error) =>
      setProblem({
        field: errorFieldOf(error),
        text: failure(t, error),
        cert: errorReason(error)?.params?.proxyCertSha256,
      }),
  });
  const errorFor = (field: string) => (problem?.field === field ? problem.text : undefined);
  const savedCert = problem?.cert;
  const manual = draft.mode === "manual";
  const https = draft.proxyUrl.trim().toLowerCase().startsWith("https://");
  const clearText =
    manual && draft.username.trim() !== "" && /^(http|socks5):\/\//i.test(draft.proxyUrl.trim());
  const passwordState = profile?.hasPassword
    ? t("serverAdmin.outbound.password.set")
    : profile?.passwordStale
      ? t("serverAdmin.outbound.password.stale")
      : t("serverAdmin.outbound.password.notSet");
  const modes: { value: NetworkMode; label: string }[] = [
    { value: "direct", label: t("serverAdmin.outbound.mode.direct") },
    { value: "system", label: t("serverAdmin.outbound.mode.system") },
    { value: "manual", label: t("serverAdmin.outbound.mode.manual") },
  ];
  const title =
    profile === undefined
      ? t("serverAdmin.outbound.newProfile")
      : t("serverAdmin.outbound.profileTitle", { name: profileName(t, profile) });
  return (
    <div className="s75-wrap outbound">
      <div className="outbound__back">
        <Button variant="ghost" onClick={onClose}>
          <Icon name="back" />
          {t("serverAdmin.outbound.back")}
        </Button>
      </div>
      <Card className="outbound-editor">
        <form
          className="outbound-editor__form"
          aria-label={title}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (dirty && !locked && !save.isPending) save.mutate();
          }}
        >
          <div className="s75-card-head">
            <h3 className="s75-title">{title}</h3>
          </div>
          {lockNote !== null ? (
            <p className="outbound__lock">
              <Icon name="lock" />
              {lockNote}
            </p>
          ) : (
            <p className="s75-muted outbound__lead">{t("serverAdmin.outbound.editorLead")}</p>
          )}
          <fieldset className="outbound-editor__group" disabled={locked}>
            <legend>{t("serverAdmin.outbound.group.general")}</legend>
            {standard ? null : (
              <>
                <Field
                  label={t("serverAdmin.outbound.name")}
                  hint={t("serverAdmin.outbound.nameHint")}
                  error={errorFor("name")}
                  required
                >
                  <Input
                    value={draft.name}
                    onChange={(e) => change({ name: e.currentTarget.value })}
                  />
                </Field>
                <Field
                  label={t("serverAdmin.outbound.description")}
                  hint={t("serverAdmin.outbound.descriptionHint")}
                  error={errorFor("description")}
                >
                  <Input
                    value={draft.description}
                    onChange={(e) => change({ description: e.currentTarget.value })}
                  />
                </Field>
              </>
            )}
          </fieldset>
          <fieldset className="outbound-editor__group" disabled={locked}>
            <legend>{t("serverAdmin.outbound.group.connection")}</legend>
            <Field
              label={t("serverAdmin.outbound.mode")}
              hint={t("serverAdmin.outbound.modeHint")}
              readOnlyValue
            >
              <div className="outbound__segment">
                <SegmentedControl
                  label={t("serverAdmin.outbound.mode")}
                  value={draft.mode}
                  options={modes}
                  disabled={locked || standard}
                  onChange={(mode) => change({ mode })}
                />
              </div>
            </Field>
            {draft.mode === "system" ? <SystemFound overview={overview} /> : null}
            {manual ? (
              <>
                <Field
                  label={t("serverAdmin.outbound.proxyUrl")}
                  hint={t("serverAdmin.outbound.proxyUrlHint")}
                  error={errorFor("proxyUrl")}
                >
                  <Input
                    mono
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="https://proxy.example:3128"
                    value={draft.proxyUrl}
                    onChange={(e) => change({ proxyUrl: e.currentTarget.value })}
                  />
                </Field>
                {savedCert === undefined || savedCert === "" ? null : (
                  <PinOffer sha256={savedCert} onPin={(pin) => change({ proxyPinSha256: pin })} />
                )}
                <Field
                  label={t("serverAdmin.outbound.resolve")}
                  hint={t("serverAdmin.outbound.resolveHint")}
                  readOnlyValue
                >
                  <div className="outbound__segment">
                    <SegmentedControl
                      label={t("serverAdmin.outbound.resolve")}
                      value={draft.resolveByProxy ? "proxy" : "kalzit"}
                      options={[
                        { value: "kalzit", label: t("serverAdmin.outbound.resolve.kalzit") },
                        { value: "proxy", label: t("serverAdmin.outbound.resolve.proxy") },
                      ]}
                      disabled={locked}
                      onChange={(value) => change({ resolveByProxy: value === "proxy" })}
                    />
                  </div>
                </Field>
                {draft.resolveByProxy ? (
                  <Notice>{t("serverAdmin.outbound.resolveWarning")}</Notice>
                ) : null}
              </>
            ) : null}
            {draft.mode === "direct" ? null : (
              <>
                <Field
                  label={t("serverAdmin.outbound.exceptions")}
                  hint={t("serverAdmin.outbound.exceptionsHint")}
                  error={errorFor("noProxy")}
                >
                  <Textarea
                    mono
                    rows={3}
                    spellCheck={false}
                    value={draft.noProxy}
                    onChange={(e) => change({ noProxy: e.currentTarget.value })}
                  />
                </Field>
                <Field
                  label={t("serverAdmin.outbound.timeout")}
                  hint={t("serverAdmin.outbound.timeoutHint")}
                  error={errorFor("connectTimeoutSecs")}
                >
                  <Input
                    mono
                    inputMode="numeric"
                    className="outbound-editor__short"
                    value={String(draft.connectTimeoutSecs)}
                    onChange={(e) => {
                      const n = Number.parseInt(e.currentTarget.value, 10);
                      change({ connectTimeoutSecs: Number.isNaN(n) ? 0 : n });
                    }}
                  />
                </Field>
              </>
            )}
          </fieldset>
          {manual ? (
            <fieldset className="outbound-editor__group" disabled={locked}>
              <legend>{t("serverAdmin.outbound.group.signIn")}</legend>
              <Field
                label={t("serverAdmin.outbound.username")}
                hint={t("serverAdmin.outbound.usernameHint")}
                error={errorFor("username")}
              >
                <Input
                  autoComplete="off"
                  value={draft.username}
                  onChange={(e) => change({ username: e.currentTarget.value })}
                />
              </Field>
              {profile !== undefined &&
              (profile.hasPassword || profile.passwordStale) &&
              !replacing ? (
                <Field
                  label={t("serverAdmin.outbound.password")}
                  hint={t("serverAdmin.outbound.passwordHint")}
                  error={errorFor("password")}
                  readOnlyValue
                >
                  <span className="outbound-editor__password">
                    <span>
                      {draft.clearPassword
                        ? t("serverAdmin.outbound.password.removed")
                        : passwordState}
                    </span>
                    <Button variant="ghost" onClick={() => setReplacing(true)}>
                      {t("serverAdmin.outbound.password.replace")}
                    </Button>
                    {draft.clearPassword ? null : (
                      <Button variant="ghost" onClick={() => change({ clearPassword: true })}>
                        {t("serverAdmin.outbound.password.remove")}
                      </Button>
                    )}
                  </span>
                </Field>
              ) : (
                <Field
                  label={t("serverAdmin.outbound.password")}
                  hint={t("serverAdmin.outbound.passwordHint")}
                  error={errorFor("password")}
                >
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={draft.password}
                    onChange={(e) =>
                      change({ password: e.currentTarget.value, clearPassword: false })
                    }
                  />
                </Field>
              )}
              {clearText ? <Notice>{t("serverAdmin.outbound.clearText")}</Notice> : null}
            </fieldset>
          ) : null}
          {draft.mode === "direct" ? null : (
            <fieldset className="outbound-editor__group" disabled={locked}>
              <legend>{t("serverAdmin.outbound.group.certificates")}</legend>
              <Field
                label={t("serverAdmin.outbound.caPem")}
                hint={t("serverAdmin.outbound.caPemHint")}
                error={errorFor("caPem")}
              >
                <Textarea
                  mono
                  rows={4}
                  spellCheck={false}
                  placeholder="-----BEGIN CERTIFICATE-----"
                  value={draft.caPem}
                  onChange={(e) => change({ caPem: e.currentTarget.value })}
                />
              </Field>
              {manual && https ? (
                <Field
                  label={t("serverAdmin.outbound.pin")}
                  hint={t("serverAdmin.outbound.pinHint")}
                  error={errorFor("proxyPinSha256")}
                >
                  <Input
                    mono
                    spellCheck={false}
                    autoComplete="off"
                    value={draft.proxyPinSha256}
                    onChange={(e) => change({ proxyPinSha256: e.currentTarget.value })}
                  />
                </Field>
              ) : null}
            </fieldset>
          )}
          {draft.mode === "direct" ? null : (
            <fieldset className="outbound-editor__group" disabled={locked}>
              <legend>{t("serverAdmin.outbound.group.test")}</legend>
              <Field
                label={t("serverAdmin.outbound.target")}
                hint={t("serverAdmin.outbound.targetHint")}
                error={errorFor("target")}
              >
                <Input
                  mono
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="https://"
                  value={target}
                  onChange={(e) => setTarget(e.currentTarget.value)}
                />
              </Field>
              <TestSteps
                tested={tested}
                current={values}
                onPin={(pin) => change({ proxyPinSha256: pin })}
              />
            </fieldset>
          )}
          <div className="s75-footer">
            <div className="s75-footer__result" role="status" aria-live="polite">
              {problem !== null ? (
                <p className="s75-danger">{problem.text}</p>
              ) : !dirty ? (
                <p className="s75-muted">{t("serverAdmin.outbound.noChanges")}</p>
              ) : passed ? (
                <p className="s75-ok">
                  {tested?.result.ok
                    ? t("serverAdmin.outbound.passed")
                    : t("serverAdmin.outbound.passedProxyOnly")}
                </p>
              ) : draft.mode === "direct" ? (
                <p className="s75-muted">{t("serverAdmin.outbound.ready")}</p>
              ) : (
                <p className="s75-muted">{t("serverAdmin.outbound.checkOnSave")}</p>
              )}
            </div>
            <div className="s75-footer__actions">
              {draft.mode === "direct" ? null : (
                <Button
                  aria-disabled={test.isPending || locked}
                  disabled={locked}
                  onClick={() => {
                    if (!test.isPending) test.mutate();
                  }}
                >
                  {test.isPending
                    ? t("serverAdmin.outbound.testing")
                    : t("serverAdmin.outbound.test")}
                </Button>
              )}
              <Button
                variant="ghost"
                disabled={!dirty}
                onClick={() => {
                  setDraft(initial);
                  setTested(null);
                  setProblem(null);
                  setReplacing(false);
                }}
              >
                {t("serverAdmin.outbound.discard")}
              </Button>
              <Button variant="primary" type="submit" disabled={!dirty || locked || save.isPending}>
                {save.isPending ? t("serverAdmin.outbound.saving") : t("serverAdmin.outbound.save")}
              </Button>
            </div>
          </div>
        </form>
      </Card>
      {profile === undefined || profile.id === DIRECT ? null : <Release profile={profile} />}
    </div>
  );
}

function errorFieldOf(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "field" in error
    ? (error as { field: string | undefined }).field
    : undefined;
}

/** What "System" finds in the service's environment on this instance (frame 5). */
function SystemFound({ overview }: { overview: NetworkOverview }) {
  const { t } = useI18n();
  const found = overview.system;
  return (
    <div className="outbound-system">
      {found === null ? (
        <p className="s75-muted">{t("serverAdmin.outbound.system.none")}</p>
      ) : found.error !== null ? (
        <p className="s75-danger">
          {t("serverAdmin.outbound.system.unreadable", { error: found.error })}
        </p>
      ) : (
        <dl className="outbound-system__list">
          <dt>{found.from}</dt>
          <dd>{proxyHost(found.proxyUrl)}</dd>
          {found.noProxy.length === 0 ? null : (
            <>
              <dt>NO_PROXY</dt>
              <dd>{found.noProxy.join(",")}</dd>
            </>
          )}
        </dl>
      )}
      <p className="s75-muted">{t("serverAdmin.outbound.system.note")}</p>
    </div>
  );
}

/** The steps of the last test, each with its time; the first failed one with its message. */
function TestSteps({
  tested,
  current,
  onPin,
}: {
  tested: { values: string; result: NetworkTestResult } | null;
  current: string;
  onPin: (pin: string) => void;
}) {
  const { t } = useI18n();
  if (tested === null) {
    return <p className="s75-muted">{t("serverAdmin.outbound.notTested")}</p>;
  }
  const { result } = tested;
  const stepText = (step: string, detail: string | null) => {
    const key = `serverAdmin.outbound.step.${step}` as MessageKey;
    return t(key, { detail: detail ?? "" });
  };
  const reason =
    result.reason === null
      ? null
      : (reasonText(t, {
          reason: result.reason,
          fallback: result.message ?? undefined,
        }) ?? result.message);
  return (
    <div className="outbound-steps">
      {tested.values === current ? null : (
        <p className="s75-muted">{t("serverAdmin.outbound.testOutdated")}</p>
      )}
      <ol className="outbound-steps__list">
        {result.steps.map((step, index) => (
          <li
            // biome-ignore lint/suspicious/noArrayIndexKey: steps keep their order and repeat names.
            key={index}
            className={step.ok ? "outbound-step" : "outbound-step outbound-step--failed"}
          >
            <Icon name={step.ok ? "check" : "alert"} />
            <span className="outbound-step__text">{stepText(step.step, step.detail)}</span>
            <span className="outbound-step__ms">
              {t("serverAdmin.outbound.ms", { ms: step.ms })}
            </span>
          </li>
        ))}
      </ol>
      {reason === null ? null : <p className="s75-danger">{reason}</p>}
      {result.proxyCertSha256 !== null && !result.proxyOk ? (
        <PinOffer sha256={result.proxyCertSha256} onPin={onPin} />
      ) : null}
    </div>
  );
}

/**
 * The proxy's certificate that a test or a refused save could read, with "Diesem Zertifikat
 * vertrauen": it goes into the fingerprint field and counts with the next save (D12).
 */
function PinOffer({ sha256, onPin }: { sha256: string; onPin: (pin: string) => void }) {
  const { t } = useI18n();
  return (
    <div className="outbound-steps__pin">
      <p className="s75-muted">
        {t("serverAdmin.outbound.certSeen")} <code>{sha256}</code>
      </p>
      <Button variant="ghost" onClick={() => onPin(sha256)}>
        {t("serverAdmin.outbound.trustCert")}
      </Button>
    </div>
  );
}

/** Frame 10: who besides the server may pick the profile; applies at once with undo. */
function Release({ profile }: { profile: NetworkProfileView }) {
  const { t } = useI18n();
  const titleId = useId();
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const orgs = useQuery({
    queryKey: ["admin", "orgs", "network-release"],
    queryFn: () => listOrgs(undefined, 200),
  });
  const release = useMutation({
    mutationFn: (next: { shared: NetworkShared; orgs: string[]; undo: boolean }) =>
      releaseProfile(profile.id, { shared: next.shared, orgs: next.orgs }),
    onMutate: () => setProblem(null),
    onSuccess: (_saved, next) => {
      void queryClient.invalidateQueries({ queryKey: networkKey });
      if (!next.undo) {
        const before = { shared: profile.shared, orgs: profile.orgs };
        showToast({
          message: t("serverAdmin.outbound.released", { name: profileName(t, profile) }),
          undo: () => release.mutate({ ...before, undo: true }),
        });
      }
    },
    onError: (error) => setProblem(failure(t, error)),
  });
  const locked = profile.locked || profile.origin === "file";
  const chosen = new Set(profile.orgs);
  return (
    <Card aria-labelledby={titleId}>
      <div className="s75-card-head">
        <h3 className="s75-title" id={titleId}>
          {t("serverAdmin.outbound.release")}
        </h3>
      </div>
      <p className="s75-muted outbound__lead">{t("serverAdmin.outbound.releaseLead")}</p>
      <div className="outbound-release">
        <div className="outbound__segment">
          <SegmentedControl
            label={t("serverAdmin.outbound.release")}
            value={profile.shared}
            disabled={locked || release.isPending}
            options={[
              { value: "server", label: t("serverAdmin.outbound.shared.server") },
              { value: "all", label: t("serverAdmin.outbound.shared.all") },
              { value: "some", label: t("serverAdmin.outbound.shared.some") },
            ]}
            onChange={(shared) => release.mutate({ shared, orgs: profile.orgs, undo: false })}
          />
        </div>
        {profile.shared === "some" ? (
          <fieldset className="settings-checks" aria-labelledby={titleId} disabled={locked}>
            {(orgs.data?.items ?? []).map((org) => (
              <Checkbox
                key={org.id}
                label={org.name}
                checked={chosen.has(org.id)}
                onChange={(event) => {
                  const next = event.currentTarget.checked
                    ? [...profile.orgs, org.id]
                    : profile.orgs.filter((id) => id !== org.id);
                  release.mutate({ shared: "some", orgs: next, undo: false });
                }}
              />
            ))}
          </fieldset>
        ) : null}
      </div>
      {problem === null ? null : <p className="s75-danger outbound__note">{problem}</p>}
    </Card>
  );
}
