import { screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { pickOption } from "../../test/select";
import { ALL_PERMISSIONS, openAdmin, sent } from "./test/openAdmin";

/** Board Access084, frame 11: the team roles change in a dialog from the card's "Change…". */
async function openTeamRoles(user: UserEvent): Promise<HTMLElement> {
  await user.click(await screen.findByRole("button", { name: "Change… (team roles)" }));
  const dialog = await screen.findByRole("dialog", { name: /^Team roles of/ });
  return within(dialog).getByRole("group", { name: "Team roles" });
}

/** The team's "Settings" card (board Access084, frame 11; RG-42). */
async function settingsCard(): Promise<HTMLElement> {
  return screen.findByRole("region", { name: "Settings" });
}

describe("teams", () => {
  it("lists teams with their member count and creates one", async () => {
    const { user, admin } = await openAdmin("/admin/org/teams");
    const list = await screen.findByRole("list", { name: "Teams" });
    expect(within(list).getByRole("link", { name: "Analysts" })).toBeTruthy();
    expect(within(list).getByText("1 member")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "New team…" }));
    const dialog = screen.getByRole("dialog", { name: "New team" });
    await user.click(within(dialog).getByRole("button", { name: "Create team" }));
    expect(within(dialog).getByText("Enter a name.")).toBeTruthy();
    await user.type(within(dialog).getByLabelText("Team name"), "  Operations ");
    await user.click(within(dialog).getByRole("button", { name: "Create team" }));
    expect(await screen.findByText("Team “Operations” was created.")).toBeTruthy();
    expect(admin.teams.map((team) => team.name)).toContain("Operations");
    expect(await within(list).findByText("0 members")).toBeTruthy();
  });

  it("says when a team name is taken", async () => {
    const { user } = await openAdmin("/admin/org/teams");
    await screen.findByRole("list", { name: "Teams" });
    await user.click(screen.getByRole("button", { name: "New team…" }));
    const dialog = screen.getByRole("dialog", { name: "New team" });
    await user.type(within(dialog).getByLabelText("Team name"), "Analysts");
    await user.click(within(dialog).getByRole("button", { name: "Create team" }));
    expect(await within(dialog).findByText(/A team with this name already exists/)).toBeTruthy();
  });

  it("deletes a team after confirming", async () => {
    const { user, admin } = await openAdmin("/admin/org/teams");
    await screen.findByRole("list", { name: "Teams" });
    // The row's actions sit in its one menu (UIP-16).
    await user.click(screen.getByRole("button", { name: "More for Analysts" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete…" }));
    const dialog = screen.getByRole("dialog", { name: "Delete team" });
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    // Who takes over what the team owns is a choice of its own, never a default.
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(within(dialog).getByRole("alert").textContent).toBe(
      "Choose who takes over the team’s spaces, folders and dashboards.",
    );
    expect(admin.teams).toHaveLength(1);
    const takeover = within(dialog).getByRole("combobox", {
      name: "Hand its team spaces, folders and dashboards to",
    });
    await pickOption(user, takeover, "org");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("Team “Analysts” was deleted.")).toBeTruthy();
    expect(admin.teams).toHaveLength(0);
  });

  it("manages the members of a team and their team role, with undo", async () => {
    const { user, admin } = await openAdmin("/admin/org/teams/t1");
    expect(await screen.findByRole("heading", { level: 1, name: "Analysts" })).toBeTruthy();
    const members = await screen.findByRole("list", { name: "Members" });
    const role = within(members).getByRole("combobox", { name: "Team role of Grace Hopper" });
    await pickOption(user, role, "member");
    expect(await screen.findByText("Grace Hopper is now Member of the team.")).toBeTruthy();
    expect(admin.teams[0]?.members[0]?.role).toBe("member");
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByText("Grace Hopper is now Team admin of the team.")).toBeTruthy();
    expect(admin.teams[0]?.members[0]?.role).toBe("maintainer");

    await user.click(screen.getByRole("button", { name: "Add… (member)" }));
    const dialog = screen.getByRole("dialog", { name: "Add member to team" });
    const picker = await within(dialog).findByLabelText("Member");
    await pickOption(user, picker, "u3");
    await user.click(within(dialog).getByRole("button", { name: "Add" }));
    expect(await screen.findByText("Alan Turing was added to the team.")).toBeTruthy();
    expect(admin.teams[0]?.members.map((member) => member.userId)).toEqual(["u2", "u3"]);

    await user.click(screen.getByRole("button", { name: "Remove Alan Turing from the team…" }));
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("Alan Turing was removed from the team.")).toBeTruthy();
    expect(admin.teams[0]?.members.map((member) => member.userId)).toEqual(["u2"]);
  });

  it("gives the team roles at once, with undo", async () => {
    const { user, admin } = await openAdmin("/admin/org/teams/t1");
    const roles = await openTeamRoles(user);
    const auditor = await within(roles).findByRole("checkbox", { name: "Auditor" });
    await user.click(auditor);
    expect(await screen.findByText("The roles of the team were changed.")).toBeTruthy();
    expect(admin.teams[0]?.roles).toEqual(["r1"]);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(admin.teams[0]?.roles).toEqual([]));
  });

  it("hides changes without teams:write and teams:members", async () => {
    // users:read: the names of a team one is not in (docs/api/access.md, Teams).
    await openAdmin("/admin/org/teams/t1", {
      permissions: ["teams:read", "users:read", "roles:read", "audit:read"],
    });
    const members = await screen.findByRole("list", { name: "Members" });
    expect(within(members).queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add… (member)" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Settings" })).toBeNull();
    // Values stand as text, no greyed-out controls (board Access084, D6).
    expect(screen.queryByRole("button", { name: "Change… (team roles)" })).toBeNull();
    expect(screen.queryAllByRole("checkbox")).toEqual([]);
    expect(screen.getByRole("heading", { level: 3, name: "Team roles" })).toBeTruthy();
  });

  // Board Access084, frame 11: "Open team space" opens the folder the server names.
  it("opens the team's space, and offers it only when the server names one", async () => {
    const { user, location } = await openAdmin("/admin/org/teams/t1", {
      setup: (admin) => {
        const team = admin.teams[0];
        if (team !== undefined) {
          team.spaceFolderId = "f-space";
        }
      },
    });
    await screen.findByRole("heading", { level: 1, name: "Analysts" });
    await user.click(screen.getByRole("link", { name: "Open team space" }));
    await waitFor(() => expect(location().pathname).toBe("/dashboards"));
    expect(location().search).toMatchObject({ folder: "f-space" });
  });

  // Board Access084, frame 11: the header line, the member search with its count, and the
  // custom role suffix.
  it("says what the team has, filters its members and marks custom roles", async () => {
    const { user } = await openAdmin("/admin/org/teams/t1", {
      setup: (admin) => {
        const team = admin.teams[0];
        if (team !== undefined) {
          team.spaceFolderId = "f-space";
          team.spaceDashboards = 23;
          team.roles = ["editor", "r1"];
        }
      },
    });
    expect(
      await screen.findByText(/^\d+ members? · \d+ team admins? · Team space with 23 dashboards$/),
    ).toBeTruthy();
    const list = await screen.findByRole("list", { name: "Members" });
    const all = within(list).getAllByRole("listitem").length;
    expect(all).toBe(1);
    expect(screen.getByText("1 member, 1 shown")).toBeTruthy();
    await user.type(screen.getByRole("searchbox", { name: "Search members" }), "zzz-nobody");
    expect(await screen.findByText("No member matches the search.")).toBeTruthy();
    const roles = screen.getByRole("list", { name: "Team roles" });
    expect(within(roles).getByText(/Auditor · custom role/)).toBeTruthy();
    expect(within(roles).getByText("Editor")).toBeTruthy();
  });

  it("says where each member comes from", async () => {
    await openAdmin("/admin/org/teams/t1", {
      setup: (admin) => {
        const team = admin.teams[0];
        if (team === undefined) {
          return;
        }
        const group = { group: "sa-daten", provider: "Entra ID", since: 0 };
        Object.assign(team.members[0] ?? {}, { byHand: true, addedByName: "Mira Okafor" });
        team.members.push(
          { ...member("u3", "Ada"), byHand: false, groups: [group] },
          { ...member("u4", "Linus"), byHand: true, groups: [group] },
          { ...member("u5", "Kofi"), byHand: false },
        );
        team.groupMembers = 2;
      },
    });
    const list = await screen.findByRole("list", { name: "Members" });
    expect(within(list).getByText(/^By hand · Mira Okafor, /)).toBeTruthy();
    expect(within(list).getByText("Group “sa-daten” · Entra ID")).toBeTruthy();
    expect(within(list).getByText("By hand, also group “sa-daten”")).toBeTruthy();
    expect(within(list).getByText("Through a group")).toBeTruthy();
    expect(screen.getByText(/members, 4 shown · 2 through a group, 2 by hand$/)).toBeTruthy();
  });

  it("hides the team space without one the user may open", async () => {
    await openAdmin("/admin/org/teams/t1");
    await screen.findByRole("heading", { level: 1, name: "Analysts" });
    expect(screen.queryByRole("link", { name: "Open team space" })).toBeNull();
  });

  it("renames a team in its settings, and undoes it", async () => {
    const { user, admin } = await openAdmin("/admin/org/teams/t1");
    await screen.findByRole("heading", { level: 1, name: "Analysts" });
    const field = within(await settingsCard()).getByLabelText("Team name");
    expect((field as HTMLInputElement).value).toBe("Analysts");
    await user.clear(field);
    await user.type(field, "Data team{Enter}");
    expect(await screen.findByRole("heading", { level: 1, name: "Data team" })).toBeTruthy();
    expect(admin.teams[0]?.name).toBe("Data team");
    expect(screen.getByText("The team is now called “Data team”.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(admin.teams[0]?.name).toBe("Analysts"));
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  });

  it("keeps a start dashboard the user may not open out of undo, and names it nowhere", async () => {
    const { user, admin } = await openAdmin("/admin/org/teams/t1", {
      setup: (state) => {
        Object.assign(state.teams[0] ?? {}, { startDashboard: null, startDashboardHidden: true });
      },
    });
    const card = await settingsCard();
    const start = within(card).getByLabelText("Start dashboard");
    expect(start.textContent).toContain("A dashboard you may not open");
    await pickOption(user, start, "None (the organization’s start page)");
    await waitFor(() => expect(admin.teams[0]?.startDashboardHidden).toBeUndefined());
    expect(admin.teams[0]?.startDashboard).toBeNull();
    expect(await screen.findByText("The team’s settings were saved.")).toBeTruthy();
    // Undo would have to name the hidden dashboard; it is not offered rather than clearing it.
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("reads the organization's look again after a team change (team time zone, start)", async () => {
    const { user, server } = await openAdmin("/admin/org/teams/t1");
    const card = await settingsCard();
    const before = sent(server, "GET").filter((path) => path.endsWith("/appearance")).length;
    await pickOption(user, within(card).getByLabelText("Time zone"), "Europe/Berlin");
    await waitFor(() =>
      expect(sent(server, "GET").filter((path) => path.endsWith("/appearance")).length).toBe(
        before + 1,
      ),
    );
  });

  it("sets the contact address and time zone for the team's members", async () => {
    const { user, admin } = await openAdmin("/admin/org/teams/t1");
    const card = await settingsCard();
    const email = within(card).getByLabelText("Contact email");
    await user.type(email, "kein Postfach");
    await user.tab();
    expect(await within(card).findByText("Enter a valid email address.")).toBeTruthy();
    expect(admin.teams[0]?.contactEmail ?? null).toBeNull();
    await user.clear(email);
    await user.type(email, "data@example.com");
    await user.tab();
    await waitFor(() => expect(admin.teams[0]?.contactEmail).toBe("data@example.com"));
    expect(within(card).queryByText("Enter a valid email address.")).toBeNull();
    expect(within(card).getAllByText("For members who chose none themselves.")).toHaveLength(2);

    await pickOption(user, within(card).getByLabelText("Time zone"), "Europe/Berlin");
    await waitFor(() => expect(admin.teams[0]?.timeZone).toBe("Europe/Berlin"));
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(admin.teams[0]?.timeZone).toBeNull());
  });

  it("hides deleting a team whose roles the user does not hold", async () => {
    await openAdmin("/admin/org/teams", {
      permissions: ALL_PERMISSIONS.filter((permission) => permission !== "audit:read"),
      setup: (admin) => {
        Object.assign(admin.teams[0] ?? {}, { roles: ["r1"] });
      },
    });
    const list = await screen.findByRole("list", { name: "Teams" });
    expect(within(list).getByRole("link", { name: "Analysts" })).toBeTruthy();
    expect(within(list).queryByRole("button", { name: "More for Analysts" })).toBeNull();
  });

  it("never offers the owner role, and stops at 20 roles", async () => {
    const { user } = await openAdmin("/admin/org/teams/t1", {
      setup: (admin) => {
        for (let index = 0; index < 20; index++) {
          admin.roles.push({
            id: `x${index}`,
            name: `Role ${index}`,
            description: "",
            builtin: false,
            permissions: [],
            createdAt: 0,
          });
        }
        Object.assign(admin.teams[0] ?? {}, {
          roles: Array.from({ length: 20 }, (_, index) => `x${index}`),
        });
      },
    });
    const roles = await openTeamRoles(user);
    await within(roles).findByRole("checkbox", { name: "Auditor" });
    expect(within(roles).queryByRole("checkbox", { name: "Owner" })).toBeNull();
    // Full: unchecked roles cannot be added, checked ones can still be removed.
    expect(
      (within(roles).getByRole("checkbox", { name: "Auditor" }) as HTMLInputElement).disabled,
    ).toBe(true);
    expect(
      (within(roles).getByRole("checkbox", { name: "Role 0" }) as HTMLInputElement).disabled,
    ).toBe(false);
  });

  it("does not let anyone take away a team role they do not hold", async () => {
    const { user } = await openAdmin("/admin/org/teams/t1", {
      permissions: ALL_PERMISSIONS.filter((permission) => permission !== "audit:read"),
      setup: (admin) => {
        Object.assign(admin.teams[0] ?? {}, { roles: ["r1"] });
      },
    });
    const roles = await openTeamRoles(user);
    const auditor = await within(roles).findByRole("checkbox", { name: "Auditor" });
    expect((auditor as HTMLInputElement).checked).toBe(true);
    expect((auditor as HTMLInputElement).disabled).toBe(true);
    // Changing members would give or take that role too.
    expect(
      screen.getByText(
        "The team’s roles have permissions you do not have, so you cannot add or remove its members.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add… (member)" })).toBeNull();
  });

  it("offers the roles the user holds while the team keeps one the user does not hold", async () => {
    const { user, admin } = await openAdmin("/admin/org/teams/t1", {
      permissions: ALL_PERMISSIONS.filter((permission) => permission !== "audit:read"),
      setup: (admin) => {
        Object.assign(admin.teams[0] ?? {}, { roles: ["r1"] });
      },
    });
    const roles = await openTeamRoles(user);
    // The server checks only the roles given and taken; the Auditor role the team keeps is
    // not touched, so the viewer role can be added (board Access084, D13). The Auditor role
    // itself stays out of reach.
    const viewer = await within(roles).findByRole("checkbox", { name: "Viewer" });
    const auditor = within(roles).getByRole("checkbox", { name: "Auditor" }) as HTMLInputElement;
    expect(auditor.disabled).toBe(true);
    expect(auditor.checked).toBe(true);
    expect((viewer as HTMLInputElement).disabled).toBe(false);
    await user.click(viewer);
    await waitFor(() => expect(admin.teams[0]?.roles).toEqual(["r1", "viewer"]));
  });

  it("lets a maintainer of the team manage its members without teams:members", async () => {
    const { user, admin } = await openAdmin("/admin/org/teams/t1", {
      permissions: ["teams:read", "users:read", "audit:read"],
      setup: (state) => {
        state.teams[0]?.members.push({
          userId: "u1",
          email: "ada@example.com",
          name: "Ada Lovelace",
          role: "maintainer",
          addedAt: 0,
        });
      },
    });
    const members = await screen.findByRole("list", { name: "Members" });
    await pickOption(
      user,
      within(members).getByRole("combobox", { name: "Team role of Grace Hopper" }),
      "member",
    );
    await waitFor(() => expect(admin.teams[0]?.members[0]?.role).toBe("member"));
  });

  // Board Access084, frame 11: a Team-Admin is told which roles they may give and take.
  it("tells a Team-Admin which team roles they may change", async () => {
    await openAdmin("/admin/org/teams/t1", {
      permissions: ["teams:read", "users:read", "roles:read", "audit:read"],
      setup: (state) => {
        const team = state.teams[0];
        if (team === undefined) return;
        team.roles = ["editor", "r1"];
        team.members.push({
          userId: "u1",
          email: "ada@example.com",
          name: "Ada Lovelace",
          role: "maintainer",
          addedAt: 0,
        });
      },
    });
    expect(
      await screen.findByText(
        "You can give and take roles whose permissions you hold yourself: Auditor. “Editor” was given by an admin; only someone who holds its permissions can change it.",
      ),
    ).toBeTruthy();
  });

  it("names several roles an admin gave in the plural", async () => {
    await openAdmin("/admin/org/teams/t1", {
      permissions: ["teams:read", "users:read", "roles:read", "audit:read"],
      setup: (state) => {
        const team = state.teams[0];
        if (team === undefined) return;
        team.roles = ["editor", "admin"];
        team.members.push({
          userId: "u1",
          email: "ada@example.com",
          name: "Ada Lovelace",
          role: "maintainer",
          addedAt: 0,
        });
      },
    });
    expect(
      await screen.findByText(
        /“Admin”, “Editor” were given by an admin; only someone who holds their permissions can change them\.$|“Editor”, “Admin” were given by an admin; only someone who holds their permissions can change them\.$/,
      ),
    ).toBeTruthy();
  });

  it("keeps a way out of the add dialog when everyone is in the team already", async () => {
    const { user } = await openAdmin("/admin/org/teams/t1", {
      setup: (admin) => {
        const team = admin.teams[0];
        if (team !== undefined) {
          team.members = admin.members.map((member) => ({
            userId: member.userId,
            email: member.email,
            name: member.name,
            role: "member" as const,
            addedAt: 0,
          }));
        }
      },
    });
    await screen.findByRole("list", { name: "Members" });
    const open = screen.getByRole("button", { name: "Add… (member)" });
    await user.click(open);
    const dialog = screen.getByRole("dialog", { name: "Add member to team" });
    expect(
      await within(dialog).findByText("Every member of the organization is already in this team."),
    ).toBeTruthy();
    // One way out: the close button in the title; the footer holds no Cancel.
    expect(within(dialog).queryByRole("button", { name: "Cancel" })).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(open);
  });

  it("does not undo the team's roles when someone changed them in the meantime", async () => {
    const { user, admin } = await openAdmin("/admin/org/teams/t1");
    const roles = await openTeamRoles(user);
    await user.click(await within(roles).findByRole("checkbox", { name: "Auditor" }));
    await screen.findByText("The roles of the team were changed.");
    Object.assign(admin.teams[0] ?? {}, { roles: ["editor", "r1"] });
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByText(/Not undone: someone else changed this/)).toBeTruthy();
    expect(admin.teams[0]?.roles).toEqual(["editor", "r1"]);
  });
});

/** A plain team member of the fake server. */
function member(userId: string, name: string) {
  return {
    userId,
    email: `${name.toLowerCase()}@example.com`,
    name,
    role: "member" as const,
    addedAt: 0,
  };
}
