import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { type FormEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { logout } from "../../api/auth";
import { isApiError } from "../../api/client";
import { AccessNotice } from "../../auth/AccessLayout";
import { PasswordField } from "../../auth/PasswordField";
import { Badge } from "../../components/Badge";
import { Card } from "../../components/Card";
import { Icon } from "../../components/Icon";
import { List, Row } from "../../components/List";
import { Notice as KitNotice } from "../../components/Notice";
import { TextField } from "../../components/TextField";
import { type MessageKey, type Translate, useI18n } from "../../i18n/i18n";
import { KeysInText, keysSlot } from "../../shortcuts/Keys";
import { Dialog, DialogText } from "../admin/components/Dialog";
import { Notice, useNotice } from "../admin/components/Notice";
import { LoadState } from "../admin/components/Section";
import { errorText } from "../admin/errors";
import {
  confirmFactor,
  confirmPasskeyOptions,
  confirmPassword,
  fetchSecurity,
  newRecoveryCodes,
  type PasskeyInfo,
  reasonOf,
  removePasskey,
  removeTotp,
  renamePasskey,
  type SecurityStatus,
  savePasskey,
  saveTotp,
  securityKeys,
  startPasskey,
  startProviderConfirmation,
  startTotp,
  type TotpSetup,
} from "./api";
import { ConfirmFactorDialog, isConfirmed, methodsOf } from "./ConfirmFactorDialog";
import { FactorForm } from "./FactorForm";
import { RecoveryCodesPanel, TotpSetupPanel } from "./parts";
import { RecentSignIns } from "./RecentSignIns";
import { createPasskey, isPasskeyCancelled, passkeysAvailable } from "./webauthn";
import "../settings/settings.css";
import "./security.css";
import { Button, buttonClass } from "../../components/Button";
import { Input } from "../../components/Field";
import { withBase, withoutBase } from "../../lib/basePath";
import { leavePage } from "../../lib/leavePage";

const KIND_LABEL: Record<"oidc" | "saml" | "ldap", MessageKey> = {
  oidc: "sso.kind.oidc",
  saml: "sso.kind.saml",
  ldap: "sso.kind.ldap",
};

/** "1 Passkey", "3 Passkeys". */
function passkeyCount(t: Translate, count: number): string {
  return count === 1
    ? t("security.account.summaryPasskeyOne")
    : t("security.account.summaryPasskeys", { count });
}

type Open =
  | { kind: "totp" }
  | { kind: "passkey" }
  | { kind: "codes"; codes: string[] }
  | { kind: "removeTotp" }
  | { kind: "removePasskey"; passkey: PasskeyInfo }
  | { kind: "last"; name: string }
  | { kind: "regenerate" }
  | null;

/**
 * Account > Sign-in and security (frame 4A): the policy, the password, and the second factor with
 * the app, passkeys and recovery codes, with the recent sign-ins beside them; the dialogs of
 * frames 4B to 4F.
 */
export function SecuritySection({ email }: { email: string }) {
  const { t, language, timeZone } = useI18n();
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: securityKeys.status,
    queryFn: ({ signal }) => fetchSecurity(signal),
  });
  const notice = useNotice();
  const [open, setOpen] = useState<Open>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: securityKeys.status });
  useReauthOutcome(notice);
  const date = (ms: number) =>
    new Intl.DateTimeFormat(language, {
      dateStyle: "medium",
      ...(timeZone === null ? {} : { timeZone }),
    }).format(ms);
  const dateTime = (ms: number) =>
    new Intl.DateTimeFormat(language, {
      dateStyle: "medium",
      timeStyle: "short",
      ...(timeZone === null ? {} : { timeZone }),
    }).format(ms);

  if (status.data === undefined) {
    return <LoadState error={status.error} onRetry={() => void status.refetch()} />;
  }
  const s = status.data;
  const count = (s.totp === null ? 0 : 1) + s.passkeys.length;
  const isLast = count <= 1 && s.required;
  const close = () => setOpen(null);

  /** Asks before removing: the last method while required cannot go (frame 4E). */
  function askRemove(next: Open, name: string) {
    setOpen(isLast ? { kind: "last", name } : next);
  }

  const summary =
    s.totp !== null && s.passkeys.length > 0
      ? t("security.account.summaryBoth", { passkeys: passkeyCount(t, s.passkeys.length) })
      : s.totp !== null
        ? t("security.account.summaryApp")
        : s.passkeys.length > 0
          ? passkeyCount(t, s.passkeys.length)
          : t("security.account.none");
  const linked = s.linked ?? [];
  /** "Set up" in the quiet line: a passkey where allowed, otherwise the app. */
  const firstMethod: Open = s.allowed.passkey ? { kind: "passkey" } : { kind: "totp" };

  return (
    <div className="settings-profile security-page">
      <Notice notice={notice.notice} onDismiss={notice.clear} />
      {s.required ? (
        <AccessNotice
          tone="info"
          icon="shieldCheck"
          title={t("security.account.required")}
          detail={
            s.requiredBy?.kind === "org"
              ? t("security.account.requiredOrg", { org: s.requiredBy.name })
              : t("security.account.requiredServer")
          }
        />
      ) : count === 0 ? (
        <div className="security-quiet">
          <Icon name="shieldCheck" />
          <p>{t("security.account.protect")}</p>
          {s.allowed.passkey || s.allowed.totp ? (
            <Button
              size="small"
              aria-label={t("security.account.setUpFactor")}
              onClick={() => setOpen(firstMethod)}
            >
              {t("security.account.setUp")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {s.lockedUntil === null ? null : (
        <AccessNotice
          tone="danger"
          icon="clock"
          title={t("security.account.locked", { time: dateTime(s.lockedUntil) })}
        />
      )}

      <div className="security-layout">
        <div className="security-layout__main">
          <Card title={t("security.account.signIn")}>
            <List flush>
              {linked.map((link) => (
                <Row
                  key={`${link.provider}-${link.kind}`}
                  density="comfortable"
                  titleAs="h4"
                  title={t("security.account.linked")}
                  meta={
                    <>
                      {t("security.account.linkedProvider", {
                        provider: link.provider,
                        kind: t(KIND_LABEL[link.kind]),
                      })}
                      {link.username === null ? null : (
                        <>
                          {" · "}
                          <span className="security-row__mono">{link.username}</span>
                        </>
                      )}
                      {" · "}
                      {t("security.account.linkedFrom")}
                      {/* Below the text, never beside it: the provider's name can be long. */}
                      <span className="security-row__managed">
                        <Badge tone="outlined">
                          {t("security.account.managedBy", { provider: link.provider })}
                        </Badge>
                      </span>
                    </>
                  }
                />
              ))}
              <Row
                density="comfortable"
                titleAs="h4"
                title={t("security.account.password")}
                meta={
                  s.hasPassword
                    ? t("security.account.passwordMeta")
                    : t("security.account.noPassword")
                }
                actions={
                  s.hasPassword ? (
                    <Link
                      to="/settings/$section"
                      params={{ section: "profile" }}
                      className={buttonClass({ size: "small" })}
                    >
                      {t("security.account.changePassword")}
                    </Link>
                  ) : null
                }
              />
            </List>
          </Card>

          <Card
            title={t("security.account.secondFactor")}
            headerEnd={
              <Badge tone="outlined">
                {count === 0 ? null : <Icon name="shieldCheck" />}
                {summary}
              </Badge>
            }
          >
            <div className="security-row">
              <div className="security-row__text">
                <h4 className="security-row__title">
                  <Icon name="phone" />
                  {t("security.setup.app")}
                </h4>
                <p className="security-row__meta">
                  {s.totp === null
                    ? t("security.setup.appHint")
                    : s.totp.lastUsedAt === null
                      ? t("security.account.appSinceUnused", { date: date(s.totp.createdAt) })
                      : t("security.account.appSince", {
                          date: date(s.totp.createdAt),
                          used: date(s.totp.lastUsedAt),
                        })}
                </p>
              </div>
              <div className="security-row__actions">
                {s.allowed.totp ? (
                  <Button size="small" onClick={() => setOpen({ kind: "totp" })}>
                    {s.totp === null ? t("security.account.setUp") : t("security.account.redo")}
                  </Button>
                ) : null}
                {s.totp === null ? null : (
                  <Button
                    variant="ghost-danger"
                    size="small"
                    className="security-remove"
                    onClick={() => askRemove({ kind: "removeTotp" }, t("security.setup.app"))}
                  >
                    {t("security.account.remove")}
                  </Button>
                )}
              </div>
            </div>

            <div className="security-passkeys">
              <div className="security-passkeys__head">
                <div className="security-row__text">
                  <h4 className="security-row__title">
                    <Icon name="passkey" />
                    {t("security.account.passkeys")}
                    <span className="security-count">{s.passkeys.length}</span>
                  </h4>
                  <p className="security-row__meta">{t("security.account.passkeysLead")}</p>
                </div>
                {s.allowed.passkey ? (
                  <Button size="small" onClick={() => setOpen({ kind: "passkey" })}>
                    <Icon name="plus" />
                    {t("security.account.addPasskey")}
                  </Button>
                ) : null}
              </div>
              {s.passkeys.length === 0 ? null : (
                <div className="security-passkeys__frame">
                  <table className="security-passkeys__table">
                    <thead>
                      <tr>
                        <th scope="col">{t("security.account.colName")}</th>
                        <th scope="col">{t("security.account.colAdded")}</th>
                        <th scope="col">{t("security.account.colUsed")}</th>
                        <th scope="col">
                          <span className="visually-hidden">
                            {t("security.account.colActions")}
                          </span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {s.passkeys.map((passkey) =>
                        renaming === passkey.id ? (
                          <tr key={passkey.id}>
                            <td colSpan={4}>
                              <RenameField
                                passkey={passkey}
                                onDone={async (name) => {
                                  setRenaming(null);
                                  if (name !== null && name !== passkey.name) {
                                    try {
                                      await renamePasskey(passkey.id, name);
                                      await refresh();
                                      notice.show({
                                        message: t("security.account.passkeyRenamed", { name }),
                                      });
                                    } catch (failure) {
                                      notice.showError(errorText(t, failure));
                                    }
                                  }
                                }}
                              />
                            </td>
                          </tr>
                        ) : (
                          <tr key={passkey.id}>
                            <td>
                              <span className="security-passkeys__name">
                                <Icon name="passkey" />
                                {passkey.name}
                              </span>
                            </td>
                            <td className="security-passkeys__when">{date(passkey.createdAt)}</td>
                            <td className="security-passkeys__when">
                              {passkey.lastUsedAt === null
                                ? t("security.account.never")
                                : dateTime(passkey.lastUsedAt)}
                            </td>
                            <td>
                              <div className="security-passkeys__actions">
                                <Button
                                  variant="ghost"
                                  size="small"
                                  aria-label={t("security.account.renameNamed", {
                                    name: passkey.name,
                                  })}
                                  onClick={() => setRenaming(passkey.id)}
                                >
                                  {t("security.account.rename")}
                                </Button>
                                <Button
                                  variant="ghost-danger"
                                  size="small"
                                  className="security-remove"
                                  aria-label={t("security.account.removeNamed", {
                                    name: passkey.name,
                                  })}
                                  onClick={() =>
                                    askRemove({ kind: "removePasskey", passkey }, passkey.name)
                                  }
                                >
                                  {t("security.account.remove")}
                                </Button>
                              </div>
                            </td>
                          </tr>
                        ),
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="security-row">
              <div className="security-row__text">
                <h4 className="security-row__title">
                  <Icon name="keyboard" />
                  {t("security.codes.list")}
                </h4>
                <p className="security-row__meta">
                  {s.recoveryCodes === null
                    ? t("security.account.codesNone")
                    : t("security.account.codesMeta", {
                        remaining: s.recoveryCodes.remaining,
                        total: s.recoveryCodes.total,
                        date: date(s.recoveryCodes.createdAt),
                      })}
                </p>
              </div>
              {count === 0 ? null : (
                <Button size="small" onClick={() => setOpen({ kind: "regenerate" })}>
                  {t("security.account.regenerate")}
                </Button>
              )}
            </div>
          </Card>
        </div>
        <RecentSignIns />
      </div>

      {open?.kind === "totp" ? (
        <TotpDialog
          status={s}
          onClose={close}
          onSaved={async (codes) => {
            await refresh();
            notice.show({ message: t("security.account.appSaved") });
            setOpen(codes === null ? null : { kind: "codes", codes });
          }}
        />
      ) : null}
      {open?.kind === "passkey" ? (
        <PasskeyDialog
          status={s}
          onClose={close}
          onSaved={async (name, codes) => {
            await refresh();
            notice.show({ message: t("security.account.passkeySaved", { name }) });
            setOpen(codes === null ? null : { kind: "codes", codes });
          }}
        />
      ) : null}
      {open?.kind === "codes" ? (
        <CodesDialog codes={open.codes} account={email} onClose={close} />
      ) : null}
      {open?.kind === "last" ? (
        <Dialog
          open
          title={t("security.dialog.lastTitle")}
          onClose={close}
          footer={
            <>
              <Button onClick={close}>{t("security.dialog.close")}</Button>
              <Button disabled>{t("security.dialog.lastRemove")}</Button>
            </>
          }
        >
          <DialogText>{t("security.dialog.lastText", { name: open.name })}</DialogText>
        </Dialog>
      ) : null}
      {open?.kind === "removeTotp" ? (
        <ConfirmFactorDialog
          open
          title={t("security.dialog.removeTitle", { name: t("security.setup.app") })}
          confirmLabel={t("security.dialog.removeConfirm")}
          status={s}
          onClose={close}
          action={async () => {
            await removeTotp();
            close();
            await refresh();
            notice.show({ message: t("security.account.appRemoved") });
          }}
        >
          {t("security.dialog.removeText")}
        </ConfirmFactorDialog>
      ) : null}
      {open?.kind === "removePasskey" ? (
        <ConfirmFactorDialog
          open
          title={t("security.dialog.removeTitle", { name: open.passkey.name })}
          confirmLabel={t("security.dialog.removeConfirm")}
          status={s}
          onClose={close}
          action={async () => {
            await removePasskey(open.passkey.id);
            close();
            await refresh();
            notice.show({
              message: t("security.account.passkeyRemoved", { name: open.passkey.name }),
            });
          }}
        >
          {t("security.dialog.removeText")}
        </ConfirmFactorDialog>
      ) : null}
      {open?.kind === "regenerate" ? (
        <ConfirmFactorDialog
          open
          title={t("security.dialog.regenTitle")}
          confirmLabel={t("security.dialog.regenConfirm")}
          status={s}
          onClose={close}
          action={async () => {
            const codes = await newRecoveryCodes();
            await refresh();
            notice.show({ message: t("security.account.codesMade") });
            setOpen({ kind: "codes", codes });
          }}
        >
          {t("security.dialog.regenText", { count: s.recoveryCodes?.remaining ?? 0 })}
        </ConfirmFactorDialog>
      ) : null}
    </div>
  );
}

/** Renames in the row: Enter or "Save" saves, Escape or "Cancel" cancels. */
function RenameField({
  passkey,
  onDone,
}: {
  passkey: PasskeyInfo;
  onDone: (name: string | null) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(passkey.name);
  const hintId = useId();
  const save = () => onDone(name.trim() === "" ? null : name.trim());
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      save();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onDone(null);
    }
  }
  return (
    <div className="security-rename">
      <Input
        className="security-rename__input"
        aria-label={t("security.account.renameLabel", { name: passkey.name })}
        aria-describedby={hintId}
        value={name}
        maxLength={60}
        // Focus moves in: the field replaces the row the person chose to rename.
        autoFocus
        onChange={(event) => setName(event.currentTarget.value)}
        onKeyDown={onKeyDown}
      />
      <Button size="small" onClick={save}>
        {t("security.account.renameSave")}
      </Button>
      <Button variant="ghost" size="small" onClick={() => onDone(null)}>
        {t("security.dialog.cancel")}
      </Button>
      <span className="security-rename__hint" id={hintId}>
        <KeysInText
          text={t("security.account.renameHint", {
            save: keysSlot("save"),
            cancel: keysSlot("cancel"),
          })}
          ids={{ save: "field.confirm", cancel: "field.cancel" }}
        />
      </span>
    </div>
  );
}

/**
 * Adding to an account that has a factor needs a fresh confirmation with it first; the first
 * factor of an account with a password needs the password. The dialogs ask for it in place
 * before they start.
 */
function ConfirmFirst({
  status,
  onConfirmed,
}: {
  status: SecurityStatus;
  onConfirmed: () => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  if (!hasFactor(status)) {
    if (status.hasPassword) {
      return <ConfirmPasswordFirst onConfirmed={onConfirmed} />;
    }
    return status.reauthProvider ? (
      <ConfirmAtProvider provider={status.reauthProvider.name} />
    ) : (
      <SignInAgain />
    );
  }
  return (
    <>
      <DialogText>{t("security.dialog.confirmFirst")}</DialogText>
      <FactorForm
        methods={methodsOf(status)}
        passkeyOptions={confirmPasskeyOptions}
        submit={async (proof) => {
          await confirmFactor(proof);
          await queryClient.invalidateQueries({ queryKey: securityKeys.status });
          onConfirmed();
        }}
      />
    </>
  );
}

function hasFactor(status: SecurityStatus): boolean {
  return status.totp !== null || status.passkeys.length > 0;
}

function needsConfirmation(status: SecurityStatus): boolean {
  if (hasFactor(status)) {
    return !isConfirmed(status);
  }
  const fresh = (until: number | null | undefined) =>
    until !== null && until !== undefined && until - 5_000 > Date.now();
  if (fresh(status.providerConfirmedUntil)) {
    return false;
  }
  if (status.hasPassword) {
    return !fresh(status.passwordConfirmedUntil) && !fresh(status.providerSignInUntil);
  }
  // A session from an OpenID Connect provider signs in there again; a fresh sign-in is not enough.
  return status.reauthProvider ? true : !fresh(status.freshSignInUntil);
}

const REAUTH_OUTCOMES: Record<string, MessageKey> = {
  done: "security.reauth.done",
  cancelled: "security.reauth.cancelled",
  stale: "security.reauth.stale",
  unavailable: "security.reauth.unavailable",
  expired: "security.reauth.expired",
};

/**
 * The outcome of a sign-in again at the provider, which comes back as `?reauth=<outcome>`: said
 * once as a notice, then taken out of the address.
 */
function useReauthOutcome(notice: ReturnType<typeof useNotice>) {
  const { t } = useI18n();
  const router = useRouter();
  const said = useRef(false);
  useEffect(() => {
    // The address as the browser has it: the settings routes keep no search of their own.
    const { pathname, search, hash } = router.history.location;
    const params = new URLSearchParams(search);
    const outcome = params.get("reauth");
    if (outcome === null || said.current) {
      return;
    }
    said.current = true;
    if (outcome === "done") {
      notice.show({ message: t("security.reauth.done") });
    } else {
      notice.showError(t(REAUTH_OUTCOMES[outcome] ?? "security.reauth.failed"));
    }
    router.history.replace(`${pathname}${withoutReauth(search)}${hash}`);
  }, [notice, router, t]);
}

/** `search` without its `reauth` parameter, with its `?` when anything is left. */
function withoutReauth(search: string): string {
  const params = new URLSearchParams(search);
  params.delete("reauth");
  const rest = params.toString();
  return rest === "" ? "" : `?${rest}`;
}

/**
 * The first second factor of an account without a password whose session signed in through an
 * OpenID Connect provider: the person signs in there again (the provider asks even when it still
 * has a session of its own) and comes back here.
 */
function ConfirmAtProvider({ provider }: { provider: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const start = useMutation({
    mutationFn: async () => {
      const { pathname, search } = router.history.location;
      const back = `${withoutBase(pathname)}${withoutReauth(search)}`;
      const url = await startProviderConfirmation(back);
      leavePage.go(url);
      // The provider's page replaces this one; until then the step never settles.
      return new Promise<never>(() => {});
    },
  });
  return (
    <>
      <DialogText>{t("security.dialog.reauthText", { provider })}</DialogText>
      {start.isError ? (
        <KitNotice tone="danger" role="alert">
          {errorText(t, start.error, { conflict: "security.reauth.unavailable" })}
        </KitNotice>
      ) : null}
      <div className="security-step__actions">
        <Button
          variant="primary"
          loading={start.isPending}
          onClick={() => {
            if (!start.isPending) {
              start.mutate();
            }
          }}
        >
          {t("security.dialog.reauth", { provider })}
        </Button>
      </div>
    </>
  );
}

/**
 * The first second factor of an account without a password (it signs in through a provider or a
 * directory) needs a sign-in from the last minutes: the person signs out and in again, and comes
 * back here.
 */
function SignInAgain() {
  const { t } = useI18n();
  const signIn = useMutation({
    // A full load of the sign-in page drops this page and its cache. Until it happens requests stay
    // refused (the step never settles), so nothing on screen asks with the ended session.
    mutationFn: () =>
      logout(false, () => {
        const back = `${withoutBase(window.location.pathname)}${window.location.search}`;
        window.location.assign(withBase(`/login?redirect=${encodeURIComponent(back)}`));
        return new Promise<never>(() => {});
      }),
  });
  return (
    <>
      <DialogText>{t("security.dialog.signInAgainText")}</DialogText>
      {signIn.isError ? (
        <KitNotice tone="danger" role="alert">
          {errorText(t, signIn.error)}
        </KitNotice>
      ) : null}
      <div className="security-step__actions">
        <Button
          variant="primary"
          loading={signIn.isPending}
          onClick={() => {
            if (!signIn.isPending) {
              signIn.mutate();
            }
          }}
        >
          {t("security.dialog.signInAgain")}
        </Button>
      </div>
    </>
  );
}

/**
 * The account's password before its first second factor: a session someone took over cannot set
 * up a factor of its own and keep the account.
 */
function ConfirmPasswordFirst({ onConfirmed }: { onConfirmed: () => void }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const fieldRef = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) {
      return;
    }
    if (password === "") {
      setError(t("security.dialog.passwordRequired"));
      fieldRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      await confirmPassword(password);
      await queryClient.invalidateQueries({ queryKey: securityKeys.status });
      onConfirmed();
    } catch (failure) {
      setError(
        isApiError(failure, "validation")
          ? t("security.dialog.passwordWrong")
          : errorText(t, failure),
      );
      fieldRef.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="form" noValidate onSubmit={(event) => void submit(event)}>
      <DialogText>{t("security.dialog.passwordFirst")}</DialogText>
      <PasswordField
        ref={fieldRef}
        label={t("security.dialog.passwordLabel")}
        name="password"
        autoComplete="current-password"
        value={password}
        onValueChange={(value) => {
          setPassword(value);
          setError(undefined);
        }}
        error={error}
        readOnly={busy}
      />
      <div className="security-step__actions">
        <Button variant="primary" type="submit" loading={busy}>
          {t("security.factor.confirm")}
        </Button>
      </div>
    </form>
  );
}

/** Setting up the app (frame 4B). */
function TotpDialog({
  status,
  onClose,
  onSaved,
}: {
  status: SecurityStatus;
  onClose: () => void;
  onSaved: (codes: string[] | null) => void;
}) {
  const { t } = useI18n();
  const [confirmed, setConfirmed] = useState(!needsConfirmation(status));
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);

  // A new key once the session may change the account (again after an expired setup).
  const needed = confirmed && setup === null;
  useEffect(() => {
    if (!needed) {
      return;
    }
    let current = true;
    startTotp().then(
      (started) => {
        if (current) {
          setSetup(started);
        }
      },
      (problem: unknown) => {
        if (!current) {
          return;
        }
        if (isApiError(problem, "confirmation_required")) {
          setConfirmed(false);
        } else {
          setFailure(errorText(t, problem));
        }
      },
    );
    return () => {
      current = false;
    };
  }, [needed, t]);

  async function save(digits: string) {
    if (busy) {
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      onSaved(await saveTotp(digits));
    } catch (problem) {
      if (isApiError(problem, "invalid_code")) {
        setError(t("security.totp.wrong"));
        codeRef.current?.select();
      } else if (reasonOf(problem) === "second_factor.setup_expired") {
        setFailure(t("security.totp.expired"));
        setSetup(null);
      } else {
        setFailure(errorText(t, problem));
      }
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const digits = code.replace(/\s/g, "");
    if (!/^\d{6}$/.test(digits)) {
      setError(t("security.factor.codeRequired"));
      codeRef.current?.focus();
      return;
    }
    void save(digits);
  }

  return (
    <Dialog
      open
      title={t("security.dialog.appTitle")}
      onClose={onClose}
      wide
      onSubmit={confirmed && setup !== null ? onSubmit : undefined}
      footer={
        confirmed && setup !== null ? (
          <>
            <Button onClick={onClose}>{t("security.dialog.cancel")}</Button>
            <Button variant="primary" type="submit" loading={busy}>
              {t("security.dialog.appSave")}
            </Button>
          </>
        ) : undefined
      }
    >
      {!confirmed ? (
        <ConfirmFirst status={status} onConfirmed={() => setConfirmed(true)} />
      ) : setup === null ? (
        failure === null ? (
          <DialogText>{t("security.dialog.loading")}</DialogText>
        ) : (
          <KitNotice tone="danger" role="alert">
            {failure}
          </KitNotice>
        )
      ) : (
        <>
          <TotpSetupPanel
            setup={setup}
            code={code}
            busy={busy}
            error={error}
            codeRef={codeRef}
            onCodeChange={(value) => {
              setCode(value);
              setError(undefined);
            }}
            onComplete={(digits) => void save(digits)}
          />
          {failure === null ? null : (
            <KitNotice tone="danger" role="alert">
              {failure}
            </KitNotice>
          )}
        </>
      )}
    </Dialog>
  );
}

/** Adding a passkey (frame 4D): a name, then the browser's dialog. */
function PasskeyDialog({
  status,
  onClose,
  onSaved,
}: {
  status: SecurityStatus;
  onClose: () => void;
  onSaved: (name: string, codes: string[] | null) => void;
}) {
  const { t } = useI18n();
  const [confirmed, setConfirmed] = useState(!needsConfirmation(status));
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) {
      return;
    }
    if (!passkeysAvailable()) {
      setFailure(t("security.factor.passkeyUnavailable"));
      return;
    }
    setBusy(true);
    setFailure(null);
    const chosen = name.trim() === "" ? t("security.dialog.passkeyDefault") : name.trim();
    try {
      const credential = await createPasskey(await startPasskey());
      onSaved(chosen, await savePasskey(chosen, credential));
    } catch (problem) {
      if (isPasskeyCancelled(problem)) {
        setFailure(t("security.factor.passkeyCancelledDetail"));
      } else if (isApiError(problem, "confirmation_required")) {
        setConfirmed(false);
      } else {
        setFailure(errorText(t, problem));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      title={t("security.account.addPasskey")}
      onClose={onClose}
      {...(confirmed ? { initialFocus: nameRef } : {})}
      onSubmit={confirmed ? (event) => void create(event) : undefined}
      footer={
        confirmed ? (
          <>
            <Button onClick={onClose}>{t("security.dialog.cancel")}</Button>
            <Button variant="primary" type="submit" loading={busy}>
              {busy ? t("security.setup.passkeyCreating") : t("security.dialog.passkeyCreate")}
            </Button>
          </>
        ) : undefined
      }
    >
      {!confirmed ? (
        <ConfirmFirst status={status} onConfirmed={() => setConfirmed(true)} />
      ) : (
        <>
          <TextField
            ref={nameRef}
            label={t("security.dialog.passkeyName")}
            hint={t("security.dialog.passkeyNameHint")}
            value={name}
            maxLength={60}
            readOnly={busy}
            onValueChange={setName}
          />
          <DialogText aria-live="polite">
            {busy ? t("security.setup.passkeyLead") : null}
          </DialogText>
          {failure === null ? null : (
            <KitNotice tone="danger" role="alert">
              {failure}
            </KitNotice>
          )}
        </>
      )}
    </Dialog>
  );
}

/** New recovery codes, shown once (frame 4C); Done only after the check. */
function CodesDialog({
  codes,
  account,
  onClose,
}: {
  codes: string[];
  account: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [saved, setSaved] = useState(false);
  return (
    <Dialog
      open
      title={t("security.codes.title")}
      onClose={() => {
        if (saved) {
          onClose();
        }
      }}
      wide
      footer={
        <Button
          variant="primary"
          aria-disabled={!saved}
          onClick={() => {
            if (saved) {
              onClose();
            }
          }}
        >
          {t("security.setup.done")}
        </Button>
      }
    >
      <DialogText>{t("security.codes.lead")}</DialogText>
      <RecoveryCodesPanel codes={codes} account={account} saved={saved} onSavedChange={setSaved} />
    </Dialog>
  );
}
