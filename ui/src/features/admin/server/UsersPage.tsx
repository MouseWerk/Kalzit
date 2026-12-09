import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link, useNavigate, useRouter } from "@tanstack/react-router";
import { type FormEvent, useDeferredValue, useId, useRef, useState } from "react";
import { meQuery } from "../../../api/auth";
import { isApiError } from "../../../api/client";
import {
  type FieldErrors,
  fieldFromServer,
  firstInvalid,
  MIN_PASSWORD_LENGTH,
  trimWhitespace,
  validateSetup,
} from "../../../auth/validation";
import { Badge } from "../../../components/Badge";
import { Button } from "../../../components/Button";
import { Checkbox } from "../../../components/Checkbox";
import { ContextMenu, useRowContextMenu, withTrigger } from "../../../components/ContextMenu";
import { Field } from "../../../components/Field";
import { LabelledSelect, ListSearch, ListToolbar } from "../../../components/ListToolbar";
import { Notice as KitNotice } from "../../../components/Notice";
import { Select } from "../../../components/Select";
import { TextField } from "../../../components/TextField";
import { ToolbarMenu, type ToolbarMenuEntry } from "../../../components/ToolbarMenu";
import { type MessageKey, useI18n } from "../../../i18n/i18n";
import { resetUserSecondFactor } from "../../security/api";
import { UserSignInsDialog } from "../../security/RecentSignIns";
import { ResetSecondFactorDialog, SecondFactorBadge } from "../../security/ResetDialog";
import {
  type AdminUser,
  adminKeys,
  createUser,
  listOrgs,
  listUsers,
  MAX_PAGE_SIZE,
  type NotJoined,
  USER_FILTERS,
  USER_SORTS,
  type UserFilter,
  type UserOrg,
  type UserPatch,
  type UserSort,
  updateUser,
} from "../api";
import { ConfirmDialog, Dialog, DialogText } from "../components/Dialog";
import { formatDateTime } from "../components/format";
import { usePagedList } from "../components/lists";
import { NameDialog } from "../components/NameDialog";
import { Notice, setFlash, useNotice } from "../components/Notice";
import { PagedSelect } from "../components/PagedSelect";
import { useRowKeys } from "../components/rows";
import { LoadState, Section } from "../components/Section";
import { errorText } from "../errors";
import { LOCK_ERRORS, SERVER_ADMIN_ERRORS } from "../errorTexts";
import { allowedWhen, useAdminAccess } from "../sections";
import { fetchSignInOverview, ssoKeys } from "../sso/api";
import { newPasswordMessage } from "../validation";
import "../components/titleLink.css";

const appRoute = getRouteApi("/_app");

/** A role in an organization as text: built-in roles translated, custom ones by name. */
export function roleText(
  t: ReturnType<typeof useI18n>["t"],
  org: Pick<UserOrg, "role" | "roleName">,
): string {
  return BUILT_IN.some((role) => role === org.role)
    ? t(`admin.role.${org.role as (typeof BUILT_IN)[number]}`)
    : t("admin.read.customRole", { name: org.roleName });
}

const BUILT_IN = ["owner", "admin", "editor", "viewer"] as const;

/** The changes of a row's menu that are confirmed first. */
type ConfirmKind = "lock" | "demoteSelf" | "grantAdmin" | "revokeAdmin";

const CONFIRMED_PATCH: Record<ConfirmKind, UserPatch> = {
  lock: { disabled: true },
  demoteSelf: { isServerAdmin: false },
  grantAdmin: { isServerAdmin: true },
  revokeAdmin: { isServerAdmin: false },
};

const CONFIRM_TEXT: Record<
  ConfirmKind,
  { title: MessageKey; confirm: MessageKey; text: MessageKey }
> = {
  lock: {
    title: "admin.users.lockTitle",
    confirm: "admin.users.lockConfirm",
    text: "admin.users.lockText",
  },
  demoteSelf: {
    title: "admin.users.demoteSelfTitle",
    confirm: "admin.users.demoteSelfConfirm",
    text: "admin.users.demoteSelfText",
  },
  grantAdmin: {
    title: "admin.users.grantAdminTitle",
    confirm: "admin.users.grantAdminConfirm",
    text: "admin.users.grantAdminText",
  },
  revokeAdmin: {
    title: "admin.users.revokeAdminTitle",
    confirm: "admin.users.revokeAdminConfirm",
    text: "admin.users.revokeAdminText",
  },
};

/** Every account on the server: create, rename, lock, make server admin, set a password. */
export function UsersPage() {
  const { dateLocale, t, timeZone } = useI18n();
  const access = useAdminAccess();
  const { me } = appRoute.useRouteContext();
  const queryClient = useQueryClient();
  const router = useRouter();
  const navigate = useNavigate();
  // Search and filters run on the server (docs/api/access.md, "Server administration").
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<UserFilter | "">("");
  // `local` for password accounts, a provider's id, or every sign-in.
  const [source, setSource] = useState("");
  const [sort, setSort] = useState<UserSort>("created");
  const q = useDeferredValue(search.trim());
  const list = usePagedList(
    [...adminKeys.users, "list", q, filter, source, sort],
    (cursor) =>
      listUsers(cursor, undefined, {
        q: q === "" ? undefined : q,
        filter: filter === "" ? undefined : filter,
        source: source === "" ? undefined : source,
        sort,
      }),
    access.isServerAdmin,
  );
  // The providers to filter by; without any, only "Passwort" is offered next to every sign-in.
  const providers = useQuery({
    queryKey: ssoKeys.overview,
    queryFn: fetchSignInOverview,
    enabled: access.isServerAdmin,
  });
  const notice = useNotice();
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<AdminUser | null>(null);
  const [settingPassword, setSettingPassword] = useState<AdminUser | null>(null);
  const [resetting, setResetting] = useState<AdminUser | null>(null);
  const [signIns, setSignIns] = useState<AdminUser | null>(null);
  const users = list.items ?? [];
  const keys = useRowKeys(users.length);

  const refresh = () => queryClient.invalidateQueries({ queryKey: adminKeys.server });

  // Accounts carry no version: undo puts back the value as it was when changed here.
  const update = useMutation({
    mutationFn: (input: { user: AdminUser; patch: UserPatch; undo: UserPatch | null }) =>
      updateUser(input.user.id, input.patch),
    onSuccess: async (_, { user, patch, undo }) => {
      await refresh();
      let message = t("admin.users.saved", { name: user.name });
      if (patch.disabled !== undefined) {
        message = t(patch.disabled ? "admin.users.locked" : "admin.users.unlocked", {
          name: user.name,
        });
      } else if (patch.isServerAdmin !== undefined) {
        message = t(patch.isServerAdmin ? "admin.users.madeAdmin" : "admin.users.removedAdmin", {
          name: user.name,
        });
      }
      notice.show(
        undo === null
          ? { message }
          : { message, undo: () => update.mutate({ user, patch: undo, undo: null }) },
      );
    },
    onError: (error) => notice.showError(errorText(t, error, SERVER_ADMIN_ERRORS)),
  });

  // Locking someone and changing who is a server admin happen only after a confirmation: they
  // change a person's rights, so they sit in the row's menu, never one click from its title.
  const [confirming, setConfirming] = useState<{ kind: ConfirmKind; user: AdminUser } | null>(null);
  const confirm = useMutation({
    mutationFn: (input: { kind: ConfirmKind; user: AdminUser }) =>
      updateUser(input.user.id, CONFIRMED_PATCH[input.kind]),
    onSuccess: async (_, { kind, user }) => {
      setConfirming(null);
      if (kind === "demoteSelf") {
        // The server sections are gone now: the shell and the access checks read the user from
        // the route context, which the guard fills again, and this page is no longer allowed.
        await queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
        await router.invalidate();
        // The overview confirms it, since this page is gone after the navigation.
        setFlash({ message: t("admin.users.removedAdmin", { name: user.name }) });
        await navigate({ to: "/admin" });
        return;
      }
      await refresh();
      if (kind === "lock") {
        notice.show({ message: t("admin.users.locked", { name: user.name }) });
        return;
      }
      // A server admin made or taken back: undo puts back what it was, as the other changes do.
      const made = kind === "grantAdmin";
      notice.show({
        message: t(made ? "admin.users.madeAdmin" : "admin.users.removedAdmin", {
          name: user.name,
        }),
        undo: () =>
          update.mutate({ user, patch: { isServerAdmin: !made }, undo: { isServerAdmin: made } }),
      });
    },
  });

  /**
   * The row's one menu (UIP-16): what changes the account, then what changes its rights, each
   * of those behind a confirmation. Unlocking needs none: it gives nothing new and has an undo.
   */
  function rowEntries(user: AdminUser): ToolbarMenuEntry[] {
    const self = user.id === me.id;
    const ask = (kind: ConfirmKind) => () => {
      confirm.reset();
      setConfirming({ kind, user });
    };
    const entries: ToolbarMenuEntry[] = [
      { key: "rename", label: t("admin.common.rename"), onSelect: () => setRenaming(user) },
    ];
    if (!self) {
      entries.push({
        key: "password",
        label: t("admin.users.setPassword"),
        onSelect: () => setSettingPassword(user),
      });
    }
    entries.push({
      key: "sign-ins",
      label: t("security.signIns.adminShow"),
      onSelect: () => setSignIns(user),
    });
    if (
      !self &&
      ((user.secondFactor?.methods.length ?? 0) > 0 || user.secondFactor?.lockedUntil != null)
    ) {
      entries.push({
        key: "reset",
        label: t("security.admin.reset"),
        onSelect: () => setResetting(user),
      });
    }
    entries.push({ kind: "separator", key: "rights" });
    entries.push(
      user.isServerAdmin
        ? {
            key: "admin",
            label: t(self ? "admin.users.demoteSelfAsk" : "admin.users.revokeAdminAsk"),
            onSelect: ask(self ? "demoteSelf" : "revokeAdmin"),
          }
        : {
            key: "admin",
            label: t("admin.users.grantAdminAsk"),
            onSelect: ask("grantAdmin"),
          },
    );
    if (!self) {
      entries.push(
        user.disabled
          ? {
              key: "lock",
              label: t("admin.users.unlock"),
              disabled: update.isPending,
              onSelect: () =>
                update.mutate({ user, patch: { disabled: false }, undo: { disabled: true } }),
            }
          : {
              key: "lock",
              label: t("admin.users.lockAsk"),
              danger: true,
              onSelect: ask("lock"),
            },
      );
    }
    return entries;
  }
  // A row's "…" on a right click, a long press or the menu key (board ContextMenus086, frame 6).
  const rowMenu = useRowContextMenu((id) => {
    const user = users.find((each) => each.id === id);
    return user === undefined ? null : { title: user.name, entries: rowEntries(user) };
  });

  return (
    <Section
      title="admin.users.title"
      lead="admin.users.lead"
      allowed={allowedWhen(access, access.isServerAdmin)}
      actions={
        <Button variant="primary" onClick={() => setCreating(true)}>
          {t("admin.users.create")}
        </Button>
      }
    >
      <Notice notice={notice.notice} onDismiss={notice.clear} />
      <ContextMenu {...rowMenu.props} />
      <ListToolbar className="admin-users-toolbar">
        <ListSearch label={t("admin.users.search")} value={search} onChange={setSearch} />
        <LabelledSelect
          label={t("admin.users.filter")}
          value={filter}
          onChange={(next) => setFilter(USER_FILTERS.find((option) => option === next) ?? "")}
        >
          <option value="">{t("admin.users.filterAll")}</option>
          {USER_FILTERS.map((option) => (
            <option key={option} value={option}>
              {t(`admin.users.filter.${option}`)}
            </option>
          ))}
        </LabelledSelect>
        <LabelledSelect label={t("admin.users.source")} value={source} onChange={setSource}>
          <option value="">{t("admin.users.sourceAll")}</option>
          <option value="local">{t("admin.users.sourceLocal")}</option>
          {(providers.data?.providers ?? []).map((provider) => (
            <option key={provider.id} value={provider.id}>
              {provider.name}
            </option>
          ))}
        </LabelledSelect>
        <LabelledSelect
          label={t("admin.users.sort")}
          value={sort}
          onChange={(next) => setSort(USER_SORTS.find((option) => option === next) ?? "created")}
        >
          {USER_SORTS.map((option) => (
            <option key={option} value={option}>
              {t(`admin.users.sort.${option}`)}
            </option>
          ))}
        </LabelledSelect>
      </ListToolbar>
      {list.items !== undefined &&
      users.length === 0 &&
      (q !== "" || filter !== "" || source !== "") ? (
        <p className="admin-empty">{t("admin.users.noMatch")}</p>
      ) : null}
      {list.items === undefined ? (
        <LoadState error={list.query.error} onRetry={() => void list.query.refetch()} />
      ) : (
        <ul
          className="admin-list"
          aria-label={t("admin.users.title")}
          {...withTrigger(keys.listProps, rowMenu.trigger)}
        >
          {users.map((user, index) => (
            <li
              key={user.id}
              className="admin-row"
              {...keys.rowProps(index)}
              {...rowMenu.row(user.id)}
            >
              <div className="admin-row__main">
                <span className="admin-row__title">
                  <Link
                    className="admin-title-link"
                    to="/admin/server/users/$userId"
                    params={{ userId: user.id }}
                  >
                    {user.name}
                  </Link>
                  {user.id === me.id ? (
                    <span className="admin-row__meta"> {t("admin.users.you")}</span>
                  ) : null}
                  {user.isServerAdmin ? <Badge>{t("admin.users.serverAdmin")}</Badge> : null}
                  {user.disabled ? <Badge>{t("admin.users.lockedLabel")}</Badge> : null}
                  {user.technical === true ? (
                    <Badge>{t("admin.users.technicalLabel")}</Badge>
                  ) : null}
                </span>
                <span className="admin-row__meta">{user.email}</span>
                <span className="admin-row__meta">
                  {(user.orgs ?? []).length === 0
                    ? t("admin.users.noOrg")
                    : (user.orgs ?? [])
                        .map((org) =>
                          t("admin.users.orgRole", { org: org.name, role: roleText(t, org) }),
                        )
                        .join(", ")}
                </span>
                <span className="admin-row__meta">
                  {[
                    user.lastActiveAt == null
                      ? t("admin.users.neverActive")
                      : t("admin.users.lastActive", {
                          date: formatDateTime(user.lastActiveAt, dateLocale, timeZone),
                        }),
                    user.signInProvider == null
                      ? t("admin.users.viaPassword")
                      : t("admin.users.viaProvider", { provider: user.signInProvider }),
                  ].join(" · ")}
                </span>
                <SecondFactorBadge summary={user.secondFactor} />
              </div>
              <div className="admin-row__actions">
                <ToolbarMenu
                  label={t("admin.users.moreFor", { name: user.name })}
                  icon="more"
                  entries={rowEntries(user)}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
      {list.hasMore ? <Button onClick={list.loadMore}>{t("admin.common.showMore")}</Button> : null}
      {creating ? (
        <CreateUserDialog
          onClose={() => setCreating(false)}
          onCreated={async (name, notJoined) => {
            setCreating(false);
            await refresh();
            // The rule's organization was full: made, but not added there (RG-38).
            notice.show({
              message:
                notJoined === undefined
                  ? t("admin.users.created", { name })
                  : t("admin.users.createdNotJoined", { name, org: notJoined.orgName }),
            });
          }}
        />
      ) : null}
      {renaming === null ? null : (
        <NameDialog
          open
          title={t("admin.users.renameTitle")}
          label={t("admin.users.name")}
          initial={renaming.name}
          submitLabel={t("admin.common.save")}
          onClose={() => setRenaming(null)}
          onSubmit={async (name) => {
            const user = renaming;
            await updateUser(user.id, { name });
            await refresh();
            notice.show({
              message: t("admin.users.saved", { name }),
              undo: () => update.mutate({ user, patch: { name: user.name }, undo: null }),
            });
          }}
        />
      )}
      <ConfirmDialog
        open={confirming !== null}
        title={t(CONFIRM_TEXT[confirming?.kind ?? "lock"].title)}
        confirmLabel={t(CONFIRM_TEXT[confirming?.kind ?? "lock"].confirm)}
        busy={confirm.isPending}
        error={
          confirm.error === null
            ? null
            : errorText(
                t,
                confirm.error,
                confirming?.kind === "lock" ? LOCK_ERRORS : SERVER_ADMIN_ERRORS,
              )
        }
        onClose={() => setConfirming(null)}
        onConfirm={() => {
          if (confirming !== null) {
            confirm.mutate(confirming);
          }
        }}
      >
        {t(CONFIRM_TEXT[confirming?.kind ?? "lock"].text, {
          name: confirming?.user.name ?? "",
        })}
      </ConfirmDialog>
      {resetting === null ? null : (
        <ResetSecondFactorDialog
          name={resetting.name}
          reset={(reason) => resetUserSecondFactor(resetting.id, reason)}
          onClose={() => setResetting(null)}
          onDone={() => {
            notice.show({ message: t("security.admin.resetDone", { name: resetting.name }) });
            setResetting(null);
            void refresh();
          }}
        />
      )}
      {signIns === null ? null : (
        <UserSignInsDialog user={signIns} onClose={() => setSignIns(null)} />
      )}
      {settingPassword === null ? null : (
        <SetPasswordDialog
          user={settingPassword}
          onClose={() => setSettingPassword(null)}
          onDone={(name) => {
            setSettingPassword(null);
            notice.show({ message: t("admin.users.passwordSet", { name }) });
          }}
        />
      )}
    </Section>
  );
}

type NewUserField = "name" | "email" | "password";
const NEW_USER_FIELDS: readonly NewUserField[] = ["name", "email", "password"];

/** A taken email address: `409 conflict` with field `email`. */
function conflictField(error: unknown): "email" | undefined {
  return isApiError(error, "conflict") && error.field === "email" ? "email" : undefined;
}

function CreateUserDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (name: string, notJoined: NotJoined | undefined) => void;
}) {
  const { t } = useI18n();
  const [values, setValues] = useState({ name: "", email: "", password: "" });
  const [isServerAdmin, setIsServerAdmin] = useState(false);
  // The organization the account joins at once, and its role there (RG-8).
  const [orgId, setOrgId] = useState("");
  const [role, setRole] = useState("viewer");
  const orgPickerId = useId();
  const orgs = usePagedList([...adminKeys.orgs, "picker"], (cursor) =>
    listOrgs(cursor, MAX_PAGE_SIZE),
  );
  const [errors, setErrors] = useState<FieldErrors<NewUserField>>({});
  const refs = {
    name: useRef<HTMLInputElement>(null),
    email: useRef<HTMLInputElement>(null),
    password: useRef<HTMLInputElement>(null),
  };
  const create = useMutation({
    mutationFn: () =>
      createUser({
        name: trimWhitespace(values.name),
        email: trimWhitespace(values.email),
        password: values.password,
        isServerAdmin,
        ...(orgId === "" ? {} : { orgId, role }),
      }),
    onSuccess: (created) => onCreated(created.name, created.notJoined),
    onError: (error) => {
      // A field the server names gets the error at the field, where it is announced.
      const field = fieldFromServer(NEW_USER_FIELDS, error) ?? conflictField(error);
      if (field !== undefined) {
        setErrors({
          [field]: {
            key: isApiError(error, "conflict")
              ? "admin.users.emailTaken"
              : "validation.serverRejected",
          },
        });
        refs[field].current?.focus();
      }
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (create.isPending) {
      return;
    }
    // The same rules as for the first account at setup; token and organization do not apply.
    const all = validateSetup({ ...values, token: "-", orgName: "-" });
    const found: FieldErrors<NewUserField> = {};
    for (const field of NEW_USER_FIELDS) {
      const error = all[field];
      if (error !== undefined) {
        found[field] = error;
      }
    }
    setErrors(found);
    const invalid = firstInvalid(NEW_USER_FIELDS, found);
    if (invalid !== undefined) {
      refs[invalid].current?.focus();
      return;
    }
    create.mutate();
  }

  function edit(field: NewUserField) {
    return (value: string) => {
      setValues({ ...values, [field]: value });
      const next = { ...errors };
      delete next[field];
      setErrors(next);
    };
  }

  const fieldError = (field: NewUserField) => {
    const error = errors[field];
    return error === undefined ? undefined : t(error.key, error.params);
  };

  return (
    <Dialog
      open
      title={t("admin.users.createTitle")}
      onClose={onClose}
      initialFocus={refs.name}
      onSubmit={submit}
      footer={
        <>
          <Button onClick={onClose}>{t("admin.common.cancel")}</Button>
          <Button variant="primary" type="submit" aria-disabled={create.isPending}>
            {t("admin.users.createSubmit")}
          </Button>
        </>
      }
    >
      <TextField
        ref={refs.name}
        label={t("admin.users.name")}
        autoComplete="off"
        value={values.name}
        onValueChange={edit("name")}
        error={fieldError("name")}
      />
      <TextField
        ref={refs.email}
        label={t("admin.users.email")}
        type="email"
        autoComplete="off"
        value={values.email}
        onValueChange={edit("email")}
        error={fieldError("email")}
      />
      <TextField
        ref={refs.password}
        label={t("admin.users.password")}
        hint={t("admin.users.passwordHint", { count: MIN_PASSWORD_LENGTH })}
        type="password"
        autoComplete="new-password"
        value={values.password}
        onValueChange={edit("password")}
        error={fieldError("password")}
      />
      <Checkbox
        checked={isServerAdmin}
        onChange={(event) => setIsServerAdmin(event.currentTarget.checked)}
        label={t("admin.users.serverAdmin")}
      />
      <Field
        id={orgPickerId}
        label={t("admin.users.createOrg")}
        hint={t("admin.users.createOrgHint")}
      >
        <PagedSelect
          id={orgPickerId}
          value={orgId}
          onChange={setOrgId}
          anyLabel={t("admin.users.createNoOrg")}
          {...orgs.picker((org) => ({ id: org.id, label: org.name }))}
        />
      </Field>
      {orgId === "" ? null : (
        <Field label={t("admin.users.createRole")}>
          <Select value={role} onChange={setRole}>
            {(["viewer", "editor", "admin"] as const).map((key) => (
              <option key={key} value={key}>
                {t(`admin.role.${key}`)}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {create.error === null ||
      fieldFromServer(NEW_USER_FIELDS, create.error) !== undefined ||
      conflictField(create.error) !== undefined ? null : (
        <KitNotice tone="danger" role="alert">
          {errorText(t, create.error, SERVER_ADMIN_ERRORS)}
        </KitNotice>
      )}
    </Dialog>
  );
}

function SetPasswordDialog({
  user,
  onClose,
  onDone,
}: {
  user: AdminUser;
  onClose: () => void;
  onDone: (name: string) => void;
}) {
  const { t } = useI18n();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);
  const save = useMutation({
    mutationFn: () => updateUser(user.id, { password }),
    onSuccess: () => onDone(user.name),
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending) {
      return;
    }
    const problem = newPasswordMessage(password);
    setError(problem === undefined ? undefined : t(problem.key, problem.params));
    if (problem !== undefined) {
      inputRef.current?.focus();
      return;
    }
    save.mutate();
  }

  return (
    <Dialog
      open
      title={t("admin.users.setPasswordTitle", { name: user.name })}
      onClose={onClose}
      initialFocus={inputRef}
      onSubmit={submit}
      footer={
        <>
          <Button onClick={onClose}>{t("admin.common.cancel")}</Button>
          <Button variant="primary" type="submit" aria-disabled={save.isPending}>
            {t("admin.users.setPasswordSubmit")}
          </Button>
        </>
      }
    >
      <DialogText>{t("admin.users.setPasswordText")}</DialogText>
      <TextField
        ref={inputRef}
        label={t("admin.users.newPassword")}
        hint={t("admin.users.passwordHint", { count: MIN_PASSWORD_LENGTH })}
        type="password"
        autoComplete="new-password"
        value={password}
        onValueChange={(value) => {
          setPassword(value);
          setError(undefined);
        }}
        error={error}
      />
      {save.error === null ? null : (
        <KitNotice tone="danger" role="alert">
          {errorText(t, save.error)}
        </KitNotice>
      )}
    </Dialog>
  );
}
