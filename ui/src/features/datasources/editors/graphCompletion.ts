import type { GraphSourceSchema } from "../../../api/generated/shapes";
import type { Completion, CompletionResult } from "./completion";
import { matching } from "./completion";

/*
 * Completion that knows which label stands where (board Graph083, frame 17), from the schema of
 * a graph source as a graph (`graph-schema`, docs/api/datasources.md): in Cypher the edge types
 * that leave the label on the left come first, and after `p.` only the properties of p's label,
 * each with its data type; in GSQL vertex and edge types with their directions, attributes and
 * the accumulator types.
 */

function count(n: number | undefined): string {
  return n === undefined ? "" : ` · ${n.toLocaleString()}`;
}

/** The label or vertex type each name of the text stands for: `(k:Kunde)`, `Kunde:k`. */
export function boundLabels(text: string, gsql: boolean): Map<string, string> {
  const out = new Map<string, string>();
  const pattern = gsql
    ? /\b([A-Za-z_]\w*):([A-Za-z_]\w*)/g
    : /[([]\s*([A-Za-z_]\w*)\s*:\s*`?([^`|)\]\s{]+)/g;
  for (const match of text.matchAll(pattern)) {
    const [, a, b] = match;
    if (a === undefined || b === undefined) continue;
    // Cypher writes `name:Label`, GSQL `Type:name`.
    if (gsql) out.set(b, a);
    else out.set(a, b);
  }
  return out;
}

function propertiesOf(schema: GraphSourceSchema, label: string): Completion[] {
  const owner =
    schema.labels.find((l) => l.name === label) ?? schema.edgeTypes.find((t) => t.name === label);
  return (owner?.properties ?? []).map((p) => ({
    label: p.name,
    kind: "property" as const,
    detail: p.types.join(" | "),
  }));
}

/**
 * Cypher positions the schema of labels and links answers: an edge type after `(a:Label)-[:`
 * (those leaving the label first, then the others), and the properties of a name's label after
 * `name.`. Anything else is left to the general completion (null).
 */
export function cypherSchemaCompletions(
  text: string,
  cursor: number,
  schema: GraphSourceSchema | undefined,
): CompletionResult | null {
  if (schema === undefined) return null;
  const before = text.slice(0, cursor);
  const word = /\w*$/.exec(before)?.[0] ?? "";
  const from = cursor - word.length;
  const head = before.slice(0, from);
  const labels = boundLabels(text, false);
  const edge = /\(\s*(\w*)\s*(?::\s*`?(\w+)`?)?[^()]*\)\s*(<?)-\s*\[\s*\w*\s*:\s*$/.exec(head);
  if (edge !== null) {
    const label = edge[2] ?? (edge[1] === undefined ? undefined : labels.get(edge[1]));
    const incoming = edge[3] === "<";
    const near = schema.links.filter((l) => (incoming ? l.to === label : l.from === label));
    const options: Completion[] = [
      ...near.map((l) => ({
        label: l.type,
        kind: "edgeType" as const,
        detail: incoming ? `← ${l.from}${count(l.count)}` : `→ ${l.to}${count(l.count)}`,
      })),
      ...schema.edgeTypes
        .filter((t) => !near.some((l) => l.type === t.name))
        .map((t) => {
          const link = schema.links.find((l) => l.type === t.name);
          return {
            label: t.name,
            kind: "edgeType" as const,
            ...(link === undefined ? {} : { detail: `${link.from} → ${link.to}` }),
          };
        }),
    ];
    const found = matching(options, word);
    return found.length === 0 ? null : { from, to: cursor, options: found };
  }
  const dotted = /\b([A-Za-z_]\w*)\.$/.exec(head);
  if (dotted?.[1] !== undefined) {
    const label = labels.get(dotted[1]);
    if (label === undefined) return null;
    const found = matching(propertiesOf(schema, label), word);
    return found.length === 0 ? null : { from, to: cursor, options: found };
  }
  return null;
}

/** GSQL's accumulator types, as they are written in a declaration. */
export const GSQL_ACCUMULATORS: string[] = [
  "SumAccum<INT>",
  "SumAccum<FLOAT>",
  "SumAccum<STRING>",
  "MaxAccum<INT>",
  "MinAccum<INT>",
  "AvgAccum",
  "OrAccum",
  "AndAccum",
  "SetAccum<VERTEX>",
  "SetAccum<EDGE>",
  "ListAccum<VERTEX>",
  "BagAccum<STRING>",
  "MapAccum<VERTEX, INT>",
  "HeapAccum",
  "GroupByAccum",
];

const GSQL_KEYWORDS = [
  "INTERPRET QUERY",
  "FOR GRAPH",
  "SYNTAX v2",
  "SELECT",
  "FROM",
  "WHERE",
  "ACCUM",
  "POST-ACCUM",
  "HAVING",
  "ORDER BY",
  "LIMIT",
  "PRINT",
  "AND",
  "OR",
  "NOT",
  "IN",
  "TYPEDEF TUPLE",
];

/**
 * GSQL: vertex types after `FROM` or after an edge (`)-`), edge types with their direction after
 * `-(` (`KAUFT>` leaving the vertex type on the left, `<EMPFAHL` arriving, `_>` any), the
 * attributes of a name's vertex type after `name.`, accumulator types for a word in capitals,
 * else keywords.
 */
export function gsqlCompletions(
  text: string,
  cursor: number,
  schema: GraphSourceSchema | undefined,
  explicit = false,
): CompletionResult | null {
  const before = text.slice(0, cursor);
  const word = /[\w<>]*$/.exec(before)?.[0] ?? "";
  const from = cursor - word.length;
  const head = before.slice(0, from);
  const types = boundLabels(text, true);
  const result = (options: Completion[]) => {
    const found = matching(options, word);
    return found.length === 0 ? null : { from, to: cursor, options: found };
  };
  const edge = /\b([A-Za-z_]\w*)\s*:\s*\w+\s*-\s*\(\s*$/.exec(head);
  if (edge !== null && schema !== undefined) {
    const vertex = edge[1];
    const out = schema.links.filter((l) => l.from === vertex);
    const into = schema.links.filter((l) => l.to === vertex);
    return result([
      ...out.map((l) => ({ label: `${l.type}>`, kind: "edgeType" as const, detail: `→ ${l.to}` })),
      ...into.map((l) => ({
        label: `<${l.type}`,
        kind: "edgeType" as const,
        detail: `← ${l.from}`,
      })),
      { label: "_>", kind: "edgeType" as const },
      ...schema.edgeTypes.map((t) => ({ label: t.name, kind: "edgeType" as const })),
    ]);
  }
  if (schema !== undefined && /(\bFROM|\)\s*-)\s*$/i.test(head)) {
    return result(
      schema.labels.map((l) => ({
        label: l.name,
        kind: "nodeLabel" as const,
        detail: count(l.count).slice(3),
      })),
    );
  }
  const dotted = /\b([A-Za-z_]\w*)\.$/.exec(head);
  if (dotted?.[1] !== undefined && schema !== undefined) {
    const type = types.get(dotted[1]);
    return type === undefined ? null : result(propertiesOf(schema, type));
  }
  if (/^[A-Z]\w*$/.test(word) && /\{[^}]*$/.test(head)) {
    const accumulators = GSQL_ACCUMULATORS.map((label) => ({ label, kind: "keyword" as const }));
    const found = matching(accumulators, word);
    if (found.length > 0) return { from, to: cursor, options: found };
  }
  if (word === "" && !explicit) return null;
  return result(GSQL_KEYWORDS.map((k) => ({ label: k, kind: "keyword" as const })));
}
