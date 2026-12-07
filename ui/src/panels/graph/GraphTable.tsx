import { type KeyboardEvent, useId, useMemo, useState } from "react";
import { Button } from "../../components/Button";
import { Checkbox } from "../../components/Checkbox";
import { useContextTrigger } from "../../components/ContextMenu";
import { Input } from "../../components/Field";
import type { MenuVia } from "../../components/pointPlacement";
import { type MessageKey, useI18n } from "../../i18n/i18n";
import { shortcutProps } from "../../shortcuts/registry";
import type { HiddenEntry } from "./canvas/CanvasParts";
import { DEFAULT_SCOPE, searchGraph } from "./canvas/search";
import type { GraphModel } from "./model";
import type { GraphView, Visibility } from "./view";
import "./graph.css";
import "./canvas/canvas.css";
import "../../features/dashboards/ui/shared.css";

/** Rows shown at first and added per "Show more", so 20,000 nodes never land in the page at once. */
export const TABLE_PAGE = 100;

interface GraphTableProps {
  model: GraphModel;
  view: GraphView;
  visibility: Visibility;
  /** Selected view indexes. */
  selected: ReadonlySet<number>;
  /** A row's button: selects the node, or with Shift adds it to the selection. */
  onSelect: (node: number, additive: boolean) => void;
  /** Accessible name prefix: the panel title. */
  title: string;
  /** Pinned node ids, and the row action that pins or releases a node. */
  pinned?: readonly string[];
  onTogglePin?: (id: string) => void;
  /** Selected edges (view indexes), and the edge row's button: selects it with its sheet. */
  selectedEdges?: ReadonlySet<number>;
  onSelectEdge?: (edge: number, additive: boolean) => void;
  /** What the person hid, listed with "Show" (Graph 0.8.1 board, frame 19). */
  hidden?: readonly HiddenEntry[];
  /** Shows one hidden element again, or all of them (no id). */
  onShow?: (id?: string) => void;
  /** The view's keys (undo, redo, back to the drawing). */
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  /** Replaces the selection with these nodes (the check boxes' range and "Select all"). */
  onSelectMany?: (nodes: readonly number[]) => void;
  /** Opens the canvas menu for a row (right click, Shift+F10 or the menu key). */
  onRowMenu?: (
    row: { kind: "node" | "edge"; index: number },
    at: { x: number; y: number },
    via: MenuVia,
  ) => void;
  /**
   * The time bar's difference from A to B per view node and edge (timebar/diff.ts `DIFF`), shown
   * as the column "A → B" (board Graph084, frame 26); absent outside the difference.
   */
  diff?: { nodes: Uint8Array; edges: Uint8Array } | null;
  /**
   * The first note on a view node, shown in the column "Notiz" (board Graph084, frame 16); absent
   * outside an exploration.
   */
  noteOf?: ((index: number) => string | undefined) | undefined;
}

/** The words of the column "A → B" by `DIFF` code: new, removed, changed. */
const DIFF_WORDS: Record<number, MessageKey> = {
  2: "graphCanvas.time.diff.added",
  3: "graphCanvas.time.diff.removed",
  4: "graphCanvas.time.diff.changed",
};

/**
 * The graph as two tables, nodes and edges: the screen reader and keyboard view of the drawing,
 * and the whole panel where the browser cannot draw it (Graph 0.8.1 board, frame 19). A row's
 * button selects the node or the edge in the drawing too; a node's row pins or releases it, the
 * place column says what is pinned, and what the person hid is listed with "Show". The search
 * field filters the rows by caption and properties.
 */
export function GraphTable({
  model,
  view,
  visibility,
  selected,
  onSelect,
  title,
  pinned = [],
  onTogglePin,
  selectedEdges,
  onSelectEdge,
  hidden = [],
  onShow,
  onKeyDown,
  onSelectMany,
  onRowMenu,
  diff = null,
  noteOf,
}: GraphTableProps) {
  const { t, language } = useI18n();
  const [nodeRows, setNodeRows] = useState(TABLE_PAGE);
  const [edgeRows, setEdgeRows] = useState(TABLE_PAGE);
  const [query, setQuery] = useState("");
  // The row whose check box was used last: Shift+click selects the range from there.
  const [anchor, setAnchor] = useState<number | null>(null);
  const searchId = useId();
  const hiddenId = useId();
  const number = new Intl.NumberFormat(language);
  // The search filters the rows: nodes it finds, and edges it finds or that touch a found node.
  const found = useMemo(() => {
    if (query.trim() === "") return null;
    const hits = searchGraph(model, query, { ...DEFAULT_SCOPE, edges: true });
    return {
      nodes: new Set(hits.flatMap((hit) => (hit.kind === "node" ? [hit.index] : []))),
      edges: new Set(hits.flatMap((hit) => (hit.kind === "edge" ? [hit.index] : []))),
    };
  }, [model, query]);
  // The view nodes the search found: a node, or a group holding a found node.
  const foundRows = useMemo(() => {
    if (found === null) return null;
    const rows = new Set<number>();
    for (const m of found.nodes) {
      const at = view.nodeOf[m] ?? -1;
      if (at >= 0) rows.add(at);
    }
    return rows;
  }, [found, view]);
  const nodeFound = (i: number) => foundRows === null || foundRows.has(i);
  const edgeFound = (i: number) => {
    if (found === null) return true;
    const edge = view.edges[i];
    if (edge === undefined) return false;
    return found.edges.has(edge.edge) || nodeFound(edge.source) || nodeFound(edge.target);
  };
  const shownNodes = view.nodes.flatMap((_, i) =>
    visibility.nodes[i] === 1 && nodeFound(i) ? [i] : [],
  );
  const shownEdges = view.edges.flatMap((_, i) =>
    visibility.edges[i] === 1 && edgeFound(i) ? [i] : [],
  );
  const caption = (i: number) => view.nodes[i]?.caption ?? "";
  const diffWord = (code: number | undefined) => {
    const key = code === undefined ? undefined : DIFF_WORDS[code];
    return key === undefined ? "" : t(key);
  };
  const pins = new Set(pinned);
  const allSelected = shownNodes.length > 0 && shownNodes.every((i) => selected.has(i));
  /**
   * A row's menu (the canvas menu of its node or edge): from a right click or long press at the
   * pointer, from Shift+F10 or the menu key at the row. Over selected text, in the search field
   * and outside the rows the browser's menu stays (board ContextMenus086, frames 5 and 7).
   */
  const menuTrigger = useContextTrigger(
    (opening) => {
      const row = opening.target.closest<HTMLElement>("tr[data-menu-kind]");
      const index = Number(row?.dataset.menuIndex);
      if (onRowMenu === undefined || row === null || !Number.isInteger(index)) {
        return false;
      }
      const kind = row.dataset.menuKind === "edge" ? "edge" : "node";
      const box = row.getBoundingClientRect();
      const at = "x" in opening.at ? opening.at : { x: box.left + box.width / 3, y: box.bottom };
      onRowMenu({ kind, index }, at, opening.via);
      return true;
    },
    { enabled: onRowMenu !== undefined },
  );
  const rowMenu = (row: { kind: "node" | "edge"; index: number }) => ({
    "data-menu-kind": row.kind,
    "data-menu-index": row.index,
  });

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the view's keys reach the rows' buttons from here
    <div
      className="graph-table"
      {...menuTrigger}
      onKeyDown={(event) => {
        menuTrigger.onKeyDown?.(event);
        // A key that opened a row's menu is not one of the view's.
        if (!event.defaultPrevented) onKeyDown?.(event);
      }}
    >
      <div className="graph-table__search">
        <label className="visually-hidden" htmlFor={searchId}>
          {t("graphCanvas.search.inTable")}
        </label>
        <Input
          id={searchId}
          className="graph-table__search-input"
          type="search"
          autoComplete="off"
          spellCheck={false}
          placeholder={t("graphCanvas.search.inTable")}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
      </div>
      <table className="graph-table__table">
        <caption className="graph-table__caption">
          {t("graph.table.nodes", { title, count: number.format(shownNodes.length) })}
        </caption>
        <thead>
          <tr>
            {onSelectMany === undefined ? null : (
              <th scope="col" className="graph-table__check">
                <Checkbox
                  aria-label={t("graphCanvas.table.selectAll")}
                  checked={allSelected}
                  onChange={() => onSelectMany(allSelected ? [] : shownNodes)}
                />
              </th>
            )}
            <th scope="col">{t("graph.table.name")}</th>
            <th scope="col">{t("graph.table.labels")}</th>
            <th scope="col">{t("graph.table.degree")}</th>
            <th scope="col">{t("graphCanvas.table.place")}</th>
            {diff === null ? null : <th scope="col">{t("graphCanvas.time.diff.column")}</th>}
            {noteOf === undefined ? null : (
              <th scope="col">{t("graphCanvas.exploration.notes.column")}</th>
            )}
            {onTogglePin === undefined ? null : (
              <th scope="col">
                <span className="visually-hidden">{t("graphCanvas.table.actions")}</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {shownNodes.slice(0, nodeRows).map((i) => {
            const node = view.nodes[i];
            if (node === undefined) return null;
            const data = node.node >= 0 ? model.nodes[node.node] : undefined;
            const isPinned = data !== undefined && pins.has(data.id);
            return (
              <tr key={node.key} {...rowMenu({ kind: "node", index: i })}>
                {onSelectMany === undefined ? null : (
                  <td className="graph-table__check">
                    <Checkbox
                      aria-label={t("graphCanvas.table.selectRow", { name: node.caption })}
                      checked={selected.has(i)}
                      onClick={(event) => {
                        const from = anchor === null ? -1 : shownNodes.indexOf(anchor);
                        const to = shownNodes.indexOf(i);
                        setAnchor(i);
                        if (event.shiftKey && from >= 0 && to >= 0) {
                          const range = shownNodes.slice(
                            Math.min(from, to),
                            Math.max(from, to) + 1,
                          );
                          onSelectMany([...new Set([...selected, ...range])]);
                        } else {
                          onSelect(i, true);
                        }
                      }}
                      onChange={() => undefined}
                    />
                  </td>
                )}
                <th scope="row">
                  <button
                    type="button"
                    className="graph-table__select"
                    aria-pressed={selected.has(i)}
                    onClick={(event) =>
                      onSelect(i, event.shiftKey || event.ctrlKey || event.metaKey)
                    }
                  >
                    {node.caption}
                  </button>
                </th>
                <td>
                  {data === undefined
                    ? t("graph.table.group", { count: number.format(node.members) })
                    : data.labels.join(", ")}
                </td>
                <td className="graph-table__number">
                  {data === undefined ? "" : number.format(data.degree)}
                </td>
                <td>{isPinned ? t("graph.pin.pinned") : ""}</td>
                {diff === null ? null : <td>{diffWord(diff.nodes[i])}</td>}
                {noteOf === undefined ? null : (
                  <td>
                    <span className="graph-table__note">{noteOf(i) ?? ""}</span>
                  </td>
                )}
                {onTogglePin === undefined ? null : (
                  <td>
                    {data === undefined ? null : (
                      <Button
                        variant="ghost"
                        size="small"
                        aria-label={
                          isPinned
                            ? t("graph.pin.removeNamed", { name: node.caption })
                            : t("graphCanvas.table.pinNamed", { name: node.caption })
                        }
                        onClick={() => onTogglePin(data.id)}
                      >
                        {isPinned ? t("graph.pin.remove") : t("graph.pin.add")}
                      </Button>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      {shownNodes.length > nodeRows ? (
        <Button variant="ghost" size="small" onClick={() => setNodeRows((n) => n + TABLE_PAGE)}>
          {t("graph.table.more", {
            shown: number.format(nodeRows),
            count: number.format(shownNodes.length),
          })}
        </Button>
      ) : null}
      <table className="graph-table__table">
        <caption className="graph-table__caption">
          {t("graph.table.edges", { title, count: number.format(shownEdges.length) })}
        </caption>
        <thead>
          <tr>
            <th scope="col">{t("graph.table.from")}</th>
            <th scope="col">{t("graph.table.type")}</th>
            <th scope="col">{t("graph.table.to")}</th>
            {diff === null ? null : <th scope="col">{t("graphCanvas.time.diff.column")}</th>}
          </tr>
        </thead>
        <tbody>
          {shownEdges.slice(0, edgeRows).map((i) => {
            const edge = view.edges[i];
            if (edge === undefined) return null;
            const data = edge.edge >= 0 ? model.edges[edge.edge] : undefined;
            const type =
              data === undefined
                ? t("graph.table.merged", { count: number.format(edge.count) })
                : data.type;
            return (
              <tr key={edge.key} {...rowMenu({ kind: "edge", index: i })}>
                <td>{caption(edge.source)}</td>
                <td>
                  {onSelectEdge === undefined ? (
                    type
                  ) : (
                    <button
                      type="button"
                      className="graph-table__select"
                      aria-pressed={selectedEdges?.has(i) === true}
                      onClick={(event) =>
                        onSelectEdge(i, event.shiftKey || event.ctrlKey || event.metaKey)
                      }
                    >
                      {type}
                    </button>
                  )}
                </td>
                <td>{caption(edge.target)}</td>
                {diff === null ? null : <td>{diffWord(diff.edges[i])}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
      {shownEdges.length > edgeRows ? (
        <Button variant="ghost" size="small" onClick={() => setEdgeRows((n) => n + TABLE_PAGE)}>
          {t("graph.table.more", {
            shown: number.format(edgeRows),
            count: number.format(shownEdges.length),
          })}
        </Button>
      ) : null}
      {hidden.length === 0 || onShow === undefined ? null : (
        <section className="graph-table__hidden" aria-labelledby={hiddenId}>
          <h3 className="graph-table__caption" id={hiddenId}>
            {t("graphCanvas.hidden.byYou", { count: number.format(hidden.length) })}
          </h3>
          <ul className="graph-table__hidden-list">
            {hidden.map((entry) => (
              <li key={entry.id}>
                <span>{entry.caption}</span>{" "}
                <Button
                  variant="ghost"
                  size="small"
                  aria-label={t("graphCanvas.hidden.showNamed", { name: entry.caption })}
                  onClick={() => onShow(entry.id)}
                >
                  {t("graphCanvas.hidden.show")}
                </Button>
              </li>
            ))}
          </ul>
          <Button size="small" {...shortcutProps("graph.showAll")} onClick={() => onShow()}>
            {t("graphCanvas.hidden.showAll")}
          </Button>
        </section>
      )}
    </div>
  );
}
