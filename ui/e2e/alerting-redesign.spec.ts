import { join } from "node:path";
import type { Page } from "@playwright/test";
import { Api, fixturesDir, unique } from "./support/api";
import {
  CLOSE_LABELS,
  judgeGlitches,
  measureGlitches,
  WRAP_MAX_ITEMS,
  WRAP_MIN_WIDTH,
  WRAP_SHORT_LABEL,
} from "./support/glitch-rules";
import { t } from "./support/i18n";
import { judge, measureLayout } from "./support/layout-rules";
import { findOverflow } from "./support/overflow";
import { enableSwitches } from "./support/switches";
import { expect, signInOwner, test } from "./support/test";

/**
 * The rebuilt alerting (board Redesign089), behind the alerting switch until the area is done:
 * the tabs in two groups, the rule list with four columns and the rule as a sentence (frame 10,
 * D8), and its states (frame 17); a rule's overview with its history tab and the editor under
 * `/edit` (frame 11, D9, route table 19); the editor with three questions, the chart of the
 * condition and the bar to save (frames 12 and 13, D3, D10 to D12).
 */

let owner: Api;

test.beforeAll(async () => {
  owner = await Api.owner();
});

test.afterAll(async () => {
  await owner.dispose();
});

/** A SQLite source with the fixture data, opted in to alerting. */
async function optedInSource(name: string): Promise<string> {
  const id = await owner.createSqliteSource(name, join(fixturesDir(), "sales.db"));
  const answer = await owner.context.put(`/api/orgs/${owner.orgId}/datasources/${id}/alerting`, {
    data: { enabled: true },
  });
  expect(answer.status()).toBe(200);
  return id;
}

async function createRule(name: string, sourceId: string, forSecs: number): Promise<string> {
  const answer = await owner.context.post(`/api/orgs/${owner.orgId}/alerting/rules`, {
    data: {
      name,
      datasourceId: sourceId,
      query: {
        query: { sql: "SELECT ts AS time, amount FROM sales WHERE $__timeFilter(ts)" },
        steps: [],
        variables: {},
      },
      reduce: { shape: "frame", function: "mean" },
      condition: { op: "gt", value: 400 },
      forSecs,
      labels: { team: "vertrieb" },
    },
  });
  expect(answer.status()).toBe(201);
  return ((await answer.json()) as { id: string }).id;
}

test("the tabs come in two groups and the list has four columns with the rule as a sentence", async ({
  page,
}) => {
  const sourceName = unique("Alerting Liste");
  const sourceId = await optedInSource(sourceName);
  const name = unique("Umsatz West über Ziel");
  await createRule(name, sourceId, 300);
  await enableSwitches(page, "alerting");
  await signInOwner(page);
  await page.goto("/alerting");

  await expect(page.getByText(t("alerting.rules.leadRedesign"))).toBeVisible();
  // Daily first, then after the divider the setup of the delivery (D8).
  const tabs = page.getByRole("navigation", { name: t("alerting.tabs") }).getByRole("link");
  await expect(tabs).toHaveText([
    new RegExp(`^${t("alerting.tab.rules")}`),
    new RegExp(`^${t("alerting.tab.silences")}`),
    new RegExp(`^${t("alerting.tab.history")}`),
    new RegExp(`^${t("alerting.tab.contactPoints")}`),
    new RegExp(`^${t("alerting.tab.policies")}`),
  ]);
  // "Stummschalten" is no longer in the page header.
  await expect(page.getByRole("link", { name: t("alerting.silences.add") })).toHaveCount(0);

  await page.getByRole("searchbox", { name: t("alerting.rules.search") }).fill(name);
  const table = page.getByRole("table");
  await expect(table.getByRole("columnheader")).toHaveText([
    t("alerting.rules.column.expand"),
    t("alerting.rules.column.state"),
    t("alerting.rules.column.rule"),
    t("alerting.list.col.since"),
    t("alerting.list.col.checked"),
    t("alerting.rules.column.actions"),
  ]);
  const row = page.getByRole("row").filter({ has: page.getByRole("link", { name }) });
  const what = t("alerting.list.frame", { fn: t("alerting.list.fn.mean") });
  const condition = t("alerting.sentence.op.gt", { value: "400" });
  const sentence = t("alerting.list.ruleFor", {
    what,
    condition,
    for: t("alerting.duration.minutes", { count: 5 }),
  });
  await expect(row).toContainText(`${sentence} · ${sourceName}`);

  // The filters are one choice among tags; one that matches nothing leaves a way back.
  await page.getByRole("button", { name: new RegExp(`^${t("alerting.state.paused")}`) }).click();
  await expect(page).toHaveURL(/state=paused/);
  await expect(page.getByText(t("alerting.rules.noMatch"))).toBeVisible();
  await page.getByRole("button", { name: t("alerting.list.reset") }).click();
  await expect(page).not.toHaveURL(/state=/);
  await expect(page.getByRole("searchbox", { name: t("alerting.rules.search") })).toHaveValue("");
  await expect(page.getByRole("link", { name })).toBeVisible();
});

test("a viewer reads the list with a note and no actions to change", async ({ pageAs }) => {
  const sourceId = await optedInSource(unique("Alerting Betrachter"));
  const name = unique("Umsatz Betrachter");
  await createRule(name, sourceId, 0);
  const viewer = await owner.createMember(unique("Vera Liste"), "viewer");
  const page = await pageAs(viewer.email, viewer.password);
  await enableSwitches(page, "alerting");
  await page.goto("/alerting");
  await expect(page.getByText(t("alerting.list.readOnly"))).toBeVisible();
  await expect(page.getByRole("link", { name: t("alerting.rules.add") })).toHaveCount(0);
  await page.getByRole("searchbox", { name: t("alerting.rules.search") }).fill(name);
  await expect(page.getByRole("link", { name })).toBeVisible();
});

test("without rules the list shows the first steps with their state", async ({ page }) => {
  await optedInSource(unique("Alerting Erste Schritte"));
  // The shared server has rules of other tests; this organization's list answers empty.
  await page.route(/\/api\/orgs\/[^/]+\/alerting\/rules(\?|$)/, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { items: [], nextCursor: null } })
      : route.fallback(),
  );
  await enableSwitches(page, "alerting");
  await signInOwner(page);
  await page.goto("/alerting");
  const steps = page.getByRole("list", { name: t("alerting.list.firstSteps") });
  await expect(page.getByRole("heading", { name: t("alerting.empty.title") })).toBeVisible();
  await expect(steps.getByRole("listitem")).toHaveCount(3);
  await expect(steps.getByRole("listitem").first()).toContainText(t("alerting.list.stepDone"));
  const [before, after] = t("alerting.list.stepsDone", { done: "#" }).split("#");
  await expect(page.getByText(new RegExp(`^${before}[12]${after}$`))).toBeVisible();
  await expect(steps.getByRole("link", { name: t("alerting.rules.add") })).toBeVisible();
});

test("a list that does not load says so and offers a retry", async ({ page, consoleGuard }) => {
  // The refusal itself, which the browser logs as a failed resource.
  consoleGuard.allow(/status of 500 .*\/alerting\/rules/);
  await page.route(/\/api\/orgs\/[^/]+\/alerting\/rules(\?|$)/, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ status: 500, json: { error: { code: "internal", message: "internal" } } })
      : route.fallback(),
  );
  await enableSwitches(page, "alerting");
  await signInOwner(page);
  await page.goto("/alerting");
  await expect(page.getByRole("heading", { name: t("alerting.list.loadFailed") })).toBeVisible();
  await expect(page.getByRole("button", { name: t("common.retry") })).toBeVisible();
});

test("without the switch the rule list stays as it was", async ({ page }) => {
  await signInOwner(page);
  await page.goto("/alerting");
  await expect(page.getByRole("heading", { level: 1, name: t("alerting.title") })).toBeVisible();
  await expect(page.getByText(t("alerting.rules.lead"))).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: t("alerting.list.col.checked") }),
  ).toHaveCount(0);
});

/**
 * The rule's answer with two instances of long labels, one firing since an hour: the server
 * evaluates on its own clock, so the overview's instances, strips and counts are set here.
 */
async function withInstances(page: Page, ruleId: string): Promise<void> {
  await page.route(new RegExp(`/api/orgs/[^/]+/alerting/rules/${ruleId}$`), async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const answer = await route.fetch();
    const rule = (await answer.json()) as Record<string, unknown>;
    const now = Date.now();
    const instance = (region: string, state: string, value: number) => ({
      fingerprint: `f-${region}`,
      labels: { region, filiale: `${region}-hauptbahnhof-nord-erdgeschoss-kasse-7` },
      state,
      stateSince: now - 3_600_000,
      pendingSince: null,
      lastEvaluatedAt: now - 10_000,
      lastValue: value,
      lastError: null,
      lastNotifiedAt: null,
      lastNotifiedState: null,
      silencedBy: [],
    });
    await route.fulfill({
      response: answer,
      json: {
        ...rule,
        state: "firing",
        stateSince: now - 3_600_000,
        instanceCounts: { firing: 1, ok: 1 },
        instances: [instance("west", "firing", 485.01), instance("ost", "ok", 280.4)],
      },
    });
  });
}

test("a rule opens to its overview, with its history as a tab and the editor under /edit", async ({
  page,
}) => {
  const sourceName = unique("Alerting Übersicht");
  const sourceId = await optedInSource(sourceName);
  const name = unique("Umsatz je Region über Plan");
  const ruleId = await createRule(name, sourceId, 300);
  await withInstances(page, ruleId);
  await enableSwitches(page, "alerting");
  await signInOwner(page);
  await page.goto("/alerting");
  await page.getByRole("searchbox", { name: t("alerting.rules.search") }).fill(name);
  await page.getByRole("link", { name }).click();

  await expect(page).toHaveURL(new RegExp(`/alerting/rules/${ruleId}$`));
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  const tabs = page.getByRole("navigation", { name: t("alerting.overview.tabs") });
  await expect(tabs.getByRole("link")).toHaveText([
    t("alerting.overview.tab.overview"),
    t("alerting.overview.tab.history"),
  ]);
  // The rule as two sentences: when it fires, and how it is checked, with the source.
  await expect(page.getByText(sourceName, { exact: false }).first()).toBeVisible();
  const instances = page.getByRole("region", { name: t("alerting.overview.instances") });
  await expect(instances.getByRole("row")).toHaveCount(3);
  await expect(instances.getByText("485.01")).toBeVisible();
  await expect(
    instances.getByText(t("alerting.overview.firingOf", { firing: 1, total: 2 }), {
      exact: false,
    }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: t("alerting.overview.recent") })).toBeVisible();
  await expect(page.getByRole("region", { name: t("alerting.overview.where") })).toBeVisible();
  await expect(
    page.getByRole("complementary", { name: t("alerting.overview.facts") }),
  ).toContainText(sourceName);

  await tabs.getByRole("link", { name: t("alerting.overview.tab.history") }).click();
  await expect(page).toHaveURL(new RegExp(`/alerting/rules/${ruleId}/history$`));
  await expect(page.getByRole("combobox", { name: t("alerting.history.ruleLabel") })).toHaveCount(
    0,
  );
  // The organization's history on one rule leads to the rule's tab.
  await page.goto(`/alerting/history?rule=${ruleId}`);
  await expect(page).toHaveURL(new RegExp(`/alerting/rules/${ruleId}/history$`));

  await page.goto(`/alerting/rules/${ruleId}`);
  await page.getByRole("link", { name: t("alerting.overview.edit") }).click();
  await expect(page).toHaveURL(new RegExp(`/alerting/rules/${ruleId}/edit$`));
  await expect(page.getByRole("heading", { name: t("alerting.editor.q.when") })).toBeVisible();
});

test("a viewer reads the overview without edit and is led there from the editor's address", async ({
  pageAs,
}) => {
  const sourceId = await optedInSource(unique("Alerting Übersicht Betrachter"));
  const name = unique("Umsatz Übersicht Betrachter");
  const ruleId = await createRule(name, sourceId, 0);
  const viewer = await owner.createMember(unique("Vera Übersicht"), "viewer");
  const page = await pageAs(viewer.email, viewer.password);
  await enableSwitches(page, "alerting");
  await page.goto(`/alerting/rules/${ruleId}/edit`);
  await expect(page).toHaveURL(new RegExp(`/alerting/rules/${ruleId}$`));
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByRole("link", { name: t("alerting.overview.edit") })).toHaveCount(0);
  await expect(page.getByRole("link", { name: t("alerting.rules.silence") })).toHaveCount(0);
});

test("without the switch a rule's address keeps the editor and the new ones lead back", async ({
  page,
}) => {
  const sourceId = await optedInSource(unique("Alerting ohne Schalter"));
  const ruleId = await createRule(unique("Umsatz ohne Schalter"), sourceId, 0);
  await signInOwner(page);
  await page.goto(`/alerting/rules/${ruleId}/edit`);
  await expect(page).toHaveURL(new RegExp(`/alerting/rules/${ruleId}$`));
  await expect(page.getByRole("button", { name: t("alerting.editor.save") })).toBeVisible();
  await page.goto(`/alerting/rules/${ruleId}/history`);
  await expect(page).toHaveURL(new RegExp(`/alerting/history\\?rule=${ruleId}$`));
});

/**
 * The new screens at a phone's width (phone gate rules of #712): nothing runs past the window,
 * and the layout and glitch rules find nothing on them.
 */
async function expectPhoneClean(page: Page, width: number): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const overflow = await findOverflow(page);
  expect(overflow.offenders, `overflow at ${width} px`).toEqual([]);
  expect(judge(await page.evaluate(measureLayout)), `layout rules at ${width} px`).toEqual([]);
  const glitches = judgeGlitches(
    await page.evaluate(measureGlitches, {
      width,
      closeLabels: CLOSE_LABELS,
      volatile: ".help-tip",
      wrapMinWidth: WRAP_MIN_WIDTH,
      wrapMaxItems: WRAP_MAX_ITEMS,
      wrapShortLabel: WRAP_SHORT_LABEL,
    }),
  );
  expect(glitches, `glitch rules at ${width} px`).toEqual([]);
}

for (const width of [360, 390]) {
  test.describe(`a rule's overview at ${width} px`, () => {
    test.use({ viewport: { width, height: 800 }, reducedMotion: "reduce" });

    test("fits the phone on both tabs", async ({ page }) => {
      const sourceId = await optedInSource(unique("Alerting Telefon"));
      const ruleId = await createRule(unique("Umsatz je Region über Plan, Telefon"), sourceId, 300);
      await withInstances(page, ruleId);
      await enableSwitches(page, "alerting");
      await signInOwner(page);
      await page.goto(`/alerting/rules/${ruleId}`);
      await expect(page.getByText("485.01")).toBeVisible();
      await page.waitForLoadState("networkidle").catch(() => undefined);
      await expectPhoneClean(page, width);
      await page.goto(`/alerting/rules/${ruleId}/history`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.waitForLoadState("networkidle").catch(() => undefined);
      await expectPhoneClean(page, width);
    });
  });
}

test("the editor asks three questions and saves through the bar at the lower edge", async ({
  page,
}) => {
  const sourceId = await optedInSource(unique("Alerting Editor"));
  const name = unique("Umsatz West, Mittel über Ziel");
  const ruleId = await createRule(name, sourceId, 300);
  await enableSwitches(page, "alerting");
  await signInOwner(page);
  await page.goto(`/alerting/rules/${ruleId}/edit`);

  for (const question of ["q.when", "q.often", "q.where"] as const) {
    await expect(
      page.getByRole("heading", { name: t(`alerting.editor.${question}`) }),
    ).toBeVisible();
  }
  const when = page.getByRole("region", { name: t("alerting.editor.q.when") });
  await expect(when.getByRole("listitem")).toHaveCount(3);
  await expect(when).toContainText(
    t("alerting.editor.yields", { what: t("alerting.editor.shapeWord.frame") }),
  );
  await expect(page.getByLabel(t("alerting.editor.notifyAfter"))).toBeVisible();
  const bar = page.getByRole("region", { name: t("common.saveBar.label") });
  await expect(bar).toHaveCount(0);

  // The chart of the condition comes with "Jetzt auswerten" (D12).
  await expect(page.getByText(t("alerting.editor.chart.before"))).toBeVisible();
  await page.getByRole("button", { name: t("alerting.preview.run") }).click();
  await expect(page.locator(".rule-chart figcaption")).toContainText(
    t("alerting.editor.chart.caption"),
  );

  const limit = page.getByLabel(t("alerting.editor.threshold"));
  await limit.fill("450");
  await expect(bar).toContainText(
    t("common.saveBar.one", { fields: t("alerting.editor.step.condition") }),
  );
  await expect(page.locator(".rule-editor__sentence")).toContainText(
    t("alerting.sentence.op.gt", { value: "450" }),
  );

  // Leaving asks first; staying keeps the change.
  await page
    .getByRole("navigation", { name: t("shell.breadcrumbs") })
    .getByRole("link", { name })
    .click();
  const leave = page.getByRole("dialog");
  await expect(leave).toBeVisible();
  await leave.getByRole("button", { name: t("common.dialog.cancel") }).click();
  await expect(page).toHaveURL(new RegExp(`/alerting/rules/${ruleId}/edit$`));

  await bar.getByRole("button", { name: t("common.saveBar.save") }).click();
  await expect(bar).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel(t("alerting.editor.threshold"))).toHaveValue("450");
});

test("a new rule has the bar from the start with “Regel anlegen”", async ({ page }) => {
  await optedInSource(unique("Alerting Neue Regel"));
  await enableSwitches(page, "alerting");
  await signInOwner(page);
  await page.goto("/alerting/rules/new");
  const bar = page.getByRole("region", { name: t("common.saveBar.label") });
  await expect(bar.getByRole("button", { name: t("alerting.editor.create") })).toBeVisible();
  await expect(page.getByRole("switch", { name: t("alerting.editor.active") })).toHaveCount(0);
});

for (const width of [360, 390]) {
  test.describe(`the rule editor at ${width} px`, () => {
    test.use({ viewport: { width, height: 800 }, reducedMotion: "reduce" });

    test("fits the phone, with and without the bar to save", async ({ page }) => {
      const sourceId = await optedInSource(unique("Alerting Editor Telefon"));
      const ruleId = await createRule(
        unique("Umsatz West, Mittel über Ziel, Telefon"),
        sourceId,
        300,
      );
      await enableSwitches(page, "alerting");
      await signInOwner(page);
      await page.goto(`/alerting/rules/${ruleId}/edit`);
      await expect(page.getByRole("heading", { name: t("alerting.editor.q.when") })).toBeVisible();
      await page.waitForLoadState("networkidle").catch(() => undefined);
      await expectPhoneClean(page, width);
      await page.getByLabel(t("alerting.editor.threshold")).fill("450");
      await expect(page.getByRole("region", { name: t("common.saveBar.label") })).toBeVisible();
      await expectPhoneClean(page, width);
    });
  });
}
