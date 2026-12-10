import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AREA_LOADERS, DEFERRED_AREAS } from "./deferred";
import {
  catalogs,
  forgetAreas,
  loadAllLanguages,
  loadArea,
  loadLanguage,
  setLanguage,
  translate,
} from "./i18n";

/**
 * The areas whose texts load with their pages (deferred.ts). The setup loads every area before
 * a test runs, as it loads both languages; these tests take that away again and load them the
 * way a page does, and one reads the sources, since loaded texts would hide a key used where
 * its area has not been asked for.
 */

const SRC = resolve(import.meta.dirname, "..");

/** German as a fresh page has it: not loaded, and no area asked for yet. */
function startOver(): void {
  delete catalogs.de;
  forgetAreas();
}

/** A loader that answers when the test says so. */
function held<T>(value: () => T) {
  let release = () => {};
  const gate = new Promise<void>((done) => {
    release = done;
  });
  return { load: () => gate.then(value), release };
}

afterEach(async () => {
  vi.restoreAllMocks();
  setLanguage("en");
  await loadAllLanguages();
  await Promise.all(DEFERRED_AREAS.map(loadArea));
});

describe("areas that load with their pages", () => {
  it("joins a language that is still on its way, so no page shows raw keys", async () => {
    const texts = await AREA_LOADERS.sharing.de();
    startOver();
    // The area's chunk arrives late: long after the language began to load.
    const chunk = held(() => texts);
    vi.spyOn(AREA_LOADERS.sharing, "de").mockImplementation(chunk.load);
    const language = loadLanguage("de");
    // A page asks for its area while the language is on its way.
    const area = loadArea("sharing");
    chunk.release();
    await Promise.all([language, area]);
    expect(catalogs.de?.["sharing.copy"]).toBe("Kopieren");
    expect(translate("de", "sharing.copy")).toBe("Kopieren");
  });

  it("joins a language whose load began before the area was asked for", async () => {
    startOver();
    const language = loadLanguage("de");
    await language;
    // Loaded without the area; the page that needs it asks now.
    expect(catalogs.de?.["sharing.copy"]).toBeUndefined();
    await loadArea("sharing");
    expect(catalogs.de?.["sharing.copy"]).toBe("Kopieren");
    // And the other area stays out until a page of it is opened.
    expect(catalogs.de?.["provisioning.open"]).toBeUndefined();
  });

  it("comes along when the language is switched later", async () => {
    startOver();
    // Only English is loaded when the page opens; German follows with the switch.
    await loadArea("sharing");
    expect(catalogs.de).toBeUndefined();
    setLanguage("de");
    await loadLanguage("de");
    expect(translate("de", "sharing.copy")).toBe("Kopieren");
    expect(translate("en", "sharing.copy")).toBe("Copy");
  });

  it("reports a chunk that fails to who asked, keeps the language, and can be tried again", async () => {
    startOver();
    const failing = vi
      .spyOn(AREA_LOADERS.sharing, "de")
      .mockRejectedValueOnce(new Error("chunk gone"))
      .mockRejectedValueOnce(new Error("chunk gone"));
    // The language loads although one of its areas did not.
    const asked = loadArea("sharing");
    const german = await loadLanguage("de");
    await asked;
    expect(german["common.retry"]).toBe("Erneut versuchen");
    // The page that needs the area hears of the failure.
    await expect(loadArea("sharing")).rejects.toThrow("chunk gone");
    expect(catalogs.de?.["sharing.copy"]).toBeUndefined();
    // The next attempt fetches again.
    failing.mockRestore();
    await loadArea("sharing");
    expect(catalogs.de?.["sharing.copy"]).toBe("Kopieren");
  });
});

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("keys of a deferred area", () => {
  /**
   * The modules that may use an area's keys, one by one. Each is reached only through the area's
   * gate (`loadArea("<area>").then(() => import(...))`) or from another module of this list, so
   * its texts are there before it draws. A new module of an area is added here, or it may not
   * use the area's keys.
   */
  const GATED: Record<(typeof DEFERRED_AREAS)[number], readonly string[]> = {
    sharing: [
      "features/sharing/ShareDialog.tsx",
      "features/sharing/ShareDialogs.tsx",
      "features/sharing/SharesList.tsx",
      "features/sharing/SharesPage.tsx",
      "features/sharing/PublicPages.tsx",
      "features/sharing/SnapshotPage.tsx",
      "features/sharing/SharedBoard.tsx",
      "features/sharing/limits.ts",
      "features/sharing/model.ts",
      // Sharing an exploration (board Graph084, frames 14 and 15): the dialog behind the graph
      // panel's gate for both areas, the pages for visitors behind the route's.
      "features/sharing/ExplorationShareDialog.tsx",
      "features/sharing/PublicExploration.tsx",
    ],
    provisioning: [
      "features/provisioning/ManagedBadge.tsx",
      "features/provisioning/ProvisioningPage.tsx",
      "features/provisioning/GrafanaImportPage.tsx",
      "features/provisioning/ImportReport.tsx",
    ],
    reports: [
      "features/reports/ReportsPage.tsx",
      "features/reports/ReportEditorPage.tsx",
      "features/reports/ReportRunsPage.tsx",
      "features/reports/PreviewDialog.tsx",
      "features/reports/RecipientsField.tsx",
      "features/reports/shared.tsx",
      "features/reports/model.ts",
      "features/reports/reasons.ts",
    ],
    traces: [
      "panels/trace/TracePanel.tsx",
      "panels/trace/TraceList.tsx",
      "panels/trace/Waterfall.tsx",
      "panels/trace/SpanDetail.tsx",
      "features/datasources/editors/TraceQueryEditor.tsx",
      "analysis/TraceStepForm.tsx",
    ],
    serverAdmin: [
      "features/settings/CorsSection.tsx",
      "features/settings/RegistrationSection.tsx",
      "features/admin/org/Registrations.tsx",
      "auth/RegisterPage.tsx",
      "features/settings/BackupsSection.tsx",
      // The Audit-Log (org, server and a server's org page) and the token expiry's date field.
      "features/admin/org/AuditPage.tsx",
      "features/admin/server/ServerAuditPage.tsx",
      "features/admin/components/AuditLog.tsx",
      "features/admin/components/auditDetails.ts",
      "features/admin/components/DateField.tsx",
      "features/admin/org/ServiceAccountsPage.tsx",
    ],
    apps: [
      "features/plugins/apps/AppPage.tsx",
      "features/plugins/apps/OrgAppsSection.tsx",
      "features/plugins/apps/PluginAppCard.tsx",
      "features/plugins/apps/parts.tsx",
    ],
    // The graph panels and the rule code of tables load behind the gate (network, hierarchy and
    // table panels).
    graphStyle: [
      "panels/graph/GraphPanels.tsx",
      "panels/graph/GraphPanel.tsx",
      "panels/graph/GraphPanelBody.tsx",
      "panels/graph/GraphPanelParts.tsx",
      // The path panel's options take the variable options of the graph editor.
      "panels/path/PathPanel.tsx",
      "panels/graph/GraphEditor.tsx",
      "panels/graph/GraphToolbar.tsx",
      "panels/graph/style/describe.ts",
      "panels/graph/style/IconPicker.tsx",
      "panels/graph/style/StyleEditor.tsx",
      "panels/graph/style/StyleLegend.tsx",
      "panels/graph/style/StyleSection.tsx",
      "panels/graph/style/StyleSheet.tsx",
      "panels/graph/style/tableStyle.tsx",
      "panels/graph/style/usePanelStyle.tsx",
    ],
    // The graph panels' canvas: behind the same gates as the style rules (network, hierarchy and
    // path panels), which load both areas.
    graphCanvas: [
      "panels/graph/GraphPanels.tsx",
      "panels/graph/GraphPanel.tsx",
      "panels/graph/GraphPanelBody.tsx",
      "panels/graph/GraphPanelParts.tsx",
      "panels/path/PathPanel.tsx",
      "panels/graph/GraphEditor.tsx",
      "panels/graph/GraphTable.tsx",
      "panels/graph/style/usePanelStyle.tsx",
      "panels/graph/canvas/CanvasParts.tsx",
      "panels/graph/canvas/EdgeSheet.tsx",
      "panels/graph/canvas/InfoCard.tsx",
      "panels/graph/canvas/InfoCardOptions.tsx",
      "panels/graph/canvas/Minimap.tsx",
      "panels/graph/canvas/SearchBox.tsx",
      "panels/graph/canvas/ToolStrip.tsx",
      "panels/graph/canvas/RowTools.tsx",
      "panels/graph/canvas/QuickActions.tsx",
      // The layouts' menu, notes and guides (their texts moved here from the main catalog).
      "panels/graph/layouts/LayoutMenu.tsx",
      "panels/graph/layouts/LayoutNotes.tsx",
      "panels/graph/layouts/GuideLayer.tsx",
      "panels/graph/GraphToolbar.tsx",
      // The filter bar (board Graph084, frames 8 to 10).
      "panels/graph/filters/FilterBar.tsx",
      "panels/graph/filters/FilterHelp.tsx",
      "panels/graph/filters/describe.ts",
      // The time bar (board Graph084, frames 2 to 7).
      "panels/graph/timebar/ReadAsTime.tsx",
      "panels/graph/timebar/TimeBar.tsx",
      "panels/graph/timebar/TimeHelp.tsx",
      "panels/graph/timebar/TimeTip.tsx",
      "panels/graph/timebar/pieces.ts",
      // Node actions (their editor, list and missing values) and the interplay's marks.
      "panels/graph/ActionViews.tsx",
      "panels/graph/NodeSheet.tsx",
      // Saved explorations (board Graph084, frames 11 to 17): menu, notices, notes, snapshot,
      // difference and the save dialog's key table.
      "panels/graph/exploration/ExplorationParts.tsx",
      "panels/graph/exploration/SaveKeys.tsx",
      "panels/graph/exploration/pieces.ts",
      "panels/graph/exploration/errors.ts",
      "features/sharing/ExplorationShareDialog.tsx",
      // Large results (board Graph087): the reading card and the held result's groups.
      "panels/graph/held/ReadingCard.tsx",
      "panels/graph/held/HeldGraphPanel.tsx",
      // Its cards (levels, filters, time, export) and the Inspect section (frames 16 and 17).
      "panels/graph/held/HeldTools.tsx",
      "panels/graph/held/HeldInspect.tsx",
    ],
    graphSteps: [
      "analysis/graphCatalog.ts",
      "analysis/AlgoStepForm.tsx",
      "analysis/AlgoOutcome.tsx",
    ],
    handbook: [
      "handbook/HandbookPage.tsx",
      "handbook/HandbookSearch.tsx",
      "handbook/Article.tsx",
      // The release notes on the About page share the handbook's texts.
      "features/settings/releaseNotes/ReleaseNotes.tsx",
    ],
    map: [
      "panels/map/MapPanel.tsx",
      "panels/map/MapEditor.tsx",
      // The map under a graph laid out as "Karte" (behind the graph panel's guides).
      "panels/map/MapBackdrop.tsx",
      // Verwaltung > Karte, the source of the map images.
      "features/settings/MapSection.tsx",
    ],
    graphPatterns: [
      "features/graphPatterns/PatternBuilder.tsx",
      "features/graphPatterns/PatternDrawing.tsx",
      "features/graphPatterns/ElementPanel.tsx",
      "features/graphPatterns/PasteValuesDialog.tsx",
      "features/graphPatterns/GraphSchemaView.tsx",
      "features/graphPatterns/PlanView.tsx",
      "features/graphPatterns/TemplateInputs.tsx",
      "features/graphPatterns/SavedTemplates.tsx",
      "features/graphPatterns/sentence.ts",
    ],
    interplay: ["panels/interplay/InterplayEditor.tsx"],
    // Jira's query and annotation forms and the contact point's form.
    jira: [
      "features/datasources/editors/JiraQueryEditor.tsx",
      "features/datasources/editors/JiraAnnotationEditor.tsx",
      "features/alerting/JiraContactForm.tsx",
    ],
    // The leave and conflict dialogs of a panel edited from the normal view.
    panelSave: ["features/dashboards/PanelSaveDialogs.tsx"],
    // The variables' dependencies tab.
    dependencies: ["features/dashboards/VariableDependencies.tsx"],
  };

  /**
   * The ways into each area (`loadArea("<area>").then(() => import(...))`), counted exactly: a
   * new one is added here, and one that went away is noticed.
   */
  const GATES: Record<(typeof DEFERRED_AREAS)[number], number> = {
    // With an exploration's share dialog and its two pages for visitors (Graph084, 14 and 15).
    sharing: 10,
    provisioning: 5,
    reports: 4,
    traces: 4,
    // With the service accounts, both Audit-Log routes and the audit tab of a server's org page.
    serverAdmin: 9,
    apps: 5,
    // The graph panels, their editor and toolbar, and the table panel's rule code.
    graphStyle: 8,
    // The graph panels' canvas, behind the same gates as the style rules, and the time bar's
    // pieces, which the drawn panel loads after it (GraphPanelBody.tsx, TIME_PIECES).
    // The exploration's parts: after the panel drew, and the key table of Explore's save dialog.
    // And the exploration's share dialog, behind both areas, and a held result's Inspect section.
    graphCanvas: 12,
    // The handbook is one page behind one gate; the release notes on the About page are the other.
    handbook: 2,
    // The map's panel and its editor, the map under the graph layout "Karte" and Verwaltung >
    // Karte.
    map: 4,
    // The pattern builder, its help and the stale pattern in the query editor; schema and plan in
    // Explore; a template's inputs, "Über diese Suche" and the inputs in the save dialog; the kind
    // filter and a template's mark in the analyses list; a linked template's inputs in the panel
    // editor.
    graphPatterns: 11,
    // The graph algorithm steps: their catalog, form and outcome.
    graphSteps: 1,
    // The interplay group's editor, behind the panel editor's lazy piece.
    interplay: 1,
    // The query editor, the dashboard's annotation queries and the contact point's form.
    jira: 3,
    // Both dialogs, behind one loader in the dashboard page.
    panelSave: 1,
    // The tab in the dashboard's settings.
    dependencies: 1,
  };

  const files = sources(SRC).map((path) => ({
    name: relative(SRC, path).replaceAll("\\", "/"),
    text: readFileSync(path, "utf8"),
  }));
  const names = new Set(files.map((file) => file.name));

  /** The module a relative import of `from` names, if it is one of the sources. */
  function resolved(from: string, specifier: string): string | undefined {
    if (!specifier.startsWith(".")) return undefined;
    const base = join(from, "..", specifier).replaceAll("\\", "/");
    return [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((name) => names.has(name));
  }

  it.each(DEFERRED_AREAS)("%s: are used only in the modules named as gated", async (area) => {
    const keys = new Set(Object.keys(await AREA_LOADERS[area].en()));
    // The loader brings exactly the area's own catalog, never an empty or a wrong one.
    const own = JSON.parse(readFileSync(join(SRC, "i18n", "en", `${area}.json`), "utf8")) as object;
    expect(keys.size).toBeGreaterThan(0);
    expect(keys).toEqual(new Set(Object.keys(own)));
    const gated = new Set(GATED[area]);
    const offenders: string[] = [];
    for (const { name, text } of files) {
      if (gated.has(name) || name.startsWith("i18n/") || name.includes("/test/")) continue;
      for (const [, literal] of text.matchAll(/["'`]([a-z][\w.]+)["'`]/g)) {
        if (literal !== undefined && keys.has(literal)) {
          offenders.push(`${name}: ${literal}`);
        }
      }
      // A key built at run time (`sharing.reason.${code}`) cannot be told from here: none at all.
      if (new RegExp(`["'\`]${area}\\.[\\w.]*\\$\\{`).test(text)) {
        offenders.push(`${name}: a key built from "${area}."`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it.each(DEFERRED_AREAS)("%s: gated modules are reached only through the gate", (area) => {
    const gated = new Set(GATED[area]);
    for (const name of gated) {
      expect(names.has(name), `${name} is named as gated and does not exist`).toBe(true);
    }
    const offenders: string[] = [];
    let gates = 0;
    for (const { name, text } of files) {
      // Value imports: a type-only import brings no code and needs no texts.
      for (const [statement, specifier] of text.matchAll(
        /^import\s+(?!type\b)[^;]*?from\s+"([^"]+)";/gm,
      )) {
        const target = resolved(name, specifier ?? "");
        if (target !== undefined && gated.has(target) && !gated.has(name)) {
          offenders.push(`${name} imports ${target} outside the gate: ${statement.split("\n")[0]}`);
        }
      }
      // Lazy imports: each one right behind this area's `loadArea`, or a `loadAreas` naming it.
      const gate = new RegExp(
        `(loadArea\\("${area}"\\)|loadAreas\\(("\\w+", )*"${area}"(, "\\w+")*\\))\\s*\\.then\\(\\(\\) =>\\s*$`,
      );
      for (const match of text.matchAll(/import\("([^"]+)"\)/g)) {
        const target = resolved(name, match[1] ?? "");
        if (target === undefined || !gated.has(target)) continue;
        const before = text.slice(Math.max(0, (match.index ?? 0) - 80), match.index);
        if (gate.test(before)) {
          gates += 1;
        } else {
          offenders.push(`${name} imports ${target} without loadArea("${area}")`);
        }
      }
    }
    expect(offenders).toEqual([]);
    // The walk found every gate, so it is not vacuous.
    expect(gates).toBe(GATES[area]);
  });
});
