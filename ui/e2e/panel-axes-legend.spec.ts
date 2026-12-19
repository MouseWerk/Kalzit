import { Api, SQL, unique } from "./support/api";
import { t } from "./support/i18n";
import { selectOption } from "./support/select";
import { expect, signInOwner, test } from "./support/test";

/**
 * The axis, legend and tooltip options of the time series (ParityEditors board, frames 2 to 4):
 * a logarithmic scale and the legend value "Total" set in the panel editor show in the preview,
 * are saved with the dashboard and draw on the dashboard again.
 */
test("a log scale and a Total legend value are set in the editor and kept", async ({
  page,
  world,
}) => {
  const owner = await Api.owner();
  let dashboardId = "";
  try {
    dashboardId = await owner.createDashboard({
      schemaVersion: 1,
      title: unique("Axes and legend"),
      timeRange: { from: "now-6h", to: "now" },
      panels: [
        {
          id: "sales",
          type: "timeseries",
          title: "Sales",
          grid: { x: 0, y: 0, w: 12, h: 8 },
          targets: [{ refId: "A", datasourceId: world.sourceId, query: { sql: SQL.series } }],
        },
      ],
    });

    await signInOwner(page);
    await page.goto(`/dashboards/${dashboardId}/panels/sales/edit`);
    const preview = page.locator(".panel-editor__preview");
    await expect(preview.locator(".ts__plot")).toBeVisible();
    const pane = page.locator(".options-pane");

    // Axes: logarithmic, base 10.
    await pane
      .locator("summary", { hasText: t("panels.section.axes") })
      .first()
      .click();
    await selectOption(pane.getByLabel(t("panels.axis.scale")).first(), {
      label: t("panels.axis.scale.log"),
    });
    await expect(pane.getByLabel(t("panels.axis.base")).first()).toBeVisible();

    // Legend: a table with the value "Total", picked from the group "Frequent".
    await pane
      .locator("summary", { hasText: t("panels.section.legend") })
      .first()
      .click();
    await selectOption(pane.getByLabel(t("panels.legend.kind")), {
      label: t("panels.legend.mode.table"),
    });
    await pane.getByRole("button", { name: t("panels.legend.addValue"), exact: true }).click();
    const list = pane.getByRole("listbox", { name: t("panels.legend.values") });
    await list
      .getByRole("group", { name: t("panels.calcGroup.frequent") })
      .getByRole("option", { name: new RegExp(`^${t("panels.calc.sum")}`) })
      .click();
    await expect(
      page.getByRole("button", {
        name: t("panels.legend.removeValue", { value: t("panels.calc.sum") }),
      }),
    ).toBeVisible();
    await expect(
      preview.getByRole("columnheader", { name: new RegExp(t("panels.calc.sum")) }),
    ).toBeVisible();

    await page.getByRole("button", { name: t("dashboards.editor.saveDashboard") }).click();
    await page
      .getByRole("dialog", { name: t("dashboards.save.title") })
      .getByRole("button", { name: t("dashboards.save.submit"), exact: true })
      .click();

    // Stored as the panel's field options and legend values.
    await expect
      .poll(async () => {
        const response = await owner.context.get(
          `/api/orgs/${owner.orgId}/dashboards/${dashboardId}`,
        );
        const body = (await response.json()) as {
          model: {
            panels: {
              options: { legend?: { mode: string; values?: string[] } };
              fieldConfig: { defaults?: { axisScale?: string } };
            }[];
          };
        };
        const panel = body.model.panels[0];
        return {
          scale: panel?.fieldConfig.defaults?.axisScale,
          mode: panel?.options.legend?.mode,
          values: panel?.options.legend?.values,
        };
      })
      .toEqual({ scale: "log", mode: "table", values: ["sum"] });

    // The dashboard draws the legend table with its Total column.
    await page.goto(`/dashboards/${dashboardId}`);
    const chart = page.getByRole("group", { name: "Sales" });
    await expect(chart).toBeVisible();
    await expect(
      page.locator(".viz-legend__table").getByRole("columnheader", {
        name: new RegExp(t("panels.calc.sum")),
      }),
    ).toBeVisible();
  } finally {
    await owner.dispose();
  }
});

/**
 * The bar chart colours its bars by the threshold steps once "Color by" says so in the panel
 * editor (issue 678), and the pie chart's legend values stand in the group "Legend" (issue 679).
 */
test("bars take their threshold colours from Color by; pie legend values sit under Legend", async ({
  page,
  world,
}) => {
  const owner = await Api.owner();
  const perRegion = "SELECT region, COUNT(*) AS orders FROM sales GROUP BY region ORDER BY region";
  let dashboardId = "";
  try {
    dashboardId = await owner.createDashboard({
      schemaVersion: 1,
      title: unique("Bar colours"),
      timeRange: { from: "now-6h", to: "now" },
      panels: ["bar", "piechart"].map((type, index) => ({
        id: type,
        type,
        title: type,
        grid: { x: 0, y: index * 8, w: 12, h: 8 },
        targets: [{ refId: "A", datasourceId: world.sourceId, query: { sql: perRegion } }],
        options: { legend: { mode: "list", placement: "bottom", values: [] } },
        // Thresholds set, but the bars keep the series colour until Color by says otherwise.
        fieldConfig: {
          defaults: {
            colorScheme: "palette",
            thresholds: {
              mode: "absolute",
              steps: [
                { value: null, tone: "ok" },
                { value: 1_000_000_000, tone: "critical" },
              ],
            },
          },
          overrides: [],
        },
      })),
    });

    await signInOwner(page);
    await page.goto(`/dashboards/${dashboardId}/panels/bar/edit`);
    const preview = page.locator(".panel-editor__preview");
    const bars = preview.locator(".bar__rect");
    await expect(bars.first()).toBeVisible();
    await expect(preview.locator(".bar__rect.tone--ok")).toHaveCount(0);

    const pane = page.locator(".options-pane");
    await pane
      .locator("summary", { hasText: new RegExp(`^${t("panels.section.color")}$`) })
      .first()
      .click();
    await selectOption(pane.getByLabel(t("panels.colorBy")), {
      label: t("panels.colors.scheme.thresholds"),
    });
    // Every value lies below the second step: every bar takes the base step's colour.
    const count = await bars.count();
    expect(count).toBeGreaterThan(0);
    await expect(preview.locator(".bar__rect.tone--ok")).toHaveCount(count);

    // The pie chart's legend values are part of the group "Legend".
    await page.goto(`/dashboards/${dashboardId}/panels/piechart/edit`);
    const piePane = page.locator(".options-pane");
    const legend = piePane.locator("details", {
      has: page.locator(":scope > summary", { hasText: t("panels.section.legend") }),
    });
    await legend.locator(":scope > summary").click();
    await expect(
      legend.locator("fieldset legend", { hasText: t("panels.legend.values") }),
    ).toBeVisible();
  } finally {
    await owner.dispose();
  }
});
