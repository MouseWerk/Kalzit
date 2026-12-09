import {
  type KeyboardEvent,
  memo,
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useI18n } from "../../i18n/i18n";
import { templateParameters } from "../analyses/api";
import type { LinkedAnalysis, LinkedPanel } from "./api";
import { arrange, keyboardTarget, landing, layoutKey, type Placed } from "./gridEngine";
import { layoutSections, type PlacedPanel, panelValues, type Section } from "./layout";
import {
  GRID_COLUMNS,
  type GridPos,
  type PanelModel,
  type RowModel,
  type VariableValues,
} from "./model";
import { PanelCard, type PanelViewActions } from "./PanelCard";
import { panelRange } from "./panelTime";
import type { PanelQueryInput } from "./usePanelResults";
import "./dashboardTools.css";
import { ContextMenu, useContextMenu } from "../../components/ContextMenu";
import { Icon } from "../../components/Icon";
import type { MenuEntry } from "../../components/Menu";

/** Fallback cell height in px when the grid cannot be measured (no layout in tests). */
const FALLBACK_ROW_HEIGHT = 32;

export interface GridEditActions {
  onEdit: (id: string) => void;
  onDuplicate: (id: string) => void;
  onRemove: (id: string) => void;
  onGrid: (id: string, grid: GridPos) => void;
  onCopy: (id: string) => void;
  onRowMove: (from: number, to: number) => void;
  onRowEdit: (rowId: string) => void;
  onRowRemove: (rowId: string) => void;
  onRowToggle: (rowId: string) => void;
  /** The panel the inspector shows, and selecting one by clicking it. */
  selectedId?: string | null;
  onSelect?: (id: string) => void;
}

interface DashboardGridProps {
  panels: readonly PanelModel[];
  rows: readonly RowModel[];
  /** The library panels the dashboard shows, by id. */
  libraryPanels: Record<string, LinkedPanel>;
  /** The saved analyses its panels link, by id. */
  analyses?: Record<string, LinkedAnalysis> | undefined;
  query: Omit<PanelQueryInput, "panel" | "variables"> & { variables: VariableValues };
  /** When the range was resolved: a panel's own relative range ends then. */
  now: number;
  /**
   * The saved panels. In edit mode a panel whose queries differ from its saved version (or that
   * is new) runs through the free query route; every other panel keeps the panel route.
   */
  storedPanels?: readonly PanelModel[];
  /** Rows opened or closed while viewing, which is not saved. */
  collapsed: (row: RowModel) => boolean;
  onToggleRow: (row: RowModel) => void;
  view?: Omit<PanelViewActions, "values"> | undefined;
  edit?: GridEditActions | undefined;
}

/** Resolved library panels per slot and library version, so an unchanged slot keeps its object. */
const resolved = new WeakMap<PanelModel, { linked: LinkedPanel; panel: PanelModel }>();

/** Resolved analysis links per slot and analysis version, for the same reason. */
const resolvedAnalyses = new WeakMap<PanelModel, { linked: LinkedAnalysis; panel: PanelModel }>();

const NO_ANALYSES: Record<string, LinkedAnalysis> = {};

/**
 * A panel showing a library panel draws the library panel's content in its own place; one
 * linking a saved analysis runs the analysis's queries and steps with its own look and title.
 */
export function resolvePanel(
  panel: PanelModel,
  library: Record<string, LinkedPanel>,
  analyses: Record<string, LinkedAnalysis> = NO_ANALYSES,
): PanelModel {
  const analysis = panel.analysisId === undefined ? undefined : analyses[panel.analysisId];
  if (analysis !== undefined) {
    const known = resolvedAnalyses.get(panel);
    if (known !== undefined && known.linked === analysis) {
      return known.panel;
    }
    const result: PanelModel = {
      ...panel,
      targets: analysis.model.targets,
      transformations: analysis.model.steps,
    };
    // A search template's parameters go with the drawn panel, so a draft run binds and types its
    // inputs as the server does (`withTemplateInputs`); they are never stored (`storedModel`).
    const parameters = templateParameters(analysis.model);
    if (parameters.length > 0) {
      result.templateParameters = parameters;
    }
    resolvedAnalyses.set(panel, { linked: analysis, panel: result });
    return result;
  }
  const linked = panel.libraryPanelId === undefined ? undefined : library[panel.libraryPanelId];
  if (linked === undefined) {
    return panel;
  }
  const known = resolved.get(panel);
  if (known !== undefined && known.linked === linked) {
    return known.panel;
  }
  const { id, grid, rowId, repeat } = panel;
  const place: Partial<PanelModel> = { id, grid, libraryPanelId: linked.id };
  if (rowId !== undefined) place.rowId = rowId;
  if (repeat !== undefined) place.repeat = repeat;
  // The interplay belongs to the dashboard's slot, as on the server (`shared_panels`).
  if (panel.interplay !== undefined) place.interplay = panel.interplay;
  const result = { ...linked.model, ...place };
  if (panel.interplay === undefined) delete result.interplay;
  resolved.set(panel, { linked, panel: result });
  return result;
}

/**
 * The dashboard's sections: the panels outside every row, then each row with its panels, in the
 * 24-column grid. Panels are in reading order in the document, so Tab and screen readers go top
 * to bottom and left to right whatever order they were added in. Repeats are expanded while
 * viewing; in edit mode each panel and row shows once, as stored.
 */
export function DashboardGrid({
  panels,
  rows,
  libraryPanels,
  analyses = NO_ANALYSES,
  query,
  now,
  storedPanels = [],
  collapsed,
  onToggleRow,
  view,
  edit,
}: DashboardGridProps) {
  const { t } = useI18n();
  const [announcement, setAnnouncement] = useState("");
  const drawn = panels.map((p) => resolvePanel(p, libraryPanels, analyses));
  // Panels whose queries differ from the saved ones (or are new), worked out once per change of
  // the panels instead of per card and render.
  const changed = changedPanels(drawn, storedPanels, libraryPanels, analyses);
  const sections = layoutSections(drawn, rows, query.variables, edit === undefined);
  const [focusRow, setFocusRow] = useState<string | null>(null);
  const toggleRow = (row: RowModel) =>
    edit === undefined ? onToggleRow(row) : edit.onRowToggle(row.id);
  // Opens (or closes) every row that is not so yet: the rows' context menus (board frame 4).
  const allRows = {
    anyCollapsed: rows.some((row) => collapsed(row)),
    anyOpen: rows.some((row) => !collapsed(row)),
    set: (open: boolean) => {
      for (const row of rows) {
        if (collapsed(row) === open) toggleRow(row);
      }
    },
  };

  function moveRow(index: number, to: number, byKeyboard: boolean) {
    if (edit === undefined || to < 0 || to >= rows.length || to === index) {
      return;
    }
    const row = rows[index];
    edit.onRowMove(index, to);
    if (row !== undefined && byKeyboard) {
      setFocusRow(row.id);
      setAnnouncement(
        t("dashboardTools.rows.moved", {
          title: row.title === "" ? t("dashboardTools.rows.untitled") : row.title,
          position: to + 1,
          count: rows.length,
        }),
      );
    }
  }

  return (
    <div className="dash-sections">
      {sections.map((section) => {
        const isCollapsed = section.row !== null && collapsed(section.row);
        const rowIndex = section.row === null ? -1 : rows.indexOf(section.row);
        return (
          <section
            key={section.key}
            className="dash-section"
            aria-label={
              section.row === null ? undefined : rowLabel(t, section.row, section.repeat?.value)
            }
          >
            {section.row === null ? null : (
              <RowHeader
                row={section.row}
                section={section}
                index={rowIndex}
                count={rows.length}
                collapsed={isCollapsed}
                focus={focusRow === section.row.id && section.first}
                onFocused={() => setFocusRow(null)}
                onToggle={() => section.row !== null && toggleRow(section.row)}
                allRows={allRows}
                edit={edit !== undefined && section.first ? edit : undefined}
                onMove={(to, byKeyboard) => moveRow(rowIndex, to, byKeyboard)}
              />
            )}
            {isCollapsed ? null : (
              <SectionGrid
                section={section}
                query={query}
                now={now}
                changed={changed}
                view={view}
                edit={edit !== undefined && section.first ? edit : undefined}
                onAnnounce={setAnnouncement}
              />
            )}
          </section>
        );
      })}
      <p className="visually-hidden" role="status">
        {announcement}
      </p>
    </div>
  );
}

function rowLabel(t: ReturnType<typeof useI18n>["t"], row: RowModel, value?: string) {
  const title = row.title === "" ? t("dashboardTools.rows.untitled") : row.title;
  return value === undefined ? title : `${title}: ${value}`;
}

/** Targets as text per stored targets list, so each saved panel is serialized once. */
const targetTexts = new WeakMap<readonly unknown[], string>();
function targetsText(targets: readonly unknown[]): string {
  let text = targetTexts.get(targets);
  if (text === undefined) {
    text = JSON.stringify(targets);
    targetTexts.set(targets, text);
  }
  return text;
}

/** Ids of the drawn panels whose queries are not the saved ones; new panels are among them. */
function changedPanels(
  drawn: readonly PanelModel[],
  storedPanels: readonly PanelModel[],
  library: Record<string, LinkedPanel>,
  analyses: Record<string, LinkedAnalysis>,
): ReadonlySet<string> {
  const stored = new Map(
    storedPanels.map((p) => [p.id, targetsText(resolvePanel(p, library, analyses).targets)]),
  );
  return new Set(drawn.filter((p) => stored.get(p.id) !== targetsText(p.targets)).map((p) => p.id));
}

function SectionGrid({
  section,
  query,
  now,
  changed,
  view,
  edit,
  onAnnounce,
}: {
  section: Section;
  query: DashboardGridProps["query"];
  now: number;
  changed: ReadonlySet<string>;
  view: DashboardGridProps["view"];
  edit: GridEditActions | undefined;
  onAnnounce: (text: string) => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const cellSize = useCallback(() => {
    const grid = ref.current;
    if (grid === null) {
      return { width: 40, height: FALLBACK_ROW_HEIGHT };
    }
    const style = getComputedStyle(grid);
    const gap = Number.parseFloat(style.columnGap) || 0;
    const rowHeight = Number.parseFloat(style.gridAutoRows) || FALLBACK_ROW_HEIGHT;
    return {
      width: (grid.clientWidth + gap) / GRID_COLUMNS,
      height: rowHeight + (Number.parseFloat(style.rowGap) || 0),
    };
  }, []);
  const stored = section.panels.map((p) => ({ id: p.panel.id, grid: p.grid }));
  // The section's panels as stored, for the handlers below (they run after this render; only
  // while editing).
  const storedRef = useRef(stored);
  useLayoutEffect(() => {
    if (edit !== undefined) storedRef.current = stored;
  });
  // While a panel is dragged or resized by the pointer: its target cell and the layout it started
  // from. The other panels are drawn where the engine puts them for that target, the dragged one
  // stays where it started (it follows the pointer through a transform). After the drop the
  // previewed places stay until the dashboard has them (`settling`).
  const [preview, setPreview] = useState<Preview | null>(null);
  const previewRef = useRef<Preview | null>(null);
  const arranged = preview === null ? null : arrange(preview.base, preview.id, preview.target);
  // Settled: the dashboard has the dropped layout (or the drop changed nothing).
  const settled =
    preview?.settling === true &&
    (layoutKey(stored) !== preview.baseKey || layoutKey(arranged ?? []) === preview.baseKey);
  useEffect(() => {
    if ((settled || edit === undefined) && previewRef.current !== null) {
      previewRef.current = null;
      setPreview(null);
    }
  });
  const shown: PlacedPanel[] =
    preview === null || arranged === null || settled
      ? section.panels
      : section.panels.map((p) => {
          if (p.panel.id === preview.id && !preview.settling) {
            return p;
          }
          const grid = arranged.find((a) => a.id === p.panel.id)?.grid;
          return grid === undefined ? p : { ...p, grid };
        });
  const arrangeActions = useMemo<ArrangeActions>(() => {
    const showPreview = (next: Preview | null) => {
      previewRef.current = next;
      setPreview(next);
    };
    return {
      preview: (id, target) => {
        if (target === null) {
          if (previewRef.current !== null) showPreview(null);
          return undefined;
        }
        const current = previewRef.current;
        // A new drag starts from the layout as it is now.
        const base = current !== null && current.id === id ? current.base : storedRef.current;
        const baseKey = current !== null && current.id === id ? current.baseKey : layoutKey(base);
        showPreview({ id, target, base, baseKey, settling: false });
        return landing(base, id, target);
      },
      drop: (id) => {
        const current = previewRef.current;
        if (current !== null && current.id === id) {
          showPreview({ ...current, settling: true });
        }
      },
      keyboard: (id, target) => keyboardTarget(storedRef.current, id, target),
      landing: (id, target) => landing(storedRef.current, id, target),
    };
  }, []);
  useReflowMotion(ref, shown, edit !== undefined, preview?.id ?? null);
  if (section.panels.length === 0) {
    return edit === undefined || section.row === null ? null : (
      <p className="dash-section__empty">{t("dashboardTools.rows.empty")}</p>
    );
  }
  return (
    <div className={edit === undefined ? "dash-grid" : "dash-grid dash-grid--arrange"} ref={ref}>
      {shown.map((placed: PlacedPanel) => (
        <GridCard
          key={placed.key}
          panel={placed.panel}
          x={placed.grid.x}
          y={placed.grid.y}
          w={placed.grid.w}
          h={placed.grid.h}
          rowVariable={section.repeat?.variable}
          rowValue={section.repeat?.value}
          repeatVariable={placed.repeat?.variable}
          repeatValue={placed.repeat?.value}
          query={query}
          now={now}
          changed={edit !== undefined && changed.has(placed.panel.id)}
          selected={edit?.selectedId === placed.panel.id}
          view={view}
          edit={edit}
          arrange={arrangeActions}
          cellSize={cellSize}
          onAnnounce={onAnnounce}
        />
      ))}
    </div>
  );
}

/** A pointer drag's live layout in one section. */
interface Preview {
  id: string;
  target: GridPos;
  /** The section's layout when the drag started, and that layout as text. */
  base: readonly Placed[];
  baseKey: string;
  /** Dropped: the previewed places stay until the dashboard has them. */
  settling: boolean;
}

/** What a card asks its section's layout engine while it is arranged. */
interface ArrangeActions {
  /** A drag's target cell (`null`: back to the layout before the drag); answers the landing. */
  preview: (id: string, target: GridPos | null) => GridPos | undefined;
  drop: (id: string) => void;
  /** The target an arrange key really asks for (see `keyboardTarget`). */
  keyboard: (id: string, target: GridPos) => GridPos;
  landing: (id: string, target: GridPos) => GridPos;
}

/**
 * Panels whose cell changed glide there from where they stood (a short transform; none when the
 * person asks for less motion, where the duration token is zero). Only while editing, and never
 * the panel being dragged: it follows the pointer, and stands in its cell when dropped.
 */
function useReflowMotion(
  ref: RefObject<HTMLDivElement | null>,
  shown: readonly PlacedPanel[],
  active: boolean,
  dragged: string | null,
) {
  const last = useRef(new Map<string, { cell: string; left: number; top: number }>());
  useLayoutEffect(() => {
    const grid = ref.current;
    if (!active || grid === null) {
      last.current.clear();
      return;
    }
    const cells = new Map(
      shown.map((p) => [p.panel.id, `${p.grid.x},${p.grid.y},${p.grid.w},${p.grid.h}`]),
    );
    const cards = Array.from(grid.children).filter(
      (child): child is HTMLElement =>
        child instanceof HTMLElement && child.dataset.panelId !== undefined,
    );
    const next = new Map<string, { cell: string; left: number; top: number }>();
    const moves: { card: HTMLElement; dx: number; dy: number }[] = [];
    for (const card of cards) {
      const id = card.dataset.panelId as string;
      const cell = cells.get(id);
      if (cell === undefined) {
        continue;
      }
      // Offsets ignore transforms, so a card still gliding is measured at its cell.
      const place = { cell, left: card.offsetLeft, top: card.offsetTop };
      next.set(id, place);
      const before = last.current.get(id);
      if (before === undefined || before.cell === cell || id === dragged) {
        continue;
      }
      // Where it is seen now: its old cell plus what is left of a glide still running.
      const [gx, gy] = gliding.has(card) ? translateOf(getComputedStyle(card).translate) : [0, 0];
      const dx = before.left - place.left + gx;
      const dy = before.top - place.top + gy;
      if (dx !== 0 || dy !== 0) {
        moves.push({ card, dx, dy });
      }
    }
    last.current = next;
    if (moves.length === 0 || reducedMotion()) {
      return;
    }
    // Each card jumps back to where it was seen, without a transition, then glides into its
    // cell (the transition of `.dash-grid--arrange`); one forced layout for all of them.
    for (const { card, dx, dy } of moves) {
      card.classList.add("panel-card--reflow-start");
      card.style.translate = `${dx}px ${dy}px`;
    }
    void grid.offsetWidth;
    for (const { card } of moves) {
      card.classList.remove("panel-card--reflow-start");
      card.style.removeProperty("translate");
      gliding.add(card);
      card.addEventListener("transitionend", () => gliding.delete(card), { once: true });
    }
  });
}

/** Cards gliding into a new cell. */
const gliding = new WeakSet<HTMLElement>();

/** The x and y of a computed `translate` ("12px 30px", "12px" or "none"). */
function translateOf(value: string): [number, number] {
  const [x = "0", y = "0"] = value === "none" ? [] : value.split(" ");
  return [Number.parseFloat(x) || 0, Number.parseFloat(y) || 0];
}

function reducedMotion() {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * One card of the grid. Its props are the stored panel and plain values, so a card whose panel,
 * place and inputs did not change is skipped when the dashboard draws again (a drop, another
 * panel's edit, a variable that this panel does not use still re-runs through `query`).
 */
const GridCard = memo(function GridCard({
  panel: stored,
  x,
  y,
  w,
  h,
  rowVariable,
  rowValue,
  repeatVariable,
  repeatValue,
  query,
  now,
  changed,
  selected,
  view,
  edit,
  arrange: arrangeActions,
  cellSize,
  onAnnounce,
}: {
  panel: PanelModel;
  arrange: ArrangeActions;
  selected: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  rowVariable: string | undefined;
  rowValue: string | undefined;
  repeatVariable: string | undefined;
  repeatValue: string | undefined;
  query: DashboardGridProps["query"];
  now: number;
  changed: boolean;
  view: DashboardGridProps["view"];
  edit: GridEditActions | undefined;
  cellSize: () => { width: number; height: number };
  onAnnounce: (text: string) => void;
}) {
  const { t } = useI18n();
  const panel = { ...stored, grid: { x, y, w, h } };
  const copy = (variable: string | undefined, value: string | undefined) =>
    variable === undefined || value === undefined ? undefined : { variable, value };
  const values = panelValues(
    query.variables,
    { repeat: copy(repeatVariable, repeatValue) },
    { repeat: copy(rowVariable, rowValue) },
  );
  const id = panel.id;
  const title = panel.title;
  return (
    <PanelCard
      panel={panel}
      repeatValue={repeatValue}
      query={{
        ...query,
        variables: values,
        range: panelRange(panel, query.range, now),
        source: changed ? "draft" : "stored",
      }}
      view={view === undefined ? undefined : { ...view, values }}
      edit={
        edit === undefined
          ? undefined
          : {
              onEdit: () => edit.onEdit(id),
              onDuplicate: () => edit.onDuplicate(id),
              onRemove: () => edit.onRemove(id),
              onCopy: () => edit.onCopy(id),
              onGrid: (asked, byKeyboard) => {
                // An arrange key goes where a drag to the same cell would put the panel.
                const grid = byKeyboard ? arrangeActions.keyboard(id, asked) : asked;
                const g = byKeyboard ? arrangeActions.landing(id, grid) : grid;
                edit.onGrid(id, grid);
                if (byKeyboard) {
                  onAnnounce(
                    t("dashboards.panel.placed", {
                      title: title === "" ? t("dashboards.panel.untitled") : title,
                      column: g.x + 1,
                      row: g.y + 1,
                      width: g.w,
                      height: g.h,
                    }),
                  );
                }
              },
              onPreview: (target) => arrangeActions.preview(id, target),
              onDrop: () => arrangeActions.drop(id),
              cellSize,
              selected,
              ...(edit.onSelect === undefined ? {} : { onSelect: () => edit.onSelect?.(id) }),
            }
      }
    />
  );
});

function RowHeader({
  row,
  section,
  index,
  count,
  collapsed,
  focus,
  onFocused,
  onToggle,
  allRows,
  edit,
  onMove,
}: {
  row: RowModel;
  section: Section;
  index: number;
  count: number;
  collapsed: boolean;
  focus: boolean;
  onFocused: () => void;
  onToggle: () => void;
  /** Whether any row is closed or open, and opening or closing all of them. */
  allRows: { anyCollapsed: boolean; anyOpen: boolean; set: (open: boolean) => void };
  edit: GridEditActions | undefined;
  onMove: (to: number, byKeyboard: boolean) => void;
}) {
  const { t } = useI18n();
  const handleRef = useRef<HTMLButtonElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const hintId = useId();
  const title = rowLabel(t, row, section.repeat?.value);
  // A keyboard move puts the row elsewhere in the document; its handle takes focus back.
  useEffect(() => {
    if (focus) {
      handleRef.current?.focus();
      onFocused();
    }
  }, [focus, onFocused]);

  function onKey(event: KeyboardEvent<HTMLButtonElement>) {
    const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    if (step !== 0) {
      event.preventDefault();
      onMove(index + step, true);
    }
  }

  function startDrag(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) {
      return;
    }
    const target = event.currentTarget;
    const list = target.closest(".dash-sections");
    target.setPointerCapture(event.pointerId);
    const onUp = (up: globalThis.PointerEvent) => {
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onUp);
      // The row lands before the first row header below the pointer.
      const headers = Array.from(list?.querySelectorAll<HTMLElement>("[data-row-index]") ?? []);
      const below = headers.find((h) => up.clientY < h.getBoundingClientRect().top);
      const to =
        below === undefined
          ? count - 1
          : Number(below.dataset.rowIndex) - (Number(below.dataset.rowIndex) > index ? 1 : 0);
      onMove(to, false);
    };
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onUp);
  }

  // The header's context menu (board ContextMenus086, frame 4, D6): its buttons plus opening and
  // closing. Moving takes the words of the other menus that move things (notification policies,
  // saved analyses), which the language catalog holds once. A repeated copy of a row (one per variable value) only opens and closes; only the
  // first one changes, and only in edit mode.
  const entries: MenuEntry[] = [
    {
      key: "toggle",
      label: collapsed ? t("dashboardTools.rows.expand") : t("dashboardTools.rows.collapse"),
      icon: collapsed ? "chevron" : "chevronDown",
      shortcut: "row.toggle",
      onSelect: onToggle,
    },
  ];
  const repeatCopy = section.repeat !== undefined && !section.first;
  const all: MenuEntry[] = repeatCopy
    ? []
    : [
        {
          key: "expand-all",
          label: t("dashboardTools.rows.expandAll"),
          disabled: !allRows.anyCollapsed,
          onSelect: () => allRows.set(true),
        },
        {
          key: "collapse-all",
          label: t("dashboardTools.rows.collapseAll"),
          disabled: !allRows.anyOpen,
          onSelect: () => allRows.set(false),
        },
      ];
  if (edit === undefined) {
    entries.push(
      ...(all.length === 0 ? [] : [{ kind: "separator" as const, key: "all-sep" }]),
      ...all,
    );
  } else {
    entries.push(
      {
        key: "edit",
        label: t("dashboardTools.rows.editMenu"),
        icon: "edit",
        onSelect: () => edit.onRowEdit(row.id),
      },
      {
        kind: "group",
        key: "move",
        label: t("analyses.move.submit"),
        entries: [
          {
            key: "up",
            label: t("alerting.policies.menu.up"),
            icon: "arrowUp",
            shortcut: index > 0 ? "row.moveUp" : undefined,
            disabled: index <= 0,
            note: index <= 0 ? t("dashboardTools.rows.atTop") : undefined,
            onSelect: () => onMove(index - 1, true),
          },
          {
            key: "down",
            label: t("alerting.policies.menu.down"),
            icon: "arrowDown",
            shortcut: index < count - 1 ? "row.moveDown" : undefined,
            disabled: index >= count - 1,
            note: index >= count - 1 ? t("dashboardTools.rows.atBottom") : undefined,
            onSelect: () => onMove(index + 1, true),
          },
        ],
      },
      { kind: "separator", key: "all-sep" },
      ...all,
      { kind: "separator", key: "remove-sep" },
      {
        key: "remove",
        label: t("dashboards.delete"),
        icon: "close",
        danger: true,
        onSelect: () => edit.onRowRemove(row.id),
      },
    );
  }
  const menu = useContextMenu({
    title,
    detail:
      section.panels.length === 1
        ? t("contextMenu.kind.rowOne")
        : t("contextMenu.kind.row", { count: section.panels.length }),
    entries,
    returnFocus: () => toggleRef.current,
  });

  return (
    <div
      className={menu.open ? "dash-row dash-row--menu" : "dash-row"}
      data-row-index={section.first ? index : undefined}
      {...menu.trigger}
    >
      <ContextMenu {...menu.props} />
      <button
        ref={toggleRef}
        type="button"
        className="dash-row__toggle"
        aria-expanded={!collapsed}
        onClick={onToggle}
      >
        <Icon name={collapsed ? "chevron" : "chevronDown"} className="dash-row__chevron" />
        <span className="dash-row__title truncate" title={title}>
          {title}
        </span>
        {collapsed && section.panels.length > 0 ? (
          <span className="dash-row__count">
            {t("dashboardTools.rows.panelCount", { count: section.panels.length })}
          </span>
        ) : null}
      </button>
      {edit === undefined ? null : (
        <div className="dash-row__actions">
          <button
            type="button"
            ref={handleRef}
            className="button button--ghost button--small dash-row__handle"
            aria-label={t("dashboardTools.rows.move", { title })}
            title={t("dashboardTools.rows.moveHint")}
            aria-describedby={hintId}
            onKeyDown={onKey}
            onPointerDown={startDrag}
          >
            <Icon name="grip" />
          </button>
          <span className="visually-hidden" id={hintId}>
            {t("dashboardTools.rows.moveHint")}
          </span>
          <button
            type="button"
            className="button button--ghost button--small"
            onClick={() => edit.onRowEdit(row.id)}
            aria-label={t("dashboardTools.rows.editNamed", { title })}
          >
            {t("dashboardTools.rows.edit")}
          </button>
          <button
            type="button"
            className="button button--ghost button--small"
            onClick={() => edit.onRowRemove(row.id)}
            aria-label={t("dashboardTools.rows.removeNamed", { title })}
          >
            {t("dashboardTools.rows.remove")}
          </button>
        </div>
      )}
    </div>
  );
}
