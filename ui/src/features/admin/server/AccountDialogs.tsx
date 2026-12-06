import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { isApiError } from "../../../api/client";
import { Button } from "../../../components/Button";
import { Field, Input } from "../../../components/Field";
import { Notice as KitNotice } from "../../../components/Notice";
import { Select } from "../../../components/Select";
import { useI18n } from "../../../i18n/i18n";
import {
  type AccountDeletion,
  changeUserEmail,
  type DeletionBlock,
  deleteAccount,
  fetchAccountDeletion,
} from "../accountsApi";
import { type AdminUser, adminKeys, type PendingEmail } from "../api";
import { ConfirmDialog, Dialog } from "../components/Dialog";
import { LoadState } from "../components/Section";
import { errorText } from "../errors";
import { ACCOUNT_DELETE_ERRORS, EMAIL_CHANGE_ERRORS } from "../errorTexts";
import { roleText } from "./UsersPage";

type Run = <T>(call: () => Promise<T>) => Promise<T>;

/**
 * A new address for an account (board Access084, frame 9; RG-15): a link goes to the new address,
 * a message to the old one; the old address stays until the person confirms.
 */
export function ChangeEmailDialog({
  user,
  onClose,
  onSent,
}: {
  user: AdminUser;
  onClose: () => void;
  onSent: (pending: PendingEmail) => void;
}) {
  const { t } = useI18n();
  const [email, setEmail] = useState("");
  const send = useMutation({
    mutationFn: (address: string) => changeUserEmail(user.id, address),
    onSuccess: onSent,
  });
  // Field errors stay at the field; the rest above the buttons.
  const fieldError =
    send.error !== null && isApiError(send.error) && send.error.field === "email"
      ? errorText(t, send.error, EMAIL_CHANGE_ERRORS)
      : undefined;
  const formError =
    send.error === null || fieldError !== undefined
      ? null
      : errorText(t, send.error, EMAIL_CHANGE_ERRORS);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!send.isPending && email.trim() !== "") {
      send.mutate(email.trim());
    }
  }

  return (
    <Dialog
      open
      title={t("admin.userPage.emailTitle", { name: user.name })}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <Button variant="primary" type="submit" loading={send.isPending}>
          {t("admin.userPage.emailSubmit")}
        </Button>
      }
    >
      <Field
        label={t("admin.userPage.emailNew")}
        hint={t("admin.userPage.emailHint", { name: user.name })}
        error={fieldError}
      >
        <Input
          type="email"
          value={email}
          autoComplete="off"
          data-autofocus
          onChange={(event) => {
            setEmail(event.target.value);
            send.reset();
          }}
        />
      </Field>
      {formError === null ? null : (
        <KitNotice tone="danger" role="alert">
          {formError}
        </KitNotice>
      )}
    </Dialog>
  );
}

/** Whether `typed` is the account's address: case and spaces at the ends do not count. */
export function emailMatches(email: string, typed: string): boolean {
  return email.trim().toLowerCase() === typed.trim().toLowerCase();
}

/**
 * Deleting an account (board Access084, frame 9; RG-7): what goes with it, who takes over the
 * content in each organization, then the typed address. A protection rule (own account, last
 * server admin, emergency admin, last owner) shows its reason and the way out instead.
 */
export function DeleteAccountDialog({
  userId,
  run,
  onClose,
  onDeleted,
}: {
  userId: string;
  run: Run;
  onClose: () => void;
  onDeleted: (name: string) => void;
}) {
  const deletion = useQuery({
    queryKey: adminKeys.accountDeletion(userId),
    queryFn: () => fetchAccountDeletion(userId),
    gcTime: 0,
  });
  const info = deletion.data;
  if (info?.blocked !== undefined) {
    return <BlockedDialog info={info} block={info.blocked} onClose={onClose} />;
  }
  return (
    <DeleteForm
      userId={userId}
      info={info}
      error={deletion.error}
      onRetry={() => void deletion.refetch()}
      run={run}
      onClose={onClose}
      onDeleted={onDeleted}
    />
  );
}

function DeleteForm({
  userId,
  info,
  error,
  onRetry,
  run,
  onClose,
  onDeleted,
}: {
  userId: string;
  info: AccountDeletion | undefined;
  error: unknown;
  onRetry: () => void;
  run: Run;
  onClose: () => void;
  onDeleted: (name: string) => void;
}) {
  const { t } = useI18n();
  const [typed, setTyped] = useState("");
  const [mismatch, setMismatch] = useState(false);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [pickMissing, setPickMissing] = useState(false);
  const remove = useMutation({
    mutationFn: (transferTo: Record<string, string>) =>
      run(() => deleteAccount(userId, typed, transferTo)),
    onSuccess: () => onDeleted(info?.name ?? ""),
    onError: (failure) => {
      if (isApiError(failure, "validation") && failure.field === "email") {
        setMismatch(true);
      }
    },
  });
  // Organizations with content and someone to take it over, as the server says; one person each.
  const handOver = (info?.orgs ?? []).filter((org) => org.transfer);
  const formError = pickMissing
    ? t("admin.userPage.deletePickMissing")
    : remove.error === null ||
        (isApiError(remove.error, "validation") && remove.error.field === "email")
      ? null
      : errorText(t, remove.error, ACCOUNT_DELETE_ERRORS);
  const memberships = (info?.orgs ?? []).filter((org) => org.role !== null);
  return (
    <ConfirmDialog
      open
      alert
      title={t("admin.userPage.deleteTitle", { name: info?.name ?? "" })}
      confirmLabel={t("admin.userPage.deleteConfirm")}
      busy={remove.isPending}
      error={formError}
      onClose={onClose}
      onConfirm={() => {
        if (info === undefined || remove.isPending) {
          return;
        }
        if (!emailMatches(info.email, typed)) {
          setMismatch(true);
          return;
        }
        const transferTo: Record<string, string> = {};
        for (const org of handOver) {
          const to = picked[org.orgId];
          if (to === undefined || to === "") {
            setPickMissing(true);
            return;
          }
          transferTo[org.orgId] = to;
        }
        remove.mutate(transferTo);
      }}
    >
      {info === undefined ? (
        <LoadState error={error} onRetry={onRetry} />
      ) : (
        <>
          <p>
            {t("admin.userPage.deleteTakes")}{" "}
            {memberships.length === 0
              ? t("admin.userPage.deleteNoMemberships")
              : t("admin.userPage.deleteMemberships", {
                  orgs: memberships.map((org) => org.orgName).join(", "),
                })}
          </p>
          {info.orgs
            .filter((org) => owned(org) > 0 || org.transfer)
            .map((org) => {
              const counts =
                owned(org) > 0
                  ? t("admin.userPage.deleteContent", {
                      dashboards: org.dashboards,
                      analyses: org.analyses,
                      reports: org.reports,
                      publicLinks: org.publicLinks,
                      snapshots: org.snapshots,
                    })
                  : t("admin.userPage.deleteContentEnded");
              if (!org.transfer) {
                return (
                  <p key={org.orgId}>
                    {t("admin.userPage.deleteNoCandidate", { org: org.orgName })} {counts}
                  </p>
                );
              }
              return (
                <Field
                  key={org.orgId}
                  label={t("admin.userPage.deleteTransfer", { org: org.orgName })}
                  hint={counts}
                >
                  <Select
                    value={picked[org.orgId] ?? ""}
                    onChange={(to) => {
                      setPicked((current) => ({ ...current, [org.orgId]: to }));
                      setPickMissing(false);
                      remove.reset();
                    }}
                  >
                    <option value="">{t("admin.userPage.deletePick")}</option>
                    {org.candidates.map((candidate) => (
                      <option key={candidate.userId} value={candidate.userId}>
                        {t("admin.userPage.deleteCandidate", {
                          name: candidate.name,
                          role: roleText(t, { role: candidate.role, roleName: candidate.roleName }),
                        })}
                      </option>
                    ))}
                  </Select>
                </Field>
              );
            })}
          {handOver.length > 1 ? <p>{t("admin.userPage.deleteOnePerOrg")}</p> : null}
          <p>{t("admin.userPage.deleteAudit")}</p>
          <p>
            <strong>{t("admin.userPage.deleteFinal")}</strong>
          </p>
          <Field
            label={t("admin.userPage.deleteTypeEmail")}
            error={mismatch ? t("admin.userPage.deleteMismatch", { email: info.email }) : undefined}
          >
            <Input
              value={typed}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setTyped(event.target.value);
                setMismatch(false);
              }}
            />
          </Field>
        </>
      )}
    </ConfirmDialog>
  );
}

function owned(org: AccountDeletion["orgs"][number]): number {
  return org.dashboards + org.analyses + org.reports + org.publicLinks + org.snapshots;
}

/** A protection rule holds: its reason and, for an organization, the way there. */
function BlockedDialog({
  info,
  block,
  onClose,
}: {
  info: AccountDeletion;
  block: DeletionBlock;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const org =
    block.orgId === undefined ? undefined : { id: block.orgId, name: block.orgName ?? "" };
  return (
    <Dialog
      open
      role="alertdialog"
      title={t("admin.userPage.blockedTitle")}
      onClose={onClose}
      footer={
        org === undefined ? undefined : (
          <Button
            variant="primary"
            onClick={() =>
              void router.navigate({
                to: "/admin/server/organizations/$orgId",
                params: { orgId: org.id },
                search: { tab: "members" },
              })
            }
          >
            {t("admin.userPage.blocked.openOrg", { org: org.name })}
          </Button>
        )
      }
    >
      <p>{blockText(t, info.name, block)}</p>
    </Dialog>
  );
}

function blockText(t: ReturnType<typeof useI18n>["t"], name: string, block: DeletionBlock): string {
  switch (block.reason) {
    case "users.delete_self":
      return t("admin.userPage.blocked.self");
    case "users.last_server_admin":
      return t("admin.userPage.blocked.lastServerAdmin", { name });
    case "sso.break_glass_protected":
      return t("admin.userPage.blocked.breakGlass", { name });
    case "users.last_owner":
      return t("admin.userPage.blocked.lastOwner", { name, org: block.orgName ?? "" });
    default:
      return t("admin.userPage.blocked.other");
  }
}
