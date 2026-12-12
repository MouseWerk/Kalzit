import { join } from "node:path";
import { Api, fixturesDir, regionDashboard, SQL, unique } from "./support/api";
import { t } from "./support/i18n";
import { selectOption } from "./support/select";
import { expect, signInOwner, test } from "./support/test";
import { fillQuery, panelAction } from "./support/ui";

test("a time range chosen on a dashboard lands in the address and survives a reload", {
  tag: "@smoke",
}, async ({ page, world }) => {
  await signInOwner(page);
  await page.goto(`/dashboards/${world.dashboardId}`);
  await expect(page.getByRole("group", { name: "Sales" })).toBeVisible();
  await page
    .getByRole("button", {
      name: t("dashboards.time.buttonLabel", { range: t("dashboards.time.last6h") }),
    })
    .click();
  await page.getByRole("button", { name: t("dashboards.time.last24h") }).click();
  await expect(page).toHaveURL(/from=now-24h/);
  await page.reload();
  await expect(
    page.getByRole("button", {
      name: t("dashboards.time.buttonLabel", { range: t("dashboards.time.last24h") }),
    }),
  ).toBeVisible();
  await expect(page.getByRole("group", { name: "Sales" })).toBeVisible();
});

test("Explore adds a panel to an existing dashboard", { tag: "@smoke" }, async ({
  page,
  world,
}) => {
  // A dashboard of its own: the shared one stays as the page checks expect it.
  const owner = await Api.owner();
  const title = unique("Bestehend");
  await owner.createDashboard(regionDashboard(title, world.sourceId));
  await owner.dispose();
  await signInOwner(page);
  // On its own source: plain `/explore` opens the newest one, maybe another worker's.
  await page.goto(`/explore?source=${world.sourceId}`);
  await selectOption(page.getByLabel(t("explore.datasource")), { label: world.sourceName });
  await fillQuery(page, SQL.series);
  // Typing opened the query's completions; close them as a person would before moving on, so
  // the list does not lie over the dialog's dashboard list when that opens upwards.
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: t("explore.run") }).click();
  const result = page.getByRole("region", { name: t("explore.result") });
  await expect(result.locator(".ts__plot")).toBeVisible();
  await page
    .getByRole("complementary", { name: t("explore.aside") })
    .getByRole("button", { name: t("explore.addToDashboard") })
    .click();
  const add = page.getByRole("dialog", { name: t("explore.add.title") });
  await add.getByLabel(t("explore.add.existing")).check();
  await selectOption(add.getByLabel(t("explore.add.dashboard"), { exact: true }), { label: title });
  await add.getByRole("button", { name: t("explore.add.submit") }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(page.locator(".ts__plot")).toHaveCount(2);
});

test("a data source is renamed, moved to the trash and restored", { tag: "@smoke" }, async ({
  page,
}) => {
  const owner = await Api.owner();
  const name = unique("Papierkorb");
  const id = await owner.createSqliteSource(name, join(fixturesDir(), "sales.db"));
  // Created last, so it is on the first page of the list: proof that the list has loaded.
  const stays = unique("Bleibt");
  await owner.createSqliteSource(stays, join(fixturesDir(), "sales.db"));
  await owner.dispose();
  await signInOwner(page);
  await page.goto(`/data-sources/${id}`);
  const renamed = `${name} neu`;
  await page.getByLabel(t("datasources.form.name")).fill(renamed);
  await page.getByRole("button", { name: t("datasources.form.save"), exact: true }).click();
  await expect(page.getByText(t("datasources.form.saved"))).toBeVisible();

  await page.getByRole("button", { name: t("datasources.edit.trash"), exact: true }).click();
  const confirm = page.getByRole("dialog", { name: t("datasources.delete.title") });
  await confirm.getByRole("button", { name: t("datasources.delete.confirm") }).click();
  await expect(page).toHaveURL(/\/data-sources/);
  await expect(page.getByText(t("datasources.deleted"))).toBeVisible();
  // The list has loaded, and the deleted source is not in it.
  const rows = page.getByRole("row");
  await expect(rows.filter({ hasText: stays })).toBeVisible();
  await expect(rows.filter({ hasText: renamed })).toHaveCount(0);

  await page.getByRole("link", { name: t("datasources.trash.link") }).click();
  await page
    .getByRole("button", { name: t("datasources.restoreNamed", { name: renamed }) })
    .click();
  await page.getByRole("link", { name: t("datasources.trash.back") }).click();
  await expect(rows.filter({ hasText: stays })).toBeVisible();
  await expect(rows.filter({ hasText: renamed })).toHaveCount(1);
});

test("selected data sources go to the trash together and come back with Undo", async ({ page }) => {
  const owner = await Api.owner();
  const file = join(fixturesDir(), "sales.db");
  const first = unique("Auswahl A");
  const second = unique("Auswahl B");
  await owner.createSqliteSource(first, file);
  await owner.createSqliteSource(second, file);
  await owner.dispose();
  await signInOwner(page);
  await page.goto("/data-sources");
  const rows = page.getByRole("row");
  // Where it connects, from the settings, in the name's column.
  await expect(rows.filter({ hasText: first })).toContainText("sales.db");

  for (const name of [first, second]) {
    await page.getByRole("checkbox", { name: t("datasources.select.one", { name }) }).check();
  }
  const bar = page.getByRole("region", { name: t("datasources.bulk.label") });
  await bar.getByRole("button", { name: t("datasources.bulk.trash") }).click();
  await expect(page.getByText(t("datasources.bulk.trashed", { count: 2 }))).toBeVisible();
  await expect(rows.filter({ hasText: first })).toHaveCount(0);
  await expect(rows.filter({ hasText: second })).toHaveCount(0);

  await page.getByRole("button", { name: t("common.undo") }).click();
  await expect(rows.filter({ hasText: first })).toHaveCount(1);
  await expect(rows.filter({ hasText: second })).toHaveCount(1);
});

test("Escape closes a dialog and focus returns to the button that opened it", async ({ page }) => {
  await signInOwner(page);
  await page.goto("/admin/org/teams");
  const opener = page.getByRole("button", { name: t("admin.teams.create") });
  await opener.click();
  const dialog = page.getByRole("dialog", { name: t("admin.teams.createTitle") });
  await expect(dialog.getByLabel(t("admin.teams.name"))).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

test("after signing out, going back does not show the signed-in pages", { tag: "@smoke" }, async ({
  page,
}) => {
  await signInOwner(page);
  await page.goto("/admin/org/members");
  await expect(
    page.getByRole("heading", { level: 1, name: t("admin.members.title") }),
  ).toBeVisible();
  await page.getByRole("button", { name: t("userMenu.label") }).click();
  await page.getByRole("menuitem", { name: t("userMenu.signOut"), exact: true }).click();
  await expect(page.getByRole("heading", { name: t("access.login.title") })).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: t("access.login.signedOut") }),
  ).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: t("access.login.title") })).toBeVisible();
  await expect(page.getByRole("heading", { name: t("admin.members.title") })).toHaveCount(0);
});

test("an editor creates a dashboard and adds a panel with a query", { tag: "@smoke" }, async ({
  pageAs,
}) => {
  const owner = await Api.owner();
  const editor = await owner.createMember(unique("Edda Editor"), "editor");
  const name = unique("Editorquelle");
  await owner.createSqliteSource(name, join(fixturesDir(), "sales.db"));
  await owner.dispose();

  const page = await pageAs(editor.email, editor.password);
  await page.goto("/dashboards");
  await page.getByRole("button", { name: t("dashboards.new") }).click();
  const create = page.getByRole("dialog", { name: t("dashboards.new.title") });
  const title = unique("Neu");
  await create.getByLabel(t("dashboards.new.titleLabel")).fill(title);
  await create.getByRole("button", { name: t("dashboards.new.create") }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();

  await page
    .getByRole("button", { name: t("dashboards.addPanel") })
    .first()
    .click();
  const panelEditor = page.getByRole("region", { name: t("dashboards.editor.newTitle") });
  await expect(page).toHaveURL(/\/panels\/new$/);
  await panelEditor.getByLabel(t("dashboards.editor.panelTitle")).fill("Umsatz");
  // A new panel comes with a first query; it gets this editor's source.
  await selectOption(panelEditor.getByLabel(t("dashboards.editor.datasource")), { label: name });
  await fillQuery(panelEditor, SQL.series);
  await panelEditor.getByRole("button", { name: t("dashboards.editor.runAll") }).click();
  await expect(panelEditor.locator(".ts__plot")).toBeVisible();
  // The query says how many rows the run returned and how long the server took.
  await expect(panelEditor.locator(".target__stats")).toHaveText(/ · \d+ ms$/);
  // The options search and "Changed" keep the panel's title, which differs from a new panel's.
  const search = panelEditor.getByRole("searchbox", { name: t("dashboards.editor.optionsSearch") });
  await search.fill(t("dashboards.editor.panelTitle"));
  await expect(panelEditor.getByLabel(t("dashboards.editor.panelTitle"))).toHaveValue("Umsatz");
  await search.fill("");
  await panelEditor.getByRole("tab", { name: t("dashboards.editor.optionsChanged") }).click();
  await expect(panelEditor.getByLabel(t("dashboards.editor.panelTitle"))).toHaveValue("Umsatz");
  await panelEditor.getByRole("tab", { name: t("dashboards.editor.optionsAll") }).click();
  // Back to the dashboard with the new panel in it, then saved from there.
  await panelEditor.getByRole("button", { name: t("dashboards.editor.back") }).click();
  await expect(page.getByRole("group", { name: "Umsatz" })).toBeVisible();
  await page.getByRole("button", { name: t("dashboards.save") }).click();
  const save = page.getByRole("dialog", { name: t("dashboards.save.title") });
  await save.getByRole("button", { name: t("dashboards.save.submit"), exact: true }).click();
  await expect(save).toBeHidden();
  await page.reload();
  await expect(page.getByRole("group", { name: "Umsatz" })).toBeVisible();
});

test("a time series drawn as stacked bars is saved with its graph style", async ({
  page,
  world,
}) => {
  const owner = await Api.owner();
  const id = await owner.createDashboard(regionDashboard(unique("Stil"), world.sourceId));
  await signInOwner(page);
  await page.goto(`/dashboards/${id}`);
  await page.getByRole("button", { name: t("dashboards.edit") }).click();
  await panelAction(page, "Sales", "dashboards.panel.editNamed");
  const editor = page.getByRole("region", { name: t("dashboards.editor.title") });
  await expect(editor.locator(".uplot")).toHaveCount(1);
  await editor.getByText(t("panels.section.graphStyle"), { exact: true }).first().click();
  await selectOption(editor.getByLabel(t("panels.graph.drawStyle"), { exact: true }).first(), {
    label: t("panels.graph.drawStyle.bars"),
  });
  await selectOption(editor.getByLabel(t("panels.graph.stack"), { exact: true }).first(), {
    label: t("panels.graph.stack.normal"),
  });
  // The bar options appear for bars, the gap options leave.
  await expect(editor.getByLabel(t("panels.graph.barWidth")).first()).toBeVisible();
  await expect(editor.getByLabel(t("panels.graph.connectGaps"))).toHaveCount(0);
  await editor.getByRole("button", { name: t("dashboards.editor.back") }).click();
  await page.getByRole("button", { name: t("dashboards.save") }).click();
  const save = page.getByRole("dialog", { name: t("dashboards.save.title") });
  await save.getByRole("button", { name: t("dashboards.save.submit"), exact: true }).click();
  await expect(save).toBeHidden();
  const stored = await owner.context.get(`/api/orgs/${owner.orgId}/dashboards/${id}`);
  const body = (await stored.json()) as {
    model: { panels: { fieldConfig?: { defaults?: Record<string, unknown> } }[] };
  };
  expect(body.model.panels[0]?.fieldConfig?.defaults).toMatchObject({
    drawStyle: "bars",
    stack: "normal",
  });
  await owner.dispose();
});

test("the panel editor keeps its changes over a reload and asks before the back button drops them", {
  tag: "@smoke",
}, async ({ page, world }) => {
  const owner = await Api.owner();
  const id = await owner.createDashboard(regionDashboard(unique("Zurück"), world.sourceId));
  await owner.dispose();
  await signInOwner(page);
  await page.goto(`/dashboards/${id}`);
  await page.getByRole("button", { name: t("dashboards.edit") }).click();
  await panelAction(page, "Sales", "dashboards.panel.editNamed");
  const editor = page.getByRole("region", { name: t("dashboards.editor.title") });
  await editor.getByLabel(t("dashboards.editor.panelTitle")).fill("Umsatz neu");
  // The reload asks first (unsaved changes); accepted, the editor comes back with the change.
  page.on("dialog", (dialog) => void dialog.accept());
  await page.waitForTimeout(600);
  await page.reload();
  await expect(editor.getByLabel(t("dashboards.editor.panelTitle"))).toHaveValue("Umsatz neu");
  // The browser's back button discards the panel's change, after asking.
  await page.goBack();
  const ask = page.getByRole("dialog", { name: t("dashboards.editor.discardTitle") });
  await ask.getByRole("button", { name: t("dashboards.discard.confirm") }).click();
  await expect(page.getByRole("group", { name: "Sales" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Umsatz neu" })).toHaveCount(0);
});
