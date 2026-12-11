import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { optionLabels, pickOption } from "../../test/select";
import { openAdmin, sent } from "./test/openAdmin";

/** Board Access084, frame 11: the team roles change in a dialog from the card's "Change…". */
async function openTeamRoles(user: UserEvent): Promise<HTMLElement> {
  await user.click(await screen.findByRole("button", { name: "Change… (team roles)" }));
  const dialog = await screen.findByRole("dialog", { name: /^Team roles of/ });
  return within(dialog).getByRole("group", { name: "Team roles" });
}

/** Board Access084: read pages, Team-Admins, server users and the server-admin band. */

describe("members and teams to read (D6)", () => {
  it("leads an editor from the administration's Members to the read page", async () => {
    await openAdmin("/admin/org/members", { permissions: ["users:read", "teams:read"] });
    expect(await screen.findByRole("heading", { level: 1, name: "Members" })).toBeTruthy();
    expect(
      screen.getByText(
        "Who works in Analytical Engines. Read only. Admins manage members: Ada Lovelace.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "No access" })).toBeNull();
    const list = await screen.findByRole("list", { name: "Members" });
    expect(within(list).getByText("Grace Hopper")).toBeTruthy();
    // Values as text, no controls.
    expect(within(list).queryByRole("combobox")).toBeNull();
    expect(within(list).queryByRole("button")).toBeNull();
    const tabs = screen.getByRole("navigation", { name: "Members and teams" });
    expect(within(tabs).getByRole("link", { name: "Teams" })).toBeTruthy();
  });

  it("lists teams with their Team-Admins and explains the names it cannot show", async () => {
    await openAdmin("/admin/org/teams", { permissions: ["teams:read"] });
    const list = await screen.findByRole("list", { name: "Teams" });
    expect(within(list).getByRole("link", { name: "Analysts" })).toBeTruthy();
    expect(within(list).getByText(/Team admin: Grace Hopper/)).toBeTruthy();
    expect(screen.getByText(/You see the names of members in your own teams/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New team…" })).toBeNull();
  });

  it("lets a Team-Admin without users:read rename the team and add someone by name", async () => {
    const { user, admin } = await openAdmin("/teams/t1", {
      permissions: ["teams:read"],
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
    expect(await screen.findByRole("heading", { level: 1, name: "Analysts" })).toBeTruthy();
    const settings = await screen.findByRole("region", { name: "Settings" });
    expect(within(settings).getByLabelText("Team name")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Add… (member)" }));
    const dialog = screen.getByRole("dialog", { name: "Add member to team" });
    await user.type(within(dialog).getByLabelText("Search members"), "Alan");
    await within(dialog).findByText("Alan Turing");
    await user.click(within(dialog).getByRole("button", { name: "Add" }));
    expect(await screen.findByText("Alan Turing was added to the team.")).toBeTruthy();
    expect(admin.teams[0]?.members.map((member) => member.userId)).toContain("u3");
  });

  it("lets a Team-Admin change the roles they hold while a stronger one stays (D13)", async () => {
    const { user, admin } = await openAdmin("/teams/t1", {
      permissions: ["teams:read", "roles:read", "audit:read"],
      setup: (state) => {
        const team = state.teams[0];
        team?.members.push({
          userId: "u1",
          email: "ada@example.com",
          name: "Ada Lovelace",
          role: "maintainer",
          addedAt: 0,
        });
        if (team !== undefined) {
          team.roles = ["admin"];
        }
      },
    });
    const roles = await openTeamRoles(user);
    const auditor = await within(roles).findByRole("checkbox", { name: "Auditor" });
    expect(
      (within(roles).getByRole("checkbox", { name: "Admin" }) as HTMLInputElement).disabled,
    ).toBe(true);
    expect((auditor as HTMLInputElement).disabled).toBe(false);
    await user.click(auditor);
    await waitFor(() => expect(admin.teams[0]?.roles).toEqual(["admin", "r1"]));
  });
});

describe("server users", () => {
  it("searches on the server and offers no lock or password for oneself", async () => {
    const { user, server } = await openAdmin("/admin/server/users", { isServerAdmin: true });
    const list = await screen.findByRole("list", { name: "Users" });
    // Oneself: the menu offers neither a lock nor a password; someone else's offers both.
    await user.click(within(list).getByRole("button", { name: "More for Ada Lovelace" }));
    const own = screen.getByRole("menu");
    expect(within(own).getByRole("menuitem", { name: "Rename…" })).toBeTruthy();
    expect(within(own).queryByRole("menuitem", { name: "Lock…" })).toBeNull();
    expect(within(own).queryByRole("menuitem", { name: "Set password…" })).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(within(list).getByRole("button", { name: "More for Grace Hopper" }));
    const other = screen.getByRole("menu");
    expect(within(other).getByRole("menuitem", { name: "Lock…" })).toBeTruthy();
    expect(within(other).getByRole("menuitem", { name: "Set password…" })).toBeTruthy();
    await user.keyboard("{Escape}");
    await user.type(screen.getByLabelText("Search name or email"), "grace");
    await waitFor(() =>
      expect(sent(server, "GET").some((path) => path.includes("q=grace"))).toBe(true),
    );
    // The list loads again for the search; only Grace matches.
    await waitFor(() => {
      const found = screen.getByRole("list", { name: "Users" });
      expect(within(found).queryByText("Alan Turing")).toBeNull();
      expect(within(found).getByText("Grace Hopper")).toBeTruthy();
    });
  });

  it("shows one account with its organizations and sessions, and signs it out", async () => {
    const { user, admin } = await openAdmin("/admin/server/users/u2", { isServerAdmin: true });
    expect(await screen.findByRole("heading", { level: 1, name: "Grace Hopper" })).toBeTruthy();
    const orgs = await screen.findByRole("list", { name: "Organizations" });
    expect(within(orgs).getByText("Analytical Engines")).toBeTruthy();
    expect(within(orgs).getByText("Editor")).toBeTruthy();
    await screen.findByRole("list", { name: "Sessions" });
    await user.click(screen.getByRole("button", { name: "Sign out everywhere" }));
    const dialog = screen.getByRole("alertdialog", { name: "Sign out everywhere" });
    // Cancel next to the danger button (board Access084, frame 9); focus starts on it.
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    await user.click(within(dialog).getByRole("button", { name: "Sign out everywhere" }));
    expect(await screen.findByText("Sessions ended: 1")).toBeTruthy();
    expect(admin.endedSessions.has("u2")).toBe(true);
  });

  // RG-8: the role changes in the row, with undo; removing takes only the membership.
  it("changes an account's role in an organization and removes it from there", async () => {
    const { user, admin } = await openAdmin("/admin/server/users/u2", { isServerAdmin: true });
    await screen.findByRole("list", { name: "Organizations" });
    await pickOption(user, screen.getByLabelText("Role in Analytical Engines"), "Admin");
    expect(await screen.findByText("Role in Analytical Engines changed.")).toBeTruthy();
    expect(admin.members.find((member) => member.userId === "u2")?.role).toBe("admin");
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(admin.members.find((member) => member.userId === "u2")?.role).toBe("editor"),
    );
    await user.click(screen.getByRole("button", { name: "More actions for Analytical Engines" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove from organization…" }));
    const dialog = screen.getByRole("dialog", {
      name: "Remove Grace Hopper from Analytical Engines?",
    });
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(
      await screen.findByText("Grace Hopper is no longer a member of Analytical Engines."),
    ).toBeTruthy();
    expect(admin.members.some((member) => member.userId === "u2")).toBe(false);
    expect(admin.users.some((account) => account.id === "u2")).toBe(true);
  });

  it("opens an organization's menu on a right click in its row (board ContextMenus086, D5)", async () => {
    const { user } = await openAdmin("/admin/server/users/u2", { isServerAdmin: true });
    const orgs = await screen.findByRole("list", { name: "Organizations" });
    const name = within(orgs).getByText("Analytical Engines");
    expect(fireEvent.contextMenu(name, { clientX: 20, clientY: 20 })).toBe(false);
    const menu = await screen.findByRole("menu", { name: /^Analytical Engines/ });
    await user.click(within(menu).getByRole("menuitem", { name: "Remove from organization…" }));
    expect(
      screen.getByRole("dialog", { name: "Remove Grace Hopper from Analytical Engines?" }),
    ).toBeTruthy();
  });

  it("adds an account to an organization directly", async () => {
    const { user, admin, server } = await openAdmin("/admin/server/users/u4", {
      isServerAdmin: true,
      setup: (state) => {
        state.users.push({
          id: "u4",
          email: "mary@example.com",
          name: "Mary Somerville",
          isServerAdmin: false,
          disabled: false,
          createdAt: 0,
        });
        state.orgs.push({ id: "o2", name: "Difference Engines", memberCount: 2, createdAt: 0 });
      },
    });
    expect(await screen.findByText("No organization")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Add to organization" }));
    const dialog = screen.getByRole("dialog", {
      name: "Add Mary Somerville to an organization",
    });
    // The search runs on the server.
    await user.type(await within(dialog).findByLabelText("Search organizations"), "analytical");
    await waitFor(() =>
      expect(
        sent(server, "GET").some(
          (path) => path.includes("/api/admin/orgs?") && path.includes("q=analytical"),
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(within(dialog).queryByRole("option", { name: "Difference Engines" })).toBeNull(),
    );
    await user.click(await within(dialog).findByRole("button", { name: "Add" }));
    expect(
      await screen.findByText("Mary Somerville is now a member of Analytical Engines."),
    ).toBeTruthy();
    expect(admin.members.some((member) => member.userId === "u4")).toBe(true);
  });

  it("searches every organization on the server from the organization menu", async () => {
    const { user, server } = await openAdmin("/admin/org/members", {
      isServerAdmin: true,
      setup: (state) => {
        state.orgs.push({ id: "o2", name: "Difference Engines", memberCount: 2, createdAt: 0 });
      },
    });
    await user.click(document.querySelector("button.org-switcher") as HTMLElement);
    await user.click(await screen.findByRole("menuitem", { name: "All organizations…" }));
    const dialog = await screen.findByRole("dialog", { name: "All organizations" });
    expect(await within(dialog).findByText("2 of 2")).toBeTruthy();
    await user.type(within(dialog).getByLabelText("Search organizations"), "difference");
    expect(await within(dialog).findByText("1 of 2")).toBeTruthy();
    const list = within(dialog).getByRole("list", { name: "All organizations" });
    expect(within(list).getByText("Difference Engines")).toBeTruthy();
    expect(within(list).queryByText("Analytical Engines")).toBeNull();
    expect(
      sent(server, "GET").some(
        (path) => path.includes("/api/admin/orgs?") && path.includes("q=difference"),
      ),
    ).toBe(true);
  });
});

/** 250 organizations more than the one the test starts in, as the server lists them (200 a page). */
function manyOrgs(state: {
  orgs: { id: string; name: string; memberCount: number; createdAt: number }[];
  pageSize: number;
}) {
  state.pageSize = 200;
  for (let index = 1; index <= 250; index += 1) {
    const number = String(index).padStart(3, "0");
    state.orgs.push({ id: `w${number}`, name: `Works ${number}`, memberCount: 1, createdAt: 0 });
  }
}

describe("more than one page of organizations", () => {
  it("reaches every match in All organizations through Show more", async () => {
    const { user } = await openAdmin("/admin/org/members", {
      isServerAdmin: true,
      setup: manyOrgs,
    });
    await user.click(document.querySelector("button.org-switcher") as HTMLElement);
    await user.click(await screen.findByRole("menuitem", { name: "All organizations…" }));
    const dialog = await screen.findByRole("dialog", { name: "All organizations" });
    expect(await within(dialog).findByText("251 of 251")).toBeTruthy();
    const list = within(dialog).getByRole("list", { name: "All organizations" });
    expect(within(list).getByText("Works 199")).toBeTruthy();
    expect(within(list).queryByText("Works 250")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Show more" }));
    expect(await within(list).findByText("Works 250")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("reaches every organization when adding an account to one", async () => {
    const { user, server } = await openAdmin("/admin/server/users/u4", {
      isServerAdmin: true,
      setup: (state) => {
        state.users.push({
          id: "u4",
          email: "mary@example.com",
          name: "Mary Somerville",
          isServerAdmin: false,
          disabled: false,
          createdAt: 0,
        });
        manyOrgs(state);
      },
    });
    expect(await screen.findByText("No organization")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Add to organization" }));
    const dialog = screen.getByRole("dialog", {
      name: "Add Mary Somerville to an organization",
    });
    const select = await within(dialog).findByRole("combobox", { name: "Organization" });
    expect(optionLabels(select)).toHaveLength(200);
    await user.click(within(dialog).getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(optionLabels(select)).toHaveLength(251));
    expect(within(dialog).queryByRole("button", { name: "Show more" })).toBeNull();
    await pickOption(user, select, "Works 250");
    await user.click(within(dialog).getByRole("button", { name: "Add" }));
    // The fake serves only the organization the test signs in to; the call itself is the point.
    await waitFor(() => expect(sent(server, "POST")).toContain("/api/orgs/w250/members"));
  });
});

describe("server-admin band (D14)", () => {
  afterEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("says where a server admin works without a membership, and folds into the top bar", async () => {
    window.localStorage.setItem("kalzit.org.u1", "o9");
    const { user } = await openAdmin("/admin/server/instances", {
      isServerAdmin: true,
      user: { serverAdminOrgs: [{ id: "o9", name: "Werk Nord", openedAt: 0 }] },
    });
    const text = await screen.findByText(/You are working in Werk Nord/);
    const band = text.closest("section") as HTMLElement;
    expect(band.getAttribute("aria-label")).toBe("Server admin access notice");
    expect(
      within(band).getByText(
        "You are working in Werk Nord as a server admin without being a member. Your changes appear in the organization’s audit log.",
      ),
    ).toBeTruthy();
    expect(within(band).getByRole("button", { name: "Back to Analytical Engines" })).toBeTruthy();
    await user.click(within(band).getByRole("button", { name: "Collapse" }));
    expect(screen.queryByText(/You are working in Werk Nord/)).toBeNull();
    // Never gone completely: the field in the top bar opens it again.
    const field = document.querySelector<HTMLElement>(".top-bar__tools .server-admin-field");
    expect(field?.textContent).toBe("Server admin access");
    await user.click(field as HTMLElement);
    expect(await screen.findByText(/You are working in Werk Nord/)).toBeTruthy();
  });
});
