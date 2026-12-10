import { useId, useState } from "react";
import { useI18n } from "../../i18n/i18n";
import { DataLinkList, DataLinksEditor, useLinkValues } from "../DataLinkViews";
import { graphValue, linksForRecord } from "../dataLinks";
import { propertyText, readNumber } from "../graph/adapter";
import { VariableOptions } from "../graph/GraphEditor";
import { GraphState } from "../graph/GraphState";
import { buildGraphModel, type GraphModel } from "../graph/model";
import { MAX_NODE_LIMIT, MAX_OPTION_TEXT } from "../graph/options";
import { isMultiVariable, setVariableFromClick, usePanelHost } from "../host";
import type { PanelEditorProps, PanelProps } from "../types";
import { type PathOptions, parsePathOptions } from "./index";
import "../graph/graph.css";
import "../panels.css";
import { Button } from "../../components/Button";
import { Input } from "../../components/Field";
import { Hint } from "../../components/Hint";
import { Icon } from "../../components/Icon";
import { OptionField } from "../optionFilter";

/** The path panel's components, loaded with its first use (lazy.tsx). */

/** Paths shown at most; a query returning more is better narrowed than scrolled. */
export const MAX_PATHS = 50;
/** Properties a node of a path shows besides its name. */
const NODE_PROPERTIES = 2;
/** Edge properties a path's total weight is the sum of, the first every edge has (Graph board, frame 3). */
export const WEIGHT_PROPERTIES = ["weight", "cost", "distance"] as const;

/** The model's edges by id, built once per model and shared by every path of it. */
const EDGES_BY_ID = new WeakMap<GraphModel, ReadonlyMap<string, GraphModel["edges"][number]>>();

function edgesById(model: GraphModel): ReadonlyMap<string, GraphModel["edges"][number]> {
  let map = EDGES_BY_ID.get(model);
  if (map === undefined) {
    map = new Map(model.edges.map((edge) => [edge.id, edge]));
    EDGES_BY_ID.set(model, map);
  }
  return map;
}

/**
 * A path's total weight: the sum of the first of WEIGHT_PROPERTIES that every edge of the path
 * has as a number; null when none does (or the path has no edges).
 */
export function pathWeight(model: GraphModel, path: { edges: string[] }): number | null {
  if (path.edges.length === 0) return null;
  const edgeById = edgesById(model);
  for (const name of WEIGHT_PROPERTIES) {
    let sum = 0;
    let complete = true;
    for (const id of path.edges) {
      const value = readNumber(edgeById.get(id)?.properties[name]);
      if (value === null) {
        complete = false;
        break;
      }
      sum += value;
    }
    if (complete) return sum;
  }
  return null;
}

export interface PathStep {
  kind: "node" | "edge";
  key: string;
  text: string;
  /** Node: its labels. Edge: whether it points along the path. */
  labels?: string[];
  forward?: boolean;
  /** Node: its model index, for setting a variable; -1 when it was not in the result. */
  node?: number;
  /** Its properties as "key value" texts: a node's first two besides its name, an edge's all. */
  details?: string[];
  /**
   * The node or edge as the result has it, for its data links (a node with its id); absent when
   * it was not in the result.
   */
  record?: { nodeId?: string; properties: Record<string, unknown> };
}

function details(properties: Record<string, unknown>, skip: string, max: number): string[] {
  return Object.entries(properties)
    .map(([key, value]) => ({ key, text: propertyText(value) }))
    .filter(({ text }) => text !== "" && text !== skip)
    .slice(0, max)
    .map(({ key, text }) => `${key} ${text}`);
}

/**
 * A path as the alternating sequence node, edge, node. Each edge's direction is read against the
 * path's order, so a path walked against an edge shows it pointing back.
 */
export function pathSteps(model: GraphModel, path: { nodes: string[]; edges: string[] }) {
  const edgeById = edgesById(model);
  const steps: PathStep[] = [];
  path.nodes.forEach((id, i) => {
    const at = model.index.get(id);
    const node = at === undefined ? undefined : model.nodes[at];
    steps.push({
      kind: "node",
      key: `n${i}`,
      text: node?.caption ?? id,
      labels: node?.labels ?? [],
      node: at ?? -1,
      details: node === undefined ? [] : details(node.properties, node.caption, NODE_PROPERTIES),
      ...(node === undefined ? {} : { record: { nodeId: node.id, properties: node.properties } }),
    });
    const edgeId = path.edges[i];
    if (edgeId !== undefined && i < path.nodes.length - 1) {
      const edge = edgeById.get(edgeId);
      const from = edge === undefined ? undefined : model.nodes[edge.source]?.id;
      steps.push({
        kind: "edge",
        key: `e${i}`,
        text: edge?.type ?? edgeId,
        forward: from === undefined || from === id,
        details: edge === undefined ? [] : details(edge.properties, "", Number.POSITIVE_INFINITY),
        ...(edge === undefined ? {} : { record: { properties: edge.properties } }),
      });
    }
  });
  return steps;
}

export function PathPanel({ graphs = [], options, title }: PanelProps<PathOptions>) {
  const { t, language } = useI18n();
  const host = usePanelHost();
  const linkValues = useLinkValues();
  const [announcement, setAnnouncement] = useState("");
  const [asTable, setAsTable] = useState(false);
  const number = new Intl.NumberFormat(language);
  const model = buildGraphModel(
    graphs.map((g) => g.graph),
    { nodeLimit: MAX_NODE_LIMIT, caption: options.caption },
  );
  if (model.paths.length === 0) {
    return (
      <GraphState icon="network" empty>
        {t("graph.path.none")}
      </GraphState>
    );
  }
  const variable =
    options.variable !== "" &&
    (host.variables?.names.includes(options.variable) === true ||
      isMultiVariable(host, options.variable))
      ? options.variable
      : null;
  const setVariable = (index: number) => {
    const node = model.nodes[index];
    if (variable === null || node === undefined) return;
    const value =
      options.variableProperty === ""
        ? node.id
        : propertyText(node.properties[options.variableProperty]);
    const outcome = setVariableFromClick(host, variable, value);
    setAnnouncement(
      outcome === "set"
        ? t("graph.announce.variable", { name: variable, value })
        : t("graph.announce.variableRefused", { name: variable, value }),
    );
  };
  const shown = model.paths.slice(0, MAX_PATHS);
  const all = shown.map((path) => ({
    path,
    steps: pathSteps(model, path),
    weight: pathWeight(model, path),
  }));
  const weighted = all.some(({ weight }) => weight !== null);
  const weightText = (weight: number) =>
    new Intl.NumberFormat(language, { minimumFractionDigits: 1, maximumFractionDigits: 2 }).format(
      weight,
    );
  const stepLinks = (step: PathStep) => {
    const record = step.record;
    return record === undefined ? null : (
      <DataLinkList
        links={linksForRecord(
          options.dataLinks,
          (field) => graphValue(record.properties, field, record.nodeId),
          linkValues,
        )}
        label={t("panels.dataLinks.of", { name: step.text })}
      />
    );
  };
  const chain = (steps: PathStep[]) =>
    steps.flatMap((s) => (s.kind === "node" ? [s.text] : [])).join(" → ");
  return (
    <div className="graph">
      {/* biome-ignore lint/a11y/useSemanticElements: a group of buttons, not a field set */}
      <div className="graph__toolbar" role="group" aria-label={t("graph.toolbar", { title })}>
        <Button
          variant="ghost"
          size="small"
          className="graph__tool"
          aria-pressed={asTable}
          onClick={() => setAsTable(!asTable)}
        >
          <Icon name="table" />
          {t("graph.path.asTable")}
        </Button>
      </div>
      {model.paths.length > MAX_PATHS ? (
        <p className="graph__note">
          {t("graph.path.cut", {
            shown: number.format(MAX_PATHS),
            count: number.format(model.paths.length),
          })}
        </p>
      ) : null}
      {asTable ? (
        <div className="graph-table">
          <table className="graph-table__table">
            <caption className="graph-table__caption">
              {t("graph.path.table", { title, count: number.format(shown.length) })}
            </caption>
            <thead>
              <tr>
                <th scope="col">{t("graph.path.column.path")}</th>
                <th scope="col">{t("graph.path.column.steps")}</th>
                <th scope="col">{t("graph.path.column.chain")}</th>
                {weighted ? <th scope="col">{t("graph.path.column.weight")}</th> : null}
              </tr>
            </thead>
            <tbody>
              {all.map(({ path, steps, weight }, p) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: paths keep the order of the result
                <tr key={p}>
                  <th scope="row" className="graph-table__number">
                    {number.format(p + 1)}
                  </th>
                  <td className="graph-table__number">{number.format(path.edges.length)}</td>
                  <td>{chain(steps)}</td>
                  {weighted ? (
                    <td className="graph-table__number">
                      {weight === null ? "" : weightText(weight)}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ol className="paths" aria-label={title}>
          {all.map(({ path, steps, weight }, p) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: paths keep the order of the result
            <li key={p}>
              {/* The first path is open; the others show their chain until opened. */}
              <details className="paths__path" open={p === 0}>
                <summary className="paths__summary disclosure">
                  <h3 className="paths__title">
                    {t("graph.path.title", {
                      number: number.format(p + 1),
                      count: number.format(path.edges.length),
                    })}
                  </h3>
                  {weight === null ? null : (
                    <span className="paths__weight">
                      {t("graph.path.weight", { weight: weightText(weight) })}
                    </span>
                  )}
                  <span className="paths__chain">{chain(steps)}</span>
                </summary>
                <ol className="path">
                  {steps.map((step) =>
                    step.kind === "node" ? (
                      <li key={step.key} className="path__node">
                        <span className="path__caption">{step.text}</span>
                        {step.labels !== undefined && step.labels.length > 0 ? (
                          <span className="path__node-label">{step.labels.join(", ")}</span>
                        ) : null}
                        {variable !== null && (step.node ?? -1) >= 0 ? (
                          <Button
                            variant="ghost"
                            size="small"
                            className="path__pick"
                            aria-label={t("graph.variable.setTo", {
                              name: variable,
                              node: step.text,
                            })}
                            onClick={() => setVariable(step.node as number)}
                          >
                            {t("graph.variable.set", { name: variable })}
                          </Button>
                        ) : null}
                        {step.details === undefined || step.details.length === 0 ? null : (
                          <span className="path__details">{step.details.join(" · ")}</span>
                        )}
                        {stepLinks(step)}
                      </li>
                    ) : (
                      <li key={step.key} className="path__edge">
                        <Icon
                          name={step.forward ? "arrowDown" : "arrowUp"}
                          size="small"
                          className="icon--inline"
                        />{" "}
                        <span className="path__type">{step.text}</span>{" "}
                        <span className="visually-hidden">
                          {step.forward ? t("graph.path.forward") : t("graph.path.backward")}
                        </span>
                        {step.details === undefined || step.details.length === 0 ? null : (
                          <span className="path__details"> {step.details.join(" · ")}</span>
                        )}
                        {stepLinks(step)}
                      </li>
                    ),
                  )}
                </ol>
              </details>
            </li>
          ))}
        </ol>
      )}
      <p className="visually-hidden" role="status">
        {announcement}
      </p>
    </div>
  );
}
export function PathEditor({ options, onChange }: PanelEditorProps<PathOptions>) {
  const { t } = useI18n();
  const host = usePanelHost();
  const captionId = useId();
  const variableId = useId();
  return (
    <>
      <OptionField
        label={t("graphCanvas.options.caption")}
        value={options.caption}
        className="field"
      >
        <label className="field__label" htmlFor={captionId}>
          {t("graphCanvas.options.caption")}
        </label>
        <Hint id={`${captionId}-hint`}>{t("graphCanvas.options.captionHint")}</Hint>
        <Input
          id={captionId}
          mono
          defaultValue={options.caption}
          maxLength={100}
          aria-describedby={`${captionId}-hint`}
          onChange={(event) =>
            onChange(parsePathOptions({ ...options, caption: event.currentTarget.value }))
          }
        />
      </OptionField>
      <VariableOptions
        id={variableId}
        names={[...new Set([...(host.variables?.names ?? []), ...(host.variables?.multi ?? [])])]}
        options={options}
        onChange={(patch) => onChange(parsePathOptions({ ...options, ...patch }))}
      />
      <p className="field__label">{t("panels.dataLinks.title")}</p>
      <DataLinksEditor
        links={options.dataLinks}
        fieldLabel={t("panels.dataLinks.property")}
        fieldHint={t("panels.dataLinks.fieldHintGraph")}
        maxField={MAX_OPTION_TEXT}
        onChange={(dataLinks) => onChange({ ...options, dataLinks })}
      />
    </>
  );
}
