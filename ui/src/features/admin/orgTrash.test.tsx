import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { leavePage } from "../../lib/leavePage";
import { TEST_PASSWORD } from "../../test/fakeServer";
import { pickOption } from "../../test/select";
import { openAdmin, sent } from "./test/openAdmin";

/** Board Access084, frames 2 to 4 and 16: the organizations list, the trash and quotas. */

describe("organizations on the server", () => {
  it("lists members against the quota, content and the trash, filtered on the server", async () => {
    const { user, server } = await openAdmin("/admin/server/organizations", {
      isServerAdmin: true,
      setup: (state) => {
        const home = state.orgs[0];
        if (home !== undefined) {
          Object.assign(home, { yourRole: "owner", memberLimit: 3, dashboards: 12 });
        }
        state.orgs.push({
          id: "o2",
          name: "Pilot 2025",
          memberCount: 4,
          createdAt: 0,
          deletedAt: Date.UTC(2026, 10, 28),
          purgeAt: Date.UTC(2026, 11, 28),
        });
      },
    });
    const list = await screen.findByRole("list", { name: "Organizations" });
    expect(
      within(list).getByText(/You are Owner · Members 3 of 3, nearly full · 12 dashboards/),
    ).toBeTruthy();
    expect(within(list).getByText(/In the trash: deleted/)).toBeTruthy();
    expect(screen.getByText("1 organizations · 1 in the trash")).toBeTruthy();
    await pickOption(user, screen.getByRole("combobox", { name: "Show" }), "In the trash");
    await waitFor(() => expect(within(list).queryByText("Analytical Engines")).toBeNull());
    expect(sent(server, "GET").some((path) => path.includes("filter=trash"))).toBe(true);

    // Restoring brings it back at once.
    await user.click(within(list).getByRole("button", { name: "Restore Pilot 2025" }));
    expect(
      await screen.findByText("“Pilot 2025” is restored. Everything in it works again as before."),
    ).toBeTruthy();
    expect(sent(server, "POST")).toContain("/api/admin/orgs/o2/restore");
  });

  it("deletes an organization only with its typed name", async () => {
    const { user, admin } = await openAdmin("/admin/server/organizations", {
      isServerAdmin: true,
      setup: (state) => {
        state.orgs.push({ id: "o2", name: "Werk Nord", memberCount: 2, createdAt: 0 });
      },
    });
    const list = await screen.findByRole("list", { name: "Organizations" });
    await user.click(within(list).getByRole("button", { name: "Delete organization Werk Nord…" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete Werk Nord?" });
    expect(
      await within(dialog).findByText(/This is deleted: 3 dashboards, 1 data sources/),
    ).toBeTruthy();
    expect(within(dialog).getByText(/For 30 days the organization can be restored/)).toBeTruthy();
    const field = within(dialog).getByLabelText("Type the organization’s name to confirm");
    await user.type(field, "Werk Nor");
    await user.click(within(dialog).getByRole("button", { name: "Delete organization" }));
    expect(within(dialog).getByText("The name does not match yet: “Werk Nord”.")).toBeTruthy();
    expect(admin.orgs.find((org) => org.id === "o2")?.deletedAt ?? null).toBeNull();
    await user.type(field, "d");
    await user.click(within(dialog).getByRole("button", { name: "Delete organization" }));
    expect(
      await screen.findByText(
        "“Werk Nord” is in the trash. You can restore it under “In the trash”.",
      ),
    ).toBeTruthy();
    expect(admin.orgs.find((org) => org.id === "o2")?.deletedAt).not.toBeNull();
  });

  it("sets an organization's quota with undo", async () => {
    const { user, admin } = await openAdmin("/admin/server/organizations", {
      isServerAdmin: true,
    });
    const list = await screen.findByRole("list", { name: "Organizations" });
    await user.click(within(list).getByRole("button", { name: "Quotas of Analytical Engines…" }));
    const dialog = await screen.findByRole("dialog", { name: "Quotas of Analytical Engines" });
    const members = await within(dialog).findByLabelText(/^Members ·/);
    await user.type(members, "50{Enter}");
    expect(await screen.findByText("The quota for Members is saved.")).toBeTruthy();
    expect(admin.quotas["o1:members"]?.serverMax).toBe(50);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(admin.quotas["o1:members"]?.serverMax).toBeNull());
  });
});

describe("the organization's own quotas and deletion", () => {
  it("lets admins lower a quota, never above the server's", async () => {
    const { user, admin } = await openAdmin("/settings/organization", {
      setup: (state) => {
        state.quotas["o1:dashboards"] = { serverMax: 10, orgMax: null };
      },
    });
    const field = await screen.findByLabelText(/^Dashboards ·/);
    await user.type(field, "20{Enter}");
    expect(
      await screen.findByText(
        "The organization may only lower its quotas. The server allows at most 10 here.",
      ),
    ).toBeTruthy();
    await user.clear(field);
    await user.type(field, "5{Enter}");
    expect(await screen.findByText("The quota for Dashboards is saved.")).toBeTruthy();
    expect(admin.quotas["o1:dashboards"]).toEqual({ serverMax: 10, orgMax: 5 });
  });

  it("asks an owner without a second factor or password to sign in again, never for a factor", async () => {
    const { user, admin, server } = await openAdmin("/settings/organization", {
      setup: (state) => {
        state.deleteConfirm = "provider";
      },
    });
    await user.click(await screen.findByRole("button", { name: "Delete organization…" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete the only organization?" });
    expect(
      await within(dialog).findByText(
        "You have no second factor and no password: sign in again at your provider first, then delete.",
      ),
    ).toBeTruthy();
    await user.type(
      within(dialog).getByLabelText("Type the organization’s name to confirm"),
      "Analytical Engines",
    );
    const confirm = within(dialog).getByRole("button", { name: "Delete organization" });
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    await user.click(confirm);
    expect(sent(server, "DELETE")).toEqual([]);
    expect(screen.queryByRole("dialog", { name: /second factor/i })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Sign in again" })).toBeTruthy();
    expect(admin.deletedOrgs).toEqual([]);
  });

  it("deletes at once after signing in again at the provider", async () => {
    const { user, admin } = await openAdmin("/settings/organization", {
      setup: (state) => {
        state.deleteConfirm = "provider";
        state.signedInAgain = true;
      },
    });
    await user.click(await screen.findByRole("button", { name: "Delete organization…" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete the only organization?" });
    await within(dialog).findByText(/is the only organization on this server/);
    expect(within(dialog).queryByRole("button", { name: "Sign in again" })).toBeNull();
    await user.type(
      within(dialog).getByLabelText("Type the organization’s name to confirm"),
      "Analytical Engines",
    );
    const go = vi.spyOn(leavePage, "go").mockImplementation(() => {});
    await user.click(within(dialog).getByRole("button", { name: "Delete organization" }));
    await waitFor(() => expect(admin.deletedOrgs).toEqual(["o1"]));
    go.mockRestore();
  });

  it("shows the deletion to owners only", async () => {
    await openAdmin("/settings/organization", { permissions: ["settings:read", "org:write"] });
    expect(await screen.findByRole("heading", { name: "Quotas" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete organization…" })).toBeNull();
  });

  it("lets an owner without a second factor delete with the typed name and the password", async () => {
    const { user, admin } = await openAdmin("/settings/organization");
    await user.click(await screen.findByRole("button", { name: "Delete organization…" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete the only organization?" });
    await within(dialog).findByText(/is the only organization on this server/);
    await user.type(
      within(dialog).getByLabelText("Type the organization’s name to confirm"),
      " analytical engines ",
    );
    // Without the password nothing is sent; a wrong one is named at its field.
    await user.click(within(dialog).getByRole("button", { name: "Delete organization" }));
    expect(within(dialog).getByText("Type your password to confirm.")).toBeTruthy();
    const password = within(dialog).getByLabelText(/^Your password/);
    await user.type(password, "falsch");
    await user.click(within(dialog).getByRole("button", { name: "Delete organization" }));
    expect(await within(dialog).findByText("The password is not correct.")).toBeTruthy();
    expect(admin.deletedOrgs).toEqual([]);
    await user.clear(password);
    await user.type(password, TEST_PASSWORD);
    const go = vi.spyOn(leavePage, "go").mockImplementation(() => {});
    await user.click(within(dialog).getByRole("button", { name: "Delete organization" }));
    await waitFor(() => expect(admin.deletedOrgs).toEqual(["o1"]));
    await waitFor(() => expect(go).toHaveBeenCalledWith("/"));
    go.mockRestore();
  });
});
