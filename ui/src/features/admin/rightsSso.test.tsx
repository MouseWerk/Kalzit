import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { pickOption } from "../../test/select";
import { fakeToken } from "./test/fakeServiceAccounts";
import { openAdmin, sent } from "./test/openAdmin";

/** Board Access084: where memberships come from, team sync, SCIM creator and the users list. */

const ENTRA = { group: "sa-analysten", provider: "Entra ID", since: 0 };

describe("where a membership comes from (RG-27, frame 13)", () => {
  it("names the groups and a role lowered by hand under the role", async () => {
    await openAdmin("/admin/org/members", {
      setup: (state) => {
        const grace = state.members.find((member) => member.userId === "u2");
        if (grace !== undefined) {
          Object.assign(grace, {
            joinedBy: "invitation",
            groups: [ENTRA],
            lowered: { byName: "Ada Lovelace", at: 0, groupRole: "editor" },
          });
        }
      },
    });
    const table = await screen.findByRole("table", { name: "People" });
    const row = within(table).getByText("Grace Hopper").closest("tr");
    if (row === null) throw new Error("no row");
    expect(within(row).getByText("Invitation, also Group “sa-analysten” · Entra ID")).toBeTruthy();
    expect(
      within(row).getByText(
        /^Role lowered by hand \(Ada Lovelace, .*\)\. The group would give Editor\.$/,
      ),
    ).toBeTruthy();
  });

  it("says that a removal sticks while the group leads in", async () => {
    const { user } = await openAdmin("/admin/org/members", {
      setup: (state) => {
        const grace = state.members.find((member) => member.userId === "u2");
        if (grace !== undefined) {
          Object.assign(grace, { joinedBy: "mapping", groups: [ENTRA] });
        }
      },
    });
    const table = await screen.findByRole("table", { name: "People" });
    await user.click(within(table).getByRole("button", { name: "More for Grace Hopper" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove…" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove member" });
    expect(
      within(dialog).getByText(
        /came in through Group “sa-analysten” · Entra ID and is still in it/,
      ),
    ).toBeTruthy();
  });

  it("lists those kept out and readmits them", async () => {
    const { user, admin, server } = await openAdmin("/admin/org/members", {
      setup: (state) => {
        state.removed.push({
          userId: "u9",
          email: "emil@example.com",
          name: "Emil Brandt",
          role: "editor",
          byName: "Ada Lovelace",
          removedAt: 0,
          groups: [ENTRA],
        });
      },
    });
    await screen.findByRole("table", { name: "People" });
    expect(screen.queryByText("Emil Brandt")).toBeNull();
    await pickOption(user, screen.getByLabelText("Show"), "With removed people");
    const table = screen.getByRole("table", { name: "People" });
    expect(await within(table).findByText("Emil Brandt")).toBeTruthy();
    expect(within(table).getByText(/Still in Group “sa-analysten” · Entra ID/)).toBeTruthy();
    await user.click(within(table).getByRole("button", { name: "Readmit Emil Brandt" }));
    expect(await screen.findByText("Emil Brandt is a member again.")).toBeTruthy();
    expect(admin.members.some((member) => member.userId === "u9")).toBe(true);
    expect(sent(server, "POST")).toContain("/api/orgs/o1/members-removed/u9");
  });

  it("says why a locked account is not readmitted", async () => {
    const { user, admin } = await openAdmin("/admin/org/members", {
      setup: (state) => {
        state.removed.push({
          userId: "u9",
          email: "emil@example.com",
          name: "Emil Brandt",
          role: "editor",
          byName: "Ada Lovelace",
          removedAt: 0,
          groups: [ENTRA],
          locked: true,
        });
      },
    });
    await screen.findByRole("table", { name: "People" });
    await pickOption(user, screen.getByLabelText("Show"), "With removed people");
    const table = screen.getByRole("table", { name: "People" });
    await user.click(await within(table).findByRole("button", { name: "Readmit Emil Brandt" }));
    expect(
      await screen.findByText(
        "This account is locked. Unlock it in the server administration first.",
      ),
    ).toBeTruthy();
    expect(admin.members.some((member) => member.userId === "u9")).toBe(false);
  });

  it("says why a team row an IdP group keeps is not removed by hand", async () => {
    const { user } = await openAdmin("/admin/org/teams/t1", {
      setup: (state) => {
        const team = state.teams[0];
        const member = team?.members[0];
        if (team !== undefined && member !== undefined) {
          state.teamKept.push(`${team.id}:${member.userId}`);
        }
      },
    });
    await user.click(
      await screen.findByRole("button", { name: "Remove Grace Hopper from the team…" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Remove from team" });
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(
      await within(dialog).findByText(
        "An “IdP decides” group mapping keeps this person in the team. Change it at the provider or in Settings > Sign-in.",
      ),
    ).toBeTruthy();
  });

  it("offers no filter of removed people to those who only read members", async () => {
    await openAdmin("/admin/org/members", { permissions: ["users:read", "teams:read"] });
    await screen.findByRole("list", { name: "Members" });
    expect(screen.queryByLabelText("Show")).toBeNull();
  });
});

describe("team sync (RG-26, D7)", () => {
  it("links a team to a group of an allowed provider and unlinks it", async () => {
    const { user, admin } = await openAdmin("/admin/org/teams/t1");
    expect(
      await screen.findByRole("heading", { level: 3, name: "Groups from sign-in" }),
    ).toBeTruthy();
    expect(await screen.findByText("No group leads into this team.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Link…" }));
    const dialog = screen.getByRole("dialog", { name: "Link a group to “Analysts”" });
    // One Close in the title, the footer only for the action.
    expect(within(dialog).queryByRole("button", { name: "Cancel" })).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Link" }));
    expect(within(dialog).getByText("Enter the name of the group.")).toBeTruthy();
    await user.type(within(dialog).getByLabelText(/^Group/), "sa-plattform");
    await user.click(within(dialog).getByRole("button", { name: "Link" }));
    expect(await screen.findByText("The group “sa-plattform” is linked to the team.")).toBeTruthy();
    expect(admin.teamLinks.map((link) => link.group)).toEqual(["sa-plattform"]);
    const list = screen.getByRole("list", { name: "Groups from sign-in" });
    await user.click(within(list).getByRole("button", { name: "Unlink sa-plattform" }));
    expect(
      await screen.findByText("The group “sa-plattform” no longer leads into this team."),
    ).toBeTruthy();
    expect(admin.teamLinks).toEqual([]);
  });

  it("names a group linked already at its field", async () => {
    const { user } = await openAdmin("/admin/org/teams/t1", {
      setup: (state) => {
        state.teamLinks.push({
          id: "g1",
          teamId: "t1",
          providerId: "p1",
          group: "sa-plattform",
          createdByName: "Ada Lovelace",
          createdAt: 0,
          people: 6,
        });
      },
    });
    expect(await screen.findByText(/in the team through the group: 6/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Link…" }));
    const dialog = screen.getByRole("dialog", { name: "Link a group to “Analysts”" });
    await user.type(within(dialog).getByLabelText(/^Group/), "sa-plattform");
    await user.click(within(dialog).getByRole("button", { name: "Link" }));
    expect(
      await within(dialog).findByText("This group is already linked to the team."),
    ).toBeTruthy();
  });

  it("offers no link without an allowed provider, and none without teams:write", async () => {
    await openAdmin("/admin/org/teams/t1", {
      setup: (state) => {
        for (const provider of state.providers) provider.allowed = false;
      },
    });
    expect(
      await screen.findByText(
        "The server admin has not allowed a provider for team groups in this organization yet.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Link…" })).toBeNull();
  });

  // Board Access084, frame 11: the groups stand in the "Herkunft" column, the address under the name.
  it("shows team members' groups in their origin column", async () => {
    await openAdmin("/admin/org/teams/t1", {
      setup: (state) => {
        const member = state.teams[0]?.members[0];
        if (member !== undefined) Object.assign(member, { groups: [ENTRA] });
      },
    });
    const list = await screen.findByRole("list", { name: "Members" });
    expect(within(list).getByText("grace@example.com")).toBeTruthy();
    expect(within(list).getByText("Group “sa-analysten” · Entra ID")).toBeTruthy();
  });

  it("lets a server admin choose the providers an organization may link", async () => {
    const { user, admin } = await openAdmin("/admin/server/organizations", { isServerAdmin: true });
    await user.click(
      await screen.findByRole("button", { name: "Team groups of Analytical Engines" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Team groups in Analytical Engines" });
    const entra = await within(dialog).findByRole("checkbox", { name: "Entra ID" });
    expect((entra as HTMLInputElement).checked).toBe(true);
    await user.click(entra);
    expect(await screen.findByText("The providers for team groups are saved.")).toBeTruthy();
    expect(admin.providers[0]?.allowed).toBe(false);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(admin.providers[0]?.allowed).toBe(true));
  });
});

describe("SCIM token creator (RG-34, D8)", () => {
  it("says when the token's creator is no longer an admin", async () => {
    await openAdmin("/admin/org/service-accounts", {
      setupServer: (fake) => {
        fake.areas.serviceAccounts.scim = fakeToken({ id: "scim", prefix: "kz_scim_4f2a" });
        fake.areas.serviceAccounts.scimCreatorLostAdminAt = Date.now() - 86_400_000;
      },
    });
    const card = await screen.findByRole("region", { name: "SCIM provisioning" });
    expect(
      await within(card).findByText(/^Ada Lovelace is no longer an admin of this organization/),
    ).toBeTruthy();
    expect(within(card).getByText(/The token keeps working\./)).toBeTruthy();
  });
});

describe("server users by sign-in and order (RG-14)", () => {
  it("filters by sign-in source and sorts on the server", async () => {
    const { user, server } = await openAdmin("/admin/server/users", { isServerAdmin: true });
    await screen.findByRole("list", { name: "Users" });
    await pickOption(user, screen.getByLabelText("Sign-in"), "Password");
    await waitFor(() =>
      expect(sent(server, "GET").some((path) => path.includes("source=local"))).toBe(true),
    );
    await pickOption(user, screen.getByLabelText("Sort"), "Name");
    await waitFor(() =>
      expect(sent(server, "GET").some((path) => path.includes("sort=name"))).toBe(true),
    );
    const list = await screen.findByRole("list", { name: "Users" });
    await waitFor(() => {
      const names = within(list)
        .getAllByRole("link")
        .map((link) => link.textContent);
      expect(names).toEqual([...names].sort((a, b) => (a ?? "").localeCompare(b ?? "")));
    });
  });
});
