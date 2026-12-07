import { Api, unique } from "./support/api";
import { t } from "./support/i18n";
import { expect, test } from "./support/test";

/**
 * The team context (docs/api/access.md, "Team spaces"): a server owner who joins a team keeps
 * seeing every area, other teams' spaces included, also after picking a team; so does a server
 * admin who reaches the organization without a membership.
 */

test("a server owner who joins a team still sees another team's space, also in that team", async ({
  pageAs,
}) => {
  // A server admin with an organization of their own, so no other test's teams interfere.
  const owner = await Api.owner();
  const name = unique("Sina Server");
  const email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, ".")}@kalzit.test`;
  const password = `pw-${Math.random().toString(36).slice(2)}-e2e`;
  // Making a server admin takes a server admin's confirmed second factor (`ROOT`).
  const root = await Api.root();
  const user = await root.post("/api/admin/users", {
    data: { name, email, password, isServerAdmin: true },
  });
  expect(user.ok(), await user.text()).toBe(true);
  const userId = ((await user.json()) as { id: string }).id;
  const created = await owner.context.post("/api/admin/orgs", {
    data: { name: unique("Teamwerk"), ownerUserId: userId },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const orgId = ((await created.json()) as { id: string }).id;
  await owner.dispose();

  const admin = await Api.signIn(email, password);
  const ownName = unique("Betrieb");
  const own = await admin.createTeam(ownName, []);
  const other = await admin.createTeam(unique("Vertrieb"), []);
  const spaceName = unique("Vertriebsraum");
  const space = await admin.context.post(`/api/orgs/${admin.orgId}/folders`, {
    data: { name: spaceName, ownerTeamId: other },
  });
  expect(space.ok(), await space.text()).toBe(true);
  const spaceId = ((await space.json()) as { id: string }).id;
  const title = unique("Angebote");
  const dashboard = await admin.context.post(`/api/orgs/${admin.orgId}/dashboards`, {
    data: {
      folderId: spaceId,
      model: {
        schemaVersion: 1,
        title,
        timeRange: { from: "now-6h", to: "now" },
        variables: [],
        panels: [],
      },
    },
  });
  expect(dashboard.ok(), await dashboard.text()).toBe(true);
  // The server owner joins one team, and stores no team context.
  const joined = await admin.context.put(
    `/api/orgs/${admin.orgId}/teams/${own}/members/${userId}`,
    { data: { role: "member" } },
  );
  expect(joined.ok(), await joined.text()).toBe(true);
  const context = await admin.context.get(`/api/orgs/${admin.orgId}/team-context`);
  expect(((await context.json()) as { teamId: string | null }).teamId).toBeNull();
  await admin.dispose();

  const page = await pageAs(email, password);
  await page.goto("/dashboards");
  // The card says all areas, and the other team's space and its dashboard are listed.
  await expect(page.locator("button.org-switcher")).toContainText(t("shell.org.team.allAreas"));
  const tree = page.getByRole("navigation", { name: t("dashboards.folders.label") });
  await expect(tree.getByRole("treeitem", { name: new RegExp(spaceName) })).toBeVisible();
  await expect(page.getByRole("link", { name: title })).toBeVisible();

  // Picking their own team hides nothing from them: the team only comes first.
  await page.locator("button.org-switcher").click();
  const menu = page.getByRole("menu", { name: t("shell.org.menu") });
  await menu.getByRole("menuitemradio", { name: ownName }).click();
  await expect(page.locator("button.org-switcher")).toContainText(ownName);
  await expect(tree.getByRole("treeitem", { name: new RegExp(spaceName) })).toBeVisible();
  await expect(page.getByRole("link", { name: title })).toBeVisible();

  // `ROOT`, a server admin who is no member here, reaches the organization through the
  // server-admin path (its session confirmed a second factor): all areas by default, and a team
  // it picks hides nothing either.
  const base = `/api/orgs/${orgId}`;
  try {
    const reached = await root.get(`${base}/team-context`);
    expect(reached.ok(), await reached.text()).toBe(true);
    expect(((await reached.json()) as { teamId: string | null }).teamId).toBeNull();
    const picked = await root.put(`${base}/team-context`, { data: { teamId: own } });
    expect(picked.ok(), await picked.text()).toBe(true);
    expect(((await picked.json()) as { teamId: string | null }).teamId).toBe(own);
    const folders = await root.get(`${base}/folders?team=${encodeURIComponent(own)}`);
    expect(folders.ok(), await folders.text()).toBe(true);
    expect(await folders.text()).toContain(spaceName);
    const listed = await root.get(`${base}/dashboards?team=${encodeURIComponent(own)}`);
    expect(listed.ok(), await listed.text()).toBe(true);
    expect(await listed.text()).toContain(title);
  } finally {
    await root.dispose();
  }
});
