import { Api, unique } from "./support/api";
import { t } from "./support/i18n";
import { selectOption } from "./support/select";
import { expect, test } from "./support/test";

/** Board Access084: members and teams to read (D6), Team-Admins (D13, RG-24). */

test("editors read members and teams; a Team-Admin renames the team and adds someone by name", async ({
  pageAs,
}) => {
  const owner = await Api.owner();
  const editor = await owner.createMember(unique("Erna Editor"), "editor");
  const lead = await owner.createMember(unique("Tilo Teamadmin"), "viewer");
  const newcomer = await owner.createMember(unique("Nele Neu"), "viewer");
  const team = unique("Leitstand");
  const teamId = await owner.createTeam(team, []);
  const answer = await owner.context.put(
    `/api/orgs/${owner.orgId}/teams/${teamId}/members/${lead.id}`,
    {
      data: { role: "maintainer" },
    },
  );
  expect(answer.ok()).toBe(true);
  await owner.dispose();

  // An editor reads the members, values as text, and nothing to change.
  const reader = await pageAs(editor.email, editor.password);
  await reader.goto("/members");
  await expect(
    reader.getByRole("heading", { level: 1, name: t("admin.members.title") }),
  ).toBeVisible();
  // Other tests add people meanwhile: the search narrows the list to this one.
  await reader.getByLabel(t("admin.read.search")).fill(lead.name);
  const members = reader.getByRole("list", { name: t("admin.members.title") });
  await expect(members).toContainText(lead.name);
  await expect(members.getByRole("combobox")).toHaveCount(0);
  await expect(members.getByRole("button")).toHaveCount(0);
  await expect(reader.getByRole("button", { name: t("admin.members.add") })).toHaveCount(0);

  // The Team-Admin, a viewer without users:read, renames the team and adds by name.
  const page = await pageAs(lead.email, lead.password);
  await page.goto(`/teams/${teamId}`);
  await expect(page.getByRole("heading", { level: 1, name: team })).toBeVisible();
  // The name is a setting of the team (board Access084, frame 11): it applies on Enter.
  const settings = page.getByRole("region", { name: t("admin.teams.settings.title") });
  const renamed = `${team} Nord`;
  const name = settings.getByLabel(t("admin.teams.name"));
  await name.fill(renamed);
  await name.press("Enter");
  await expect(page.getByRole("status", { name: t("shell.toast.region") })).toContainText(
    t("admin.teams.renamed", { name: renamed }),
  );
  await expect(page.getByRole("heading", { level: 1, name: renamed })).toBeVisible();

  await page.getByRole("button", { name: t("admin.teams.addMember") }).click();
  const add = page.getByRole("dialog", { name: t("admin.teams.addMemberTitle") });
  await add.getByLabel(t("admin.teams.searchCandidate")).fill(newcomer.name);
  const pick = add.getByLabel(t("admin.teams.member"), { exact: true });
  await expect(pick).toContainText(newcomer.name);
  // Names only: the picker shows no addresses.
  await expect(pick).not.toContainText(newcomer.email);
  await selectOption(pick, { label: newcomer.name });
  await add.getByRole("button", { name: t("admin.teams.addMemberSubmit") }).click();
  await expect(page.getByRole("status", { name: t("shell.toast.region") })).toContainText(
    t("admin.teams.memberAdded", { name: newcomer.name }),
  );
  await expect(page.getByRole("list", { name: t("admin.teams.members") })).toContainText(
    newcomer.name,
  );
});
