import { type ReactNode, useMemo, useRef, useState } from "react";
import { type Translate, useI18n } from "../../../i18n/i18n";
import { usePanelHost } from "../../host";
import { propertyText } from "../adapter";
import type { GraphModel } from "../model";
import type { GraphPanelOptions } from "../options";
import type { GraphView } from "../view";
import { edgeItems, nodeItems, ruleNodes, valueNodes } from "./apply";
import { type ResultRule, withResultRule } from "./fromResult";
import { StyleLegend } from "./StyleLegend";
import { StyleSheet } from "./StyleSheet";
import { type GraphStyle, readableStyle, ruleCount } from "./schema";
import { useGraphStyle, vocabularyOf } from "./useGraphStyle";

/**
 * Everything a graph panel shows of its style rules, in one place so the panel itself changes
 * little: the looks the drawing takes, the sheet "Stil" with its button, and the legend of the
 * rules. A viewer's change in the sheet lasts for this view; in the panel editor's preview it
 * changes the panel's options.
 */
export function usePanelStyle({
  options,
  model,
  view,
  onSelect,
  record,
}: {
  options: GraphPanelOptions;
  model: GraphModel;
  view: GraphView;
  /** Selects view nodes (a legend entry's hits). */
  onSelect: (nodes: number[]) => void;
  /** Records a change of the rules as a step of the view's history (canvas/history.ts). */
  record?: ((label: string, undo: () => void, redo: () => void) => void) | undefined;
}) {
  const { t } = useI18n();
  const host = usePanelHost();
  const [own, setOwn] = useState<GraphStyle | null>(null);
  const [open, setOpen] = useState(false);
  // A viewer's own copy lasts until the panel's saved rules change (a save, a reload of the
  // dashboard): then the saved ones show again.
  const [saved, setSaved] = useState(options.style);
  if (saved !== options.style) {
    setSaved(options.style);
    setOwn(null);
  }
  const style = own ?? options.style;
  const drawn = readableStyle(style);
  const { evaluation, styled } = useGraphStyle(model, view, drawn);
  // What the sheet offers, read from every node and edge: only while it is open, so a large
  // graph's first drawing does not wait for it.
  const offered = useMemo(
    () =>
      open
        ? {
            items: { nodes: nodeItems(model), edges: edgeItems(model) },
            vocabulary: vocabularyOf(model),
          }
        : null,
    [open, model],
  );
  const saves = host.editOptions !== undefined;

  // The newest rules and options and the way to apply rules, for the steps of the history,
  // which run long after they were recorded.
  const latest = useRef({ style, options });
  latest.current = { style, options };
  const write = useRef<(next: GraphStyle) => void>(() => undefined);
  write.current = (next: GraphStyle) => {
    if (host.editOptions !== undefined) {
      host.editOptions({
        ...latest.current.options,
        style: next,
      } as unknown as Record<string, unknown>);
      setOwn(null);
    } else {
      setOwn(next);
    }
    latest.current = { ...latest.current, style: next };
  };
  const change = (next: GraphStyle) => {
    const before = latest.current.style;
    if (before === next) return;
    write.current(next);
    record?.(
      t("graphCanvas.step.style"),
      () => write.current(before),
      () => write.current(next),
    );
  };

  const sheet: ReactNode =
    offered !== null ? (
      <StyleSheet
        saves={saves}
        changed={own !== null}
        onReset={() => setOwn(null)}
        onClose={() => setOpen(false)}
        rules={style}
        onChange={change}
        items={offered.items}
        vocabulary={offered.vocabulary}
        basis={basisText(t, options)}
      />
    ) : null;

  const legend: ReactNode =
    evaluation === null ? null : (
      <StyleLegend
        rules={drawn}
        evaluation={evaluation}
        onSelectRule={(rule) => onSelect(ruleNodes(view, evaluation, rule))}
        onSelectValue={(rule, value) => {
          const report = evaluation.nodes.rules[rule]?.values;
          const when = drawn.nodes[rule]?.when;
          if (report === null || report === undefined || when?.kind !== "values") return;
          const shown = new Set(report.shown.map((slot) => slot.value));
          onSelect(
            valueNodes(view, model, evaluation, rule, when.property, value, shown, propertyText),
          );
        }}
      />
    );

  /** A rule from a step's result (fromResult.ts); answers its number in the list. */
  const addRule = (use: ResultRule, property: string): number => {
    const next = withResultRule(latest.current.style, use, property);
    change(next.style);
    return next.number;
  };

  return {
    style,
    styled,
    evaluation,
    addRule,
    /** The header button's state: rules in the panel, and whether the sheet is open. */
    button: { count: ruleCount(drawn), open, toggle: () => setOpen((o) => !o) },
    /** Closes the sheet, so the details of a node picked on the drawing show instead. */
    close: () => setOpen(false),
    sheet,
    legend,
  };
}

/** The basis in words, for the editor's first lines (Graph081 board, frame 8). */
export function basisText(
  t: Translate,
  options: Pick<GraphPanelOptions, "colorBy" | "colorProperty" | "sizeBy">,
): { color: string; size: string; shape: string } {
  const color =
    options.colorBy === "property"
      ? t("graphStyle.basis.byProperty", { name: options.colorProperty })
      : t(`graphCanvas.options.colorBy.${options.colorBy}`);
  const size =
    options.sizeBy === ""
      ? t("graphStyle.basis.sameSize")
      : options.sizeBy === "degree"
        ? t("graphStyle.basis.byDegree")
        : t("graphStyle.basis.byProperty", { name: options.sizeBy });
  return { color, size, shape: t("graphStyle.basis.perLabel") };
}
