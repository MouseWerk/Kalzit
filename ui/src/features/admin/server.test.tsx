import { screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { openOptions, optionLabels, pickOption } from "../../test/select";
import { openAdmin, sent } from "./test/openAdmin";

async function usersList() {
  return screen.findByRole("list", { name: "Users" });
}

/** Opens a user's row menu, the one place for the row's actions (UIP-16), and picks an item. */
async function choose(user: UserEvent, name: string, item: string) {
  await user.click(screen.getByRole("button", { name: `More for ${name}` }));
  await user.click(screen.getByRole("menuitem", { name: item }));
}

describe("server users", () => {
  it("lists every account and marks the signed-in one", async () => {
    await openAdmin("/admin/server/users", { isServerAdmin: true });
    const list = await usersList();
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(within(rows[0] as HTMLElement).getByText("(you)")).toBeTruthy();
    // Rights show as a badge; no checkbox beside the name changes them with one click.
    expect(
      within(rows[0] as HTMLElement).getByText("Server admin", { selector: ".badge" }),
    ).toBeTruthy();
    expect(within(rows[1] as HTMLElement).queryByText("Server admin")).toBeNull();
    expect(within(list).queryByRole("checkbox")).toBeNull();
  });

  it("makes someone a server admin after confirming, with undo", async () => {
    const { user, admin, server } = await openAdmin("/admin/server/users", {
      isServerAdmin: true,
    });
    await usersList();
    await choose(user, "Grace Hopper", "Make server admin…");
    const dialog = screen.getByRole("dialog", { name: "Make server admin" });
    expect(within(dialog).getByText(/manage every organization/)).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(sent(server, "PATCH")).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "Make server admin" }));
    expect(await screen.findByText("Grace Hopper is now a server admin.")).toBeTruthy();
    expect(admin.users[1]?.isServerAdmin).toBe(true);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(admin.users[1]?.isServerAdmin).toBe(false));
  });

  it("asks before giving up one's own server admin role, starting on Cancel, without undo", async () => {
    const { user, admin, server, location } = await openAdmin("/admin/server/users", {
      isServerAdmin: true,
      setup: (state) => {
        // Another admin exists, so the server allows it.
        Object.assign(state.users[1] ?? {}, { isServerAdmin: true });
      },
    });
    await usersList();
    await choose(user, "Ada Lovelace", "Stop being a server admin…");
    const dialog = screen.getByRole("dialog", { name: "Stop being a server admin" });
    expect(within(dialog).getByText(/cannot undo this yourself/)).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sent(server, "PATCH")).toEqual([]);

    await choose(user, "Ada Lovelace", "Stop being a server admin…");
    const sessionReads = sent(server, "GET").filter((path) => path === "/api/me").length;
    await user.click(screen.getByRole("button", { name: "Stop being a server admin" }));
    await waitFor(() => expect(location().pathname).toBe("/admin"));
    expect(admin.users[0]?.isServerAdmin).toBe(false);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    // The session is read again: the server sections and their controls are gone.
    await waitFor(() => expect(screen.queryByRole("link", { name: "Users" })).toBeNull());
    expect(screen.queryByRole("list", { name: "Users" })).toBeNull();
    expect(sent(server, "GET").filter((path) => path === "/api/me").length).toBeGreaterThan(
      sessionReads,
    );
    // The overview confirms it and lists only the organization's sections, as does the sidebar.
    const status = await screen.findByRole("status");
    expect(within(status).getByText("Ada Lovelace is no longer a server admin.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Server" })).toBeNull();
    expect(screen.getByRole("region", { name: "Organization “Analytical Engines”" })).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    const sections = within(nav).getByRole("list", { name: "Administration sections" });
    expect(within(sections).queryByRole("link", { name: "Server settings" })).toBeNull();
    // The organization's sections stay: Members has its own entry, Roles is listed here.
    expect(within(sections).getByRole("link", { name: "Roles" })).toBeTruthy();
    expect(within(nav).getByRole("link", { name: "Members" })).toBeTruthy();
  });

  it("explains that the last server admin stays", async () => {
    const { user, admin } = await openAdmin("/admin/server/users", { isServerAdmin: true });
    await usersList();
    await choose(user, "Ada Lovelace", "Stop being a server admin…");
    await user.click(screen.getByRole("button", { name: "Stop being a server admin" }));
    const dialog = screen.getByRole("dialog");
    expect(
      await within(dialog).findByText(
        "This is the last server admin. Make another user a server admin first; the server always needs one.",
      ),
    ).toBeTruthy();
    expect(admin.users[0]?.isServerAdmin).toBe(true);
  });

  it("asks before locking, saying that it signs the user out", async () => {
    const { user, admin } = await openAdmin("/admin/server/users", { isServerAdmin: true });
    const list = await usersList();
    await choose(user, "Grace Hopper", "Lock…");
    const dialog = screen.getByRole("dialog", { name: "Lock user" });
    expect(within(dialog).getByText(/signed out everywhere at once/)).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    await user.click(within(dialog).getByRole("button", { name: "Lock" }));
    expect(
      await screen.findByText("Grace Hopper is locked and can no longer sign in."),
    ).toBeTruthy();
    expect(admin.users[1]?.disabled).toBe(true);
    // The row says so with a neutral badge (RG-16).
    const row = within(list)
      .getByRole("link", { name: "Grace Hopper" })
      .closest("li") as HTMLElement;
    expect(within(row).getByText("Locked", { selector: ".badge" })).toBeTruthy();

    // Unlocking needs no confirmation, and has an undo like every other instant change.
    await choose(user, "Grace Hopper", "Unlock");
    expect(await screen.findByText("Grace Hopper can sign in again.")).toBeTruthy();
    expect(admin.users[1]?.disabled).toBe(false);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(admin.users[1]?.disabled).toBe(true));
  });

  it("explains why the last owner of an organization cannot be locked", async () => {
    const { user, admin } = await openAdmin("/admin/server/users", {
      isServerAdmin: true,
      setup: (state) => {
        // Another server admin exists; Grace is the only owner of the organization. Locking
        // oneself is refused on its own (RG-13), so the test locks someone else.
        Object.assign(state.users[1] ?? {}, { isServerAdmin: true });
        for (const member of state.members) {
          member.role =
            member.userId === "u2" ? "owner" : member.role === "owner" ? "admin" : member.role;
        }
      },
    });
    await usersList();
    await choose(user, "Grace Hopper", "Lock…");
    await user.click(screen.getByRole("button", { name: "Lock" }));
    expect(
      await within(screen.getByRole("dialog")).findByText(
        /cannot be locked: it is the last server admin, or the last owner of an organization/,
      ),
    ).toBeTruthy();
    expect(admin.users[1]?.disabled).toBe(false);
  });

  it("creates a user, checking fields first and showing the server's answer at the field", async () => {
    const { user, admin } = await openAdmin("/admin/server/users", { isServerAdmin: true });
    await usersList();
    await user.click(screen.getByRole("button", { name: "New user…" }));
    const dialog = screen.getByRole("dialog", { name: "New user" });
    await user.click(within(dialog).getByLabelText("Name"));
    await user.paste("Katherine Johnson");
    await user.click(within(dialog).getByLabelText("Email address"));
    await user.paste("katherine");
    await user.click(within(dialog).getByLabelText("Password"));
    await user.paste("short");
    await user.click(within(dialog).getByRole("button", { name: "Create user" }));
    expect(within(dialog).getByText("Enter an email address like name@example.com.")).toBeTruthy();
    expect(within(dialog).getByText("The password needs at least 12 characters.")).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByLabelText("Email address"));

    // An address another account has: 409 conflict with field email, shown at the field.
    await user.clear(within(dialog).getByLabelText("Email address"));
    await user.click(within(dialog).getByLabelText("Email address"));
    await user.paste("grace@example.com");
    await user.type(within(dialog).getByLabelText("Password"), " and longer");
    await user.click(within(dialog).getByRole("button", { name: "Create user" }));
    const email = within(dialog).getByLabelText("Email address");
    expect(
      await within(dialog).findByText("An account with this email address already exists."),
    ).toBeTruthy();
    expect(email.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(email);

    await user.clear(email);
    await user.click(email);
    await user.paste("katherine@example.com");
    await user.click(within(dialog).getByRole("button", { name: "Create user" }));
    expect(await screen.findByText("Katherine Johnson was created.")).toBeTruthy();
    expect(admin.users.map((candidate) => candidate.email)).toContain("katherine@example.com");
  });

  it("puts a new user into an organization with a role at once", async () => {
    const { user, admin } = await openAdmin("/admin/server/users", { isServerAdmin: true });
    await usersList();
    await user.click(screen.getByRole("button", { name: "New user…" }));
    const dialog = screen.getByRole("dialog", { name: "New user" });
    await user.click(within(dialog).getByLabelText("Name"));
    await user.paste("Mary Jackson");
    await user.click(within(dialog).getByLabelText("Email address"));
    await user.paste("mary@example.com");
    await user.click(within(dialog).getByLabelText("Password"));
    await user.paste("a long enough password");
    // Without a pick no role is asked: the rule for new accounts decides.
    expect(within(dialog).queryByLabelText("Role there")).toBeNull();
    const org = admin.orgs[0];
    if (org === undefined) throw new Error("expected an organization");
    await pickOption(user, within(dialog).getByLabelText(/^Organization/), org.name);
    await pickOption(user, within(dialog).getByLabelText("Role there"), "Editor");
    await user.click(within(dialog).getByRole("button", { name: "Create user" }));
    expect(await screen.findByText("Mary Jackson was created.")).toBeTruthy();
    const created = admin.users.find((candidate) => candidate.email === "mary@example.com");
    expect(admin.createdJoins).toEqual([{ userId: created?.id, orgId: org.id, role: "editor" }]);
  });

  // The rule's organization is full: the account is made, and the notice says where it is not.
  it("says when a new user could not join the rule's full organization", async () => {
    const { user } = await openAdmin("/admin/server/users", {
      isServerAdmin: true,
      setup: (admin) => {
        admin.fullRuleOrg = { orgId: "o-full", orgName: "Lagerhaus" };
      },
    });
    await usersList();
    await user.click(screen.getByRole("button", { name: "New user…" }));
    const dialog = screen.getByRole("dialog", { name: "New user" });
    await user.click(within(dialog).getByLabelText("Name"));
    await user.paste("Ida Rhodes");
    await user.click(within(dialog).getByLabelText("Email address"));
    await user.paste("ida@example.com");
    await user.click(within(dialog).getByLabelText("Password"));
    await user.paste("a long enough password");
    await user.click(within(dialog).getByRole("button", { name: "Create user" }));
    expect(
      await screen.findByText(
        "Ida Rhodes was created but not added to Lagerhaus: it has reached its member limit.",
      ),
    ).toBeTruthy();
  });

  it("sets a password for a user and says that it signs them out", async () => {
    const { user, server } = await openAdmin("/admin/server/users", { isServerAdmin: true });
    await usersList();
    await choose(user, "Grace Hopper", "Set password…");
    const dialog = screen.getByRole("dialog", { name: "New password for Grace Hopper" });
    expect(within(dialog).getByText(/signed out everywhere/)).toBeTruthy();
    await user.click(within(dialog).getByLabelText("New password"));
    await user.paste("a long new password");
    await user.click(within(dialog).getByRole("button", { name: "Set password" }));
    expect(await screen.findByText("The password of Grace Hopper was changed.")).toBeTruthy();
    expect(server.calls.filter((call) => call.method === "PATCH")).toEqual([
      { method: "PATCH", path: "/api/admin/users/u2", body: { password: "a long new password" } },
    ]);
  });

  it("is hidden from members who are not server admins", async () => {
    await openAdmin("/admin", { isServerAdmin: false });
    const sections = await screen.findByRole("list", { name: "Administration sections" });
    expect(within(sections).queryByRole("link", { name: "Users" })).toBeNull();
    expect(within(sections).getByRole("link", { name: "Roles" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Server" })).toBeNull();
  });
});

describe("server organizations", () => {
  it("creates an organization with its first owner and renames one", async () => {
    const { user, admin } = await openAdmin("/admin/server/organizations", { isServerAdmin: true });
    const list = await screen.findByRole("list", { name: "Organizations" });
    expect(within(list).getByText("Analytical Engines")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "New organization…" }));
    const dialog = screen.getByRole("dialog", { name: "New organization" });
    await user.click(within(dialog).getByLabelText("Organization name"));
    await user.paste("Difference Engines");
    await pickOption(user, await within(dialog).findByLabelText("Owner"), "u2");
    await user.click(within(dialog).getByRole("button", { name: "Create organization" }));
    expect(await screen.findByText("Organization “Difference Engines” was created.")).toBeTruthy();
    expect(admin.orgs.map((org) => org.name)).toContain("Difference Engines");

    await user.click(screen.getByRole("button", { name: "Rename Analytical Engines…" }));
    const rename = screen.getByRole("dialog", { name: "Rename organization" });
    const field = within(rename).getByLabelText("Organization name");
    await user.clear(field);
    await user.type(field, "Engines");
    await user.click(within(rename).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(admin.orgs[0]?.name).toBe("Engines"));
  });

  it("puts an organization's sign-in rules back to the server's after asking", async () => {
    const { user, server } = await openAdmin("/admin/server/organizations", {
      isServerAdmin: true,
    });
    await screen.findByRole("list", { name: "Organizations" });
    await user.click(
      screen.getByRole("button", { name: "Reset sign-in rules of Analytical Engines…" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Reset the sign-in rules of Analytical Engines?",
    });
    await user.click(within(dialog).getByRole("button", { name: "Reset rules" }));
    expect(
      await screen.findByText("The sign-in rules of Analytical Engines follow the server again."),
    ).toBeTruthy();
    const call = server.calls.find((c) => c.path.endsWith("/sign-in-rules"));
    expect(call?.method).toBe("PATCH");
    expect(call?.body).toEqual({ localPassword: "inherit", twoFactorRequired: "inherit" });
  });

  it("says when no account could own a new organization", async () => {
    const { user } = await openAdmin("/admin/server/organizations", {
      isServerAdmin: true,
      setup: (state) => {
        for (const account of state.users) {
          account.disabled = true;
        }
      },
    });
    await screen.findByRole("list", { name: "Organizations" });
    await user.click(screen.getByRole("button", { name: "New organization…" }));
    const dialog = screen.getByRole("dialog", { name: "New organization" });
    expect(await within(dialog).findByText(/There is no account that can sign in/)).toBeTruthy();
    expect(
      within(dialog)
        .getByRole("button", { name: "Create organization" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("pages through owners beyond the first page of accounts", async () => {
    const { user } = await openAdmin("/admin/server/organizations", {
      isServerAdmin: true,
      setup: (state) => {
        state.pageSize = 2;
      },
    });
    await screen.findByRole("list", { name: "Organizations" });
    await user.click(screen.getByRole("button", { name: "New organization…" }));
    const dialog = screen.getByRole("dialog", { name: "New organization" });
    const owner = await within(dialog).findByLabelText("Owner");
    expect(optionLabels(owner)).toHaveLength(2);
    await user.click(within(dialog).getByRole("button", { name: "Show more" }));
    openOptions(owner);
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(3));
  });
});

describe("administration overview", () => {
  it("lists the sections the member may open, with what each is for", async () => {
    await openAdmin("/admin", {
      permissions: ["audit:read", "settings:read"],
      isServerAdmin: true,
    });
    const org = await screen.findByRole("region", { name: "Organization “Analytical Engines”" });
    expect(
      within(org)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual(["/settings/organization", "/admin/audit"]);
    const server = screen.getByRole("region", { name: "Server" });
    expect(within(server).getAllByRole("link")).toHaveLength(7);
    // Server administrators see how many accounts and organizations the server has, with a
    // spoken unit next to the bare number.
    const users = within(server).getByRole("link", { name: /^Users/ });
    await waitFor(() =>
      expect(users.querySelector(".admin-row__count [aria-hidden]")?.textContent).toMatch(/^\d+$/),
    );
    expect(users.textContent).toMatch(/\d+ entries/);
    expect(
      within(server)
        .getByRole("link", { name: /^Organizations/ })
        .querySelector(".admin-row__count"),
    ).not.toBeNull();
    // A server admin finds usage under Server, for every organization, not twice.
    expect(
      within(server)
        .getByRole("link", { name: /^Usage/ })
        .getAttribute("href"),
    ).toBe("/admin/usage");
  });

  it("shows how many entries a section holds, only where the member may open it", async () => {
    await openAdmin("/admin", { permissions: ["users:read", "audit:read"], isServerAdmin: false });
    const org = await screen.findByRole("region", { name: "Organization “Analytical Engines”" });
    const members = within(org).getByRole("link", { name: /^Members/ });
    await waitFor(() =>
      expect(members.querySelector(".admin-row__count [aria-hidden]")?.textContent).toMatch(
        /^\d+$/,
      ),
    );
    // Audit has no number, and no server rows for a member who is no server admin.
    expect(
      within(org)
        .getByRole("link", { name: /^Audit/ })
        .querySelector(".admin-row__count"),
    ).toBeNull();
    expect(screen.queryByRole("region", { name: "Server" })).toBeNull();
  });

  it("lists usage in the organization for an organization admin", async () => {
    await openAdmin("/admin", { permissions: ["audit:read"] });
    const org = await screen.findByRole("region", { name: "Organization “Analytical Engines”" });
    expect(
      within(org)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual(["/admin/audit", "/admin/usage"]);
  });

  it("marks the current section in the section navigation", async () => {
    await openAdmin("/admin/teams");
    const sections = await screen.findByRole("list", { name: "Administration sections" });
    await waitFor(() =>
      expect(
        within(sections).getByRole("link", { name: "Teams" }).getAttribute("aria-current"),
      ).toBe("page"),
    );
  });
});
