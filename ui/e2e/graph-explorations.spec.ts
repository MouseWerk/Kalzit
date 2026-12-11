import type { Locator, Page } from "@playwright/test";
import { Api, unique } from "./support/api";
import { t } from "./support/i18n";
import { selectOption } from "./support/select";
import { boltTarget, GRAPH_FIXTURE, serviceAddress } from "./support/services";
import { expect, signInOwner, test } from "./support/test";
import { fillQuery } from "./support/ui";

/*
 * Saved graph explorations (board Graph084, frames 11 to 13) on the shop graph of the graph spec
 * (e2e/fixtures/graph-shop.cypher): Ana placed two orders. An exploration keeps the explorer's
 * steps by the customers' names, so it opens again with the same neighbours, run anew.
 */

/** What Chromium's software WebGL reports while Sigma draws (as in graph.spec.ts). */
const SIGMA_WEBGL_NOTICES = [
  /^warning: \[\.WebGL-0x[0-9a-f]+\]GL Driver Message \(OpenGL, Performance, GL_CLOSE_PATH_NV, High\): GPU stall due to ReadPixels/,
];

test.beforeEach(({ consoleGuard }) => {
  for (const notice of SIGMA_WEBGL_NOTICES) consoleGuard.allow(notice);
});

const STEP_MS = 15_000;
const ANA = "MATCH (c:Customer {name: 'Ana'}) RETURN c";

/** Switches a graph result to its tables, so nodes can be counted and clicked. */
async function showTables(scope: Locator, title: string): Promise<void> {
  const drawing = scope.getByRole("application", { name: title, exact: true });
  const noWebgl = scope.getByText(t("graph.notice.noWebgl"), { exact: true });
  await expect(drawing.or(noWebgl)).toBeVisible({ timeout: STEP_MS });
  if (await drawing.isVisible()) {
    const view = scope.getByRole("group", { name: t("graph.view.label"), exact: true });
    const table = view.getByRole("button", { name: t("graph.view.table"), exact: true });
    await table.click({ timeout: STEP_MS });
    await expect(table).toHaveAttribute("aria-pressed", "true");
  }
}

function nodeTable(scope: Locator, title: string, count: number): Locator {
  return scope.getByRole("table", { name: t("graph.table.nodes", { title, count }), exact: true });
}

/** Ana's step with `count` of her two orders loaded (the saved one loads 1, Explore all). */
function stepOfAna(scope: Locator, count = 1): Locator {
  return scope
    .getByRole("region", { name: t("graph.steps.title"), exact: true })
    .getByRole("button", {
      name: t("graph.steps.stepOf", { name: "Ana", count, total: 2 }),
      exact: true,
    });
}

async function exploreAna(page: Page, sourceId: string, source: string): Promise<Locator> {
  // On its own source: plain `/explore` opens the newest one, maybe another worker's.
  await page.goto(`/explore?source=${sourceId}`, { timeout: STEP_MS });
  await selectOption(
    page.getByLabel(t("explore.datasource")),
    { label: source },
    {
      timeout: STEP_MS,
    },
  );
  await fillQuery(page, ANA);
  await page.getByRole("button", { name: t("explore.run") }).click({ timeout: STEP_MS });
  return page.getByRole("region", { name: t("explore.result") });
}

test.describe("Neo4j explorations", () => {
  test.use({ viewport: { width: 1440, height: 1200 } });

  let sourceName = "";
  let sourceId = "";
  let savedId = "";
  let savedTitle = "";

  test.beforeAll(async () => {
    const address = serviceAddress("KALZIT_E2E_NEO4J");
    sourceName = unique("Shop graph (Neo4j, explorations)");
    const owner = await Api.owner();
    try {
      sourceId = await owner.createSource(
        sourceName,
        "neo4j",
        { ...boltTarget(address), user: GRAPH_FIXTURE.neo4jUser },
        { password: GRAPH_FIXTURE.neo4jPassword },
      );
      // Saved elsewhere: the node's id then is not the one it has now; the name finds it.
      savedTitle = unique("Around Ana");
      savedId = await owner.createAnalysis({
        schemaVersion: 1,
        title: savedTitle,
        timeRange: null,
        targets: [{ refId: "A", datasourceId: sourceId, query: { cypher: ANA } }],
        steps: [],
        visualization: { type: "network", options: { expandLimit: 1 } },
        exploration: {
          datasourceId: sourceId,
          keys: { Customer: "name" },
          nodes: [{ id: "saved-ana", label: "Customer", value: "Ana", caption: "Ana" }],
          steps: [{ node: "saved-ana", limit: 1, direction: "both" }],
          view: { pinned: ["saved-ana"], camera: { x: 0.5, y: 0.5, ratio: 1.5 } },
        },
      });
    } finally {
      await owner.dispose();
    }
  });

  test("an exploration opens with its steps run again, found by their keys", {
    tag: "@smoke",
  }, async ({ page }) => {
    await signInOwner(page);
    await page.goto(`/explore/saved/${savedId}`, { timeout: STEP_MS });
    const main = page.getByRole("main");
    await expect(stepOfAna(main)).toBeVisible({ timeout: STEP_MS });
    const title = savedTitle;
    await showTables(main, title);
    await expect(nodeTable(main, title, 2)).toBeVisible({ timeout: STEP_MS });

    await test.step("the saved list says what kind it is", async () => {
      await page.goto("/explore/saved?explorations=true", { timeout: STEP_MS });
      const row = page.getByRole("row").filter({ hasText: title });
      await expect(row).toContainText(t("analyses.kind.exploration"), { timeout: STEP_MS });
      await expect(row).toContainText(
        t("analyses.list.explorationContent", { nodes: "1", steps: "1", notes: "0" }),
      );
    });
  });

  test("Explore saves what the explorer loaded as an exploration", async ({ page }) => {
    await signInOwner(page);
    const result = await exploreAna(page, sourceId, sourceName);
    const resultTitle = t("explore.result");
    // Explore starts with the explorer off; a click then only selects.
    const explorerSwitch = result.getByRole("button", {
      name: t("graph.explorer.toggle"),
      exact: true,
    });
    await explorerSwitch.click({ timeout: STEP_MS });
    await expect(explorerSwitch).toHaveAttribute("aria-pressed", "true");
    await showTables(result, resultTitle);
    await nodeTable(result, resultTitle, 1)
      .getByRole("button", { name: "Ana", exact: true })
      .click({ timeout: STEP_MS });
    // Explore's click opens the details; their button loads the neighbours.
    await result
      .getByRole("region", { name: t("graph.details", { name: "Ana" }), exact: true })
      .getByRole("button", { name: t("graph.explorer.expand"), exact: true })
      .click({ timeout: STEP_MS });
    await expect(stepOfAna(result, 2)).toBeVisible({ timeout: STEP_MS });

    const title = unique("Ana and her orders");
    await result
      .getByRole("button", { name: t("graphCanvas.exploration.menu.button"), exact: true })
      .click({ timeout: STEP_MS });
    await page
      .getByRole("menuitem", { name: t("graphCanvas.exploration.menu.save"), exact: true })
      .click({ timeout: STEP_MS });
    const dialog = page.getByRole("dialog", { name: t("analyses.save.explorationTitle") });
    await dialog.getByLabel(t("analyses.save.name")).fill(title);
    await dialog
      .getByRole("button", { name: t("analyses.save.submit"), exact: true })
      .click({ timeout: STEP_MS });
    await expect(dialog).toBeHidden({ timeout: STEP_MS });

    await test.step("it opens again with the step loaded", async () => {
      await page.goto("/explore/saved?explorations=true", { timeout: STEP_MS });
      await page.getByRole("link", { name: title, exact: true }).click({ timeout: STEP_MS });
      const main = page.getByRole("main");
      await expect(stepOfAna(main, 2)).toBeVisible({ timeout: STEP_MS });
    });
  });
});
