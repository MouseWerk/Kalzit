import type { Page } from "@playwright/test";
import { Api, unique } from "./api";
import { readGuardSeed } from "./guard-server";
import { t } from "./i18n";
import { BINARY as PLUGIN_BINARY, publisherKey, testPluginPackage } from "./plugin";
import { expect, signInOwner, type World } from "./test";
import { startEditing } from "./ui";

/**
 * The opened states the glitch rules check beyond the pages of the sweep (glitch-rules.spec.ts):
 * the ones a person opens and the generic trigger walk does not reach, the ones where the owner
 * found a glitch by eye (the Add pane's search, the graph canvas' "Most important nodes" and its
 * pane), and the graph canvas with its tools. Every page of the sweep also gets its menus,
 * pickers and popovers opened one by one (`TRIGGERS` in the spec).
 */
export interface GlitchState {
  name: string;
  /** In the fast gate (@smoke) besides the full suite. */
  smoke?: boolean;
  /** Needs the test plugin (KALZIT_E2E_PLUGIN_BINARY): the graph comes from it. */
  plugin?: boolean;
  /** Opens the state on a signed-in page (owner, English). */
  open: (page: Page, world: World) => Promise<void>;
}

const STEP_MS = 30_000;
const GRAPH_TITLE = "Network";

/**
 * A dashboard with one graph panel whose graph comes from the test plugin (no database), made by
 * the guard seed (guard.setup.ts) once for the run: the plugin, its trusted key and its source
 * are server-wide, and the plugin pages the guard specs measure show them.
 */
export async function graphDashboard(title: string = GRAPH_TITLE): Promise<string> {
  const id = "dev.e2etest.glitchgraph";
  const owner = await Api.owner();
  try {
    const key = publisherKey();
    const trusted = await owner.context.post("/api/admin/plugin-keys", {
      data: { name: unique("Glitch rules publisher"), publicKey: key.publicKey },
    });
    expect(trusted.ok(), await trusted.text()).toBe(true);
    const host = (await (await owner.context.get("/api/admin/plugin-host")).json()) as {
      landlockAvailable?: boolean;
    };
    // As in graph.spec.ts, plugins.spec.ts and context-menus.spec.ts: the trusted key and the
    // host switch stay for the run (the plugin's process starts with the first query, later),
    // on a server that exists only for this run.
    if (process.platform === "linux" && host.landlockAvailable === false) {
      await owner.context.patch("/api/admin/plugin-host", { data: { allowWithoutLandlock: true } });
    }
    const installed = await owner.context.post("/api/admin/plugins", {
      headers: { "Content-Type": "application/zip" },
      data: testPluginPackage({ id, name: "E2E glitch graph" }, key),
    });
    expect(installed.ok(), await installed.text()).toBe(true);
    for (const [step, data] of [
      ["approve", { version: "1.0.0" }],
      ["enable", undefined],
    ] as const) {
      const answer = await owner.context.post(
        `/api/admin/plugins/${id}/${step}`,
        data === undefined ? {} : { data },
      );
      expect(answer.ok(), await answer.text()).toBe(true);
    }
    const sourceId = await owner.createSource(unique("Graph (plugin, glitch rules)"), id, {
      host: "graph.example.test",
    });
    return await owner.createDashboard({
      schemaVersion: 1,
      title: unique("Glitch rules graph"),
      timeRange: { from: "now-6h", to: "now" },
      panels: [
        {
          id: "g",
          type: "network",
          title,
          grid: { x: 0, y: 0, w: 24, h: 24 },
          targets: [{ refId: "A", datasourceId: sourceId, query: { do: "graph" } }],
        },
      ],
    });
  } finally {
    await owner.dispose();
  }
}

/** Opens the guard seed's graph dashboard and waits for the drawing. */
async function openGraph(page: Page): Promise<void> {
  const id = readGuardSeed().graphDashboardId;
  if (id === null) {
    throw new Error("the guard seed made no graph dashboard: the test plugin was not built");
  }
  await page.goto(`/dashboards/${id}`, { timeout: STEP_MS });
  const panel = page.getByRole("article", { name: GRAPH_TITLE, exact: true });
  const drawing = panel.getByRole("application", { name: GRAPH_TITLE, exact: true });
  const noWebgl = panel.getByText(t("graph.notice.noWebgl"), { exact: true });
  // The plugin's process starts with the first query.
  await expect(drawing.or(noWebgl)).toBeVisible({ timeout: STEP_MS });
  if (await noWebgl.isVisible()) {
    throw new Error("this browser cannot draw graphs: the graph states need WebGL");
  }
}

export const GLITCH_STATES: readonly GlitchState[] = [
  {
    name: "dashboard add pane",
    smoke: true,
    open: async (page, world) => {
      await page.goto(`/dashboards/${world.dashboardId}`);
      await expect(page.getByRole("heading", { name: world.dashboardTitle })).toBeVisible();
      // Opened again at the next width, the dashboard may still be in edit mode.
      if (!(await page.getByRole("button", { name: t("dashboards.save") }).isVisible())) {
        await startEditing(page);
      }
      const add = page.getByRole("button", { name: t("toolbar.add"), exact: true }).first();
      if (await add.isVisible()) {
        await add.click({ timeout: 10_000 });
        await expect(page.getByRole("dialog", { name: t("toolbar.add") })).toBeVisible();
        return;
      }
      // On a phone Add is a group of the toolbar's overflow menu (DashboardToolbar, decision D7
      // of the phone audit): the menu open on it is the phone's Add pane.
      await page
        .getByRole("button", { name: t("toolbar.more"), exact: true })
        .first()
        .click({ timeout: 10_000 });
      await expect(
        page.getByRole("menuitem", { name: t("dashboards.addPanel"), exact: true }),
      ).toBeVisible();
    },
  },
  {
    name: "graph canvas",
    plugin: true,
    open: async (page) => {
      await openGraph(page);
    },
  },
  {
    name: "graph most important nodes",
    smoke: true,
    plugin: true,
    open: async (page) => {
      await openGraph(page);
      const panel = page.getByRole("article", { name: GRAPH_TITLE, exact: true });
      await panel
        .getByRole("group", { name: t("graphCanvas.quick.bar"), exact: true })
        .getByRole("button", { name: t("graphCanvas.quick.top") })
        .click({ timeout: STEP_MS });
      await expect(
        panel.getByRole("region", { name: t("graphCanvas.quick.top"), exact: true }),
      ).toBeVisible({ timeout: STEP_MS });
    },
  },
  {
    name: "command palette",
    open: async (page) => {
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      await page.keyboard.press("ControlOrMeta+k");
      await expect(page.getByRole("dialog").first()).toBeVisible();
    },
  },
];

export { PLUGIN_BINARY, signInOwner };
