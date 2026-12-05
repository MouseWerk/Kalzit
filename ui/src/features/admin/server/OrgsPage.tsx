import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, useDeferredValue, useId, useRef, useState } from "react";
import { isApiError } from "../../../api/client";
import { trimWhitespace } from "../../../auth/validation";
import { Button } from "../../../components/Button";
import { Field, Input } from "../../../components/Field";
import { Hint } from "../../../components/Hint";
import { List, Row } from "../../../components/List";
import { Notice as KitNotice } from "../../../components/Notice";
import { Select } from "../../../components/Select";
import { TextField } from "../../../components/TextField";
import { useI18n } from "../../../i18n/i18n";
import { useConfirmedCalls } from "../../security/ConfirmFactorDialog";
import {
  type AdminOrg,
  adminKeys,
  createOrg,
  fetchOrgTeamGroups,
  listOrgs,
  listUsers,
  MAX_PAGE_SIZE,
  ORG_FILTERS,
  ORG_SORTS,
  type OrgFilter,
  type OrgSort,
  renameOrg,
  resetOrgSignInRules,
  restoreOrg,
  setOrgTeamGroups,
} from "../api";
import { roleLabel } from "../catalog";
import { ConfirmDialog, Dialog } from "../components/Dialog";
import { formatDateTime } from "../components/format";
import { usePagedList } from "../components/lists";
import { NameDialog } from "../components/NameDialog";
import { Notice, useNotice } from "../components/Notice";
import { DeleteOrgDialog, QuotasPanel, useQuotaText } from "../components/OrgLimits";
import { PagedSelect } from "../components/PagedSelect";
import { useRowKeys } from "../components/rows";
import { LoadState, Section } from "../components/Section";
import { errorText } from "../errors";
import { allowedWhen, useAdminAccess } from "../sections";
import { nameMessage } from "../validation";

/**
 * Every organization on the server (board Access084, frame 2; RG-44): search, filter and order on
 * the server, with members against the quota, content and the trash. Create one with its first
 * owner, rename, set its quotas, delete it into the trash and restore it.
 */
export function OrgsPage() {
  const { t, language, timeZone } = useI18n();
  const access = useAdminAccess();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const q = useDeferredValue(search.trim());
  const [filter, setFilter] = useState<OrgFilter>("all");
  const [sort, setSort] = useState<OrgSort>("created");
  const list = usePagedList(
    [...adminKeys.orgs, q, filter, sort],
    (cursor) => listOrgs(cursor, undefined, q, { filter, sort }),
    access.isServerAdmin,
    true,
  );
  const quotaText = useQuotaText();
  const [quotas, setQuotas] = useState<AdminOrg | null>(null);
  const [deleting, setDeleting] = useState<AdminOrg | null>(null);
  const restore = useMutation({
    mutationFn: (org: AdminOrg) => restoreOrg(org.id),
    onSuccess: async (org) => {
      await refresh();
      notice.show({ message: t("admin.orgs.restored", { name: org.name }) });
    },
    onError: (error) => notice.showError(errorText(t, error)),
  });
  const notice = useNotice();
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<AdminOrg | null>(null);
  // Putting an organization's sign-in rules back to the server's: the way back in when they shut
  // out everyone who could change them. It needs a fresh confirmation of the admin's own factor.
  const [resetting, setResetting] = useState<AdminOrg | null>(null);
  // The providers whose groups the organization may link to its teams (team sync, D7).
  const [teamGroups, setTeamGroups] = useState<AdminOrg | null>(null);
  const confirmed = useConfirmedCalls();
  const resetRules = useMutation({
    mutationFn: (org: AdminOrg) => confirmed.run(() => resetOrgSignInRules(org.id)),
    onSuccess: (_, org) => {
      setResetting(null);
      notice.show({ message: t("admin.orgs.rulesReset", { name: org.name }) });
    },
  });
  const orgs = list.items ?? [];
  const keys = useRowKeys(orgs.length);

  const refresh = () => queryClient.invalidateQueries({ queryKey: adminKeys.server });

  return (
    <Section
      title="admin.orgs.title"
      lead="admin.orgs.lead"
      allowed={allowedWhen(access, access.isServerAdmin)}
      actions={
        <Button variant="primary" onClick={() => setCreating(true)}>
          {t("admin.orgs.create")}
        </Button>
      }
    >
      <Notice notice={notice.notice} onDismiss={notice.clear} />
      <div className="admin-filters">
        <Field label={t("admin.orgs.search")}>
          <Input
            type="search"
            value={search}
            autoComplete="off"
            onChange={(event) => setSearch(event.target.value)}
          />
        </Field>
        <Field label={t("admin.orgs.filter")}>
          <Select
            value={filter}
            onChange={(next) => setFilter(ORG_FILTERS.find((option) => option === next) ?? "all")}
          >
            {ORG_FILTERS.map((option) => (
              <option key={option} value={option}>
                {t(`admin.orgs.filter.${option}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("admin.orgs.sort")}>
          <Select
            value={sort}
            onChange={(next) => setSort(ORG_SORTS.find((option) => option === next) ?? "created")}
          >
            {ORG_SORTS.map((option) => (
              <option key={option} value={option}>
                {t(`admin.orgs.sort.${option}`)}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {list.items !== undefined && orgs.length === 0 ? (
        <p className="admin-empty">{t("admin.orgs.noMatch")}</p>
      ) : null}
      {list.items === undefined ? (
        <LoadState error={list.query.error} onRetry={() => void list.query.refetch()} />
      ) : (
        <List label={t("admin.orgs.title")} {...keys.listProps}>
          {orgs.map((org, index) => (
            <Row
              key={org.id}
              {...keys.rowProps(index)}
              title={
                <Link to="/admin/server/organizations/$orgId" params={{ orgId: org.id }}>
                  {org.name}
                </Link>
              }
              meta={[
                org.deletedAt === null
                  ? org.yourRole === null
                    ? t("admin.orgs.viaReach")
                    : t("admin.orgs.yourRole", { role: roleLabel(t, org.yourRole, undefined) })
                  : t("admin.orgs.inTrash", {
                      deleted: formatDateTime(org.deletedAt, language, timeZone),
                      purged: formatDateTime(org.purgeAt ?? org.deletedAt, language, timeZone),
                    }),
                t("admin.orgs.membersQuota", {
                  usage: quotaText(org.memberCount, org.memberLimit),
                }),
                t("admin.orgs.content", {
                  dashboards: org.dashboards,
                  datasources: org.datasources,
                }),
                org.lastActiveAt === null
                  ? t("admin.orgs.neverActive")
                  : t("admin.orgs.lastActive", {
                      date: formatDateTime(org.lastActiveAt, language, timeZone),
                    }),
              ].join(" · ")}
              actions={
                org.deletedAt !== null ? (
                  <Button
                    aria-label={t("admin.orgs.restoreNamed", { name: org.name })}
                    aria-disabled={restore.isPending}
                    onClick={() => {
                      if (!restore.isPending) {
                        restore.mutate(org);
                      }
                    }}
                  >
                    {t("admin.orgs.restore")}
                  </Button>
                ) : (
                  <>
                    <Button
                      aria-label={t("admin.orgs.renameNamed", { name: org.name })}
                      onClick={() => setRenaming(org)}
                    >
                      {t("admin.common.rename")}
                    </Button>
                    <Button
                      aria-label={t("admin.orgs.resetRulesNamed", { name: org.name })}
                      onClick={() => {
                        resetRules.reset();
                        setResetting(org);
                      }}
                    >
                      {t("admin.orgs.resetRules")}
                    </Button>
                    <Button
                      aria-label={t("admin.orgs.teamGroupsNamed", { name: org.name })}
                      onClick={() => setTeamGroups(org)}
                    >
                      {t("admin.orgs.teamGroups")}
                    </Button>
                    <Button
                      aria-label={t("admin.orgs.quotasNamed", { name: org.name })}
                      onClick={() => setQuotas(org)}
                    >
                      {t("admin.orgs.quotas")}
                    </Button>
                    <Button
                      variant="danger"
                      aria-label={t("admin.orgs.deleteNamed", { name: org.name })}
                      onClick={() => setDeleting(org)}
                    >
                      {t("admin.orgs.delete")}
                    </Button>
                  </>
                )
              }
            />
          ))}
        </List>
      )}
      {list.hasMore ? <Button onClick={list.loadMore}>{t("admin.common.showMore")}</Button> : null}
      {list.firstPage === undefined ? null : (
        <p className="admin-row__meta">
          {t("admin.orgs.summary", {
            total: list.firstPage.total,
            trash: list.firstPage.inTrash,
          })}
        </p>
      )}
      {quotas === null ? null : (
        <Dialog
          open
          title={t("admin.orgs.quotasTitle", { name: quotas.name })}
          onClose={() => {
            setQuotas(null);
            void refresh();
          }}
        >
          <QuotasPanel scope="server" orgId={quotas.id} />
        </Dialog>
      )}
      {deleting === null ? null : (
        <DeleteOrgDialog
          scope="server"
          orgId={deleting.id}
          onClose={() => setDeleting(null)}
          onDeleted={async (name) => {
            setDeleting(null);
            await refresh();
            notice.show({ message: t("admin.orgs.deleted", { name }) });
          }}
        />
      )}
      {confirmed.dialog}
      <ConfirmDialog
        open={resetting !== null}
        title={t("admin.orgs.resetRulesTitle", { name: resetting?.name ?? "" })}
        confirmLabel={t("admin.orgs.resetRulesConfirm")}
        busy={resetRules.isPending}
        error={resetRules.error === null ? null : errorText(t, resetRules.error)}
        onClose={() => setResetting(null)}
        onConfirm={() => {
          if (resetting !== null) {
            resetRules.mutate(resetting);
          }
        }}
      >
        {t("admin.orgs.resetRulesText")}
      </ConfirmDialog>
      {teamGroups === null ? null : (
        <TeamGroupProvidersDialog org={teamGroups} onClose={() => setTeamGroups(null)} />
      )}
      {creating ? (
        <CreateOrgDialog
          onClose={() => setCreating(false)}
          onCreated={async (name) => {
            setCreating(false);
            await refresh();
            notice.show({ message: t("admin.orgs.created", { name }) });
          }}
        />
      ) : null}
      {renaming === null ? null : (
        <NameDialog
          open
          title={t("admin.orgs.renameTitle")}
          label={t("admin.orgs.name")}
          initial={renaming.name}
          submitLabel={t("admin.common.save")}
          onClose={() => setRenaming(null)}
          onSubmit={async (name) => {
            const org = renaming;
            await renameOrg(org.id, name);
            await refresh();
            // Organizations carry no version: undo puts back the name as it was before.
            notice.show({
              message: t("admin.orgs.renamed", { name }),
              undo: () => {
                void renameOrg(org.id, org.name)
                  .then(refresh)
                  .catch((error: unknown) => notice.showError(errorText(t, error)));
              },
            });
          }}
        />
      )}
    </Section>
  );
}

/**
 * "Team-Gruppen": the providers whose groups the organization's admins may link to teams. Each
 * change applies at once, with undo; the dialog has only its Close.
 */
export function TeamGroupProvidersDialog({ org, onClose }: { org: AdminOrg; onClose: () => void }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const key = [...adminKeys.server, "orgs", org.id, "team-groups"];
  const current = useQuery({ queryKey: key, queryFn: () => fetchOrgTeamGroups(org.id) });
  const notice = useNotice();
  const save = useMutation({
    mutationFn: (input: { ids: string[]; previous: string[] }) =>
      setOrgTeamGroups(org.id, input.ids),
    onSuccess: (saved, { previous }) => {
      queryClient.setQueryData(key, saved);
      notice.show({
        message: t("admin.orgs.teamGroupsSaved"),
        undo: () => save.mutate({ ids: previous, previous: allowedIds(saved) }),
      });
    },
    onError: (error) => notice.showError(errorText(t, error)),
  });
  const providers = current.data?.providers;
  return (
    <Dialog open title={t("admin.orgs.teamGroupsTitle", { name: org.name })} onClose={onClose}>
      <p>{t("admin.orgs.teamGroupsLead")}</p>
      <Notice notice={notice.notice} onDismiss={notice.clear} />
      {providers === undefined ? (
        <LoadState error={current.error} onRetry={() => void current.refetch()} />
      ) : providers.length === 0 ? (
        <p className="admin-empty">{t("admin.orgs.teamGroupsNone")}</p>
      ) : (
        <div className="admin-checks">
          {providers.map((provider) => (
            <label key={provider.id} className="admin-check">
              <input
                type="checkbox"
                checked={provider.allowed}
                aria-disabled={save.isPending}
                onChange={() => {
                  if (save.isPending) {
                    return;
                  }
                  const previous = allowedIds(current.data);
                  const ids = provider.allowed
                    ? previous.filter((id) => id !== provider.id)
                    : [...previous, provider.id];
                  save.mutate({ ids, previous });
                }}
              />
              <span>{provider.name}</span>
            </label>
          ))}
        </div>
      )}
    </Dialog>
  );
}

function allowedIds(data: { providers: { id: string; allowed: boolean }[] } | undefined): string[] {
  return (data?.providers ?? []).filter((provider) => provider.allowed).map((p) => p.id);
}

function CreateOrgDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (name: string) => void;
}) {
  const { t } = useI18n();
  const ownerId = useId();
  const formId = useId();
  const users = usePagedList([...adminKeys.users, "picker"], (cursor) =>
    listUsers(cursor, MAX_PAGE_SIZE),
  );
  const [name, setName] = useState("");
  const [owner, setOwner] = useState("");
  const [nameError, setNameError] = useState<string | undefined>(undefined);
  const nameRef = useRef<HTMLInputElement>(null);
  // Only accounts that can sign in can run the new organization.
  const picker = users.picker((user) => ({
    id: user.id,
    label: t("admin.common.nameAndEmail", { name: user.name, email: user.email }),
  }));
  const enabled = users.items?.filter((user) => !user.disabled).map((user) => user.id);
  const options = picker.options?.filter((option) => enabled?.includes(option.id));
  const chosen = options?.find((option) => option.id === owner) ?? options?.[0];
  const noOwner = options !== undefined && options.length === 0 && !picker.hasMore;
  const create = useMutation({
    mutationFn: (ownerUserId: string) => createOrg({ name: trimWhitespace(name), ownerUserId }),
    onSuccess: (created) => onCreated(created.name),
    onError: (error) => {
      if (isApiError(error, "validation") && error.field === "name") {
        setNameError(t("validation.serverRejected"));
        nameRef.current?.focus();
      }
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (create.isPending || chosen === undefined) {
      return;
    }
    const problem = nameMessage(name);
    setNameError(problem === undefined ? undefined : t(problem.key, problem.params));
    if (problem !== undefined) {
      nameRef.current?.focus();
      return;
    }
    create.mutate(chosen.id);
  }

  const formError =
    create.error === null || (isApiError(create.error) && create.error.field === "name")
      ? null
      : errorText(t, create.error, { "validation:ownerUserId": "admin.orgs.ownerGone" });

  return (
    <Dialog
      open
      title={t("admin.orgs.createTitle")}
      onClose={onClose}
      initialFocus={nameRef}
      footer={
        <>
          <Button onClick={onClose}>{t("admin.common.cancel")}</Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            aria-disabled={create.isPending || chosen === undefined}
          >
            {t("admin.orgs.createSubmit")}
          </Button>
        </>
      }
    >
      <form id={formId} className="form" noValidate onSubmit={submit}>
        <TextField
          ref={nameRef}
          label={t("admin.orgs.name")}
          autoComplete="off"
          value={name}
          onValueChange={(value) => {
            setName(value);
            setNameError(undefined);
          }}
          error={nameError}
        />
        <div className="field">
          <label className="field__label" htmlFor={ownerId}>
            {t("admin.orgs.owner")}
          </label>
          {noOwner ? (
            <p className="admin-error">{t("admin.orgs.noOwner")}</p>
          ) : (
            <PagedSelect
              id={ownerId}
              value={chosen?.id ?? ""}
              onChange={setOwner}
              {...picker}
              options={options}
            />
          )}
          <Hint>{t("admin.orgs.ownerHint")}</Hint>
        </div>
        {formError === null ? null : (
          <KitNotice tone="danger" role="alert">
            {formError}
          </KitNotice>
        )}
      </form>
    </Dialog>
  );
}
