import { type ReactNode, type RefObject, useEffect, useId, useState } from "react";
import { Icon } from "../../../components/Icon";
import { useI18n } from "../../../i18n/i18n";
import { Keys } from "../../../shortcuts/Keys";
import { shortcutProps } from "../../../shortcuts/registry";
import type { CanvasHandle } from "../SigmaCanvas";
import { followCanvas } from "./follow";
import "../graph.css";
import "./canvas.css";

/** Hidden elements named in the list before "and N more". */
export const HIDDEN_LISTED = 50;

/**
 * The bar under a selection of two or more elements (Graph 0.8.1 board, frame 4), at the bottom
 * of the canvas: what is selected and the same actions as the context menu. The quick actions
 * for the selection sit in the same bar, after the count (Graph082 board, frame 8): one floating
 * group, not two boxes.
 */
export function SelectionBar({
  text,
  only,
  quick,
  onInvert,
  onHide,
  onOnly,
}: {
  /** "5 nodes, 4 edges". */
  text: string;
  only: boolean;
  /** The quick actions for this selection (QuickBar), if any. */
  quick?: ReactNode;
  onInvert: () => void;
  onHide: () => void;
  onOnly: () => void;
}) {
  const { t } = useI18n();
  return (
    // biome-ignore lint/a11y/useSemanticElements: a group of controls, not a field set
    <div className="graph-selbar" role="group" aria-label={t("graphCanvas.selection.bar")}>
      <span className="graph-selbar__count">{text}</span>
      {quick === undefined || quick === null ? null : (
        <>
          <span className="graph-selbar__divider" aria-hidden="true" />
          {quick}
          <span className="graph-selbar__divider" aria-hidden="true" />
        </>
      )}
      <button type="button" className="button button--ghost button--small" onClick={onInvert}>
        {t("graphCanvas.selection.invertShort")}
      </button>
      <button type="button" className="button button--ghost button--small" onClick={onHide}>
        {t("graphCanvas.hide")}
      </button>
      <button
        type="button"
        className="button button--ghost button--small"
        aria-pressed={only}
        onClick={onOnly}
      >
        {t("graphCanvas.selection.onlyShort")}
      </button>
    </div>
  );
}

export interface HiddenEntry {
  /** A node id or an edge id. */
  id: string;
  caption: string;
}

/**
 * What the person hid (frame 4, step C): a quiet button on the canvas that opens the list, with
 * "Show" per element and for all. Hiding takes elements out of the view only.
 */
export function HiddenList({
  entries,
  onShow,
  onShowAll,
}: {
  entries: readonly HiddenEntry[];
  onShow: (id: string) => void;
  onShowAll: () => void;
}) {
  const { t, language } = useI18n();
  const number = new Intl.NumberFormat(language);
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (entries.length === 0) return null;
  const count = number.format(entries.length);
  return (
    <div className="graph-hidden">
      {open ? (
        <div className="graph-hidden__list" id={listId}>
          <p className="graph-hidden__title">{t("graphCanvas.hidden.byYou", { count })}</p>
          <ul className="graph-sheet__list">
            {entries.slice(0, HIDDEN_LISTED).map((entry) => (
              <li key={entry.id} className="graph-sheet__item">
                <span>{entry.caption}</span>
                <button
                  type="button"
                  className="button button--ghost button--small"
                  aria-label={t("graphCanvas.hidden.showNamed", { name: entry.caption })}
                  onClick={() => onShow(entry.id)}
                >
                  {t("graphCanvas.hidden.show")}
                </button>
              </li>
            ))}
          </ul>
          {entries.length > HIDDEN_LISTED ? (
            <p className="graph__note">
              {t("graph.sheet.moreNeighbours", {
                count: number.format(entries.length - HIDDEN_LISTED),
              })}
            </p>
          ) : null}
          <button
            type="button"
            className="button button--secondary button--small"
            {...shortcutProps("graph.showAll")}
            onClick={() => {
              setOpen(false);
              onShowAll();
            }}
          >
            {t("graphCanvas.hidden.showAll")} <Keys id="graph.showAll" />
          </button>
        </div>
      ) : null}
      <button
        type="button"
        className="button button--ghost button--small graph-hidden__open"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen(!open)}
      >
        <Icon name="eyeOff" />
        {t("graphCanvas.hidden.count", { count })}
      </button>
    </div>
  );
}

/**
 * "Show pinned" (decision 7): a small neutral mark at every pinned node, off unless asked for.
 * The marks follow the canvas frame by frame; they are decoration, the side sheet, the step bar
 * and the table always name what is pinned.
 */
export function PinMarks({
  canvas,
  ready,
  stage,
  nodes,
}: {
  canvas: RefObject<CanvasHandle | null>;
  /** Whether the canvas is there (it loads lazily). */
  ready: boolean;
  stage: RefObject<HTMLElement | null>;
  /** The pinned nodes that are drawn (view indexes); keep its identity while it holds the same. */
  nodes: readonly number[];
}) {
  const [marks, setMarks] = useState<{ key: number; x: number; y: number }[]>([]);
  useEffect(() => {
    const handle = canvas.current;
    if (!ready || handle === null) return;
    const read = () => {
      const box = stage.current?.getBoundingClientRect();
      if (box === undefined) return;
      const next = nodes.flatMap((node) => {
        const at = handle.targetOf("node", node);
        return at === null
          ? []
          : [
              {
                key: node,
                x: at.x - box.left + at.reach * 0.7,
                y: at.y - box.top - at.reach * 0.7,
              },
            ];
      });
      setMarks((current) =>
        current.length === next.length &&
        current.every((m, i) => {
          const n = next[i];
          return n !== undefined && m.key === n.key && m.x === n.x && m.y === n.y;
        })
          ? current
          : next,
      );
    };
    return followCanvas(handle, read);
  }, [canvas, ready, stage, nodes]);
  return (
    <svg className="graph__marks" aria-hidden="true">
      {marks.map((mark) => (
        <circle key={mark.key} className="graph__pin-mark" cx={mark.x} cy={mark.y} r={3} />
      ))}
    </svg>
  );
}

/**
 * The marks of notes (board Graph084, frame 16): a small neutral leaf at every drawn node with a
 * note, with the count from two notes on. Decoration only: the node sheet, the list of notes and
 * the table's "Notiz" column name them.
 */
export function NoteMarks({
  canvas,
  ready,
  stage,
  counts,
}: {
  canvas: RefObject<CanvasHandle | null>;
  ready: boolean;
  stage: RefObject<HTMLElement | null>;
  /** The drawn nodes with notes (view indexes) and how many; keep its identity while unchanged. */
  counts: ReadonlyMap<number, number>;
}) {
  const [marks, setMarks] = useState<{ key: number; x: number; y: number; count: number }[]>([]);
  useEffect(() => {
    const handle = canvas.current;
    if (!ready || handle === null) return;
    const read = () => {
      const box = stage.current?.getBoundingClientRect();
      if (box === undefined) return;
      const next = [...counts].flatMap(([node, count]) => {
        const at = handle.targetOf("node", node);
        return at === null
          ? []
          : [
              {
                key: node,
                x: at.x - box.left - at.reach * 0.7,
                y: at.y - box.top - at.reach * 0.7,
                count,
              },
            ];
      });
      setMarks((current) =>
        current.length === next.length &&
        current.every((m, i) => {
          const n = next[i];
          return n !== undefined && m.key === n.key && m.x === n.x && m.y === n.y;
        })
          ? current
          : next,
      );
    };
    return followCanvas(handle, read);
  }, [canvas, ready, stage, counts]);
  return (
    <svg className="graph__marks" aria-hidden="true">
      {marks.map((mark) => (
        <g key={mark.key} transform={`translate(${mark.x} ${mark.y})`}>
          {/* A leaf: two arcs meeting at the tips, in the surface and line colours. */}
          <path className="graph__note-mark" d="M -4 4 Q -4 -4 4 -4 Q 4 4 -4 4 Z" />
          {mark.count < 2 ? null : (
            <text className="graph__note-count" x={-6} y={0} textAnchor="end">
              {mark.count}
            </text>
          )}
        </g>
      ))}
    </svg>
  );
}

/** A saved node that was not found again, at the place the exploration keeps for it. */
export interface Placeholder {
  id: string;
  caption: string;
  /** Where it stood, in the drawing's own units. */
  x: number;
  y: number;
}

/**
 * Placeholders for nodes not found again (board Graph084, frame 13): dashed outlines with
 * "fehlt" at their saved place. They are no data: no steps, no export, nothing to select; the
 * notice above the canvas names them and takes them away.
 */
export function Placeholders({
  canvas,
  ready,
  stage,
  places,
}: {
  canvas: RefObject<CanvasHandle | null>;
  ready: boolean;
  stage: RefObject<HTMLElement | null>;
  /** Keep its identity while it holds the same. */
  places: readonly Placeholder[];
}) {
  const { t } = useI18n();
  const [shown, setShown] = useState<{ id: string; caption: string; x: number; y: number }[]>([]);
  useEffect(() => {
    const handle = canvas.current;
    if (!ready || handle === null) return;
    const read = () => {
      const box = stage.current?.getBoundingClientRect();
      if (box === undefined) return;
      const next = places.flatMap((place) => {
        const at = handle.pointOf(place.x, place.y);
        return at === null
          ? []
          : [{ id: place.id, caption: place.caption, x: at.x - box.left, y: at.y - box.top }];
      });
      setShown((current) =>
        current.length === next.length &&
        current.every((m, i) => {
          const n = next[i];
          return n !== undefined && m.id === n.id && m.x === n.x && m.y === n.y;
        })
          ? current
          : next,
      );
    };
    return followCanvas(handle, read);
  }, [canvas, ready, stage, places]);
  return (
    <svg className="graph__marks" aria-hidden="true">
      {shown.map((place) => (
        <g key={place.id} transform={`translate(${place.x} ${place.y})`}>
          <circle className="graph__placeholder" r={10} />
          <text className="graph__placeholder-text" y={22} textAnchor="middle">
            {t("graphCanvas.exploration.placeholder", { name: place.caption })}
          </text>
        </g>
      ))}
    </svg>
  );
}
