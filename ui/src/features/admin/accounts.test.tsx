import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { pickOption } from "../../test/select";
import { fakeProvisioned } from "../provisioning/test/fakeProvisioning";
import { openAdmin, sent } from "./test/openAdmin";

/** Board Access084, frames 3, 8 and 9: the organization detail and the account's own changes. */

describe("organization detail (RG-2)", () => {
  it("opens from the list with its overview and tabs", async () => {
    const { user } = await openAdmin("/admin/server/organizations", { isServerAdmin: true });
    await user.click(await screen.findByRole("link", { name: "Analytical Engines" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Analytical Engines" }),
    ).toBeTruthy();
    const tabs = screen.getByRole("tablist", { name: "Areas of the organization" });
    expect(
      within(tabs)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Overview", "Members", "Teams", "Roles", "Settings", "Quotas", "Audit log"]);
    const overview = await screen.findByRole("list", { name: "Overview" });
    expect(within(overview).getByText("Owners")).toBeTruthy();
    expect(within(overview).getByText("Ada Lovelace")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open organization" })).toBeTruthy();
  });

  it("shows the organization's members in their tab, with the address kept in the link", async () => {
    const { user } = await openAdmin("/admin/server/organizations/o1", { isServerAdmin: true });
    await user.click(await screen.findByRole("tab", { name: "Members" }));
    expect(screen.getByRole("tab", { name: "Members" }).getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByText("Grace Hopper")).toBeTruthy();
    // The detail keeps one h1: the tab's own page adds none.
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("reads the files' records of the organization shown, not of the current one", async () => {
    // The current organization stays o1; the detail shows o2, where the fake grants its role.
    const { server } = await openAdmin("/admin/server/organizations/o2?tab=roles", {
      isServerAdmin: true,
      user: {
        orgs: [
          { id: "o1", name: "Analytical Engines", role: "tester" },
          { id: "o2", name: "Difference Engines", role: "tester" },
        ],
      },
      setup: (admin) => {
        admin.orgs.push({ id: "o2", name: "Difference Engines", memberCount: 2, createdAt: 0 });
      },
      setupServer: (fake) => {
        fake.areas.provisioning.resources.push({
          ...fakeProvisioned({
            kind: "role",
            uid: "auditor",
            resourceId: "r1",
            name: "Auditor",
            path: "roles/auditor.yaml",
          }),
          orgId: "o2",
        });
      },
    });
    const row = (await screen.findByRole("link", { name: "Auditor" })).closest("li");
    expect(row).not.toBeNull();
    expect(await within(row as HTMLElement).findByRole("button", { name: "File" })).toBeTruthy();
    const asked = sent(server, "GET").filter((path) => path.includes("/provisioning/resources"));
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((path) => path.startsWith("/api/orgs/o2/"))).toBe(true);
  });

  it("settings hold the server admin's own decisions and the delete", async () => {
    const { user } = await openAdmin("/admin/server/organizations/o1?tab=settings", {
      isServerAdmin: true,
    });
    const settings = await screen.findByRole("list", { name: "Settings" });
    expect(within(settings).getByText("Sign-in rules")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Delete organization…" }));
    expect(
      await screen.findByRole("dialog", { name: "Delete the only organization?" }),
    ).toBeTruthy();
  });
});

describe("account changes (RG-7, RG-15, RG-41)", () => {
  it("marks a technical account with undo", async () => {
    const { user, admin } = await openAdmin("/admin/server/users/u2", { isServerAdmin: true });
    const toggle = await screen.findByRole("switch", {
      name: "Grace Hopper is a technical account",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await user.click(toggle);
    expect(await screen.findByText("Grace Hopper is now a technical account.")).toBeTruthy();
    expect(admin.users.find((account) => account.id === "u2")?.technical).toBe(true);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(admin.users.find((account) => account.id === "u2")?.technical).toBe(false),
    );
  });

  it("sends a confirmation to a new address and withdraws it", async () => {
    const { user, admin } = await openAdmin("/admin/server/users/u2", { isServerAdmin: true });
    await user.click(await screen.findByRole("button", { name: "Change…" }));
    const dialog = screen.getByRole("dialog", {
      name: "Change the email address of Grace Hopper",
    });
    // One way out: the close button in the title.
    expect(within(dialog).queryByRole("button", { name: "Cancel" })).toBeNull();
    await user.type(within(dialog).getByLabelText("New address"), "alan@example.com");
    await user.click(within(dialog).getByRole("button", { name: "Send confirmation" }));
    expect(
      await within(dialog).findByText("An account with this email address already exists."),
    ).toBeTruthy();
    await user.clear(within(dialog).getByLabelText("New address"));
    await user.type(within(dialog).getByLabelText("New address"), "grace.h@example.com");
    await user.click(within(dialog).getByRole("button", { name: "Send confirmation" }));
    expect(
      await screen.findByText("The confirmation link went to grace.h@example.com."),
    ).toBeTruthy();
    expect(admin.users.find((account) => account.id === "u2")?.email).toBe("grace@example.com");
    expect(await screen.findByText("New address waiting")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Withdraw" }));
    expect(await screen.findByText("The address change is withdrawn.")).toBeTruthy();
    expect(admin.users.find((account) => account.id === "u2")?.pendingEmail).toBeUndefined();
  });

  it("shows a managed address as text with where to change it", async () => {
    await openAdmin("/admin/server/users/u2", {
      isServerAdmin: true,
      setup: (state) => {
        const grace = state.users.find((account) => account.id === "u2");
        if (grace !== undefined) {
          grace.emailManagedBy = "SCIM";
        }
      },
    });
    expect(await screen.findByText("managed by the provider; change it in SCIM")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Change…" })).toBeNull();
  });

  it("deletes an account after the typed address, handing its content over", async () => {
    const { user, admin, server } = await openAdmin("/admin/server/users/u2", {
      isServerAdmin: true,
    });
    await user.click(await screen.findByRole("button", { name: "Delete account…" }));
    const dialog = await screen.findByRole("alertdialog", {
      name: "Delete the account of Grace Hopper?",
    });
    expect(await within(dialog).findByText("This cannot be undone.")).toBeTruthy();
    // Without a person to take over and without the address nothing is sent.
    await user.click(within(dialog).getByRole("button", { name: "Delete account" }));
    expect(
      within(dialog).getByText("The address does not match yet: “grace@example.com”."),
    ).toBeTruthy();
    await user.type(
      within(dialog).getByLabelText("Type the account’s email address to confirm"),
      "GRACE@example.com ",
    );
    await user.click(within(dialog).getByRole("button", { name: "Delete account" }));
    expect(
      within(dialog).getByText("Choose a person to take over the content for each organization."),
    ).toBeTruthy();
    expect(sent(server, "DELETE").some((path) => path.endsWith("/admin/users/u2"))).toBe(false);
    await pickOption(
      user,
      within(dialog).getByLabelText("Hand over content in Analytical Engines to"),
      "Alan Turing · Viewer",
    );
    await user.click(within(dialog).getByRole("button", { name: "Delete account" }));
    expect(await screen.findByText("The account of Grace Hopper is deleted.")).toBeTruthy();
    expect(admin.users.some((account) => account.id === "u2")).toBe(false);
    expect(admin.accountTransfers).toEqual([{ userId: "u2", orgId: "o1", to: "u3" }]);
    expect(await screen.findByRole("list", { name: "Users" })).toBeTruthy();
  });

  it("names the protection rule instead of deleting the last owner", async () => {
    const { user } = await openAdmin("/admin/server/users/u2", {
      isServerAdmin: true,
      setup: (state) => {
        for (const member of state.members) {
          member.role = member.userId === "u2" ? "owner" : "viewer";
        }
      },
    });
    await user.click(await screen.findByRole("button", { name: "Delete account…" }));
    const dialog = await screen.findByRole("alertdialog", {
      name: "The account cannot be deleted",
    });
    expect(
      within(dialog).getByText(/Grace Hopper is the last owner of Analytical Engines\./),
    ).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Delete account" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Open Analytical Engines" })).toBeTruthy();
  });
});
