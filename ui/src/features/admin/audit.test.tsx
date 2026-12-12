import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { pickOption } from "../../test/select";
import { openAdmin } from "./test/openAdmin";

function auditCalls(server: { calls: { path: string }[] }, base: string) {
  return server.calls.map((call) => call.path).filter((path) => path.startsWith(base));
}

const events = () => screen.getByRole("list", { name: "Events" });

describe("audit log", () => {
  it("shows the organization's events newest first, readable", async () => {
    await openAdmin("/admin/org/audit");
    const list = await screen.findByRole("list", { name: "Events" });
    const rows = within(list).getAllByRole("listitem");
    // The sign-in is a server event (no organization), so it is not in the org log.
    expect(rows).toHaveLength(3);
    const row = (index: number) => within(rows[index] as HTMLElement);
    expect(row(0).getByText("Team created")).toBeTruthy();
    expect(row(0).getByText("Ada Lovelace from 192.0.2.10")).toBeTruthy();
    // The resource by its kind and current name; its ids only under "Details" (UIP-6).
    expect(row(0).getByText("Team “Analysts”")).toBeTruthy();
    const raw = (rows[0] as HTMLElement).querySelector("details");
    expect(raw?.querySelector("summary")?.textContent).toBe("Details");
    expect(raw?.textContent).toContain("team t1");
    expect(raw?.textContent).toContain("teamId: t1");
    expect(row(0).queryByText(/teamId/, { ignore: "details *" })).toBeNull();
    expect(row(1).getByText("Setting changed")).toBeTruthy();
    expect(row(1).getByText("Key: dashboards.default_time_range · Version: 2")).toBeTruthy();
    expect(row(1).getByText("Kalzit")).toBeTruthy();
    // An action this UI has no text for is shown as it is, never hidden.
    expect(row(2).getByText("plugin.future_action")).toBeTruthy();
    // Changed fields are named in words, and an entry without ids has no "Details".
    expect(row(2).getByText("Fields: Name, Role")).toBeTruthy();
    expect((rows[2] as HTMLElement).querySelector("details")).toBeNull();
  });

  it("filters by area, action and person", async () => {
    const { user, server } = await openAdmin("/admin/org/audit");
    await screen.findByRole("list", { name: "Events" });
    const filters = screen.getByRole("search", { name: "Filter the audit log" });

    // The server filters by prefix, so an area finds all of its actions.
    await pickOption(user, within(filters).getByLabelText("Action"), "settings.");
    await waitFor(() => expect(within(events()).getAllByRole("listitem")).toHaveLength(1));
    expect(auditCalls(server, "/api/orgs/o1/audit").at(-1)).toBe(
      "/api/orgs/o1/audit?action=settings.",
    );

    await pickOption(user, within(filters).getByLabelText("Action"), "team.created");
    await pickOption(user, await within(filters).findByLabelText("Person"), "u1");
    await waitFor(() =>
      expect(auditCalls(server, "/api/orgs/o1/audit").at(-1)).toBe(
        "/api/orgs/o1/audit?actor=u1&action=team.created",
      ),
    );
    expect(await within(events()).findByText("Team created")).toBeTruthy();
  });

  it("narrows the log to what server admins did without membership", async () => {
    const { user, server } = await openAdmin("/admin/org/audit", {
      setup: (admin) => {
        const first = admin.audit.find((event) => event.orgId === "o1");
        if (first !== undefined) first.viaServerAdmin = true;
      },
    });
    await screen.findByRole("list", { name: "Events" });
    const filters = screen.getByRole("search", { name: "Filter the audit log" });
    await pickOption(
      user,
      within(filters).getByLabelText("Done by"),
      "Server admins without membership",
    );
    await waitFor(() => expect(within(events()).getAllByRole("listitem")).toHaveLength(1));
    expect(auditCalls(server, "/api/orgs/o1/audit").at(-1)).toBe(
      "/api/orgs/o1/audit?viaServerAdmin=true",
    );
  });

  it("sends the end of the chosen day as the start of the next one, and checks the order", async () => {
    const { user, server } = await openAdmin("/admin/org/audit");
    await screen.findByRole("list", { name: "Events" });
    const filters = screen.getByRole("search", { name: "Filter the audit log" });
    await user.type(within(filters).getByLabelText("From"), "2026-03-02");
    await user.type(within(filters).getByLabelText("To"), "2026-03-02");
    const expectedFrom = new Date(2026, 2, 2).getTime();
    const expectedTo = new Date(2026, 2, 3).getTime();
    await waitFor(() =>
      expect(auditCalls(server, "/api/orgs/o1/audit").at(-1)).toBe(
        `/api/orgs/o1/audit?from=${expectedFrom}&to=${expectedTo}`,
      ),
    );

    await user.clear(within(filters).getByLabelText("To"));
    await screen.findByRole("list", { name: "Events" });
    const before = auditCalls(server, "/api/orgs/o1/audit").length;
    await user.type(within(filters).getByLabelText("To"), "2026-03-01");
    expect(await screen.findByText("Choose an end date on or after the start date.")).toBeTruthy();
    expect(within(filters).getByLabelText("To").getAttribute("aria-invalid")).toBe("true");
    // Nothing is sent while the range is backwards (the server would refuse it).
    expect(auditCalls(server, "/api/orgs/o1/audit")).toHaveLength(before);
  });

  it("takes a day typed or picked in the app's own date field, not the browser's", async () => {
    const { user, server } = await openAdmin("/admin/org/audit");
    await screen.findByRole("list", { name: "Events" });
    const filters = screen.getByRole("search", { name: "Filter the audit log" });
    const from = within(filters).getByLabelText("From");
    expect(from.getAttribute("type")).not.toBe("date");
    // A day still being typed sends nothing and is not called wrong yet (L1).
    const before = auditCalls(server, "/api/orgs/o1/audit").length;
    await user.type(from, "2026-0");
    expect(within(filters).queryByText(/Enter a date as YYYY-MM-DD/)).toBeNull();
    expect(auditCalls(server, "/api/orgs/o1/audit")).toHaveLength(before);
    // A whole text that is no day says how to write it, and still sends nothing.
    await user.type(from, "2-30");
    expect(await within(filters).findByText(/Enter a date as YYYY-MM-DD/)).toBeTruthy();
    expect(from.getAttribute("aria-invalid")).toBe("true");
    expect(auditCalls(server, "/api/orgs/o1/audit")).toHaveLength(before);
    // The calendar fills the field with the picked day.
    await user.clear(from);
    await user.click(
      within(filters).getByRole("button", { name: "Pick the start date on a calendar" }),
    );
    const grid = within(filters).getByRole("table", { name: /^Pick the start date on a calendar/ });
    await user.click(within(grid).getByRole("button", { name: / 15,/ }));
    expect((from as HTMLInputElement).value).toMatch(/^\d{4}-\d{2}-15$/);
    expect(within(filters).queryByRole("table")).toBeNull();
    await waitFor(() =>
      expect(auditCalls(server, "/api/orgs/o1/audit").at(-1)).toMatch(/\?from=\d+$/),
    );
  });

  it("pages through older and newer events", async () => {
    const { user } = await openAdmin("/admin/org/audit", {
      setup: (admin) => {
        admin.pageSize = 2;
      },
    });
    await screen.findByRole("list", { name: "Events" });
    const newer = screen.getByRole("button", { name: "Newer" });
    const older = screen.getByRole("button", { name: "Older" });
    expect(within(events()).getAllByRole("listitem")).toHaveLength(2);
    expect((newer as HTMLButtonElement).disabled).toBe(true);
    await user.click(older);
    expect(await within(events()).findByText("plugin.future_action")).toBeTruthy();
    expect((older as HTMLButtonElement).disabled).toBe(true);
    await user.click(newer);
    expect(await within(events()).findByText("Team created")).toBeTruthy();
  });

  it("reads the server log with sign-ins and narrows it to one organization", async () => {
    const { user, server } = await openAdmin("/admin/server/audit", { isServerAdmin: true });
    const list = await screen.findByRole("list", { name: "Events" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(4);
    expect(within(list).getByText("Signed in")).toBeTruthy();
    expect(within(list).getAllByText("In Analytical Engines").length).toBeGreaterThan(0);
    const filters = screen.getByRole("search", { name: "Filter the audit log" });
    await pickOption(user, await within(filters).findByLabelText("Organization"), "o1");
    await waitFor(() => expect(within(events()).getAllByRole("listitem")).toHaveLength(3));
    expect(auditCalls(server, "/api/admin/audit").at(-1)).toBe("/api/admin/audit?orgId=o1");
  });

  it("exports every event of the filters as CSV or JSON", async () => {
    const { user } = await openAdmin("/admin/org/audit");
    await screen.findByRole("list", { name: "Events" });
    const filters = screen.getByRole("search", { name: "Filter the audit log" });
    await pickOption(user, within(filters).getByLabelText("Action"), "settings.");
    await waitFor(() => expect(within(events()).getAllByRole("listitem")).toHaveLength(1));
    // The export answers a file; the fake server has no such route, so it is caught here.
    const sent: { path: string; body: unknown }[] = [];
    const fakeFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/audit/export")) {
        sent.push({ path: String(input), body: JSON.parse(String(init?.body)) });
        return Promise.resolve(
          new Response(JSON.stringify({ error: { code: "validation", message: "too many" } }), {
            status: 422,
          }),
        );
      }
      return fakeFetch(input, init);
    });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    await user.click(screen.getByRole("button", { name: "Export…" }));
    const dialog = screen.getByRole("dialog", { name: "Export audit log" });
    expect(within(dialog).getByText(/every event that matches the filters/)).toBeTruthy();
    await user.click(within(dialog).getByRole("radio", { name: /German/ }));
    await user.click(within(dialog).getByRole("button", { name: "Export" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    // The list's filters, not its page.
    expect(sent[0]).toEqual({
      path: "/api/orgs/o1/audit/export",
      body: { format: "csv", language: "de", action: "settings." },
    });
    expect(await within(dialog).findByRole("alert")).toBeTruthy();
    await user.click(within(dialog).getByRole("radio", { name: "JSON" }));
    expect(within(dialog).queryByRole("radio", { name: /German/ })).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Export" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.body).toEqual({ format: "json", action: "settings." });
  });

  it("shows no access to the org audit log without audit:read", async () => {
    await openAdmin("/admin/org/audit", { permissions: ["users:write"] });
    expect(await screen.findByRole("heading", { name: "No access" })).toBeTruthy();
  });
});
