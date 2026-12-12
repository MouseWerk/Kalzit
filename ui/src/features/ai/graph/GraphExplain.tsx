import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useId, useRef, useState } from "react";
import type { AiStatus } from "../../../api/generated/shapes";
import { Button } from "../../../components/Button";
import { Dialog } from "../../../components/Dialog";
import { FormAlert } from "../../../components/FormAlert";
import { Icon } from "../../../components/Icon";
import { TabPanel, Tabs } from "../../../components/Tabs";
import { type MessageKey, type Translate, useI18n } from "../../../i18n/i18n";
import { errorReason } from "../../datasources/reasons";
import { AiAnswer } from "../AiAnswer";
import { providerFor } from "../AiNotice";
import { AI_STATUS_QUERY_KEY, acknowledgeAiNotice } from "../api";
import {
  type AiCallMeta,
  aiLimitReason,
  type GraphExplainRequest,
  type GraphExplainTarget,
  type GraphFigure,
  type GraphSent,
} from "../calls";
import { aiErrorText, aiReasonText } from "../reasons";
import { useAiReadableSources } from "../source/useAiReadable";
import { type AiCall, useAiCall } from "../useAiCall";
import { featureUsable, useAiStatusFor } from "../useAiStatus";
import "./graph-explain.css";

/**
 * What a graph panel needs from its page to explain part of its result (board Graph088, D11):
 * the organization, the source and the run the canvas shows, which the server runs again as the
 * signed-in person. Explore offers it; dashboards do not yet.
 */
export interface GraphAiHost {
  orgId: string;
  datasourceId: string;
  datasourceName: string;
  /** The query, its steps, range and variables as last run. */
  run: () => Omit<GraphExplainRequest, "target" | "acceptCut" | "figuresOnly">;
}

/**
 * Where "Erklären" stands: `hidden` without a usable provider (no button, no hint), `locked`
 * with a reason (the source is not open to AI, a limit is used up, a held result), `ready`.
 */
export type ExplainEntry = "hidden" | "locked" | "ready";

/**
 * The graph functions' notice scope the UI knows the texts for (`ai::graph::NOTICE_SCOPE`); each
 * item names the scope that brought it, so a person who acknowledged a lower one sees what is new.
 */
const NOTICE_ITEMS: readonly { key: MessageKey; since: number }[] = [
  { key: "ai.graph.notice.item.selection", since: 1 },
  { key: "ai.graph.notice.item.figures", since: 1 },
  { key: "ai.graph.notice.item.neighbours", since: 1 },
  { key: "ai.graph.notice.item.pathCommunity", since: 1 },
];

/** The names of the measures the steps write (`ai::graph::step_values`). */
const MEASURES: Readonly<Record<string, MessageKey>> = {
  degree: "ai.graph.measure.degree",
  pagerank: "ai.graph.measure.pagerank",
  betweenness: "ai.graph.measure.betweenness",
  closeness: "ai.graph.measure.closeness",
  eigenvector: "ai.graph.measure.eigenvector",
  harmonic: "ai.graph.measure.harmonic",
  community: "ai.graph.measure.community",
  component: "ai.graph.measure.component",
  core: "ai.graph.measure.core",
  triangles: "ai.graph.measure.triangles",
  clustering: "ai.graph.measure.clustering",
  articulation: "ai.graph.measure.articulation",
  inCycle: "ai.graph.measure.inCycle",
};

const TITLES: Readonly<Record<GraphExplainTarget["kind"], MessageKey>> = {
  selection: "ai.graph.title.selection",
  path: "ai.graph.title.path",
  community: "ai.graph.title.community",
};

/** The entry's state and reason from the status, the source's opt-in and the result's kind. */
export function explainEntry(
  status: AiStatus | undefined,
  readable: ReadonlySet<string>,
  host: GraphAiHost | undefined,
  held: boolean,
  t: Translate,
): { entry: ExplainEntry; reason: string | undefined } {
  if (host === undefined || !featureUsable(status, "explain")) {
    return { entry: "hidden", reason: undefined };
  }
  if (!readable.has(host.datasourceId)) {
    return {
      entry: "locked",
      reason: t("ai.graph.locked.closed", { name: host.datasourceName }),
    };
  }
  if (held) {
    return { entry: "locked", reason: t("ai.graph.locked.held") };
  }
  const limit = aiLimitReason(status);
  if (limit !== undefined) {
    return { entry: "locked", reason: aiReasonText(t, limit) ?? t("ai.call.error.generic") };
  }
  return { entry: "ready", reason: undefined };
}

/** The share of the daily limit left, once 80 % of it is used (board frame 17, D17). */
export function restOfLimit(
  status: AiStatus | undefined,
  t: Translate,
  language: string,
): string | undefined {
  const usage = status?.usage;
  if (usage === undefined) return undefined;
  const number = new Intl.NumberFormat(language);
  const near = (used: number, limit: number) => limit > 0 && used / limit >= 0.8;
  if (near(usage.tokens, usage.tokensLimit)) {
    return t("ai.graph.rest.tokens", {
      rest: number.format(Math.max(0, usage.tokensLimit - usage.tokens)),
    });
  }
  if (near(usage.requests, usage.requestsLimit)) {
    return t("ai.graph.rest.requests", {
      rest: number.format(Math.max(0, usage.requestsLimit - usage.requests)),
    });
  }
  return undefined;
}

export interface GraphExplain {
  entry: ExplainEntry;
  /** Why the entry is locked, for `unavailable` of a menu entry. */
  reason: string | undefined;
  /** The id of the hidden reason text, for `aria-describedby` of a locked button. */
  reasonId: string;
  explain: (target: GraphExplainTarget) => void;
  /** The right sheet with "Eigenschaften" and "Erklärung" as tabs while an explanation is open. */
  wrap: (properties: ReactNode) => ReactNode;
  /** The notice and the hidden reason text, rendered once by the panel. */
  parts: ReactNode;
}

/**
 * "Erklären" on the graph canvas: the state of its entries, the notice before the first call,
 * the call, and the sheet that shows the answer. One explanation at a time; a new one replaces it.
 */
export function useGraphExplain(host: GraphAiHost | undefined, held: boolean): GraphExplain {
  const { t } = useI18n();
  const orgId = host?.orgId;
  const { status } = useAiStatusFor(orgId);
  const readable = useAiReadableSources(orgId);
  const call = useAiCall(orgId ?? "");
  const queryClient = useQueryClient();
  const reasonId = useId();
  const [shown, setShown] = useState<{
    target: GraphExplainTarget;
    tab: "answer" | "properties";
  } | null>(null);
  const [notice, setNotice] = useState<GraphExplainTarget | null>(null);
  const { entry, reason } = explainEntry(status, readable, host, held, t);

  function start(
    target: GraphExplainTarget,
    consent?: { acceptCut?: boolean; figuresOnly?: boolean },
  ) {
    if (host === undefined) return;
    setShown({ target, tab: "answer" });
    call.start({ kind: "explainGraph", ...host.run(), target, ...consent });
  }

  function explain(target: GraphExplainTarget) {
    if (entry !== "ready") return;
    const provider = providerFor(status, "explain");
    const graph = status?.graphNotice;
    const acknowledged =
      status?.functions?.explain?.noticeAcknowledged ?? status?.noticeAcknowledged;
    if (acknowledged === false || (graph !== undefined && graph.acknowledged < graph.scope)) {
      if (provider !== undefined) {
        setNotice(target);
        return;
      }
    }
    start(target);
  }

  function close() {
    call.reset();
    setShown(null);
  }

  function wrap(properties: ReactNode): ReactNode {
    if (shown === null || host === undefined) return properties;
    return (
      <ExplainTabs
        tab={shown.tab}
        onTab={(tab) => setShown({ ...shown, tab })}
        properties={properties}
        answer={
          <ExplainAnswer
            call={call}
            target={shown.target}
            status={status}
            source={{ datasourceId: host.datasourceId, name: host.datasourceName }}
            onAgain={(consent) => start(shown.target, consent)}
            onClose={close}
          />
        }
      />
    );
  }

  const parts = (
    <>
      {reason === undefined ? null : (
        <span className="visually-hidden" id={reasonId}>
          {reason}
        </span>
      )}
      {notice === null || orgId === undefined ? null : (
        <GraphNotice
          orgId={orgId}
          status={status}
          onCancel={() => setNotice(null)}
          onConfirm={() => {
            const target = notice;
            setNotice(null);
            void queryClient.invalidateQueries({ queryKey: [AI_STATUS_QUERY_KEY, orgId] });
            start(target);
          }}
        />
      )}
    </>
  );

  return { entry, reason, reasonId, explain, wrap, parts };
}

/** "Erklären" as a button: absent while hidden, disabled with its reason while locked. */
export function ExplainButton({
  explain,
  target,
  label,
}: {
  explain: GraphExplain;
  /** Read when pressed, so a selection is taken as it is then. */
  target: () => GraphExplainTarget | null;
  label?: string;
}) {
  const { t } = useI18n();
  if (explain.entry === "hidden") return null;
  const locked = explain.entry === "locked";
  return (
    <Button
      variant="ghost"
      size="small"
      disabled={locked}
      aria-describedby={locked ? explain.reasonId : undefined}
      title={locked ? explain.reason : undefined}
      onClick={() => {
        const chosen = target();
        if (chosen !== null) explain.explain(chosen);
      }}
    >
      <Icon name="sparkle" />
      {label ?? t("ai.graph.explain")}
    </Button>
  );
}

function ExplainTabs({
  tab,
  onTab,
  properties,
  answer,
}: {
  tab: "answer" | "properties";
  onTab: (tab: "answer" | "properties") => void;
  properties: ReactNode;
  answer: ReactNode;
}) {
  const { t } = useI18n();
  const id = useId();
  const both = properties !== null && properties !== undefined && properties !== false;
  const current = tab === "properties" && !both ? "answer" : tab;
  return (
    <section className="graph__details graph-explain" aria-label={t("ai.graph.sheet")}>
      {both ? (
        <>
          <Tabs
            label={t("ai.graph.sheet")}
            idBase={id}
            tabs={[
              { key: "properties", label: t("ai.graph.tab.properties") },
              { key: "answer", label: t("ai.graph.tab.answer") },
            ]}
            value={current}
            onChange={onTab}
          />
          <TabPanel idBase={id} value={current}>
            <div className="graph-explain__panel">{current === "answer" ? answer : properties}</div>
          </TabPanel>
        </>
      ) : (
        <div className="graph-explain__panel">{answer}</div>
      )}
    </section>
  );
}

/** A number as the language writes it, with at most three decimals. */
function numberText(language: string, value: number): string {
  return new Intl.NumberFormat(language, { maximumFractionDigits: 3 }).format(value);
}

function countsText(language: string, byLabel: Record<string, number>, unlabelled: string): string {
  const number = new Intl.NumberFormat(language);
  return Object.entries(byLabel)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([label, n]) => `${number.format(n)} ${label === "" ? unlabelled : label}`)
    .join(", ");
}

/** A figure as a row: what it is and its value, in the person's words. */
export function figureRow(
  t: Translate,
  language: string,
  figure: GraphFigure,
): { name: string; value: string } {
  const n = (value: number) => numberText(language, value);
  const measure = (key: string) => {
    const name = MEASURES[key];
    return name === undefined ? key : t(name);
  };
  const yesNo = (value: boolean) => (value ? t("ai.graph.figure.yes") : t("ai.graph.figure.no"));
  const unlabelled = t("graph.cluster.unlabelled");
  switch (figure.key) {
    case "degree":
      return {
        name: t("ai.graph.figure.degree"),
        value: t(figure.rank === 1 ? "ai.graph.figure.highest" : "ai.graph.figure.rank", {
          value: n(figure.value),
          rank: n(figure.rank),
          of: n(figure.of),
        }),
      };
    case "score":
      return {
        name: t("ai.graph.figure.ofStep", {
          measure: measure(figure.measure),
          step: n(figure.step),
        }),
        value: t("ai.graph.figure.rank", {
          value: n(figure.value),
          rank: n(figure.rank),
          of: n(figure.of),
        }),
      };
    case "group":
      return {
        name: t("ai.graph.figure.ofStep", {
          measure: measure(figure.measure),
          step: n(figure.step),
        }),
        value: t(figure.largest ? "ai.graph.figure.groupLargest" : "ai.graph.figure.group", {
          size: n(figure.size),
        }),
      };
    case "flag":
      return {
        name: t("ai.graph.figure.ofStep", {
          measure: measure(figure.measure),
          step: n(figure.step),
        }),
        value: yesNo(figure.value),
      };
    case "articulation":
      return { name: t("ai.graph.figure.articulation"), value: yesNo(figure.value) };
    case "neighbours":
      return {
        name: t("ai.graph.figure.neighbours"),
        value: countsText(language, figure.byLabel, unlabelled),
      };
    case "nodes":
      return {
        name: t("ai.graph.figure.nodes"),
        value: countsText(language, figure.byLabel, unlabelled),
      };
    case "edges":
      return {
        name: t("ai.graph.figure.edges"),
        value: `${n(figure.inside)} / ${n(figure.outside)}`,
      };
    case "density":
      return { name: t("ai.graph.figure.density"), value: n(figure.value) };
    case "pathLength":
      return {
        name: t("ai.graph.figure.pathLength"),
        value: t("ai.graph.figure.edgesCount", { count: n(figure.edges) }),
      };
    case "shortest":
      return {
        name: t("ai.graph.figure.shortest"),
        value: figure.capped
          ? t("ai.graph.figure.shortestMany", { length: n(figure.length), count: n(figure.count) })
          : t("ai.graph.figure.shortestCount", {
              length: n(figure.length),
              count: n(figure.count),
            }),
      };
  }
}

/** The line under the answer: what went where, what was left out, the tokens (frame 14). */
export function sentLine(
  t: Translate,
  language: string,
  meta: AiCallMeta | undefined,
  usage: { inputTokens: number; outputTokens: number } | undefined,
): string | undefined {
  const sent = meta?.sent;
  const provider = meta?.provider;
  if (sent === undefined || provider === undefined) return undefined;
  const number = new Intl.NumberFormat(language);
  const parts: string[] = [];
  if (sent.queryText) parts.push(t("ai.graph.sent.query"));
  parts.push(t("ai.graph.sent.schema"));
  parts.push(
    sent.nodes.sent === sent.nodes.total
      ? t("ai.graph.sent.nodes", { count: number.format(sent.nodes.sent) })
      : t("ai.graph.sent.nodesOf", {
          sent: number.format(sent.nodes.sent),
          total: number.format(sent.nodes.total),
        }),
  );
  if (sent.edges.sent > 0) {
    parts.push(t("ai.graph.sent.edges", { count: number.format(sent.edges.sent) }));
  }
  if (sent.neighbours > 0) {
    parts.push(t("ai.graph.sent.neighbours", { count: number.format(sent.neighbours) }));
  }
  if (sent.figures > 0) {
    parts.push(t("ai.graph.sent.figures", { count: number.format(sent.figures) }));
  }
  const where = t(
    provider.leavesNetwork === false ? "ai.graph.sent.stays" : "ai.graph.sent.leaves",
    {
      provider: provider.name,
    },
  );
  let line = `${where}: ${parts.join(", ")}.`;
  if (sent.excluded.length > 0) {
    line += ` ${t("ai.graph.sent.excluded", { fields: sent.excluded.join(", ") })}`;
  }
  if (usage !== undefined) {
    line += ` · ${t("ai.graph.sent.tokens", {
      input: number.format(usage.inputTokens),
      output: number.format(usage.outputTokens),
    })}`;
  }
  return line;
}

function ExplainAnswer({
  call,
  target,
  status,
  source,
  onAgain,
  onClose,
}: {
  call: AiCall;
  target: GraphExplainTarget;
  status: AiStatus | undefined;
  source: { datasourceId: string; name: string };
  onAgain: (consent: { acceptCut?: boolean; figuresOnly?: boolean }) => void;
  onClose: () => void;
}) {
  const { t, language } = useI18n();
  const [sentOpen, setSentOpen] = useState(false);
  const figuresId = useId();
  const { state } = call;
  const title = t(TITLES[target.kind]);
  const reason = state.phase === "error" ? errorReason(state.error) : undefined;

  // The questions before anything is sent (frame 21): too many nodes, or nothing but excluded.
  if (reason?.reason === "ai.graph_selection_too_large") {
    return (
      <div className="graph-explain__ask" role="alert">
        <h3 className="graph-explain__title">{title}</h3>
        <p>
          {t("ai.graph.ask.tooLarge", {
            sent: reason.params?.sent ?? "",
            total: reason.params?.total ?? "",
          })}
        </p>
        <div className="graph__actions">
          <Button size="small" onClick={() => onAgain({ acceptCut: true })}>
            {t("ai.graph.ask.anyway")}
          </Button>
          <Button variant="ghost" size="small" onClick={onClose}>
            {t("ai.graph.ask.smaller")}
          </Button>
        </div>
      </div>
    );
  }
  if (reason?.reason === "ai.graph_all_excluded") {
    return (
      <div className="graph-explain__ask" role="alert">
        <h3 className="graph-explain__title">{title}</h3>
        <p>{t("ai.graph.ask.allExcluded")}</p>
        <div className="graph__actions">
          <Button size="small" onClick={() => onAgain({ figuresOnly: true })}>
            {t("ai.graph.ask.figuresOnly")}
          </Button>
          <Button variant="ghost" size="small" onClick={onClose}>
            {t("ai.graph.ask.cancel")}
          </Button>
        </div>
      </div>
    );
  }

  const figures = state.meta?.figures ?? [];
  const rest = restOfLimit(status, t, language);
  const line = sentLine(t, language, state.meta, state.done?.usage);
  return (
    <div className="graph-explain__body">
      {figures.length === 0 ? null : (
        <section className="graph-explain__figures" aria-labelledby={figuresId}>
          <h3 className="graph-sheet__kicker" id={figuresId}>
            {t("ai.graph.figures")}
          </h3>
          <dl className="graph__properties">
            {figures.map((figure, index) => {
              const row = figureRow(t, language, figure);
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: figures come in the server's order
                <div key={index}>
                  <dt>{row.name}</dt>
                  <dd>{row.value}</dd>
                </div>
              );
            })}
          </dl>
        </section>
      )}
      <AiAnswer
        title={title}
        call={call}
        sourceLink={source}
        onClose={onClose}
        footnote={
          state.phase === "done" || state.phase === "stopped" ? (
            <>
              <span className="graph-explain__wrong">{t("ai.graph.mayBeWrong")}</span>{" "}
              {line === undefined ? null : <span>{line}</span>}
              {rest === undefined ? null : <span className="graph-explain__rest"> {rest}</span>}
            </>
          ) : undefined
        }
        actions={
          state.meta?.sent === undefined ? null : (
            <Button variant="ghost" size="small" onClick={() => setSentOpen(true)}>
              {t("ai.graph.sent.open")}
            </Button>
          )
        }
      />
      {sentOpen && state.meta?.sent !== undefined ? (
        <SentDialog
          meta={state.meta}
          sent={state.meta.sent}
          usage={state.done?.usage}
          onClose={() => setSentOpen(false)}
        />
      ) : null}
    </div>
  );
}

/** "Was wurde gesendet?" (frame 20): every part, sent or not, without values. */
function SentDialog({
  meta,
  sent,
  usage,
  onClose,
}: {
  meta: AiCallMeta;
  sent: GraphSent;
  usage: { inputTokens: number; outputTokens: number } | undefined;
  onClose: () => void;
}) {
  const { t, language } = useI18n();
  const number = new Intl.NumberFormat(language);
  const provider = meta.provider;
  const yes = t("ai.graph.dialog.sent");
  const no = t("ai.graph.dialog.notSent");
  const rows: { part: string; state: string; detail: ReactNode }[] = [
    { part: t("ai.graph.dialog.task"), state: yes, detail: t("ai.graph.dialog.taskDetail") },
    {
      part: t("ai.graph.dialog.query"),
      state: sent.queryText ? yes : no,
      detail: t("ai.graph.dialog.queryDetail"),
    },
    {
      part: t("ai.graph.dialog.schema"),
      state: yes,
      detail: t("ai.graph.dialog.schemaDetail", {
        labels: number.format(sent.schema.labels),
        types: number.format(sent.schema.edgeTypes),
        properties: number.format(sent.schema.properties),
      }),
    },
    {
      part: t("ai.graph.dialog.selection"),
      state: yes,
      detail: (
        <>
          {t("ai.graph.dialog.selectionDetail", {
            sent: number.format(sent.nodes.sent),
            total: number.format(sent.nodes.total),
          })}
          <ul className="graph-explain__items">
            {sent.items.map((item) => (
              <li key={`${item.kind}:${item.id}`}>
                <code>{item.id}</code>
                {item.properties.length === 0
                  ? ` · ${t("ai.graph.dialog.noProperties")}`
                  : ` · ${item.properties.join(", ")}`}
              </li>
            ))}
          </ul>
        </>
      ),
    },
    {
      part: t("ai.graph.dialog.neighbours"),
      state: t("ai.graph.dialog.counted"),
      detail: t("ai.graph.dialog.neighboursDetail", { count: number.format(sent.neighbours) }),
    },
    {
      part: t("ai.graph.dialog.figures"),
      state: yes,
      detail: t("ai.graph.dialog.figuresDetail", { count: number.format(sent.figures) }),
    },
    ...sent.excluded.map((field) => ({
      part: field,
      state: no,
      detail: t("ai.graph.dialog.excludedDetail"),
    })),
    {
      part: t("ai.graph.dialog.rest"),
      state: no,
      detail: t("ai.graph.dialog.restDetail", {
        nodes: number.format(sent.restNodes),
        edges: number.format(sent.restEdges),
      }),
    },
  ];
  return (
    <Dialog open title={t("ai.graph.dialog.title")} onClose={onClose} size="medium">
      <table className="data-table graph-explain__sent">
        <thead>
          <tr>
            <th scope="col">{t("ai.graph.dialog.part")}</th>
            <th scope="col">{t("ai.graph.dialog.state")}</th>
            <th scope="col">{t("ai.graph.dialog.detail")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.part}>
              <th scope="row">{row.part}</th>
              <td>{row.state}</td>
              <td>{row.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="field__hint">{t("ai.graph.dialog.ids")}</p>
      <p className="field__hint">
        {provider === undefined
          ? null
          : `${provider.name} · ${provider.model} · ${t(
              provider.leavesNetwork === false ? "ai.graph.dialog.stays" : "ai.graph.dialog.leaves",
            )}`}
        {usage === undefined
          ? null
          : ` · ${t("ai.graph.sent.tokens", {
              input: number.format(usage.inputTokens),
              output: number.format(usage.outputTokens),
            })}`}
      </p>
      <p className="field__hint">{t("ai.graph.dialog.notStored")}</p>
    </Dialog>
  );
}

/**
 * The first-use notice of the graph functions (frame 21): everything they send, once per person
 * and provider, again with what is new when the scope grows. Acknowledging it acknowledges the
 * provider's own notice too.
 */
function GraphNotice({
  orgId,
  status,
  onCancel,
  onConfirm,
}: {
  orgId: string;
  status: AiStatus | undefined;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const textId = useId();
  const provider = providerFor(status, "explain");
  const scope = status?.graphNotice?.scope ?? 1;
  const acknowledged = status?.graphNotice?.acknowledged ?? 0;
  if (provider === undefined) return null;

  async function confirm() {
    if (provider === undefined) return;
    setBusy(true);
    setError(null);
    // No `finally`: the React Compiler leaves a function with one as written.
    try {
      await acknowledgeAiNotice(orgId, provider.id, scope);
    } catch (cause) {
      setBusy(false);
      setError(aiErrorText(t, cause) ?? t("ai.call.error.generic"));
      return;
    }
    setBusy(false);
    onConfirm();
  }

  return (
    <Dialog
      open
      title={t("ai.graph.notice.title")}
      onClose={onCancel}
      initialFocus={confirmRef}
      describedBy={textId}
      footer={
        <>
          <Button onClick={onCancel}>{t("ai.notice.cancel")}</Button>
          <Button ref={confirmRef} variant="primary" disabled={busy} onClick={() => void confirm()}>
            {t("ai.notice.confirm")}
          </Button>
        </>
      }
    >
      <div className="ai-notice">
        <p id={textId}>
          {t(provider.host === "" ? "ai.graph.notice.intro" : "ai.graph.notice.introHost", {
            provider: provider.name,
            host: provider.host,
          })}{" "}
          {t("ai.notice.mayBeWrong")}
        </p>
        <ul className="graph-explain__notice">
          {NOTICE_ITEMS.filter((item) => item.since <= scope).map((item) => (
            <li key={item.key}>
              {acknowledged > 0 && item.since > acknowledged ? (
                <strong>{`${t("ai.graph.notice.new")} `}</strong>
              ) : null}
              {t(item.key)}
            </li>
          ))}
        </ul>
        <dl className="ai-notice__list">
          <dt>{t("ai.notice.never")}</dt>
          <dd>{t("ai.graph.notice.never")}</dd>
          <dt>{t("ai.notice.audit")}</dt>
          <dd>{t("ai.notice.auditText")}</dd>
        </dl>
        {status?.noticeText === undefined ? null : (
          <p className="ai-notice__addition">{status.noticeText}</p>
        )}
        <p className="ai-notice__once">{t("ai.graph.notice.once")}</p>
        {error === null ? null : <FormAlert>{error}</FormAlert>}
      </div>
    </Dialog>
  );
}
