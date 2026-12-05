import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type KeyboardEvent, useId, useState } from "react";
import { isRecord } from "../../api/client";
import type { TimeRange } from "../../api/generated/shapes";
import { Button } from "../../components/Button";
import { Input } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { Notice } from "../../components/Notice";
import { type MessageKey, useI18n } from "../../i18n/i18n";
import { withBase } from "../../lib/basePath";
import { showToast } from "../../lib/toasts";
import { createSnapshot, snapshotsKey } from "../../panels/graph/exploration/api";
import { explorationError } from "../../panels/graph/exploration/errors";
import { Dialog } from "../dashboards/ui/Dialog";
import { orgPath, send } from "../datasources/api";
import {
  createExplorationLink,
  explorationSharesQuery,
  SHARING_KEY,
  type Share,
  shareOf,
} from "./api";
import {
  isPublicOff,
  type Refusals,
  refusedMaxDays,
  sharingErrorText,
  useExpiryChoice,
  useSharingLimits,
} from "./limits";
import { durationText, expiryAt, publicUrl, shownStatus } from "./model";
import {
  Address,
  BLOCK_TEXT,
  BlockNotice,
  copyText,
  ExistingList,
  ExpiryRow,
  Footer,
  Row,
  tryCopy,
  useFocusAfterRevoke,
} from "./ShareDialog";
import { ExpiryDialog, RevokeDialog } from "./ShareDialogs";
import "../admin/admin.css";
import "./sharing.css";

/*
 * "Teilen" on an exploration (board Graph084, frame 14): the three ways from M7, with their rules
 * and rights unchanged, in the same dialog as on a dashboard. A link in the organization, a
 * public link that runs the stored steps with its creator's rights, and a snapshot, inside the
 * organization or public. Public answers hold only what the drawing shows.
 */

export type ExplorationShareTab = "org" | "public" | "snapshot";

const TABS: readonly ExplorationShareTab[] = ["org", "public", "snapshot"];

const TAB_LABEL: Record<ExplorationShareTab, MessageKey> = {
  org: "sharing.tab.org",
  public: "sharing.tab.public",
  snapshot: "sharing.tab.snapshot",
};

export interface ExplorationShareDialogProps {
  orgId: string;
  analysisId: string;
  title: string;
  /** The range the graph on screen was loaded for: a snapshot runs the steps for it. */
  timeRange: TimeRange;
  /** The view to keep with a snapshot, by the ids of the graph in view. */
  view: () => Record<string, unknown>;
  /** `dashboards:share`: the snapshot inside the organization. */
  mayShare: boolean;
  tab?: ExplorationShareTab;
  onClose: () => void;
}

/** How often a public link runs again at most, from the organization's graph limits. */
function useRefreshSecs(orgId: string): number | undefined {
  const limits = useQuery({
    queryKey: ["graph-limits", orgId],
    queryFn: ({ signal }) => send("GET", orgPath(orgId, "graph", "limits"), undefined, signal),
    staleTime: 60_000,
    retry: false,
  });
  const secs = isRecord(limits.data) ? limits.data.publicExplorationRefreshSecs : undefined;
  return typeof secs === "number" && secs > 0 ? secs : undefined;
}

export function ExplorationShareDialog(props: ExplorationShareDialogProps) {
  const { orgId, analysisId, title, onClose } = props;
  const { t } = useI18n();
  const tabsId = useId();
  const [tab, setTab] = useState<ExplorationShareTab>(props.tab ?? "org");
  const [refusals, setRefusals] = useState<Refusals>({});
  const limits = useSharingLimits(orgId, refusals);
  const onRefused = (error: unknown) => {
    const maxDays = refusedMaxDays(error);
    if (isPublicOff(error)) setRefusals((current) => ({ ...current, publicOff: true }));
    if (maxDays !== undefined) setRefusals((current) => ({ ...current, maxDays }));
  };
  const [revoked, setRevoked] = useState<readonly string[]>([]);
  const shares = useQuery(explorationSharesQuery(orgId, analysisId));
  const [now] = useState(() => Date.now());
  const open = (shares.data ?? []).filter((share) => {
    const status = shownStatus(share, now);
    return status !== "revoked" && status !== "expired";
  });
  const links = open.filter((share) => share.kind === "explorationLink");
  const snapshots = open.filter((share) => share.kind === "explorationSnapshot");
  const counts: Record<ExplorationShareTab, number> = {
    org: 0,
    public: links.length,
    snapshot: snapshots.length,
  };
  const [managing, setManaging] = useState<{ share: Share; what: "expiry" | "revoke" } | null>(
    null,
  );
  const manage = (share: Share, what: "expiry" | "revoke") => setManaging({ share, what });

  function onTabKey(event: KeyboardEvent<HTMLDivElement>) {
    const index = TABS.indexOf(tab);
    const next =
      event.key === "ArrowRight"
        ? TABS[(index + 1) % TABS.length]
        : event.key === "ArrowLeft"
          ? TABS[(index + TABS.length - 1) % TABS.length]
          : event.key === "Home"
            ? TABS[0]
            : event.key === "End"
              ? TABS.at(-1)
              : undefined;
    if (next !== undefined) {
      event.preventDefault();
      setTab(next);
      document.getElementById(`${tabsId}-${next}-tab`)?.focus();
    }
  }

  const common = { ...props, limits, revoked, onRefused, onManage: manage, now };
  return (
    <>
      <Dialog
        title={t("sharing.dialog.title", { name: title })}
        onClose={onClose}
        className="share-dialog"
      >
        <div className="share">
          <div
            className="tabs share__tabs"
            role="tablist"
            aria-label={t("sharing.dialog.tabs")}
            onKeyDown={onTabKey}
          >
            {TABS.map((name) => (
              <button
                key={name}
                type="button"
                role="tab"
                id={`${tabsId}-${name}-tab`}
                className="tabs__tab"
                aria-selected={tab === name}
                aria-controls={`${tabsId}-${name}`}
                tabIndex={tab === name ? 0 : -1}
                onClick={() => setTab(name)}
              >
                {t(TAB_LABEL[name])}
                {counts[name] === 0 ? null : (
                  <>
                    {" "}
                    <span className="tabs__count">{counts[name]}</span>
                  </>
                )}
              </button>
            ))}
          </div>
          <div
            role="tabpanel"
            id={`${tabsId}-${tab}`}
            aria-labelledby={`${tabsId}-${tab}-tab`}
            className="share__panel"
          >
            {tab === "org" ? (
              <OrgTab analysisId={analysisId} onClose={onClose} />
            ) : tab === "public" ? (
              <PublicTab {...common} existing={links} />
            ) : (
              <SnapshotTab {...common} existing={snapshots} />
            )}
          </div>
        </div>
      </Dialog>
      {managing?.what === "revoke" ? (
        <RevokeDialog
          share={managing.share}
          onRevoked={() => setRevoked((current) => [...current, shareOf(managing.share).id])}
          onClose={() => setManaging(null)}
        />
      ) : null}
      {managing?.what === "expiry" ? (
        <ExpiryDialog
          share={managing.share}
          maxExpiryDays={limits.maxExpiryDays}
          onClose={() => setManaging(null)}
        />
      ) : null}
    </>
  );
}

function OrgTab({ analysisId, onClose }: { analysisId: string; onClose: () => void }) {
  const { t } = useI18n();
  const url = new URL(
    withBase(`/explore?analysis=${encodeURIComponent(analysisId)}`),
    window.location.origin,
  ).href;
  return (
    <>
      <p className="share-lead">{t("sharing.exploration.orgLead")}</p>
      <Address
        label={t("sharing.org.link")}
        url={url}
        onCopy={() => void copyText(url, t("sharing.copied"), t("toolbar.share.linkFailed"))}
      />
      <Footer>
        <Button onClick={onClose}>{t("sharing.done")}</Button>
      </Footer>
    </>
  );
}

interface TabProps extends ExplorationShareDialogProps {
  limits: ReturnType<typeof useSharingLimits>;
  existing: readonly Share[];
  revoked: readonly string[];
  onRefused: (error: unknown) => void;
  onManage: (share: Share, what: "expiry" | "revoke") => void;
  now: number;
}

function PublicTab({
  orgId,
  analysisId,
  limits,
  existing,
  revoked,
  onRefused,
  onManage,
  now,
  onClose,
}: TabProps) {
  const { t, language } = useI18n();
  const queryClient = useQueryClient();
  const refresh = useRefreshSecs(orgId);
  const { days, choices, setDays } = useExpiryChoice(limits);
  const [notes, setNotes] = useState(false);
  const [made, setMade] = useState<{ share: Share; url: string; copied: boolean } | null>(null);
  const created = made !== null && revoked.includes(shareOf(made.share).id) ? null : made;
  const createRef = useFocusAfterRevoke(made !== null && created === null);
  const blocked = limits.block !== undefined;
  const create = useMutation({
    mutationFn: () =>
      createExplorationLink(orgId, analysisId, {
        expiresAt: expiryAt(days, limits.maxExpiryDays),
        notes,
      }),
    onSuccess: async ({ link, token }) => {
      const url = publicUrl("explorationLink", token);
      const copied = await tryCopy(url);
      setMade({ share: { kind: "explorationLink", orgId, link }, url, copied });
      showToast({
        message: t(copied ? "sharing.public.createdCopied" : "sharing.public.created"),
      });
      await queryClient.invalidateQueries({ queryKey: [SHARING_KEY] });
    },
    onError: onRefused,
  });
  const createdId = created === null ? undefined : shareOf(created.share).id;

  if (created !== null) {
    return (
      <>
        <p className="share-success" role="status">
          <Icon name="check" />
          <span>
            {t(created.copied ? "sharing.public.createdCopied" : "sharing.public.created")}
          </span>
        </p>
        <Address
          label={t("sharing.public.address")}
          url={created.url}
          onCopy={() =>
            void copyText(created.url, t("sharing.copied"), t("toolbar.share.linkFailed"))
          }
        />
        <p className="share-once">{t("sharing.public.once")}</p>
        <div className="share__inline-actions">
          <Button onClick={() => onManage(created.share, "revoke")}>
            {t("sharing.revoke.confirm")}
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              create.reset();
              setMade(null);
            }}
          >
            {t("sharing.public.another")}
          </Button>
        </div>
        <ExistingList
          title={t("sharing.public.others")}
          shares={existing.filter((share) => shareOf(share).id !== createdId)}
          now={now}
          onManage={onManage}
        />
        <Footer>
          <Button onClick={onClose}>{t("sharing.done")}</Button>
        </Footer>
      </>
    );
  }

  return (
    <>
      {limits.block === undefined ? (
        <p className="share-lead">{t("sharing.exploration.publicLead")}</p>
      ) : (
        <BlockNotice block={limits.block} />
      )}
      <div className="share-rows" inert={blocked} aria-disabled={blocked || undefined}>
        <ExpiryRow
          days={days}
          choices={choices}
          onDays={setDays}
          limits={limits}
          now={now}
          disabled={blocked}
        />
        {refresh === undefined ? null : (
          <Row
            title={t("sharing.exploration.refresh")}
            text={t("sharing.exploration.refreshHint", {
              every: durationText(t, refresh * 1000),
            })}
          />
        )}
        <Row title={t("sharing.exploration.notes")} text={t("sharing.exploration.notesHint")}>
          <input
            type="checkbox"
            className="checkbox__input"
            aria-label={t("sharing.exploration.notes")}
            checked={notes}
            disabled={blocked}
            onChange={(event) => setNotes(event.currentTarget.checked)}
          />
        </Row>
      </div>
      {blocked ? null : (
        <dl className="share-rules">
          <div>
            <dt>{t("sharing.public.can")}</dt>
            <dd>{t("sharing.exploration.canText")}</dd>
          </div>
          <div>
            <dt>{t("sharing.public.cannot")}</dt>
            <dd>{t("sharing.exploration.cannotText")}</dd>
          </div>
        </dl>
      )}
      {create.isError && !isPublicOff(create.error) ? (
        <Notice tone="danger" role="alert">
          {sharingErrorText(t, create.error, language)}
        </Notice>
      ) : null}
      <ExistingList
        title={t("sharing.public.existing")}
        shares={existing}
        now={now}
        onManage={onManage}
      />
      <Footer note={blocked ? undefined : t("sharing.audited")}>
        <Button onClick={onClose}>{t("dashboards.dialog.cancel")}</Button>
        <Button
          variant="primary"
          ref={createRef}
          disabled={blocked || create.isPending}
          onClick={() => create.mutate()}
        >
          {t("sharing.public.create")}
        </Button>
      </Footer>
    </>
  );
}

function SnapshotTab({
  orgId,
  analysisId,
  title: explorationTitle,
  timeRange,
  view,
  mayShare,
  limits,
  existing,
  revoked,
  onRefused,
  onManage,
  now,
  onClose,
}: TabProps) {
  const { t, language } = useI18n();
  const ids = useId();
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(() =>
    t("graphCanvas.exploration.snapshot.defaultName", {
      title: explorationTitle,
      date: new Intl.DateTimeFormat(language, { dateStyle: "medium" }).format(now),
    }),
  );
  const { days, choices, setDays } = useExpiryChoice(limits);
  const publicBlocked = limits.block !== undefined;
  const [isPublic, setIsPublic] = useState(!mayShare && !publicBlocked);
  const [notes, setNotes] = useState(false);
  const [made, setMade] = useState<{ id: string; url: string | null } | null>(null);
  const created = made !== null && revoked.includes(made.id) ? null : made;
  const createRef = useFocusAfterRevoke(made !== null && created === null);
  const blocked = isPublic ? publicBlocked : !mayShare;
  const create = useMutation({
    mutationFn: () =>
      createSnapshot(orgId, analysisId, {
        title: title.trim() === "" ? explorationTitle : title.trim(),
        timeRange,
        notes,
        view: view(),
        expiresAt: expiryAt(days, limits.maxExpiryDays),
        public: isPublic,
      }),
    onSuccess: async ({ summary, token }) => {
      setMade({
        id: summary.id,
        url: token === null ? null : publicUrl("explorationSnapshot", token),
      });
      showToast({ message: t("graphCanvas.exploration.snapshot.made") });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: [SHARING_KEY] }),
        queryClient.invalidateQueries({ queryKey: snapshotsKey(orgId, analysisId) }),
      ]);
    },
    onError: onRefused,
  });

  if (created !== null) {
    return (
      <>
        <p className="share-success" role="status">
          <Icon name="check" />
          <span>{t("graphCanvas.exploration.snapshot.made")}</span>
        </p>
        {created.url === null ? (
          <p className="share-lead">{t("sharing.exploration.snapshotOrgMade")}</p>
        ) : (
          <>
            <Address
              label={t("sharing.snapshot.publicAddress")}
              url={created.url}
              onCopy={() =>
                void copyText(created.url ?? "", t("sharing.copied"), t("toolbar.share.linkFailed"))
              }
            />
            <p className="share-once">{t("sharing.public.once")}</p>
          </>
        )}
        <div className="share__inline-actions">
          <Button
            variant="ghost"
            onClick={() => {
              create.reset();
              setMade(null);
            }}
          >
            {t("sharing.snapshot.another")}
          </Button>
        </div>
        <ExistingList
          title={t("sharing.snapshot.others")}
          shares={existing.filter((share) => shareOf(share).id !== created.id)}
          now={now}
          onManage={onManage}
        />
        <Footer>
          <Button onClick={onClose}>{t("sharing.done")}</Button>
        </Footer>
      </>
    );
  }

  return (
    <>
      <p className="share-lead">{t("graphCanvas.exploration.snapshot.lead")}</p>
      <div className="share-rows">
        <div className="share-row share-row--field">
          <label className="share-row__title" htmlFor={`${ids}-name`}>
            {t("sharing.snapshot.name")}
          </label>
          <Input
            id={`${ids}-name`}
            value={title}
            maxLength={200}
            onChange={(event) => setTitle(event.currentTarget.value)}
          />
        </div>
        <Row
          title={t("sharing.snapshot.who")}
          text={
            publicBlocked ? t(BLOCK_TEXT[limits.block ?? "off"]) : t("sharing.exploration.whoText")
          }
        >
          <fieldset className="admin-segmented share-segmented">
            <legend className="visually-hidden">{t("sharing.snapshot.who")}</legend>
            <label className="admin-segmented__option">
              <input
                type="radio"
                className="visually-hidden"
                name={`${ids}-who`}
                checked={!isPublic}
                disabled={!mayShare}
                onChange={() => setIsPublic(false)}
              />
              {t("sharing.scope.org")}
            </label>
            <label className="admin-segmented__option" aria-disabled={publicBlocked || undefined}>
              <input
                type="radio"
                className="visually-hidden"
                name={`${ids}-who`}
                checked={isPublic}
                disabled={publicBlocked}
                onChange={() => setIsPublic(true)}
              />
              {t("sharing.scope.public")}
            </label>
          </fieldset>
        </Row>
        <ExpiryRow
          days={days}
          choices={choices}
          onDays={setDays}
          limits={limits}
          now={now}
          disabled={false}
        />
        <Row
          title={t("sharing.exploration.notes")}
          text={t(isPublic ? "sharing.exploration.notesHint" : "sharing.exploration.notesOrgHint")}
        >
          <input
            type="checkbox"
            className="checkbox__input"
            aria-label={t("sharing.exploration.notes")}
            checked={notes}
            onChange={(event) => setNotes(event.currentTarget.checked)}
          />
        </Row>
      </div>
      <p className="share-note">
        <Icon name="info" />
        <span>{t("sharing.exploration.snapshotNote")}</span>
      </p>
      {!mayShare && !isPublic ? (
        <p className="share-block" role="note">
          <Icon name="lock" />
          <span>{t("sharing.snapshot.needsShare")}</span>
        </p>
      ) : null}
      {create.isError && !isPublicOff(create.error) ? (
        <Notice tone="danger" role="alert">
          {explorationError(t, create.error) ?? sharingErrorText(t, create.error, language)}
        </Notice>
      ) : null}
      <ExistingList
        title={t("sharing.snapshot.existing")}
        shares={existing}
        now={now}
        onManage={onManage}
      />
      <Footer note={t("sharing.audited")}>
        <Button onClick={onClose}>{t("dashboards.dialog.cancel")}</Button>
        <Button
          variant="primary"
          ref={createRef}
          disabled={blocked || create.isPending}
          aria-busy={create.isPending || undefined}
          onClick={() => create.mutate()}
        >
          {create.isPending ? t("sharing.snapshot.creating") : t("sharing.snapshot.create")}
        </Button>
      </Footer>
    </>
  );
}
