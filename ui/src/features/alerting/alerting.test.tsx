import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { translate } from "../../i18n/i18n";
import { installFakeServer, TEST_USER } from "../../test/fakeServer";
import { renderApp } from "../../test/renderApp";
import { emptyModel } from "../dashboards/model";
import { addDashboard } from "../dashboards/test/fakeDashboards";
import { PG_ID } from "../datasources/test/fakeDatasources";
import { profileView } from "../settings/test/fakeNetwork";
import type { BadgeRule, HistoryEntry, Rule } from "./api";
import { forgetPanelsRoute } from "./api";
import { startedFiring } from "./nav";
import { alertLimits, badgeState } from "./PanelAlerts";
import { evalErrorText } from "./reasons";
import {
  conditionText,
  draftFromPanel,
  draftFromRule,
  emptyDraft,
  fittingSteps,
  forChoices,
  inputOf,
  labelNameValid,
  labelPairs,
  labelValues,
  panelChanged,
  parseNumber,
  type RuleDraft,
  rangeSecsOf,
  reduceText,
  scheduleText,
  silenceEnd,
  sortRules,
  stepProperties,
  timelineRows,
  validateDraft,
  withInterval,
  withMeasure,
  withStepFor,
} from "./ruleModel";
import { shortEndText } from "./shared";
import { FAKE_STATUS_ON } from "./test/fakeAlerting";

const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
  translate("en", key, params ?? {});
const BOUNDS = { minIntervalSecs: 30, maxContactPointsPerRule: 5 };

function filled(patch: Partial<RuleDraft> = {}): RuleDraft {
  return {
    ...emptyDraft(),
    name: "Lager-API Latenz p95",
    datasourceId: PG_ID,
    query: { sql: "SELECT 1" },
    value: "1,5",
    ...patch,
  };
}

const RULE: Rule = {
  id: "r1",
  name: "Lager-API Latenz p95",
  description: "",
  runbookUrl: null,
  datasourceId: PG_ID,
  query: { query: { sql: "SELECT ts AS time, latency FROM api" }, steps: [], variables: {} },
  queryHidden: false,
  dataHidden: false,
  rangeSecs: 600,
  reduce: { shape: "frame", function: "max" },
  condition: { op: "gt", value: 1.5 },
  intervalSecs: 60,
  forSecs: 300,
  noDataState: "no_data",
  errorState: "error",
  labels: { team: "lager" },
  reminderSecs: 14_400,
  paused: false,
  contactPointIds: ["cp1"],
  dashboardId: null,
  panelId: null,
  version: 3,
  createdBy: "u1",
  createdAt: 0,
  updatedBy: "u1",
  updatedByName: "Ada Lovelace",
  updatedAt: 0,
  lastEvaluatedAt: null,
  lastDurationMs: null,
  lastError: null,
  skippedEvaluations: 0,
  state: "firing",
  instanceCounts: { firing: 1, ok: 2 },
};

describe("rule editor logic", () => {
  it("turns a filled draft into the documented request body", () => {
    const draft = filled({
      labels: [
        { key: "team", value: "lager" },
        { key: "", value: "" },
      ],
      runbookUrl: " https://wiki.example/lager ",
      contactPointIds: ["cp1"],
    });
    expect(validateDraft(draft, BOUNDS)).toEqual({});
    expect(inputOf(draft)).toEqual({
      name: "Lager-API Latenz p95",
      description: "",
      runbookUrl: "https://wiki.example/lager",
      datasourceId: PG_ID,
      query: { query: { sql: "SELECT 1" }, steps: [], variables: {} },
      rangeSecs: 600,
      reduce: { shape: "frame", function: "last" },
      condition: { op: "gt", value: 1.5 },
      intervalSecs: 60,
      forSecs: 0,
      noDataState: "no_data",
      errorState: "error",
      labels: { team: "lager" },
      reminderSecs: 14_400,
      contactPointIds: ["cp1"],
      dashboardId: null,
      panelId: null,
    });
  });

  it("builds the reduce step per shape", () => {
    expect(inputOf(filled({ shape: "documents", documentsMode: "count" })).reduce).toEqual({
      shape: "documents",
      mode: "count",
    });
    expect(
      inputOf(
        filled({
          shape: "documents",
          documentsMode: "field",
          documentsPath: "$.queue.depth",
          documentsFunction: "max",
        }),
      ).reduce,
    ).toEqual({ shape: "documents", mode: "field", path: "$.queue.depth", function: "max" });
    expect(
      inputOf(filled({ shape: "graph", graphCount: "nodes", graphLabel: "Dienst" })).reduce,
    ).toEqual({
      shape: "graph",
      count: "nodes",
      label: "Dienst",
    });
    expect(inputOf(filled({ shape: "graph", graphCount: "paths" })).reduce).toEqual({
      shape: "graph",
      count: "paths",
    });
  });

  it("builds a graph measure from the step it reads (board Graph088)", () => {
    const steps = [
      { id: "s1", type: "communities", frame: "A", algorithm: "louvain" },
      { id: "s2", type: "centrality", frame: "A", measure: "pageRank" },
      { id: "s3", type: "triangles", frame: "A" },
      { id: "off", type: "degree", frame: "A", disabled: true },
    ];
    const graph = (patch: Partial<RuleDraft>) => filled({ shape: "graph", steps, ...patch });
    expect(inputOf(graph({ graphMeasure: "countPerLabel", graphCount: "edges" })).reduce).toEqual({
      shape: "graph",
      measure: "countPerLabel",
      count: "edges",
    });
    expect(inputOf(graph({ graphMeasure: "communities", graphStep: "s1" })).reduce).toEqual({
      shape: "graph",
      measure: "communities",
      step: "s1",
    });
    expect(
      inputOf(graph({ graphMeasure: "nodeValue", graphStep: "s2", graphFunction: "mean" })).reduce,
    ).toEqual({ shape: "graph", measure: "nodeValue", step: "s2", function: "mean" });
    expect(
      inputOf(
        graph({
          graphMeasure: "nodesBeyond",
          graphStep: "s3",
          graphProperty: "clustering",
          graphBeyond: "below",
          graphThreshold: "0,2",
        }),
      ).reduce,
    ).toEqual({
      shape: "graph",
      measure: "nodesBeyond",
      step: "s3",
      property: "clustering",
      beyond: "below",
      threshold: 0.2,
    });

    // Only enabled steps of the fitting kind are offered, with their place in the list.
    expect(fittingSteps("nodeValue", steps).map((s) => [s.step.id, s.position])).toEqual([
      ["s2", 2],
      ["s3", 3],
    ]);
    expect(stepProperties(steps[1])).toEqual(["pagerank"]);
    expect(stepProperties(steps[2])).toEqual(["triangles", "clustering"]);
    expect(stepProperties({ id: "x", type: "degree", frame: "A", name: "grad" })).toEqual(["grad"]);

    // Choosing a measure picks the first step that fits; one without a step asks for it.
    const chosen = withMeasure(graph({}), "largestCommunityNodes");
    expect(chosen.graphStep).toBe("s1");
    const noCycles = withMeasure(graph({}), "cycles");
    expect(noCycles.graphStep).toBe("");
    expect(validateDraft(noCycles, BOUNDS).graphStep?.key).toBe(
      "alerting.reason.alerts.measure_step_missing",
    );
    const inserted = withStepFor(noCycles, 20);
    expect(inserted.steps).toHaveLength(5);
    expect(inserted.steps[4]).toMatchObject({ type: "cycles", frame: "A" });
    expect(inserted.graphStep).toBe((inserted.steps[4] as { id: string }).id);
    expect(validateDraft(inserted, BOUNDS).graphStep).toBeUndefined();
    // A full list takes no further step.
    expect(withStepFor({ ...noCycles, steps: Array(20).fill(steps[0]) }, 20).steps).toHaveLength(
      20,
    );
    expect(
      validateDraft(graph({ graphMeasure: "nodesBeyond", graphStep: "s2" }), BOUNDS).graphThreshold
        ?.key,
    ).toBe("alerting.editor.error.number");

    // A stored measure reads back into the same body.
    const stored = draftFromRule({
      ...RULE,
      query: { query: { cypher: "MATCH (n) RETURN n" }, steps, variables: {} },
      reduce: { shape: "graph", measure: "nodesBeyond", step: "s2", beyond: "above", threshold: 3 },
    });
    expect(inputOf(stored).reduce).toEqual({
      shape: "graph",
      measure: "nodesBeyond",
      step: "s2",
      beyond: "above",
      threshold: 3,
    });
  });

  it("names every problem at its field", () => {
    const errors = validateDraft(
      {
        ...emptyDraft(),
        shape: "documents",
        documentsMode: "field",
        documentsPath: "queue.depth",
        op: "outside",
        low: "20",
        high: "10",
        intervalSecs: 60,
        forSecs: 90,
        labels: [
          { key: "alertname", value: "x" },
          { key: "team", value: "a" },
        ],
        contactPointIds: ["1", "2", "3", "4", "5", "6"],
        runbookUrl: "ftp://wiki",
      },
      BOUNDS,
    );
    expect(Object.keys(errors).sort()).toEqual(
      [
        "contactPointIds",
        "datasourceId",
        "documentsPath",
        "forSecs",
        "high",
        "labels",
        "name",
        "runbookUrl",
      ].sort(),
    );
    expect(validateDraft(filled({ intervalSecs: 10 }), BOUNDS).intervalSecs?.params).toEqual({
      min: 30,
    });
    expect(validateDraft(filled({ value: "zwei" }), BOUNDS).value?.key).toBe(
      "alerting.editor.error.number",
    );
    expect(validateDraft(filled({ query: { sql: "  " } }), BOUNDS).query).toBeDefined();
  });

  it("reads numbers with a comma or a point and checks label names as the server does", () => {
    expect(parseNumber("1,5")).toBe(1.5);
    expect(parseNumber("-2.25")).toBe(-2.25);
    expect(parseNumber("1e3")).toBe(1000);
    expect(parseNumber("")).toBeNull();
    expect(parseNumber("12 s")).toBeNull();
    expect(labelNameValid("team")).toBe(true);
    expect(labelNameValid("_x1")).toBe(true);
    expect(labelNameValid("1team")).toBe(false);
    expect(labelNameValid("alertname")).toBe(false);
    expect(labelNameValid("__name")).toBe(false);
  });

  it("keeps the for-duration a multiple of the interval", () => {
    const draft = filled({ intervalSecs: 60, forSecs: 300 });
    expect(withInterval(draft, 120).forSecs).toBe(360);
    expect(withInterval({ ...draft, forSecs: 0 }, 120).forSecs).toBe(0);
    expect(forChoices(120, 360)).toContain(360);
    expect(forChoices(120, 0).every((secs) => secs % 120 === 0)).toBe(true);
  });

  it("reads a stored rule back into the same body", () => {
    const draft = draftFromRule(RULE);
    expect(draft.value).toBe("1.5");
    expect(draft.frameFunction).toBe("max");
    const input = inputOf(draft);
    expect(input.condition).toEqual(RULE.condition);
    expect(input.reduce).toEqual(RULE.reduce);
    expect(input.labels).toEqual(RULE.labels);
    expect(input.query).toEqual(RULE.query);
  });

  it("copies a panel's query, its variables and range, and sees when the panel changed", () => {
    const panel = {
      dashboardId: "d1",
      panelId: "p1",
      title: "API-Latenz",
      dashboardTitle: "Lager",
      timeFrom: "now-6h",
      target: { datasourceId: PG_ID, query: { sql: "SELECT 1" } },
      variables: [
        { name: "region", type: "query", current: "Nord" },
        { name: "env", type: "custom", current: { value: ["a", "b"] } },
        { name: "fixed", type: "constant", current: "x" },
      ],
    };
    const draft = draftFromPanel(panel);
    expect(draft.name).toBe("API-Latenz");
    expect(draft.rangeSecs).toBe(21_600);
    expect(draft.variables).toEqual({ region: "Nord", env: ["a", "b"] });
    expect(draft.dashboardId).toBe("d1");
    expect(inputOf(filled({ ...draft, value: "1" })).panelId).toBe("p1");
    expect(panelChanged(draft, panel)).toBe(false);
    expect(
      panelChanged(draft, {
        ...panel,
        target: { datasourceId: PG_ID, query: { sql: "SELECT 2" } },
      }),
    ).toBe(true);
    expect(rangeSecsOf("now-1d")).toBe(86_400);
    expect(rangeSecsOf("2026-01-01")).toBe(600);
  });

  it("writes conditions, reduce steps and evaluation errors in words", () => {
    expect(conditionText(t, { op: "gte", value: 1.5 }, "de")).toBe("≥ 1,5");
    expect(conditionText(t, { op: "outside", low: 10, high: 20 }, "en")).toBe("outside 10 to 20");
    expect(reduceText(t, { shape: "frame", function: "max" })).toBe("max per series");
    expect(reduceText(t, { shape: "graph", count: "paths" })).toBe("Number of paths");
    expect(reduceText(t, { shape: "graph", measure: "countPerLabel", count: "nodes" })).toBe(
      "Number of nodes per label",
    );
    expect(reduceText(t, { shape: "graph", measure: "communities", step: "s1" })).toBe(
      "Number of communities",
    );
    expect(
      reduceText(t, { shape: "graph", measure: "nodeValue", step: "s1", property: "pagerank" }),
    ).toBe("highest value of pagerank");
    expect(
      reduceText(
        t,
        { shape: "graph", measure: "nodesBeyond", step: "s1", beyond: "above", threshold: 1500 },
        "en",
      ),
    ).toBe("Nodes above 1,500");
    // Someone who may not read the source gets only the shape.
    expect(reduceText(t, { shape: "graph" })).toBe("Measure not visible");
    expect(
      evalErrorText(t, {
        code: "alerting.not_a_number",
        params: { field: "$.depth", found: "text" },
      }),
    ).toBe("Field $.depth holds text, not a number.");
    expect(
      evalErrorText(t, { code: "alerting.truncated", params: { reason: "graph.node_limit" } }),
    ).toBe("The source cut the result (node limit), so the count is not certain.");
    // An unknown code never shows the server's own words.
    expect(evalErrorText(t, { code: "alerting.something_new", params: {} })).toBe(
      "The evaluation failed.",
    );
  });

  it("sorts rules by state, paused last, then by name", () => {
    const sorted = sortRules([
      { name: "b", state: "ok", paused: false },
      { name: "a", state: "ok", paused: true },
      { name: "c", state: "firing", paused: false },
      { name: "a", state: "pending", paused: false },
      { name: "z", state: null, paused: false },
    ]);
    expect(sorted.map((rule) => `${rule.name}:${rule.state}`)).toEqual([
      "c:firing",
      "a:pending",
      "b:ok",
      "z:null",
      "a:ok",
    ]);
  });

  it("draws an instance's states over the range from its changes", () => {
    const entry = (at: number, from: HistoryEntry["fromState"], to: HistoryEntry["toState"]) =>
      ({
        id: String(at),
        ruleId: "r1",
        ruleName: "R",
        fingerprint: "f1",
        labels: { instance: "a" },
        kind: "transition",
        fromState: from,
        toState: to,
        value: null,
        error: null,
        silenceId: null,
        contactPointId: null,
        event: null,
        attempt: null,
        result: null,
        at,
      }) as HistoryEntry;
    const rows = timelineRows([entry(30, "pending", "firing"), entry(10, "ok", "pending")], 0, 100);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.title).toBe("R · a");
    expect(rows[0]?.segments).toEqual([
      { state: "ok", from: 0, to: 10 },
      { state: "pending", from: 10, to: 30 },
      { state: "firing", from: 30, to: 100 },
    ]);
  });

  it("shows the field label of a table column as the field's name", () => {
    const labels = { host: "a", __field__: "amount", env: "prod" };
    expect(labelPairs(labels)).toEqual(["amount", "env=prod", "host=a"]);
    expect(labelValues(labels)).toEqual(["amount", "prod", "a"]);
    expect(labelPairs({ __field__: "amount" })).toEqual(["amount"]);
    expect(labelPairs({ host: "a=b" })).toEqual(["host=a=b"]);
    expect(labelValues({ host: "a=b" })).toEqual(["a=b"]);
    expect(labelPairs({})).toEqual([]);
  });
});

const BADGE: BadgeRule = {
  id: "r1",
  name: "Lager-API Latenz p95",
  state: "firing",
  paused: false,
  condition: { op: "gt", value: 1.5 },
  reduce: { shape: "frame", function: "max" },
  silenced: false,
  dataHidden: false,
};

describe("panel badge", () => {
  it("ranks the panel's rules as the board does and takes the limits of frame rules", () => {
    const RULE = BADGE;
    expect(badgeState([])).toBeNull();
    expect(badgeState([{ ...RULE, state: "ok" }])).toBe("ok");
    expect(
      badgeState([
        { ...RULE, state: "pending" },
        { ...RULE, state: "error" },
        { ...RULE, state: "firing", paused: true },
      ]),
    ).toBe("error");
    expect(
      badgeState([
        { ...RULE, state: "no_data" },
        { ...RULE, state: "firing" },
      ]),
    ).toBe("firing");
    // Firing but silenced reads "Stumm", below pending.
    expect(badgeState([{ ...RULE, silenced: true }])).toBe("silenced");
    expect(
      badgeState([
        { ...RULE, silenced: true },
        { ...RULE, state: "pending" },
      ]),
    ).toBe("pending");
    expect(
      alertLimits([
        RULE,
        { ...RULE, condition: { op: "outside", low: 1, high: 2 } },
        { ...RULE, reduce: { shape: "documents", mode: "count" } },
        // A count or a sum of points does not lie on the series' axis.
        { ...RULE, reduce: { shape: "frame", function: "count" } },
        { ...RULE, reduce: { shape: "frame", function: "sum" } },
        { ...RULE, reduce: null },
        { ...RULE, paused: true },
      ]),
    ).toEqual([1.5, 1, 2]);
    // Only paused rules read "Pausiert", not "OK".
    expect(badgeState([{ ...RULE, paused: true }])).toBe("paused");
  });

  it("finds the silence that holds an instance back, with the rule's name as alertname", () => {
    const silences = [
      {
        matchers: [{ label: "team", op: "=" as const, value: "lager" }],
        endsAt: 2000,
        status: "active" as const,
      },
      {
        matchers: [
          { label: "alertname", op: "=" as const, value: "R" },
          { label: "instance", op: "=~" as const, value: "api-[12]" },
        ],
        endsAt: 1000,
        status: "active" as const,
      },
      {
        matchers: [{ label: "alertname", op: "=" as const, value: "R" }],
        endsAt: 500,
        status: "expired" as const,
      },
    ];
    expect(silenceEnd(silences, "R", { team: "lager", instance: "api-1" })).toBe(1000);
    expect(silenceEnd(silences, "R", { team: "lager", instance: "api-3" })).toBe(2000);
    expect(silenceEnd(silences, "S", { instance: "api-1" })).toBeNull();
  });
});

function open(
  path: string,
  role: string,
  setup?: (server: ReturnType<typeof installFakeServer>) => void,
) {
  const server = installFakeServer({
    signedIn: true,
    user: { ...TEST_USER, isServerAdmin: false, orgs: [{ id: "o1", name: "MouseWerk", role }] },
  });
  server.areas.alerting.status = { ...FAKE_STATUS_ON };
  setup?.(server);
  return { server, ...renderApp(path) };
}

describe("Alerting pages", () => {
  it("shows the entry with the number of firing rules, and the rules with their instances", async () => {
    const { user, server } = open("/alerting", "editor", (s) => {
      s.areas.alerting.rules = [RULE as unknown as Record<string, unknown>];
      s.areas.alerting.instances = {
        r1: [
          {
            fingerprint: "f1",
            labels: { instance: "lager-api-1" },
            state: "firing",
            stateSince: Date.now() - 60_000,
            pendingSince: null,
            lastEvaluatedAt: Date.now(),
            lastValue: 1.84,
            lastError: null,
            lastNotifiedAt: null,
            lastNotifiedState: null,
            silencedBy: [],
          },
        ],
      };
    });
    const nav = await screen.findByRole("navigation", { name: t("nav.label") });
    const entry = await within(nav).findByRole("link", { name: /Alerting/ });
    expect(await within(entry).findByText("1 rule firing")).toBeTruthy();
    expect(await screen.findByRole("link", { name: "Lager-API Latenz p95" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /New rule/ })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Instances of “Lager-API Latenz p95”" }));
    const list = await screen.findByRole("list", { name: "Instances of “Lager-API Latenz p95”" });
    expect(within(list).getByText("instance=lager-api-1")).toBeTruthy();
    expect(within(list).getByRole("link", { name: "Silence instance=lager-api-1" })).toBeTruthy();
    expect(server.calls.some((call) => call.path.endsWith("/alerting/rules/r1"))).toBe(true);
  });

  it("writes a silence's end short under the state and reads out the full moment", async () => {
    const endsAt = Date.now() + 2 * 86_400_000;
    open("/alerting", "viewer", (s) => {
      s.areas.alerting.rules = [RULE as unknown as Record<string, unknown>];
      s.areas.alerting.silences = [
        {
          id: "s1",
          matchers: [{ label: "team", op: "=", value: "lager" }],
          startsAt: 0,
          endsAt,
          comment: "Umzug",
          status: "active",
          createdBy: "u1",
          createdByName: "Ada",
          createdAt: 0,
          endedBy: null,
          endedByName: null,
          endedAt: null,
        },
      ];
    });
    const name = await screen.findByRole("link", { name: "Lager-API Latenz p95" });
    const row = name.closest("tr");
    if (row === null) throw new Error("the rule's row");
    const full = t("alerting.rules.silencedUntil", {
      at: new Intl.DateTimeFormat("en", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      }).format(endsAt),
    });
    const short = t("alerting.rules.silencedUntil", {
      // The day alone, with the year only across New Year (shortEnd.test.ts).
      at: shortEndText(endsAt, Date.now(), "en"),
    });
    // Seen: the day alone, hidden from screen readers; read: the day with its time.
    const seen = await within(row).findByText(short);
    expect(seen.tagName).toBe("TIME");
    expect(seen.getAttribute("aria-hidden")).toBe("true");
    expect(seen.getAttribute("dateTime")).toBe(new Date(endsAt).toISOString());
    const read = within(row).getByText(full);
    expect(read.className).toBe("visually-hidden");
    expect(read.parentElement?.getAttribute("title")).toBe(full);
  });

  it("shows viewers the rules without the actions that change them", async () => {
    open("/alerting", "viewer", (s) => {
      s.areas.alerting.rules = [RULE as unknown as Record<string, unknown>];
    });
    expect(await screen.findByRole("link", { name: "Lager-API Latenz p95" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /New rule/ })).toBeNull();
    expect(screen.getByText(t("alerting.rules.footerReadOnly"))).toBeTruthy();
  });

  it("holds a rule's shape and interval twice: as columns, and folded for less room", async () => {
    open("/alerting", "viewer", (s) => {
      s.areas.alerting.rules = [RULE as unknown as Record<string, unknown>];
    });
    const name = await screen.findByRole("link", { name: "Lager-API Latenz p95" });
    const row = name.closest("tr");
    if (row === null) throw new Error("the rule's row");
    const schedule = scheduleText(t, RULE.intervalSecs, RULE.forSecs);
    // The style sheet shows one of the two (layout.test.ts); a row never says it twice or not at all.
    for (const text of [RULE.reduce.shape, schedule]) {
      const places = within(row).getAllByText(text);
      expect(places).toHaveLength(2);
      expect(places.filter((place) => place.closest(".alert-rules__wide") !== null)).toHaveLength(
        1,
      );
      expect(places.filter((place) => place.closest(".alert-rules__fold") !== null)).toHaveLength(
        1,
      );
    }
    // As a card on a phone the header row is hidden: a value that needs it names its column.
    expect(
      [...row.querySelectorAll("td[data-label]")].map((cell) => cell.getAttribute("data-label")),
    ).toEqual([t("alerting.rules.column.contactPoints")]);
    // The source's name may be cut in the folded line, so it is also the line's title.
    expect(row.querySelector(".alert-rules__fold .alert-source")?.getAttribute("title")).toBe(
      row.querySelector(".alert-rules__fold .alert-source__name")?.textContent,
    );
  });

  it("shows an empty history as one line, without a table header over nothing", async () => {
    open("/alerting/history", "viewer");
    expect(await screen.findByText(t("alerting.history.none"))).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("columnheader")).toBeNull();
  });

  it("has no entry while alerting is off", async () => {
    const { server } = open("/", "owner", (s) => {
      s.areas.alerting.status = { ...FAKE_STATUS_ON, enabled: false, orgEnabled: false };
    });
    const nav = await screen.findByRole("navigation", { name: t("nav.label") });
    await waitFor(() =>
      expect(server.calls.some((call) => call.path.endsWith("/alerting/status"))).toBe(true),
    );
    expect(within(nav).queryByRole("link", { name: /Alerting/ })).toBeNull();
    // Nothing to count while it is off: the rules are not asked for.
    expect(server.calls.some((call) => call.path.includes("/alerting/rules"))).toBe(false);
  });

  it("saves after pausing in the editor without a conflict with itself", async () => {
    const { user, server } = open("/alerting/rules/r1", "editor", (s) => {
      s.areas.alerting.rules = [RULE as unknown as Record<string, unknown>];
      s.areas.alerting.sources = [{ datasourceId: PG_ID, name: "Sales DB", kind: "postgres" }];
    });
    const name = await screen.findByDisplayValue("Lager-API Latenz p95");
    await user.click(screen.getByRole("switch", { name: "Active" }));
    await waitFor(() => expect(server.areas.alerting.rules[0]?.version).toBe(4));
    await user.type(name, " neu");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.areas.alerting.rules[0]?.version).toBe(5));
    expect(server.areas.alerting.saved.at(-1)).toMatchObject({
      name: "Lager-API Latenz p95 neu",
      version: 4,
    });
    expect(screen.queryByText(/version 4\. Load/)).toBeNull();
  });

  it("offers no changes of a rule whose source is hidden from the person", async () => {
    const { user } = open("/alerting", "editor", (s) => {
      s.areas.alerting.rules = [
        { ...RULE, query: null, queryHidden: true } as unknown as Record<string, unknown>,
      ];
    });
    await user.click(
      await screen.findByRole("button", { name: "Actions for “Lager-API Latenz p95”" }),
    );
    expect(await screen.findByRole("menuitem", { name: "Open" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Silence…" })).toBeTruthy();
    for (const action of ["Edit", "Duplicate", "Pause", "Delete…"]) {
      expect(screen.queryByRole("menuitem", { name: action })).toBeNull();
    }
  });

  it("asks viewers for no previews of silences, and editors in one go", async () => {
    const silence = {
      id: "s1",
      matchers: [{ label: "team", op: "=", value: "lager" }],
      startsAt: 0,
      endsAt: Date.now() + 3_600_000,
      comment: "Umzug",
      status: "active",
      createdBy: "u1",
      createdByName: "Ada",
      createdAt: 0,
      endedBy: null,
      endedByName: null,
      endedAt: null,
    };
    const viewer = open("/alerting/silences", "viewer", (s) => {
      s.areas.alerting.silences = [silence, { ...silence, id: "s2" }];
    });
    expect(await screen.findAllByText("team=lager")).toHaveLength(2);
    expect(viewer.server.calls.some((call) => call.path.endsWith("/silences/preview"))).toBe(false);
    viewer.view.unmount();
    const editor = open("/alerting/silences", "editor", (s) => {
      s.areas.alerting.silences = [silence, { ...silence, id: "s2" }];
    });
    await waitFor(() =>
      expect(
        editor.server.calls.filter((call) => call.path.endsWith("/silences/preview")),
      ).toHaveLength(2),
    );
  });

  it("lets an admin add a webhook and shows its secret once", async () => {
    const { user, server, app } = open("/alerting/contact-points", "admin");
    await user.click(await screen.findByRole("button", { name: "Contact point" }));
    const dialog = await screen.findByRole("dialog", { name: "New contact point" });
    await user.click(within(dialog).getByRole("radio", { name: "Webhook" }));
    await user.type(within(dialog).getByLabelText("Name"), "Lager-Webhook");
    await user.type(within(dialog).getByLabelText("URL"), "https://hooks.lager.test/kalzit");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    const secret = await screen.findByRole("dialog", { name: "Secret of “Lager-Webhook”" });
    expect(within(secret).getByText("ab".repeat(32))).toBeTruthy();
    await user.click(within(secret).getByRole("button", { name: "I have stored it" }));
    expect(await screen.findByText("hooks.lager.test")).toBeTruthy();
    expect(server.areas.alerting.contactPoints).toHaveLength(1);
    // Closed, the secret is nowhere: not on the page, not in a kept answer.
    expect(screen.queryByText("ab".repeat(32))).toBeNull();
    await waitFor(() =>
      expect(
        JSON.stringify(
          app.queryClient
            .getMutationCache()
            .getAll()
            .map((m) => m.state.data),
        ),
      ).not.toContain("ab".repeat(32)),
    );
  });

  it("warns while a webhook skips the certificate check and tags it in the list", async () => {
    const { user, server } = open("/alerting/contact-points", "admin");
    await user.click(await screen.findByRole("button", { name: "Contact point" }));
    const dialog = await screen.findByRole("dialog", { name: "New contact point" });
    await user.click(within(dialog).getByRole("radio", { name: "Webhook" }));
    await user.type(within(dialog).getByLabelText("Name"), "Lager-Webhook");
    await user.type(within(dialog).getByLabelText("URL"), "https://hooks.lager.test/kalzit");
    expect(within(dialog).queryByText(t("alerting.contact.tlsSkipWarning"))).toBeNull();
    await user.click(within(dialog).getByLabelText(t("alerting.contact.tlsSkip")));
    expect(within(dialog).getByText(t("alerting.contact.tlsSkipWarning"))).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    const secret = await screen.findByRole("dialog", { name: "Secret of “Lager-Webhook”" });
    await user.click(within(secret).getByRole("button", { name: "I have stored it" }));
    expect(await screen.findByText(t("alerting.contact.tlsSkipBadge"))).toBeTruthy();
    expect(server.areas.alerting.contactPoints[0]?.tlsSkipVerify).toBe(true);
  });

  it("asks for a channel's URL again when its certificate check changes", async () => {
    const { user, server } = open("/alerting/contact-points", "admin", (s) => {
      s.areas.alerting.contactPoints = [
        {
          id: "cp1",
          name: "Kanal Lager",
          kind: "slack",
          language: "de",
          urlEnd: "x9Z1",
          lastDelivery: null,
          rules: 0,
          version: 1,
          updatedAt: 0,
        },
      ];
    });
    await user.click(await screen.findByRole("button", { name: /Actions for/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    const tls = within(dialog).getByLabelText(t("alerting.contact.tlsSkip"));
    await user.click(tls);
    expect(within(dialog).getByLabelText(/URL/)).toBeTruthy();
    // Back at the stored value, the URL is not needed again.
    await user.click(tls);
    expect(within(dialog).queryByLabelText(/URL/)).toBeNull();
    await user.click(tls);
    const url = within(dialog).getByLabelText(/URL/);
    await user.type(url, "https://hooks.slack.com/services/T0/B0/x9Z1");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.areas.alerting.contactPoints[0]?.tlsSkipVerify).toBe(true));
    expect(server.areas.alerting.contactPoints[0]?.url).toBe(
      "https://hooks.slack.com/services/T0/B0/x9Z1",
    );
  });

  it("shows a refused certificate switch at the switch", async () => {
    const { user, server } = open("/alerting/contact-points", "admin");
    await user.click(await screen.findByRole("button", { name: "Contact point" }));
    const dialog = await screen.findByRole("dialog", { name: "New contact point" });
    await user.click(within(dialog).getByRole("radio", { name: "Webhook" }));
    await user.type(within(dialog).getByLabelText("Name"), "Klartext");
    await user.type(within(dialog).getByLabelText("URL"), "http://hooks.lager.test/kalzit");
    const tls = within(dialog).getByLabelText(t("alerting.contact.tlsSkip"));
    await user.click(tls);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(
      await within(dialog).findByText(t("alerting.reason.alerts.tls_skip_needs_https")),
    ).toBeTruthy();
    expect(tls.getAttribute("aria-invalid")).toBe("true");
    expect(server.areas.alerting.contactPoints).toHaveLength(0);
  });

  it("trusts the certificate a failed test read, saved at once without the URL", async () => {
    const sha = "9b".repeat(32);
    const { user, server } = open("/alerting/contact-points", "admin", (s) => {
      s.areas.alerting.contactPoints = [
        {
          id: "cp1",
          name: "Kanal Lager",
          kind: "slack",
          language: "de",
          urlEnd: "x9Z1",
          lastDelivery: null,
          rules: 0,
          version: 1,
          updatedAt: 0,
        },
      ];
      s.areas.alerting.contactTest = {
        ok: false,
        result: "tls",
        durationMs: 40,
        certificate: {
          server: "hooks.lager.test:443",
          sha256: sha,
          subject: "CN=hooks.lager.test",
          issuer: "CN=Lager Root CA",
          notAfterMs: Date.UTC(2031, 2, 31),
        },
      };
    });
    await user.click(await screen.findByRole("button", { name: /Actions for/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog", { name: "Kanal Lager" });
    await user.click(within(dialog).getByRole("button", { name: "Send test" }));
    await user.click(
      await within(dialog).findByRole("button", { name: "Trust this certificate…" }),
    );
    const trust = await screen.findByRole("dialog", { name: "Trust this certificate" });
    expect(within(trust).getByText(sha)).toBeTruthy();
    expect(within(trust).getByText("CN=Lager Root CA")).toBeTruthy();
    expect(within(trust).getByText(/accepts exactly this certificate/)).toBeTruthy();
    await user.click(within(trust).getByRole("button", { name: "Trust" }));
    await waitFor(() => expect(server.areas.alerting.contactSaves).toHaveLength(1));
    const body = server.areas.alerting.contactSaves[0];
    expect(body).toMatchObject({ tlsPinSha256: sha, version: 1, kind: "slack" });
    expect(body?.url).toBeUndefined();
    // The form shows the trusted certificate; its own save goes against the new version.
    expect(await within(dialog).findByText(`${sha.slice(0, 16)}…`)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.areas.alerting.contactSaves).toHaveLength(2));
    expect(server.areas.alerting.contactSaves[1]).toMatchObject({ tlsPinSha256: null, version: 2 });
  });

  it("names alerting's own profile when a contact point follows it", async () => {
    const { user } = open("/alerting/contact-points", "admin", (s) => {
      s.areas.network.overview.profiles.push(
        profileView({
          id: "firma",
          name: "Firma-Gateway",
          proxyUrl: "https://gw.firma.example",
          shared: "all",
        }),
      );
      s.areas.network.overview.routes = s.areas.network.overview.routes.map((route) =>
        route.route === "alerting" ? { ...route, profile: "firma", origin: "stored" } : route,
      );
    });
    await user.click(await screen.findByRole("button", { name: "Contact point" }));
    const dialog = await screen.findByRole("dialog", { name: "New contact point" });
    await user.click(within(dialog).getByRole("radio", { name: "Webhook" }));
    expect(await within(dialog).findByText("Same as Alerting (Firma-Gateway)")).toBeTruthy();
  });

  it("names alerting's profile neutrally when it is not released for the organization", async () => {
    const { user } = open("/alerting/contact-points", "admin", (s) => {
      s.areas.network.overview.profiles.push(
        profileView({ id: "firma", name: "Firma-Gateway", proxyUrl: "https://gw.firma.example" }),
      );
      s.areas.network.overview.routes = s.areas.network.overview.routes.map((route) =>
        route.route === "alerting" ? { ...route, profile: "firma", origin: "stored" } : route,
      );
    });
    await user.click(await screen.findByRole("button", { name: "Contact point" }));
    const dialog = await screen.findByRole("dialog", { name: "New contact point" });
    await user.click(within(dialog).getByRole("radio", { name: "Webhook" }));
    expect(await within(dialog).findByText("Same as Alerting (Server default)")).toBeTruthy();
    expect(within(dialog).queryByText(/Firma-Gateway/)).toBeNull();
  });

  it("sends a Jira contact point's certificate switch with its token", async () => {
    const { user, server } = open("/alerting/contact-points", "admin");
    await user.click(await screen.findByRole("button", { name: "Contact point" }));
    const dialog = await screen.findByRole("dialog", { name: "New contact point" });
    await user.click(within(dialog).getByRole("radio", { name: "Jira" }));
    await user.click(await within(dialog).findByRole("radio", { name: "Data Center / Server" }));
    await user.type(within(dialog).getByLabelText("Name"), "Jira Lager");
    await user.type(within(dialog).getByLabelText("Address"), "https://jira.lager.test");
    await user.type(within(dialog).getByLabelText("Jira personal access token"), "pat-lager");
    await user.type(within(dialog).getByLabelText("Project key"), "OPS");
    await user.type(within(dialog).getByLabelText("Issue type (id)"), "10001");
    await user.click(within(dialog).getByLabelText(t("alerting.contact.tlsSkip")));
    expect(within(dialog).getByText(t("alerting.contact.tlsSkipWarning"))).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.areas.alerting.contactPoints).toHaveLength(1));
    const saved = server.areas.alerting.contactPoints[0];
    expect(saved?.kind).toBe("jira");
    expect(saved?.tlsSkipVerify).toBe(true);
    expect(saved?.token).toBe("pat-lager");
  });

  it("asks for a Jira contact point's token again when its certificate check changes", async () => {
    const { user } = open("/alerting/contact-points", "admin", (s) => {
      s.areas.alerting.contactPoints = [
        {
          id: "cp1",
          name: "Jira Lager",
          kind: "jira",
          language: "de",
          host: "jira.lager.test",
          jira: {
            deployment: "datacenter",
            url: "https://jira.lager.test",
            project: "OPS",
            issueType: "10001",
            summary: "[Kalzit] {alertname}",
          },
          lastDelivery: null,
          rules: 0,
          version: 1,
          updatedAt: 0,
        },
      ];
    });
    await user.click(await screen.findByRole("button", { name: /Actions for/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByLabelText("Address");
    const tokenHint = t("jira.contact.tokenForTlsSkip");
    expect(within(dialog).queryByText(tokenHint)).toBeNull();
    const tls = within(dialog).getByLabelText(t("alerting.contact.tlsSkip"));
    await user.click(tls);
    expect(within(dialog).getByText(tokenHint)).toBeTruthy();
    expect(within(dialog).getByLabelText("Jira personal access token")).toBeTruthy();
    // Back at the stored value, the stored token stands again.
    await user.click(tls);
    expect(within(dialog).queryByText(tokenHint)).toBeNull();
  });

  it("shows contact points read-only to editors", async () => {
    open("/alerting/contact-points", "editor", (s) => {
      s.areas.alerting.contactPoints = [
        {
          id: "cp1",
          name: "Bereitschaft Lager",
          kind: "mail",
          language: "de",
          recipients: ["bereitschaft@mousewerk.test", "j.berger@mousewerk.test"],
          lastDelivery: null,
          rules: 3,
          version: 1,
          updatedAt: 0,
        },
      ];
    });
    expect(await screen.findByText("Bereitschaft Lager")).toBeTruthy();
    expect(screen.getByText(t("alerting.contact.readOnly"))).toBeTruthy();
    expect(screen.getByText("2 recipients · German")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Contact point" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Actions for/ })).toBeNull();
  });

  it("checks the rule before saving and sends it once it is complete", async () => {
    const { user, server } = open("/alerting/rules/new", "editor", (s) => {
      s.areas.alerting.sources = [{ datasourceId: PG_ID, name: "Sales DB", kind: "postgres" }];
    });
    const save = await screen.findByRole("button", { name: "Save" });
    await user.click(save);
    expect(await screen.findByText(t("alerting.editor.error.nameRequired"))).toBeTruthy();
    expect(screen.getByText(t("alerting.editor.error.sourceRequired"))).toBeTruthy();
    expect(server.areas.alerting.saved).toHaveLength(0);

    await user.type(screen.getByLabelText("Name"), "Umsatz unter Plan");
    await user.click(screen.getByLabelText("Data source"));
    await user.click(await screen.findByRole("option", { name: "Sales DB" }));
    const query = await screen.findByRole("textbox", { name: "Query" });
    await user.click(query);
    await user.keyboard("SELECT 1");
    await user.type(screen.getByLabelText("Threshold"), "1000");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.areas.alerting.saved).toHaveLength(1));
    expect(server.areas.alerting.saved[0]).toMatchObject({
      name: "Umsatz unter Plan",
      datasourceId: PG_ID,
      condition: { op: "gt", value: 1000 },
      reduce: { shape: "frame", function: "last" },
    });
  });

  it("takes graph steps and a measure that reads one, inserting the missing step", async () => {
    const graphRule = {
      ...RULE,
      query: { query: { cypher: "MATCH (k)-[z]->(m) RETURN k, z, m" }, steps: [], variables: {} },
      reduce: { shape: "graph", count: "nodes" },
    };
    const { user, server } = open("/alerting/rules/r1", "editor", (s) => {
      s.areas.alerting.rules = [graphRule as unknown as Record<string, unknown>];
      s.areas.alerting.sources = [{ datasourceId: PG_ID, name: "Konten", kind: "neo4j" }];
    });
    await screen.findByDisplayValue("Lager-API Latenz p95");
    // Step 1 has the same catalog as Explore, with graph steps only.
    expect(await screen.findByRole("heading", { name: t("analysis.steps.title") })).toBeTruthy();

    await user.click(screen.getByLabelText(t("alerting.measure.label")));
    await user.click(
      await screen.findByRole("option", { name: t("alerting.measure.name.communities") }),
    );
    const name = t("alerting.measure.stepType.communities");
    expect(screen.getByText(t("alerting.measure.missing", { name }))).toBeTruthy();
    await user.click(screen.getByRole("button", { name: t("alerting.measure.insert", { name }) }));
    expect(screen.queryByText(t("alerting.measure.missing", { name }))).toBeNull();

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.areas.alerting.saved).toHaveLength(1));
    const saved = server.areas.alerting.saved[0] as {
      query: { steps: { id: string; type: string }[] };
      reduce: Record<string, unknown>;
    };
    expect(saved.query.steps).toHaveLength(1);
    expect(saved.query.steps[0]).toMatchObject({ type: "communities", frame: "A" });
    expect(saved.reduce).toEqual({
      shape: "graph",
      measure: "communities",
      step: saved.query.steps[0]?.id,
    });
  });

  it("shows a graph measure in the preview with the step it read and where that ran", async () => {
    const steps = [{ id: "s1", type: "communities", frame: "A", algorithm: "louvain" }];
    const { user } = open("/alerting/rules/r1", "editor", (s) => {
      s.areas.alerting.rules = [
        {
          ...RULE,
          query: { query: { cypher: "MATCH (n) RETURN n" }, steps, variables: {} },
          reduce: { shape: "graph", measure: "communities", step: "s1" },
        } as unknown as Record<string, unknown>,
      ];
      s.areas.alerting.sources = [{ datasourceId: PG_ID, name: "Konten", kind: "neo4j" }];
      s.areas.alerting.preview = {
        evaluatedAt: Date.now(),
        datasourceOptedIn: true,
        shape: "graph",
        queryError: null,
        error: null,
        truncated: null,
        series: [{ labels: {}, field: "communities", value: 4, conditionMet: true }],
        valueFields: [],
        labelFields: [],
        skippedDocuments: 0,
        graph: { nodes: 1200, edges: 3400 },
        steps: [{ id: "s1", ranIn: "database" }],
        measureStep: { id: "s1", position: 1, ranIn: "database" },
        instances: [{ labels: {}, state: "pending", pendingTarget: "firing", value: 4 }],
        message: null,
      };
    });
    await user.click(await screen.findByRole("button", { name: "Evaluate now" }));
    expect(
      await screen.findByText(
        t("alerting.preview.measure", { measure: t("alerting.measure.name.communities") }),
      ),
    ).toBeTruthy();
    expect(screen.getByText(t("alerting.preview.measureStep.database", { n: 1 }))).toBeTruthy();
    expect(
      screen.getByText(t("alerting.preview.graphSize", { nodes: "1,200", edges: "3,400" })),
    ).toBeTruthy();
  });

  it("shows a newer saved version instead of overwriting it", async () => {
    const { user, server } = open("/alerting/rules/r1", "editor", (s) => {
      s.areas.alerting.rules = [RULE as unknown as Record<string, unknown>];
      s.areas.alerting.sources = [{ datasourceId: PG_ID, name: "Sales DB", kind: "postgres" }];
    });
    await screen.findByDisplayValue("Lager-API Latenz p95");
    // Someone else saves meanwhile.
    server.areas.alerting.rules[0] = { ...RULE, version: 4, updatedByName: "Lea Hoffmann" };
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Lea Hoffmann, version 4/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save mine anyway" }));
    await waitFor(() => expect(server.areas.alerting.rules[0]?.version).toBe(5));
  });

  it("says when the server has no preview yet", async () => {
    const { user } = open("/alerting/rules/r1", "editor", (s) => {
      s.areas.alerting.rules = [RULE as unknown as Record<string, unknown>];
      s.areas.alerting.sources = [{ datasourceId: PG_ID, name: "Sales DB", kind: "postgres" }];
    });
    await user.click(await screen.findByRole("button", { name: "Evaluate now" }));
    expect(await screen.findByText(t("alerting.preview.missing"))).toBeTruthy();
  });

  it("shows the preview's instances with their state", async () => {
    const { user } = open("/alerting/rules/r1", "editor", (s) => {
      s.areas.alerting.rules = [RULE as unknown as Record<string, unknown>];
      s.areas.alerting.sources = [{ datasourceId: PG_ID, name: "Sales DB", kind: "postgres" }];
      s.areas.alerting.preview = {
        evaluatedAt: Date.now(),
        datasourceOptedIn: true,
        shape: "frame",
        queryError: null,
        error: null,
        truncated: null,
        series: [
          { labels: { instance: "lager-api-1" }, field: "p95", value: 1.84, conditionMet: true },
          { labels: { instance: "lager-api-3" }, field: "p95", value: 0.41, conditionMet: false },
        ],
        valueFields: ["p95"],
        labelFields: ["instance"],
        skippedDocuments: 0,
        instances: [
          {
            labels: { instance: "lager-api-1" },
            state: "pending",
            pendingTarget: "firing",
            value: 1.84,
          },
          { labels: { instance: "lager-api-3" }, state: "ok", value: 0.41 },
        ],
        message: {
          subject: "[Firing] Lager-API Latenz p95 · MouseWerk",
          text: "instance=lager-api-1: max = 1.84",
          webhook: { version: 1 },
        },
      };
    });
    await user.click(await screen.findByRole("button", { name: "Evaluate now" }));
    expect(await screen.findByText("2 series")).toBeTruthy();
    expect(screen.getByText("instance=lager-api-1")).toBeTruthy();
    expect(screen.getByText("becomes Firing after the “for” duration")).toBeTruthy();
    expect(screen.getByText(/Result now: 1 Pending, 1 OK\./)).toBeTruthy();
    expect(screen.getByText("[Firing] Lager-API Latenz p95 · MouseWerk")).toBeTruthy();
  });

  it.each([
    ["with the panel route", true],
    ["on a server without it", false],
  ])("shows the badge on the panel a rule was made from (%s)", async (_, panelsRoute) => {
    forgetPanelsRoute();
    const { server } = open("/dashboards/d1", "viewer", (s) => {
      s.areas.alerting.panelsRoute = panelsRoute;
      const model = emptyModel("Lager");
      model.panels.push({
        id: "p1",
        type: "stat",
        title: "API-Latenz",
        grid: { x: 0, y: 0, w: 12, h: 8 },
        targets: [{ refId: "A", datasourceId: PG_ID, query: { sql: "SELECT 1 AS v" } }],
        transformations: [],
        options: {},
        fieldConfig: {},
      });
      addDashboard(s.areas.dashboards, "d1", model);
      s.areas.alerting.rules = [
        { ...RULE, dashboardId: "d1", panelId: "p1" } as unknown as Record<string, unknown>,
      ];
    });
    expect(await screen.findByRole("button", { name: "Alert: 1 rule firing" })).toBeTruthy();
    const panels = server.calls.filter((call) => call.path.includes("/alerting/panels"));
    const details = server.calls.filter((call) => call.path.endsWith("/alerting/rules/r1"));
    // With the route: one badge request and the rules list, never one request per rule.
    expect(details.length === 0).toBe(panelsRoute);
    expect(panels.length > 0).toBe(true);
    forgetPanelsRoute();
  });

  it("shows the badge on the panel a rule was made from and offers to create one", async () => {
    const { user } = open("/dashboards/d1", "editor", (s) => {
      const model = emptyModel("Lager");
      model.panels.push({
        id: "p1",
        type: "stat",
        title: "API-Latenz",
        grid: { x: 0, y: 0, w: 12, h: 8 },
        targets: [{ refId: "A", datasourceId: PG_ID, query: { sql: "SELECT 1 AS v" } }],
        transformations: [],
        options: {},
        fieldConfig: {},
      });
      addDashboard(s.areas.dashboards, "d1", model);
      s.areas.alerting.rules = [
        { ...RULE, dashboardId: "d1", panelId: "p1" } as unknown as Record<string, unknown>,
      ];
    });
    const badge = await screen.findByRole("button", { name: "Alert: 1 rule firing" });
    await user.click(badge);
    const dialog = await screen.findByRole("dialog", { name: "Alert rules on “API-Latenz”" });
    expect(within(dialog).getByText("Lager-API Latenz p95")).toBeTruthy();
    expect(within(dialog).getByRole("link", { name: "Open rule" })).toBeTruthy();
    // One Close, in the title line: the dialog only shows information.
    const closes = within(dialog).getAllByRole("button", { name: "Close" });
    expect(closes).toHaveLength(1);
    await user.click(closes[0] as HTMLElement);
    await user.click(screen.getByRole("button", { name: /API-Latenz/, expanded: false }));
    expect(
      await screen.findByRole("menuitem", { name: "Create alert rule from “API-Latenz”" }),
    ).toBeTruthy();
  });

  it("silences an instance with a comment", async () => {
    const { user, server } = open("/alerting/silences?create=true", "editor");
    const dialog = await screen.findByRole("dialog", { name: "Silence" });
    await user.type(within(dialog).getByLabelText("Label of condition 1"), "team");
    await user.type(within(dialog).getByLabelText("Value of condition 1"), "lager");
    await user.click(within(dialog).getByRole("button", { name: "Silence" }));
    expect(
      await within(dialog).findByText(t("alerting.reason.alerts.comment_required")),
    ).toBeTruthy();
    await user.type(within(dialog).getByLabelText("Comment (required)"), "Umzug");
    await user.click(within(dialog).getByRole("button", { name: "Silence" }));
    await waitFor(() => expect(server.areas.alerting.silences).toHaveLength(1));
    expect(server.areas.alerting.silences[0]).toMatchObject({
      matchers: [{ label: "team", op: "=", value: "lager" }],
      comment: "Umzug",
    });
    expect(await screen.findByText("team=lager")).toBeTruthy();
  });
});

describe("the bell of the navigation (board Icons.dc.html, new alert)", () => {
  it("rings for a rule that starts firing, never for what fired when the list loaded", () => {
    expect(startedFiring(null, "a b")).toBe(false);
    expect(startedFiring("a", null)).toBe(false);
    expect(startedFiring("", "a")).toBe(true);
    expect(startedFiring("a", "a b")).toBe(true);
    expect(startedFiring("a b", "a")).toBe(false);
    expect(startedFiring("a b", "a b")).toBe(false);
    expect(startedFiring("a", "")).toBe(false);
  });
});
