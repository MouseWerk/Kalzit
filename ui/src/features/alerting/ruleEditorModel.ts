import type { MessageKey } from "../../i18n/i18n";
import type { Condition, FieldFunction, FrameFunction } from "./api";
import { isRange } from "./api";
import type { RuleDraft } from "./ruleModel";

/**
 * The parts of the rebuilt rule editor (board Redesign089, frames 12 and 13) that are worked out
 * without drawing: what is changed for the bar to save (D3), the functions in words (D11) and
 * where a value stands to the condition's limits for the small chart (D12).
 */

/** The parts of a rule the bar to save names, in the form's order. */
export const RULE_PARTS = [
  "name",
  "description",
  "query",
  "reduce",
  "condition",
  "interval",
  "for",
  "noData",
  "onError",
  "labels",
  "routing",
  "reminder",
  "runbook",
] as const;
export type RulePart = (typeof RULE_PARTS)[number];

const PART_FIELDS: Readonly<Record<RulePart, readonly (keyof RuleDraft)[]>> = {
  name: ["name"],
  description: ["description"],
  query: ["datasourceId", "query", "steps", "variables", "rangeSecs"],
  reduce: [
    "shape",
    "frameFunction",
    "documentsMode",
    "documentsPath",
    "documentsFunction",
    "graphCount",
    "graphLabel",
    "graphMeasure",
    "graphStep",
    "graphProperty",
    "graphFunction",
    "graphBeyond",
    "graphThreshold",
  ],
  condition: ["op", "value", "low", "high"],
  interval: ["intervalSecs"],
  for: ["forSecs"],
  noData: ["noDataState"],
  onError: ["errorState"],
  labels: ["labels"],
  routing: ["routing", "contactPointIds"],
  reminder: ["reminderSecs"],
  runbook: ["runbookUrl"],
};

/** The words of each part in the bar ("1 Änderung nicht gespeichert: Grenze"). */
export const PART_LABELS: Readonly<Record<RulePart, MessageKey>> = {
  name: "alerting.editor.name",
  description: "alerting.editor.description",
  query: "alerting.editor.step.query",
  reduce: "alerting.editor.step.reduce",
  condition: "alerting.editor.step.condition",
  interval: "alerting.editor.interval",
  for: "alerting.editor.notifyAfter",
  noData: "alerting.editor.noData",
  onError: "alerting.editor.onError",
  labels: "alerting.editor.labels",
  routing: "alerting.routing.label",
  reminder: "alerting.editor.reminder",
  runbook: "alerting.editor.runbookShort",
};

/** The parts whose fields differ from the saved state; texts count without spaces at the ends. */
export function changedRuleParts(initial: RuleDraft, draft: RuleDraft): RulePart[] {
  const same = (key: keyof RuleDraft) => {
    const a = initial[key];
    const b = draft[key];
    if (typeof a === "string" && typeof b === "string") return a.trim() === b.trim();
    if (key === "labels") {
      const rows = (value: RuleDraft["labels"]) =>
        value.filter((row) => row.key.trim() !== "" || row.value.trim() !== "");
      return JSON.stringify(rows(initial.labels)) === JSON.stringify(rows(draft.labels));
    }
    return JSON.stringify(a) === JSON.stringify(b);
  };
  return RULE_PARTS.filter((part) => !PART_FIELDS[part].every(same));
}

/** A function in words with its technical name behind it (D11): "Mittelwert (mean)". */
export function functionKey(fn: FrameFunction | FieldFunction): MessageKey {
  return `alerting.editor.fnWord.${fn}`;
}

/** Whether a value meets the condition: the same comparison the server makes. */
export function conditionHolds(condition: Condition, value: number): boolean {
  if (isRange(condition)) {
    const inside = value >= condition.low && value <= condition.high;
    return condition.op === "inside" ? inside : !inside;
  }
  switch (condition.op) {
    case "gt":
      return value > condition.value;
    case "gte":
      return value >= condition.value;
    case "lt":
      return value < condition.value;
    case "lte":
      return value <= condition.value;
    case "eq":
      return value === condition.value;
    case "ne":
      return value !== condition.value;
  }
}

/** The limits of a condition, the lines of the chart. */
export function conditionLimits(condition: Condition): number[] {
  return isRange(condition) ? [condition.low, condition.high] : [condition.value];
}

/**
 * The scale of the chart: from the smallest to the largest of the values and limits, zero
 * included where all are on one side of it, with a little room at both ends.
 */
export function chartScale(values: readonly number[], limits: readonly number[]) {
  const all = [...values, ...limits].filter(Number.isFinite);
  let low = Math.min(0, ...all);
  let high = Math.max(0, ...all);
  if (high === low) high = low + 1;
  const room = (high - low) * 0.05;
  low -= low < 0 ? room : 0;
  high += room;
  return (value: number) => ((value - low) / (high - low)) * 100;
}
