import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { OrgPermissions } from "../../org/useOrg";
import { openAdmin } from "../admin/test/openAdmin";
import { FRAME_SECTIONS, findFrameSection, framePath, frameSectionAt, type Level } from "./frame";
import { legacyAddress, SETTINGS_ADDRESSES } from "./legacy";
import { SECTIONS, type SettingsAccess } from "./sections";

/** An access with these permissions in organization o1, or without an organization. */
function accessOf(
  permissions: readonly string[],
  isServerAdmin: boolean,
  orgId: string | undefined = "o1",
): SettingsAccess {
  const granted = new Set(permissions);
  const value: OrgPermissions = {
    has: (permission) => granted.has(permission),
    isServerAdmin,
    loaded: true,
  } as OrgPermissions;
  return { permissions: value, orgId };
}

const ACCESSES: readonly SettingsAccess[] = [
  accessOf([], false),
  accessOf([], false, undefined),
  accessOf(["users:read", "teams:read"], false),
  accessOf(["settings:read"], false),
  accessOf(["settings:read", "settings:write", "plugins:configure", "audit:read"], false),
  accessOf([], true),
  accessOf([], true, undefined),
  accessOf(["settings:read", "settings:write", "audit:read"], true),
];

/** The redirect table of step 1: every earlier address and where it leads now. */
const OLD_TO_NEW: readonly [string, string][] = [
  ["/settings/appearance", "/admin/server/appearance"],
  ["/settings/general", "/admin/server/general"],
  ["/settings/network", "/admin/server/network"],
  ["/settings/outbound", "/admin/server/outbound"],
  ["/settings/cors", "/admin/server/cors"],
  ["/settings/security", "/admin/server/security"],
  ["/settings/sharing", "/admin/server/sharing"],
  ["/settings/signin", "/admin/server/signin"],
  ["/settings/registration", "/admin/server/registration"],
  ["/settings/email", "/admin/server/email"],
  ["/settings/datasources", "/admin/server/datasources"],
  ["/settings/map", "/admin/server/map"],
  ["/settings/graph", "/admin/server/graph"],
  ["/settings/plugins", "/admin/server/plugins"],
  ["/settings/plugins/kalzit-demo", "/admin/server/plugins/kalzit-demo"],
  ["/settings/ai", "/admin/server/ai"],
  ["/settings/alerting", "/admin/server/alerting"],
  ["/settings/reports", "/admin/server/reports"],
  ["/settings/storage", "/admin/server/storage"],
  ["/settings/accountRules", "/admin/server/account-rules"],
  ["/settings/quotas", "/admin/server/quotas"],
  ["/settings/backups", "/admin/server/backups"],
  ["/settings/updates", "/admin/server/updates"],
  ["/settings/transfer", "/admin/server/transfer"],
  ["/settings/about", "/admin/server/about"],
  ["/settings/organization", "/admin/org/general"],
  ["/settings/org-sharing", "/admin/org/sharing"],
  ["/settings/org-ai", "/admin/org/ai"],
  ["/settings/org-alerting", "/admin/org/alerting"],
  ["/settings/org-reports", "/admin/org/reports"],
  ["/settings/org-graph", "/admin/org/graph"],
  ["/settings/org-plugins", "/admin/org/plugins"],
  ["/settings/org-apps", "/admin/org/apps"],
  ["/settings/profile", "/account/profile"],
  ["/settings/account-security", "/account/security"],
  ["/settings/shortcuts", "/account/shortcuts"],
  ["/settings/my-shares", "/account/shares"],
  ["/settings/no-such-section", "/settings"],
  ["/account", "/account/profile"],
  ["/admin/members", "/admin/org/members"],
  ["/admin/teams", "/admin/org/teams"],
  ["/admin/teams/t1", "/admin/org/teams/t1"],
  ["/admin/roles", "/admin/org/roles"],
  ["/admin/roles/r1", "/admin/org/roles/r1"],
  ["/admin/service-accounts", "/admin/org/service-accounts"],
  ["/admin/shares", "/admin/org/shares"],
  ["/admin/provisioning", "/admin/org/provisioning"],
  ["/admin/audit", "/admin/org/audit"],
  ["/admin/usage", "/admin/org/usage"],
  ["/admin/settings", "/admin/org/general"],
  ["/admin/server/settings", "/admin/server/appearance"],
];

describe("the addresses of Konto and Verwaltung", () => {
  it("leads every earlier address to its new one", () => {
    for (const [old, now] of OLD_TO_NEW) {
      expect(legacyAddress(old), old).toBe(now);
    }
  });

  it("leaves the new addresses and the other pages alone", () => {
    for (const path of [
      "/admin",
      "/admin/org/members",
      "/admin/server/users",
      "/admin/server/users/u1",
      "/admin/server/organizations/o1",
      "/admin/server/updates",
      "/account/profile",
      "/members",
      "/dashboards",
    ]) {
      expect(legacyAddress(path), path).toBeUndefined();
    }
  });

  it("gives every earlier settings section a place that shows that section", () => {
    for (const section of SECTIONS) {
      const target = SETTINGS_ADDRESSES[section.id];
      expect(target, section.id).toBeDefined();
      const place = frameSectionAt(target ?? "");
      expect(place?.settings, section.id).toBe(section.id);
      expect(framePath(place ?? { level: "org", slug: "" })).toBe(target);
    }
  });

  it("lists every section once per level, with an address of its own", () => {
    const seen = new Set<string>();
    for (const section of FRAME_SECTIONS) {
      const path = framePath(section);
      expect(seen.has(path), path).toBe(false);
      seen.add(path);
      expect(findFrameSection(section.level, section.slug)).toBe(section);
    }
  });

  it("keeps the order and groups of the board (D2)", () => {
    const listed = (level: Level) =>
      FRAME_SECTIONS.filter((section) => section.level === level).map((section) => section.slug);
    expect(listed("server")).toEqual([
      "users",
      "organizations",
      "signin",
      "registration",
      "security",
      "account-rules",
      "general",
      "appearance",
      "network",
      "outbound",
      "cors",
      "email",
      "datasources",
      "graph",
      "map",
      "sharing",
      "alerting",
      "reports",
      "ai",
      "plugins",
      "storage",
      "quotas",
      "backups",
      "updates",
      "instances",
      "audit",
      "usage",
      "transfer",
      "about",
    ]);
    // Export and import shows here only for an organization's admins without the server's.
    expect(listed("org")).toEqual([
      "members",
      "teams",
      "roles",
      "service-accounts",
      "general",
      "sharing",
      "alerting",
      "reports",
      "ai",
      "graph",
      "plugins",
      "apps",
      "shares",
      "provisioning",
      "audit",
      "usage",
      "transfer",
    ]);
    expect(listed("account")).toEqual(["profile", "security", "shortcuts", "shares"]);
    const groups = new Set(
      FRAME_SECTIONS.filter((section) => section.level === "server").map((s) => s.group),
    );
    expect(groups.size).toBe(5);
  });

  it("opens a settings section to the same people as before", () => {
    for (const access of ACCESSES) {
      for (const section of SECTIONS) {
        const places = FRAME_SECTIONS.filter((place) => place.settings === section.id);
        const opens = places.some((place) => (place.open ?? place.visible)(access));
        expect(opens, section.id).toBe(section.visible(access));
      }
    }
  });
});

describe("the frame", () => {
  it("shows a server admin the switch, the groups and the section in the trail", async () => {
    const { user, location } = await openAdmin("/admin/server/network", { isServerAdmin: true });
    const nav = await screen.findByRole("navigation", { name: "Administration sections" });
    const current = within(nav).getByRole("link", { name: "Network and HTTPS" });
    expect(current.getAttribute("aria-current")).toBe("page");
    for (const group of ["People", "Access", "Basics", "Features", "Operations"]) {
      expect(within(nav).getByText(group)).toBeTruthy();
    }
    expect(
      await screen.findByRole("heading", { level: 1, name: "Network and HTTPS" }),
    ).toBeTruthy();
    const trail = screen.getByRole("navigation", { name: "Breadcrumbs" });
    expect(within(trail).getByRole("link", { name: "Administration" })).toBeTruthy();
    expect(within(trail).getByRole("link", { name: "Server" })).toBeTruthy();

    // The switch opens the organization's level at its first section.
    await user.click(within(nav).getByRole("radio", { name: "Organization" }));
    await waitFor(() => expect(location().pathname).toBe("/admin/org/members"));
    expect(within(nav).getByText("People and permissions")).toBeTruthy();
    // And back: the server's section opened last.
    await user.click(within(nav).getByRole("radio", { name: "Server" }));
    await waitFor(() => expect(location().pathname).toBe("/admin/server/network"));
  });

  it("shows an organization admin only the organization, by name, without a switch", async () => {
    await openAdmin("/admin/org/general", {
      isServerAdmin: false,
      permissions: ["settings:read", "settings:write", "users:read", "users:write"],
    });
    const nav = await screen.findByRole("navigation", { name: "Administration sections" });
    expect(within(nav).queryByRole("radiogroup")).toBeNull();
    expect(within(nav).getByText("Analytical Engines")).toBeTruthy();
    expect(within(nav).getByRole("link", { name: "Members" })).toBeTruthy();
    expect(within(nav).getByRole("link", { name: "Export and import" })).toBeTruthy();
    expect(within(nav).queryByRole("link", { name: "Roles" })).toBeNull();
    expect(within(nav).queryByRole("link", { name: "Users" })).toBeNull();
  });

  it("refuses a server section to an organization admin", async () => {
    await openAdmin("/admin/server/network", {
      isServerAdmin: false,
      permissions: ["settings:read", "users:write"],
    });
    expect(await screen.findByText("You cannot open this section.")).toBeTruthy();
    const trail = screen.getByRole("navigation", { name: "Breadcrumbs" });
    expect(within(trail).queryByText("Network and HTTPS")).toBeNull();
  });

  it("leads an earlier address to the new one, with the setting kept", async () => {
    const { location } = await openAdmin("/settings/network#server.public_url", {
      isServerAdmin: true,
    });
    await waitFor(() => expect(location().pathname).toBe("/admin/server/network"));
    expect(location().hash).toBe("server.public_url");
  });

  it("opens the earlier settings start on Konto for a member", async () => {
    const { location } = await openAdmin("/settings", { isServerAdmin: false, permissions: [] });
    await waitFor(() => expect(location().pathname).toBe("/account/profile"));
    const nav = await screen.findByRole("navigation", { name: "Account sections" });
    expect(within(nav).getByRole("link", { name: "Profile and language" })).toBeTruthy();
    expect(within(nav).queryByRole("radiogroup")).toBeNull();
  });

  it("opens Verwaltung on the section used last", async () => {
    const first = await openAdmin("/admin", { isServerAdmin: true });
    await waitFor(() => expect(first.location().pathname).toBe("/admin/org/members"));
    first.view.unmount();
    const again = await openAdmin("/admin/server/cors", { isServerAdmin: true });
    await screen.findByRole("heading", { level: 1, name: "CORS" });
    again.view.unmount();
    const last = await openAdmin("/admin", { isServerAdmin: true });
    await waitFor(() => expect(last.location().pathname).toBe("/admin/server/cors"));
  });
});
