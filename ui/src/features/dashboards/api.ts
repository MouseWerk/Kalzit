import { queryOptions } from "@tanstack/react-query";
import { ApiError, expectShape, isRecord } from "../../api/client";
import type {
  FieldDistribution,
  Page,
  PanelDistributionRequest,
  PanelQueryRequest,
  QueryResponse,
  VariableOptionsRequest,
  VariableOptionsResponse,
  VariablePreviewRequest,
} from "../../api/generated/shapes";
import { type AnalysisModel, parseAnalysisModel } from "../analyses/api";
import { isFieldDistribution, orgPath, send } from "../datasources/api";
import { type DashboardModel, type PanelModel, parseModel } from "./model";

/*
 * Folders and dashboards as docs/api/settings-dashboards.md specifies them. Request bodies carry
 * exactly the documented fields: the server answers unknown fields with 422 validation.
 */

/**
 * What the caller may do with one folder or dashboard, grants included (stream B adds it to the
 * answers). Absent on older servers; the UI then falls back to the organization permissions.
 */
export interface Access {
  write: boolean;
  delete: boolean;
  permissions: boolean;
}

function parseAccess(value: unknown): Access | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  return {
    write: value.write === true,
    delete: value.delete === true,
    permissions: value.permissions === true,
  };
}

/** The team that owns a folder or dashboard (docs/api/access.md, "Team ownership"). */
export interface OwnerTeam {
  id: string;
  name: string;
}

/** Who besides the owner team sees team-owned content: everyone with access (read only), or nobody. */
export type Visibility = "shared" | "team";

function parseOwner(value: unknown): OwnerTeam | null {
  return isRecord(value) && typeof value.id === "string"
    ? { id: value.id, name: typeof value.name === "string" ? value.name : "" }
    : null;
}

export interface Folder {
  id: string;
  parentId: string | null;
  name: string;
  /** The folder's own flag; subfolders inherit the restriction. */
  restricted: boolean;
  /** The team that owns the folder; `null` for folders of the organization. */
  ownerTeam: OwnerTeam | null;
  /** A team space: a restricted top-level folder that a team owns. */
  teamSpace: boolean;
  version: number;
  deletedAt: number | null;
  access?: Access;
}

/** One box of a dashboard's layout preview, on the 24-column grid; `type` "row" is a row's band. */
export interface LayoutItem {
  x: number;
  y: number;
  w: number;
  h: number;
  type: string;
}

/** Where a dashboard's panels sit, for a schematic preview; no content, no data. */
export interface DashboardLayout {
  items: LayoutItem[];
  /** The dashboard holds more than `items` shows. */
  more: boolean;
}

export interface DashboardSummary {
  id: string;
  folderId: string | null;
  title: string;
  version: number;
  updatedAt: number;
  /** Who saved last; `null` when unknown. */
  updatedBy?: string | null;
  /** Their name now; `null` once the account is gone. */
  updatedByName?: string | null;
  /** Lists only: whether the caller starred it. */
  starred?: boolean;
  /** Lists only: when the caller last opened it. */
  openedAt?: number;
  /** Lists with `layout` only. */
  layout?: DashboardLayout;
  /**
   * Live public links refuse the caller's saves for now (they lack `dashboards:public`). Lists
   * send it only when true; the single dashboard always.
   */
  publicLinksBlockSave?: boolean;
  deletedAt: number | null;
  access?: Access;
  /** The current version's tags; absent when it has none. */
  tags?: string[];
  /** The team that owns the dashboard; `null` when it belongs to the organization. */
  ownerTeam: OwnerTeam | null;
  /** Only the owner team, grants on it and org admins see it. */
  teamOnly: boolean;
}

/** A library panel as a dashboard shows it (docs/api/dashboard-features.md). */
export interface LinkedPanel {
  id: string;
  name: string;
  version: number;
  /** The panel content: a panel without id and grid. */
  model: PanelModel;
}

/** A saved analysis as a dashboard shows it (docs/api/analyses.md, "Linked panels"). */
export interface LinkedAnalysis {
  id: string;
  title: string;
  version: number;
  model: AnalysisModel;
}

export interface Dashboard extends DashboardSummary {
  model: DashboardModel;
  /** The library panels the model references, by id; a deleted one is missing. */
  libraryPanels: Record<string, LinkedPanel>;
  /** The saved analyses the model links, by id; a purged one is missing. */
  analyses: Record<string, LinkedAnalysis>;
  /**
   * Saving it is refused to the caller for now: it has live public links and they lack
   * `dashboards:public` (owner decision D1). Only the single dashboard answer says so.
   */
  publicLinksBlockSave: boolean;
}

function parseLinkedAnalyses(value: unknown): Record<string, LinkedAnalysis> {
  const out: Record<string, LinkedAnalysis> = {};
  if (!isRecord(value)) {
    return out;
  }
  for (const [id, entry] of Object.entries(value)) {
    if (isRecord(entry)) {
      out[id] = {
        id,
        title: str(entry.title),
        version: num(entry.version),
        model: parseAnalysisModel(entry.model),
      };
    }
  }
  return out;
}

/**
 * The model as the server stores it: a panel linking a saved analysis is a slot without queries
 * or steps of its own (the editor and the grid fill them in from the analysis to draw it).
 */
export function storedModel(model: DashboardModel): DashboardModel {
  if (!model.panels.some((panel) => panel.analysisId !== undefined)) {
    return model;
  }
  return {
    ...model,
    panels: model.panels.map((panel) => {
      if (panel.analysisId === undefined) return panel;
      // The template's parameters are the client's, drawn from the analysis.
      const { templateParameters: _parameters, ...slot } = panel;
      return { ...slot, targets: [], transformations: [] };
    }),
  };
}

/** Library panel content (no place) as a panel, for drawing and editing. */
export function parseLibraryContent(value: unknown, id = "library"): PanelModel {
  const content = isRecord(value) ? value : {};
  const [panel] = parseModel(
    { panels: [{ ...content, id, grid: { x: 0, y: 0, w: 12, h: 8 } }] },
    "",
  ).panels;
  return (
    panel ?? {
      id,
      type: "table",
      title: "",
      grid: { x: 0, y: 0, w: 12, h: 8 },
      targets: [],
      transformations: [],
      options: {},
      fieldConfig: {},
    }
  );
}

function parseLinkedPanels(value: unknown): Record<string, LinkedPanel> {
  const out: Record<string, LinkedPanel> = {};
  if (!isRecord(value)) {
    return out;
  }
  for (const [id, entry] of Object.entries(value)) {
    if (isRecord(entry)) {
      out[id] = {
        id,
        name: str(entry.name),
        version: num(entry.version),
        model: parseLibraryContent(entry.model, id),
      };
    }
  }
  return out;
}

export interface DashboardVersion {
  version: number;
  createdAt: number;
  /** Current name of the author; null once the account is removed. */
  authorName: string | null;
  message: string;
  /** The version this one brought back, for restores. */
  restoredFrom: number | null;
}

export type { VariableOption } from "../../api/generated/shapes";

function invalid(what: string): never {
  throw new ApiError("invalid_response", 200, `unexpected ${what} response`);
}

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;
const num = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const nullableId = (value: unknown): string | null => (typeof value === "string" ? value : null);
const nullableNum = (value: unknown): number | null => (typeof value === "number" ? value : null);

/** Folders arrive as a tree (`FolderNode` with `children`); the UI works on the flat list. */
function flattenFolders(nodes: unknown[], into: Folder[] = []): Folder[] {
  for (const node of nodes) {
    if (!isRecord(node) || typeof node.id !== "string") {
      continue;
    }
    const folder: Folder = {
      id: node.id,
      parentId: nullableId(node.parentId),
      name: str(node.name),
      restricted: node.restricted === true,
      ownerTeam: parseOwner(node.ownerTeam),
      teamSpace: node.teamSpace === true,
      version: num(node.version),
      deletedAt: nullableNum(node.deletedAt),
    };
    const access = parseAccess(node.access);
    if (access !== undefined) {
      folder.access = access;
    }
    into.push(folder);
    if (Array.isArray(node.children)) {
      flattenFolders(node.children, into);
    }
  }
  return into;
}

function parseSummary(value: unknown): DashboardSummary | null {
  if (!isRecord(value) || typeof value.id !== "string") {
    return null;
  }
  const summary: DashboardSummary = {
    id: value.id,
    folderId: nullableId(value.folderId),
    title: str(value.title),
    version: num(value.version),
    updatedAt: num(value.updatedAt),
    deletedAt: nullableNum(value.deletedAt),
    ownerTeam: parseOwner(value.ownerTeam),
    teamOnly: value.teamOnly === true,
  };
  const access = parseAccess(value.access);
  if (access !== undefined) {
    summary.access = access;
  }
  const tags = Array.isArray(value.tags) ? value.tags.filter((t) => typeof t === "string") : [];
  if (tags.length > 0) {
    summary.tags = tags;
  }
  if ("updatedBy" in value) summary.updatedBy = nullableId(value.updatedBy);
  if ("updatedByName" in value) summary.updatedByName = nullableId(value.updatedByName);
  if (typeof value.starred === "boolean") summary.starred = value.starred;
  if (typeof value.openedAt === "number") summary.openedAt = value.openedAt;
  if (value.publicLinksBlockSave === true) summary.publicLinksBlockSave = true;
  const layout = parseLayout(value.layout);
  if (layout !== undefined) summary.layout = layout;
  return summary;
}

function parseLayout(value: unknown): DashboardLayout | undefined {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    return undefined;
  }
  const items: LayoutItem[] = [];
  for (const item of value.items) {
    if (isRecord(item)) {
      items.push({
        x: num(item.x),
        y: num(item.y),
        w: num(item.w, 1),
        h: num(item.h, 1),
        type: str(item.type),
      });
    }
  }
  return { items, more: value.more === true };
}

function parseDashboard(value: unknown): Dashboard {
  const summary = parseSummary(value);
  if (summary === null || !isRecord(value) || typeof value.version !== "number") {
    return invalid("dashboard");
  }
  return {
    ...summary,
    model: parseModel(value.model, summary.title),
    libraryPanels: parseLinkedPanels(value.libraryPanels),
    analyses: parseLinkedAnalyses(value.analyses),
    publicLinksBlockSave: value.publicLinksBlockSave === true,
  };
}

/** The stored dashboard of a `version_conflict` answer, or null when it is not one. */
export function dashboardFromBody(value: unknown): Dashboard | null {
  try {
    return parseDashboard(value);
  } catch {
    return null;
  }
}

function parsePage<T>(value: unknown, item: (v: unknown) => T | null, what: string) {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    return invalid(what);
  }
  return {
    items: value.items.map(item).filter((v): v is T => v !== null),
    nextCursor: typeof value.nextCursor === "string" ? value.nextCursor : null,
  } satisfies Page<T>;
}

async function folderPage(
  orgId: string,
  trashed: boolean,
  signal?: AbortSignal,
  team?: string,
): Promise<Folder[]> {
  const params = new URLSearchParams();
  if (trashed) params.set("trashed", "true");
  if (team !== undefined) params.set("team", team);
  const query = params.toString();
  const path = orgPath(orgId, "folders") + (query === "" ? "" : `?${query}`);
  const value = await send("GET", path, undefined, signal);
  if (!isRecord(value) || !Array.isArray(value.items)) {
    return invalid("folder list");
  }
  return flattenFolders(value.items);
}

/**
 * The visible folders not in the trash, parents before their children; with `team`, only those
 * in that team context (outside other teams' spaces, or shared with the team).
 */
export function fetchFolders(
  orgId: string,
  signal?: AbortSignal,
  team?: string,
): Promise<Folder[]> {
  return folderPage(orgId, false, signal, team);
}

/** The top folder of every trashed subtree. */
export function fetchTrashedFolders(orgId: string, signal?: AbortSignal): Promise<Folder[]> {
  return folderPage(orgId, true, signal);
}

export async function createFolder(
  orgId: string,
  input: { name: string; parentId: string | null },
): Promise<void> {
  await send("POST", orgPath(orgId, "folders"), input);
}

/** Creates a team space: a restricted top-level folder the team owns. */
export async function createTeamSpace(
  orgId: string,
  input: { name: string; ownerTeamId: string },
): Promise<{ id: string }> {
  const value = await send("POST", orgPath(orgId, "folders"), input);
  return { id: isRecord(value) && typeof value.id === "string" ? value.id : "" };
}

/** Sets the team that owns a folder or dashboard and who else sees it. */
export async function setOwner(
  orgId: string,
  kind: "folders" | "dashboards",
  id: string,
  input: { ownerTeamId: string | null; visibility: Visibility; version: number },
): Promise<void> {
  await send("PUT", orgPath(orgId, kind, id, "owner"), input);
}

export async function updateFolder(
  orgId: string,
  id: string,
  patch: { name?: string; parentId?: string | null; restricted?: boolean; version: number },
): Promise<void> {
  await send("PATCH", orgPath(orgId, "folders", id), patch);
}

export async function deleteFolder(orgId: string, id: string): Promise<void> {
  await send("DELETE", orgPath(orgId, "folders", id));
}

export async function restoreFolder(orgId: string, id: string): Promise<void> {
  await send("POST", orgPath(orgId, "folders", id, "restore"));
}

export async function purgeFolder(orgId: string, id: string): Promise<void> {
  await send("DELETE", orgPath(orgId, "folders", id, "purge"));
}

export interface DashboardFilter {
  folderId?: string | undefined;
  q?: string | undefined;
  /** The trash: dashboards deleted and not yet purged. */
  trashed?: boolean;
  /** Only dashboards with this tag. */
  tag?: string | undefined;
  /** A team context: only dashboards outside other teams' spaces, or shared with the team. */
  team?: string | undefined;
  /** Only the caller's starred dashboards. */
  starred?: boolean | undefined;
  /** Only the dashboards the caller opened recently. */
  opened?: boolean | undefined;
  /** Each summary carries its panel layout (pages of at most 50). */
  layout?: boolean | undefined;
  /** By title (the server's default), newest change first, or last opened by the caller first. */
  sort?: DashboardSort | undefined;
  cursor?: string | undefined;
}

export type DashboardSort = "title" | "updated" | "opened";

/** What the dashboard list shows, counted (docs/api/settings-dashboards.md). */
export interface DashboardCounts {
  total: number;
  /** Per visible folder, `null` for the top level. */
  folders: Map<string | null, number>;
  starred: number;
  opened: number;
  /** The tags in use, most used first. */
  tags: { tag: string; count: number }[];
}

export async function fetchDashboardCounts(
  orgId: string,
  team: string | undefined,
  signal?: AbortSignal,
): Promise<DashboardCounts> {
  const query = team === undefined ? "" : `?team=${encodeURIComponent(team)}`;
  const value = await send(
    "GET",
    orgPath(orgId, "dashboards", "counts") + query,
    undefined,
    signal,
  );
  if (!isRecord(value) || !Array.isArray(value.folders)) {
    return invalid("dashboard counts");
  }
  const folders = new Map<string | null, number>();
  for (const item of value.folders) {
    if (isRecord(item)) folders.set(nullableId(item.folderId), num(item.count));
  }
  const tags = Array.isArray(value.tags)
    ? value.tags.flatMap((item) =>
        isRecord(item) && typeof item.tag === "string"
          ? [{ tag: item.tag, count: num(item.count) }]
          : [],
      )
    : [];
  return {
    total: num(value.total),
    folders,
    starred: num(value.starred),
    opened: num(value.opened),
    tags,
  };
}

export async function fetchDashboards(
  orgId: string,
  filter: DashboardFilter,
  signal?: AbortSignal,
): Promise<Page<DashboardSummary>> {
  const params = new URLSearchParams();
  if (filter.folderId !== undefined) params.set("folderId", filter.folderId);
  if (filter.q !== undefined && filter.q !== "") params.set("q", filter.q);
  if (filter.trashed === true) params.set("trashed", "true");
  if (filter.tag !== undefined && filter.tag !== "") params.set("tag", filter.tag);
  if (filter.team !== undefined) params.set("team", filter.team);
  if (filter.starred === true) params.set("starred", "true");
  if (filter.opened === true) params.set("opened", "true");
  if (filter.layout === true) params.set("layout", "true");
  if (filter.sort !== undefined && filter.sort !== "title") params.set("sort", filter.sort);
  if (filter.cursor !== undefined) params.set("cursor", filter.cursor);
  const query = params.toString();
  const path = orgPath(orgId, "dashboards") + (query === "" ? "" : `?${query}`);
  return parsePage(await send("GET", path, undefined, signal), parseSummary, "dashboard list");
}

export async function fetchDashboard(
  orgId: string,
  id: string,
  signal?: AbortSignal,
): Promise<Dashboard> {
  return parseDashboard(await send("GET", orgPath(orgId, "dashboards", id), undefined, signal));
}

/** Creates version 1; the title is the model's. */
export async function createDashboard(
  orgId: string,
  input: {
    folderId: string | null;
    model: DashboardModel;
    /** Leaves the time range out, so the server applies the organization's default. */
    defaultTimeRange?: boolean;
  },
): Promise<{ id: string }> {
  const { timeRange: _timeRange, ...rest } = storedModel(input.model);
  const model = input.defaultTimeRange === true ? rest : storedModel(input.model);
  return parseDashboard(
    await send("POST", orgPath(orgId, "dashboards"), { folderId: input.folderId, model }),
  );
}

/**
 * Saves a new version. A newer stored version answers `version_conflict` (409). `folderId` moves
 * the dashboard (`null`: top level); left out, it stays in its folder.
 */
export async function saveDashboard(
  orgId: string,
  id: string,
  input: {
    model: DashboardModel;
    version: number;
    message: string;
    folderId?: string | null | undefined;
  },
): Promise<void> {
  const body: Record<string, unknown> = { model: storedModel(input.model), version: input.version };
  if (input.message !== "") body.message = input.message;
  if (input.folderId !== undefined) body.folderId = input.folderId;
  await send("PUT", orgPath(orgId, "dashboards", id), body);
}

/** What saving one panel answers: the new version, and the newer one it went onto, if any. */
export interface PanelSaved {
  dashboard: Dashboard;
  rebasedOn: { version: number; byName: string | null } | null;
}

/**
 * Saves one panel as a new version of the dashboard (the panel editor opened from the view,
 * board ContextMenus086, D11). `version` is the version the editor opened on: a newer one that
 * left this panel alone is built on, one that changed it answers `version_conflict`, unless
 * `onTop`. `exact` never goes onto a newer version (Undo).
 */
export async function savePanel(
  orgId: string,
  dashboardId: string,
  input: {
    panel: PanelModel;
    version: number;
    message: string;
    onTop?: boolean | undefined;
    exact?: boolean | undefined;
  },
): Promise<PanelSaved> {
  const body: Record<string, unknown> = { panel: input.panel, version: input.version };
  if (input.message !== "") body.message = input.message;
  if (input.onTop === true) body.onTop = true;
  if (input.exact === true) body.exact = true;
  const answer = await send(
    "PUT",
    orgPath(orgId, "dashboards", dashboardId, "panels", input.panel.id),
    body,
  );
  if (!isRecord(answer)) {
    return invalid("panel save");
  }
  const rebased = isRecord(answer.rebasedOn) ? answer.rebasedOn : null;
  return {
    dashboard: parseDashboard(answer.dashboard),
    rebasedOn:
      rebased === null
        ? null
        : {
            version: num(rebased.version),
            byName: typeof rebased.byName === "string" ? rebased.byName : null,
          },
  };
}

export async function deleteDashboard(orgId: string, id: string): Promise<void> {
  await send("DELETE", orgPath(orgId, "dashboards", id));
}

export async function restoreDashboard(orgId: string, id: string): Promise<void> {
  await send("POST", orgPath(orgId, "dashboards", id, "restore"));
}

export async function purgeDashboard(orgId: string, id: string): Promise<void> {
  await send("DELETE", orgPath(orgId, "dashboards", id, "purge"));
}

function parseVersion(value: unknown): DashboardVersion | null {
  if (!isRecord(value) || typeof value.version !== "number") {
    return null;
  }
  return {
    version: value.version,
    createdAt: num(value.createdAt),
    authorName: typeof value.authorName === "string" ? value.authorName : null,
    message: str(value.message),
    restoredFrom: nullableNum(value.restoredFrom),
  };
}

export async function fetchVersions(
  orgId: string,
  id: string,
  cursor?: string,
  signal?: AbortSignal,
): Promise<Page<DashboardVersion>> {
  const path = orgPath(orgId, "dashboards", id, "versions");
  return parsePage(
    await send(
      "GET",
      cursor === undefined ? path : `${path}?cursor=${encodeURIComponent(cursor)}`,
      undefined,
      signal,
    ),
    parseVersion,
    "version list",
  );
}

export async function fetchVersionModel(
  orgId: string,
  id: string,
  version: number,
  signal?: AbortSignal,
): Promise<DashboardModel> {
  const value = await send(
    "GET",
    orgPath(orgId, "dashboards", id, "versions", String(version)),
    undefined,
    signal,
  );
  return parseModel(isRecord(value) ? value.model : undefined, "");
}

/**
 * Makes an old version the current one. `expectedVersion` is the current version the user saw:
 * a dashboard saved since answers `version_conflict` instead of being replaced.
 */
export async function restoreVersion(
  orgId: string,
  id: string,
  version: number,
  expectedVersion: number,
): Promise<void> {
  const path = orgPath(orgId, "dashboards", id, "versions", String(version), "restore");
  await send("POST", `${path}?expectedVersion=${expectedVersion}`);
}

function isQueryResponse(value: unknown): value is QueryResponse {
  return isRecord(value) && isRecord(value.results);
}

/**
 * Runs a panel's stored queries, as viewers do. Aborting the signal cancels the request.
 */
export async function runPanelQuery(
  orgId: string,
  dashboardId: string,
  panelId: string,
  body: PanelQueryRequest,
  signal?: AbortSignal,
): Promise<QueryResponse> {
  const path = orgPath(orgId, "dashboards", dashboardId, "panels", panelId, "query");
  return expectShape(await send("POST", path, body, signal), isQueryResponse, "panel query");
}

/**
 * The field distribution of a stored target of a panel over its whole result, as viewers may
 * ask for it. Aborting the signal cancels the request.
 */
export async function fetchPanelDistribution(
  orgId: string,
  dashboardId: string,
  panelId: string,
  body: PanelDistributionRequest,
  signal?: AbortSignal,
): Promise<FieldDistribution> {
  const path = orgPath(orgId, "dashboards", dashboardId, "panels", panelId, "distribution");
  return expectShape(
    await send("POST", path, body, signal),
    isFieldDistribution,
    "panel field distribution",
  );
}

/**
 * The field distribution of a saved analysis's stored query `refId`, with the rights of running
 * the analysis (docs/api/analyses.md). Aborting the signal cancels the request.
 */
export async function fetchAnalysisDistribution(
  orgId: string,
  analysisId: string,
  body: PanelDistributionRequest,
  signal?: AbortSignal,
): Promise<FieldDistribution> {
  const path = orgPath(orgId, "analyses", analysisId, "distribution");
  return expectShape(
    await send("POST", path, body, signal),
    isFieldDistribution,
    "analysis field distribution",
  );
}

function isVariableOptions(value: unknown): value is VariableOptionsResponse {
  return (
    isRecord(value) &&
    typeof value.truncated === "boolean" &&
    Array.isArray(value.options) &&
    value.options.every(
      (o) => isRecord(o) && typeof o.value === "string" && typeof o.label === "string",
    )
  );
}

/**
 * The choices a variable being edited would offer, from `POST .../query/variable-options`: its
 * query runs as a free query, and the server applies its regex, order and fixed options.
 */
export async function previewVariableOptions(
  orgId: string,
  body: VariablePreviewRequest,
  signal?: AbortSignal,
): Promise<VariableOptionsResponse> {
  const path = orgPath(orgId, "query", "variable-options");
  return expectShape(await send("POST", path, body, signal), isVariableOptions, "variable options");
}

/** The choices of a saved query variable, from `POST .../variables/{name}/options`. */
export async function fetchVariableOptions(
  orgId: string,
  dashboardId: string,
  name: string,
  body: VariableOptionsRequest,
  signal?: AbortSignal,
): Promise<VariableOptionsResponse> {
  const path = orgPath(orgId, "dashboards", dashboardId, "variables", name, "options");
  return expectShape(await send("POST", path, body, signal), isVariableOptions, "variable options");
}

export const FOLDERS_KEY = "folders";
export const DASHBOARDS_KEY = "dashboards";

export function foldersQuery(orgId: string, team?: string) {
  return queryOptions({
    queryKey: team === undefined ? [FOLDERS_KEY, orgId] : [FOLDERS_KEY, orgId, "team", team],
    queryFn: ({ signal }) => fetchFolders(orgId, signal, team),
  });
}

export function dashboardQuery(orgId: string, id: string) {
  return queryOptions({
    queryKey: [DASHBOARDS_KEY, orgId, "one", id],
    queryFn: ({ signal }) => fetchDashboard(orgId, id, signal),
  });
}
