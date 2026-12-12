import { queryOptions } from "@tanstack/react-query";
import { expectShape, isRecord, request } from "../../api/client";
import type {
  CreatedPublicLink,
  CreatedSnapshot,
  CreatePublicLink,
  CreateSnapshot,
  PanelNotice,
  PublicDashboard,
  PublicLink,
  PublicSnapshotView,
  QueryResponse,
  SharedTimeRange,
  ShareStatus,
  SnapshotSummary,
  SnapshotView,
  SuspendedReason,
  TimeRange,
} from "../../api/generated/shapes";

/*
 * Public links and snapshots of dashboards (docs/api/sharing.md). The organization routes need a
 * session; the routes under `/api/public` are for visitors and answer one neutral refusal.
 */

export const SHARING_KEY = "sharing";

const enc = encodeURIComponent;

function orgPath(orgId: string, rest: string): string {
  return `/api/orgs/${enc(orgId)}${rest}`;
}

const SHARE_STATUSES = ["active", "suspended", "expired", "revoked"];

function isPublicLink(value: unknown): value is PublicLink {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.dashboardId === "string" &&
    typeof value.createdAt === "number" &&
    typeof value.expiresAt === "number" &&
    typeof value.maxWindowMs === "number" &&
    isRecord(value.timeRange) &&
    typeof value.views === "number" &&
    typeof value.status === "string" &&
    SHARE_STATUSES.includes(value.status)
  );
}

function isSnapshot(value: unknown): value is SnapshotSummary {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.dashboardId === "string" &&
    (value.title === undefined || typeof value.title === "string") &&
    typeof value.public === "boolean" &&
    typeof value.createdAt === "number" &&
    typeof value.expiresAt === "number" &&
    isRecord(value.timeRange) &&
    typeof value.sizeBytes === "number" &&
    typeof value.views === "number"
  );
}

function isPublicDashboard(value: unknown): value is PublicDashboard {
  return (
    isRecord(value) &&
    typeof value.title === "string" &&
    Array.isArray(value.variables) &&
    Array.isArray(value.rows) &&
    Array.isArray(value.panels)
  );
}

function isQueryResponse(value: unknown): value is QueryResponse {
  return isRecord(value) && isRecord(value.results);
}

function itemsOf<T>(value: unknown, guard: (item: unknown) => item is T, what: string): T[] {
  const page = expectShape(value, isRecord, what);
  const items = Array.isArray(page.items) ? page.items : [];
  return items.map((item) => expectShape(item, guard, what));
}

export interface ShareFilter {
  /** Only the caller's own; organization admins see everyone's without it. */
  mine?: boolean;
  dashboardId?: string;
}

function filterQuery(filter: ShareFilter, cursor: string | null): string {
  const search = new URLSearchParams();
  if (filter.mine === true) search.set("mine", "true");
  if (filter.dashboardId !== undefined) search.set("dashboardId", filter.dashboardId);
  search.set("limit", "200");
  if (cursor !== null) search.set("cursor", cursor);
  return `?${search.toString()}`;
}

/** The most pages a list reads: 2000 entries, far above what an organization keeps for 30 days. */
const MAX_PAGES = 10;

async function allPages<T>(
  path: (cursor: string | null) => string,
  guard: (item: unknown) => item is T,
  what: string,
  signal: AbortSignal | undefined,
): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const answer = await request("GET", path(cursor), undefined, { signal });
    out.push(...itemsOf(answer, guard, what));
    const next: unknown = isRecord(answer) ? answer.nextCursor : null;
    if (typeof next !== "string" || next === "") break;
    cursor = next;
  }
  return out;
}

export function listPublicLinks(orgId: string, filter: ShareFilter = {}, signal?: AbortSignal) {
  return allPages(
    (cursor) => orgPath(orgId, `/public-links${filterQuery(filter, cursor)}`),
    isPublicLink,
    "public links",
    signal,
  );
}

export function listSnapshots(orgId: string, filter: ShareFilter = {}, signal?: AbortSignal) {
  return allPages(
    (cursor) => orgPath(orgId, `/snapshots${filterQuery(filter, cursor)}`),
    isSnapshot,
    "snapshots",
    signal,
  );
}

// Public links and snapshots of explorations (docs/api/explorations.md, "Public links and
// public snapshots"): the same rules, their own routes.

/** A public link to an exploration, for its creator and the organization's admins. */
export interface ExplorationLink {
  id: string;
  analysisId: string;
  /** Absent when the caller may not read the exploration. */
  analysisTitle?: string | undefined;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: number;
  expiresAt: number;
  /** The notes go along, without their authors. */
  notes: boolean;
  views: number;
  lastViewedAt: number | null;
  revokedAt: number | null;
  /** The last run for visitors left a part out. */
  failedAt: number | null;
  status: ShareStatus;
  suspendedReason?: SuspendedReason | undefined;
}

/** A snapshot of an exploration in the lists: internal or public. */
export interface ExplorationSnapshotShare {
  id: string;
  analysisId: string;
  analysisTitle?: string | undefined;
  title: string;
  public: boolean;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: number;
  expiresAt: number;
  sizeBytes: number;
  views: number;
  lastViewedAt: number | null;
  revokedAt: number | null;
  status: ShareStatus;
  suspendedReason?: SuspendedReason | undefined;
}

function isStatus(value: unknown): value is ShareStatus {
  return typeof value === "string" && SHARE_STATUSES.includes(value);
}

function isExplorationLink(value: unknown): value is ExplorationLink {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.analysisId === "string" &&
    typeof value.createdAt === "number" &&
    typeof value.expiresAt === "number" &&
    typeof value.views === "number" &&
    isStatus(value.status)
  );
}

function isExplorationSnapshot(value: unknown): value is ExplorationSnapshotShare {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.analysisId === "string" &&
    typeof value.title === "string" &&
    typeof value.public === "boolean" &&
    typeof value.createdAt === "number" &&
    typeof value.expiresAt === "number" &&
    typeof value.views === "number" &&
    isStatus(value.status)
  );
}

export interface ExplorationFilter {
  mine?: boolean;
  analysisId?: string;
}

function explorationQuery(filter: ExplorationFilter, cursor: string | null): string {
  const search = new URLSearchParams();
  if (filter.mine === true) search.set("mine", "true");
  if (filter.analysisId !== undefined) search.set("analysisId", filter.analysisId);
  search.set("limit", "200");
  if (cursor !== null) search.set("cursor", cursor);
  return `?${search.toString()}`;
}

export function listExplorationLinks(
  orgId: string,
  filter: ExplorationFilter = {},
  signal?: AbortSignal,
) {
  return allPages(
    (cursor) => orgPath(orgId, `/exploration-links${explorationQuery(filter, cursor)}`),
    isExplorationLink,
    "exploration links",
    signal,
  );
}

export function listExplorationSnapshots(
  orgId: string,
  filter: ExplorationFilter = {},
  signal?: AbortSignal,
) {
  return allPages(
    (cursor) => orgPath(orgId, `/exploration-snapshots${explorationQuery(filter, cursor)}`),
    isExplorationSnapshot,
    "exploration snapshots",
    signal,
  );
}

export async function createExplorationLink(
  orgId: string,
  analysisId: string,
  input: { expiresAt?: number | undefined; notes: boolean },
): Promise<{ link: ExplorationLink; token: string }> {
  const answer = expectShape(
    await request("POST", orgPath(orgId, `/analyses/${enc(analysisId)}/public-links`), input),
    isRecord,
    "exploration link",
  );
  return {
    link: expectShape(answer.link, isExplorationLink, "exploration link"),
    token: typeof answer.token === "string" ? answer.token : "",
  };
}

/** A public link or a snapshot, of a dashboard or an exploration, as the lists show them. */
export type Share =
  | { kind: "link"; orgId: string; link: PublicLink }
  | { kind: "snapshot"; orgId: string; snapshot: SnapshotSummary }
  | { kind: "explorationLink"; orgId: string; link: ExplorationLink }
  | { kind: "explorationSnapshot"; orgId: string; snapshot: ExplorationSnapshotShare };

export type ShareKind = Share["kind"];

/** Whether a share belongs to an exploration. */
export function isExplorationShare(
  share: Share,
): share is Extract<Share, { kind: "explorationLink" | "explorationSnapshot" }> {
  return share.kind === "explorationLink" || share.kind === "explorationSnapshot";
}

async function listShares(orgId: string, filter: ShareFilter, signal?: AbortSignal) {
  const mine = filter.mine === true ? { mine: true } : {};
  const [links, snapshots, explorationLinks, explorationSnapshots] = await Promise.all([
    listPublicLinks(orgId, filter, signal),
    listSnapshots(orgId, filter, signal),
    // A dashboard's dialog lists only its own.
    filter.dashboardId === undefined ? listExplorationLinks(orgId, mine, signal) : [],
    filter.dashboardId === undefined ? listExplorationSnapshots(orgId, mine, signal) : [],
  ]);
  const shares: Share[] = [
    ...links.map((link): Share => ({ kind: "link", orgId, link })),
    ...snapshots.map((snapshot): Share => ({ kind: "snapshot", orgId, snapshot })),
    ...explorationLinks.map((link): Share => ({ kind: "explorationLink", orgId, link })),
    ...explorationSnapshots.map(
      (snapshot): Share => ({ kind: "explorationSnapshot", orgId, snapshot }),
    ),
  ];
  return shares.sort((a, b) => shareOf(b).createdAt - shareOf(a).createdAt);
}

/** What every kind has, as the lists read it. */
export interface ShareItem {
  id: string;
  /** The dashboard or exploration it was made from. */
  dashboardId: string;
  /** Its title; absent when the caller may not read it. */
  dashboardTitle?: string | undefined;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: number;
  expiresAt: number;
  views: number;
  revokedAt: number | null;
  /** Absent on internal dashboard snapshots of others. */
  status?: ShareStatus | undefined;
  suspendedReason?: SuspendedReason | undefined;
}

/** The fields all kinds have. */
export function shareOf(share: Share): ShareItem {
  switch (share.kind) {
    case "link":
      return share.link;
    case "snapshot":
      return share.snapshot;
    case "explorationLink":
    case "explorationSnapshot": {
      const item = share.kind === "explorationLink" ? share.link : share.snapshot;
      return { ...item, dashboardId: item.analysisId, dashboardTitle: item.analysisTitle };
    }
  }
}

/** The ids of the shares a list query holds, for a dialog that lists one exploration's. */
export function explorationSharesQuery(orgId: string, analysisId: string) {
  return queryOptions({
    queryKey: [SHARING_KEY, orgId, "exploration", analysisId] as const,
    queryFn: async ({ signal }) => {
      const [links, snapshots] = await Promise.all([
        listExplorationLinks(orgId, { analysisId }, signal),
        listExplorationSnapshots(orgId, { analysisId }, signal),
      ]);
      return [
        ...links.map((link): Share => ({ kind: "explorationLink", orgId, link })),
        ...snapshots.map((snapshot): Share => ({ kind: "explorationSnapshot", orgId, snapshot })),
      ].sort((a, b) => shareOf(b).createdAt - shareOf(a).createdAt);
    },
  });
}

export function sharesQuery(orgId: string, filter: ShareFilter = {}) {
  return queryOptions({
    queryKey: [SHARING_KEY, orgId, "shares", filter] as const,
    queryFn: ({ signal }) => listShares(orgId, filter, signal),
  });
}

export async function createPublicLink(
  orgId: string,
  dashboardId: string,
  input: CreatePublicLink,
): Promise<CreatedPublicLink> {
  const answer = expectShape(
    await request("POST", orgPath(orgId, `/dashboards/${enc(dashboardId)}/public-links`), input),
    isRecord,
    "public link",
  );
  return {
    link: expectShape(answer.link, isPublicLink, "public link"),
    token: typeof answer.token === "string" ? answer.token : "",
  };
}

export async function createSnapshot(
  orgId: string,
  dashboardId: string,
  input: CreateSnapshot,
): Promise<CreatedSnapshot> {
  const answer = expectShape(
    await request("POST", orgPath(orgId, `/dashboards/${enc(dashboardId)}/snapshots`), input),
    isRecord,
    "snapshot",
  );
  return {
    snapshot: expectShape(answer.snapshot, isSnapshot, "snapshot"),
    ...(typeof answer.token === "string" ? { token: answer.token } : {}),
    ...(Array.isArray(answer.notices) ? { notices: answer.notices.filter(isPanelNotice) } : {}),
  };
}

/** A panel whose snapshot keeps its view differently from the canvas, and why. */
function isPanelNotice(value: unknown): value is PanelNotice {
  return (
    isRecord(value) &&
    typeof value.panelId === "string" &&
    isRecord(value.notice) &&
    typeof value.notice.code === "string" &&
    typeof value.notice.text === "string"
  );
}

function sharePath(share: Share): string {
  switch (share.kind) {
    case "link":
      return orgPath(share.orgId, `/public-links/${enc(share.link.id)}`);
    case "snapshot":
      return orgPath(share.orgId, `/snapshots/${enc(share.snapshot.id)}`);
    case "explorationLink":
      return orgPath(share.orgId, `/exploration-links/${enc(share.link.id)}`);
    case "explorationSnapshot":
      return orgPath(share.orgId, `/exploration-snapshots/${enc(share.snapshot.id)}`);
  }
}

export async function changeExpiry(share: Share, expiresAt: number): Promise<void> {
  await request("PATCH", sharePath(share), { expiresAt });
}

/** Final: a revoked link or snapshot never works again. */
export async function revokeShare(share: Share): Promise<void> {
  await request("POST", `${sharePath(share)}/revoke`, {});
}

function parseSnapshotView(value: unknown): SnapshotView {
  const answer = expectShape(value, isRecord, "snapshot");
  return {
    snapshot: expectShape(answer.snapshot, isSnapshot, "snapshot"),
    dashboard: expectShape(answer.dashboard, isPublicDashboard, "snapshot"),
    results: isRecord(answer.results) ? (answer.results as SnapshotView["results"]) : {},
  };
}

export function snapshotQuery(orgId: string, snapshotId: string) {
  return queryOptions({
    queryKey: [SHARING_KEY, orgId, "snapshot", snapshotId] as const,
    queryFn: async ({ signal }) =>
      parseSnapshotView(
        await request("GET", orgPath(orgId, `/snapshots/${enc(snapshotId)}`), undefined, {
          signal,
        }),
      ),
    // Frozen: nothing about it changes, and every read counts as a view.
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

// For visitors: no session, one neutral refusal.

/** A public link as its page uses it. */
export interface PublicLinkPage {
  dashboard: PublicDashboard;
  timeRange: SharedTimeRange;
  maxWindowMs: number;
  expiresAt: number;
  /**
   * The server's clock minus the browser's when the answer arrived. The window is counted from
   * the server's clock, so the page adds this to its own; 0 from a server that names no time.
   */
  clockSkewMs: number;
}

export async function fetchPublicLink(token: string, signal?: AbortSignal) {
  const answer = expectShape(
    await request("GET", `/api/public/dashboards/${enc(token)}`, undefined, { signal }),
    isRecord,
    "public link",
  );
  const view: PublicLinkPage = {
    dashboard: expectShape(answer.dashboard, isPublicDashboard, "public link"),
    timeRange: isRecord(answer.timeRange)
      ? { from: String(answer.timeRange.from), to: String(answer.timeRange.to) }
      : { from: "now-24h", to: "now" },
    maxWindowMs: typeof answer.maxWindowMs === "number" ? answer.maxWindowMs : 0,
    expiresAt: typeof answer.expiresAt === "number" ? answer.expiresAt : 0,
    clockSkewMs: typeof answer.now === "number" ? answer.now - Date.now() : 0,
  };
  return view;
}

export async function queryPublicPanel(
  token: string,
  panelId: string,
  timeRange: TimeRange,
  signal?: AbortSignal,
): Promise<QueryResponse> {
  return expectShape(
    await request(
      "POST",
      `/api/public/dashboards/${enc(token)}/panels/${enc(panelId)}/query`,
      { timeRange },
      { signal },
    ),
    isQueryResponse,
    "public panel",
  );
}

export async function fetchPublicSnapshot(
  token: string,
  signal?: AbortSignal,
): Promise<PublicSnapshotView> {
  const answer = expectShape(
    await request("GET", `/api/public/snapshots/${enc(token)}`, undefined, { signal }),
    isRecord,
    "public snapshot",
  );
  const range = isRecord(answer.timeRange) ? answer.timeRange : {};
  return {
    title: typeof answer.title === "string" ? answer.title : "",
    timeRange: { from: Number(range.from), to: Number(range.to) },
    createdAt: typeof answer.createdAt === "number" ? answer.createdAt : 0,
    expiresAt: typeof answer.expiresAt === "number" ? answer.expiresAt : 0,
    dashboard: expectShape(answer.dashboard, isPublicDashboard, "public snapshot"),
    results: isRecord(answer.results) ? (answer.results as PublicSnapshotView["results"]) : {},
  };
}

/** A note on a node of a public exploration: no author. */
export interface PublicNote {
  nodeId: string;
  text: string;
  createdAt: number;
  updatedAt: number | null;
}

/** An exploration as visitors get it (docs/api/explorations.md, `PublicExploration`). */
export interface PublicExplorationPage {
  title: string;
  panel: PublicDashboard["panels"][number];
  response: QueryResponse;
  view: Record<string, unknown>;
  notes: PublicNote[] | null;
  complete: boolean;
  found: number;
  named: number;
  loadedAt: number;
  expiresAt: number;
}

function readPublicNote(value: unknown): PublicNote | null {
  if (!isRecord(value) || typeof value.nodeId !== "string" || typeof value.text !== "string") {
    return null;
  }
  return {
    nodeId: value.nodeId,
    text: value.text,
    createdAt: typeof value.createdAt === "number" ? value.createdAt : 0,
    updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : null,
  };
}

/** A public link (`link`) or public snapshot (`snapshot`) of an exploration. */
export async function fetchPublicExploration(
  kind: "link" | "snapshot",
  token: string,
  signal?: AbortSignal,
): Promise<PublicExplorationPage> {
  const path = kind === "link" ? "explorations" : "exploration-snapshots";
  const answer = expectShape(
    await request("GET", `/api/public/${path}/${enc(token)}`, undefined, { signal }),
    isRecord,
    "public exploration",
  );
  return {
    title: typeof answer.title === "string" ? answer.title : "",
    panel: expectShape(
      answer.panel,
      isRecord,
      "public exploration",
    ) as PublicExplorationPage["panel"],
    response: expectShape(answer.response, isQueryResponse, "public exploration"),
    view: isRecord(answer.view) ? answer.view : {},
    notes: Array.isArray(answer.notes)
      ? answer.notes.flatMap((note) => {
          const read = readPublicNote(note);
          return read === null ? [] : [read];
        })
      : null,
    complete: answer.complete !== false,
    found: typeof answer.found === "number" ? answer.found : 0,
    named: typeof answer.named === "number" ? answer.named : 0,
    loadedAt: typeof answer.loadedAt === "number" ? answer.loadedAt : 0,
    expiresAt: typeof answer.expiresAt === "number" ? answer.expiresAt : 0,
  };
}
