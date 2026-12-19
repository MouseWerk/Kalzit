import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { translate } from "../../i18n/i18n";
import { overrideSwitch } from "../../lib/switches";
import { installFakeServer, TEST_USER } from "../../test/fakeServer";
import { renderApp } from "../../test/renderApp";
import { PG_ID } from "../datasources/test/fakeDatasources";
import type { HistoryEntry } from "./api";
import { instanceSegments, recentActivity } from "./ruleOverview";
import { FAKE_STATUS_ON } from "./test/fakeAlerting";

const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
  translate("en", key, params ?? {});

const HOUR = 3_600_000;

const RULE = {
  id: "r1",
  name: "Umsatz je Region über Plan",
  description: "Der Umsatz einer Region liegt über dem Wochenplan.",
  runbookUrl: "https://wiki.shop.example/umsatz",
  datasourceId: PG_ID,
  query: { query: { sql: "SELECT ts AS time, amount FROM sales" }, steps: [], variables: {} },
  queryHidden: false,
  dataHidden: false,
  rangeSecs: 600,
  reduce: { shape: "frame", function: "last" },
  condition: { op: "gt", value: 350 },
  intervalSecs: 30,
  forSecs: 0,
  noDataState: "no_data",
  errorState: "error",
  labels: { team: "vertrieb" },
  reminderSecs: 14_400,
  paused: false,
  routing: "direct",
  contactPointIds: ["cp1"],
  dashboardId: null,
  panelId: null,
  version: 4,
  createdBy: "u1",
  createdAt: 0,
  updatedBy: "u1",
  updatedByName: "Mira Okafor",
  updatedAt: Date.now() - 2 * HOUR,
  lastEvaluatedAt: Date.now() - 15_000,
  lastDurationMs: 12,
  lastError: null,
  skippedEvaluations: 0,
  state: "firing",
  instanceCounts: { firing: 1, ok: 1 },
};

function instance(region: string, state: string, stateSince: number, value: number) {
  return {
    fingerprint: `f-${region}`,
    labels: { region },
    state,
    stateSince,
    pendingSince: null,
    lastEvaluatedAt: Date.now(),
    lastValue: value,
    lastError: null,
    lastNotifiedAt: null,
    lastNotifiedState: null,
    silencedBy: [],
  };
}

function entry(patch: Partial<HistoryEntry>): HistoryEntry {
  return {
    id: `h${Math.random()}`,
    ruleId: "r1",
    ruleName: RULE.name,
    fingerprint: "f-west",
    labels: { region: "west" },
    kind: "transition",
    fromState: "ok",
    toState: "firing",
    value: 485.01,
    error: null,
    silenceId: null,
    contactPointId: null,
    event: null,
    attempt: null,
    result: null,
    at: 0,
    ...patch,
  };
}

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
  server.areas.alerting.rules = [RULE as unknown as Record<string, unknown>];
  server.areas.alerting.contactPoints = [
    { id: "cp1", name: "Vertrieb Bereitschaft", kind: "mail", language: "de", details: false },
  ];
  const now = Date.now();
  server.areas.alerting.instances = {
    r1: [
      instance("west", "firing", now - HOUR, 485.01),
      instance("ost", "ok", now - 30 * HOUR, 280.4),
    ],
  };
  server.areas.alerting.history = [
    entry({ id: "h1", at: now - HOUR }) as unknown as Record<string, unknown>,
    entry({
      id: "h2",
      kind: "delivery",
      fromState: null,
      toState: null,
      value: null,
      contactPointId: "cp1",
      event: "firing",
      attempt: 1,
      result: "ok",
      at: now - HOUR + 5_000,
    }) as unknown as Record<string, unknown>,
  ];
  setup?.(server);
  return { server, ...renderApp(path) };
}

beforeEach(() => overrideSwitch("alerting", true));
afterEach(() => window.localStorage.clear());

describe("the parts of a rule's overview (board Redesign089, frame 11)", () => {
  it("draws each instance's states from its changes, or its state since when without one", () => {
    const from = 0;
    const to = 24 * HOUR;
    const segments = instanceSegments(
      [
        entry({ at: 10 * HOUR, fromState: "ok", toState: "pending" }),
        entry({ at: 11 * HOUR, fromState: "pending", toState: "firing" }),
      ],
      [
        { fingerprint: "f-west", state: "firing", stateSince: 11 * HOUR },
        { fingerprint: "f-ost", state: "ok", stateSince: 20 * HOUR },
        { fingerprint: "f-nord", state: "ok", stateSince: -5 * HOUR },
      ],
      from,
      to,
    );
    expect(segments.get("f-west")).toEqual([
      { state: "ok", from: 0, to: 10 * HOUR },
      { state: "pending", from: 10 * HOUR, to: 11 * HOUR },
      { state: "firing", from: 11 * HOUR, to },
    ]);
    // Before its first known state the strip stays empty.
    expect(segments.get("f-ost")).toEqual([{ state: "ok", from: 20 * HOUR, to }]);
    expect(segments.get("f-nord")).toEqual([{ state: "ok", from: 0, to }]);
  });

  it("lists the last changes newest first, each with the deliveries that followed it", () => {
    const sent = (at: number, fingerprint: string | null) =>
      entry({ kind: "delivery", at, fingerprint, fromState: null, toState: null });
    const recent = recentActivity([
      sent(50, "f-west"),
      entry({ id: "a", at: 100 }),
      sent(110, "f-west"),
      entry({ id: "b", at: 200, fingerprint: "f-ost", fromState: "firing", toState: "ok" }),
      sent(210, null),
      sent(220, "f-west"),
    ]);
    expect(
      recent.map((item) => [item.change?.id ?? null, item.deliveries.map((d) => d.at)]),
    ).toEqual([
      ["b", [210]],
      ["a", [110, 220]],
      [null, [50]],
    ]);
    expect(recentActivity([entry({ at: 1 }), entry({ at: 2 }), entry({ at: 3 })], 2)).toHaveLength(
      2,
    );
  });
});

describe("a rule's overview with the alerting switch on (board Redesign089, frame 11, D9)", () => {
  it("shows the rule as a sentence, its instances, what happened, where it goes and its facts", async () => {
    open("/alerting/rules/r1", "editor");
    expect(await screen.findByRole("heading", { level: 1, name: RULE.name })).toBeTruthy();
    expect(screen.getByText(RULE.description)).toBeTruthy();
    const tabs = screen.getByRole("navigation", { name: t("alerting.overview.tabs") });
    expect(
      within(tabs)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual([t("alerting.overview.tab.overview"), t("alerting.overview.tab.history")]);
    expect(
      within(tabs)
        .getByRole("link", { name: t("alerting.overview.tab.overview") })
        .getAttribute("aria-current"),
    ).toBe("page");
    // The two sentences of the rule.
    expect(screen.getByText(/Fires when/).textContent).toMatch(/greater than 350/);

    const instances = await screen.findByRole("region", { name: t("alerting.overview.instances") });
    expect(
      within(instances).getByText(t("alerting.overview.firingOf", { firing: 1, total: 2 }), {
        exact: false,
      }),
    ).toBeTruthy();
    const rows = within(instances).getAllByRole("row");
    // Header, then firing before ok.
    expect(rows).toHaveLength(3);
    expect(within(rows[1] as HTMLElement).getByText("region=west")).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText("485.01")).toBeTruthy();
    expect(
      within(rows[1] as HTMLElement).getByRole("link", { name: "Silence region=west" }),
    ).toBeTruthy();
    // The strip says its states in words.
    await waitFor(() =>
      expect(
        (rows[1] as HTMLElement).querySelector(".state-strip .visually-hidden")?.textContent,
      ).toMatch(/Firing from/),
    );

    const recent = screen.getByRole("region", { name: t("alerting.overview.recent") });
    expect(await within(recent).findByText(/Vertrieb Bereitschaft delivered/)).toBeTruthy();
    expect(
      within(recent)
        .getByRole("link", { name: t("alerting.overview.allHistory") })
        .getAttribute("href"),
    ).toBe("/alerting/rules/r1/history");

    const where = screen.getByRole("region", { name: t("alerting.overview.where") });
    expect(within(where).getByText("Directly to Vertrieb Bereitschaft (Mail).")).toBeTruthy();

    const facts = screen.getByRole("complementary", { name: t("alerting.overview.facts") });
    expect(within(facts).getByText("every 30 seconds over 10 minutes")).toBeTruthy();
    expect(within(facts).getByRole("link", { name: "wiki.shop.example/umsatz" })).toBeTruthy();

    const edit = screen.getByRole("link", { name: t("alerting.overview.edit") });
    expect(edit.getAttribute("href")).toBe("/alerting/rules/r1/edit");
    expect(
      screen.getByRole("link", { name: t("alerting.rules.silence") }).getAttribute("href"),
    ).toBe("/alerting/silences?rule=r1");
  });

  it("hides labels and values from someone who may not read the source", async () => {
    open("/alerting/rules/r1", "viewer", (s) => {
      s.areas.alerting.rules = [{ ...RULE, dataHidden: true, queryHidden: true }];
    });
    const instances = await screen.findByRole("region", { name: t("alerting.overview.instances") });
    expect(within(instances).getAllByText(t("alerting.dataHidden.labels")).length).toBe(2);
    expect(within(instances).getAllByText(t("alerting.dataHidden.value")).length).toBe(2);
    expect(within(instances).queryByText("485.01")).toBeNull();
    expect(screen.getByText(t("alerting.dataHidden.note"))).toBeTruthy();
    // A viewer neither edits nor silences.
    expect(screen.queryByRole("link", { name: t("alerting.overview.edit") })).toBeNull();
    expect(screen.queryByRole("link", { name: t("alerting.rules.silence") })).toBeNull();
  });

  it("sends a viewer from the editor's address to the overview", async () => {
    const { location } = open("/alerting/rules/r1/edit", "viewer");
    await waitFor(() => expect(location().pathname).toBe("/alerting/rules/r1"));
    expect(await screen.findByRole("heading", { level: 1, name: RULE.name })).toBeTruthy();
  });

  it("opens the editor under …/edit for an editor, with the way back to the overview", async () => {
    open("/alerting/rules/r1/edit", "editor");
    expect(await screen.findByRole("heading", { name: t("alerting.editor.q.when") })).toBeTruthy();
    const crumbs = screen.getByRole("navigation", { name: t("shell.breadcrumbs") });
    expect(within(crumbs).getByRole("link", { name: RULE.name }).getAttribute("href")).toBe(
      "/alerting/rules/r1",
    );
  });

  it("shows the rule's history as its own tab, and sends the organization's history there", async () => {
    const { location } = open("/alerting/history?rule=r1&hours=6", "editor");
    await waitFor(() => expect(location().pathname).toBe("/alerting/rules/r1/history"));
    expect(location().search).toEqual({ hours: 6 });
    expect(await screen.findByRole("heading", { level: 1, name: RULE.name })).toBeTruthy();
    // The rule is fixed: no choice of a rule.
    expect(screen.queryByRole("combobox", { name: t("alerting.history.ruleLabel") })).toBeNull();
    expect(
      await screen.findByRole("table", { name: t("alerting.history.tableCaption") }),
    ).toBeTruthy();
  });

  it("says when the rule is gone", async () => {
    open("/alerting/rules/nope", "editor");
    expect(
      await screen.findByRole("heading", { name: t("alerting.editor.notFound") }),
    ).toBeTruthy();
  });
});

describe("with the alerting switch off", () => {
  beforeEach(() => overrideSwitch("alerting", false));

  it("keeps the editor on the rule's address and leads the new ones there", async () => {
    const { location } = open("/alerting/rules/r1/edit", "editor");
    await waitFor(() => expect(location().pathname).toBe("/alerting/rules/r1"));
    expect(await screen.findByRole("button", { name: t("alerting.editor.save") })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: t("alerting.overview.tabs") })).toBeNull();
  });

  it("leads the rule's history tab to the organization's history", async () => {
    const { location } = open("/alerting/rules/r1/history", "editor");
    await waitFor(() => expect(location().pathname).toBe("/alerting/history"));
    expect(location().search).toEqual({ rule: "r1" });
  });
});
