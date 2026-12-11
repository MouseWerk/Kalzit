import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { translate } from "../../i18n/i18n";
import { pickOption } from "../../test/select";
import { openAdmin } from "../admin/test/openAdmin";
import { lockText } from "./OutboundSection";
import { buildIndex, search } from "./search";
import { SECTIONS } from "./sections";
import { type FakeNetworkState, profileView } from "./test/fakeNetwork";

const open = (setup?: (network: FakeNetworkState) => void) =>
  openAdmin("/admin/server/outbound", {
    isServerAdmin: true,
    setupServer: (server) => setup?.(server.areas.network),
  });

describe("Verwaltung > Ausgehende Verbindungen", () => {
  it("lists Direct first, then Standard with its proxy and what uses it", async () => {
    await open();
    const list = await screen.findByRole("list", { name: "Profiles" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows[0]?.textContent).toContain("Direct");
    expect(rows[0]?.textContent).toContain("fixed");
    // Direct is built in: only its "fixed" badge, no "from the environment" (board frame 3).
    expect(rows[0]?.textContent).not.toContain("from the environment");
    expect(rows[1]?.textContent).toContain("Manual · https://proxy.shop.example:3128");
    expect(rows[1]?.textContent).toContain("Services: 7");
    // Direct has no actions; Standard is edited but never deleted.
    expect(within(rows[0] as HTMLElement).queryByRole("button")).toBeNull();
    expect(within(rows[1] as HTMLElement).getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(within(rows[1] as HTMLElement).queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.getByText(/A fresh installation has only Direct and Standard/)).toBeTruthy();
  });

  it("saves a new profile without a test first: the save checks the proxy itself", async () => {
    const { user, server } = await open();
    await user.click(await screen.findByRole("button", { name: "Add profile" }));
    const form = await screen.findByRole("form", { name: "New profile" });
    await user.type(within(form).getByRole("textbox", { name: "Name" }), "Labor");
    await user.type(
      within(form).getByRole("textbox", { name: "Proxy address" }),
      "socks5://10.20.0.5:1080",
    );
    expect(
      within(form).getByText("Saving makes the server check the proxy address and sign-in again."),
    ).toBeTruthy();
    await user.click(within(form).getByRole("button", { name: "Test" }));
    expect(await within(form).findByText("Test passed.")).toBeTruthy();
    expect(within(form).getByText("Connected to the proxy 10.1.4.20:3128")).toBeTruthy();
    // A changed address marks the result as outdated; saving stays possible.
    await user.type(within(form).getByRole("textbox", { name: "Proxy address" }), "0");
    expect(within(form).getByText("This result is for earlier values; test again.")).toBeTruthy();
    await user.type(within(form).getByRole("textbox", { name: "Proxy address" }), "{Backspace}");
    await user.click(within(form).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Profile “Labor” saved")).toBeTruthy();
    const network = server.areas.network;
    expect(network.tests).toHaveLength(1);
    expect(network.saves[0]).toMatchObject({
      name: "Labor",
      mode: "manual",
      proxyUrl: "socks5://10.20.0.5:1080",
      connectTimeoutSecs: 10,
    });
  });

  it("shows a refused save at the proxy address and trusts the certificate it read", async () => {
    const sha = "ab".repeat(32);
    const { user, server } = await open((network) => {
      network.testResult = {
        ok: false,
        proxyOk: false,
        steps: [{ step: "connect", ok: true, ms: 8, detail: "10.1.4.20:8443" }],
        reason: "proxy.tls",
        message: "unknown issuer",
        proxyCertSha256: sha,
      };
    });
    await user.click(await screen.findByRole("button", { name: "Add profile" }));
    const form = await screen.findByRole("form", { name: "New profile" });
    await user.type(within(form).getByRole("textbox", { name: "Name" }), "Firma");
    const address = within(form).getByRole("textbox", { name: "Proxy address" });
    await user.type(address, "https://gw.firma.example:8443");
    await user.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(address.getAttribute("aria-invalid")).toBe("true"));
    expect(within(form).getAllByText(/TLS to the proxy failed/).length).toBeGreaterThan(0);
    expect(server.areas.network.saves).toHaveLength(0);
    await user.click(within(form).getByRole("button", { name: "Trust this certificate" }));
    expect(
      within(form).getByRole("textbox", { name: "Proxy fingerprint (SHA-256)" }),
    ).toHaveProperty("value", sha);
    await user.click(within(form).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Profile “Firma” saved")).toBeTruthy();
    expect(server.areas.network.saves[0]).toMatchObject({ proxyPinSha256: sha });
  });

  it("shows a refused sign-in at the password", async () => {
    const { user } = await open((network) => {
      network.testResult = {
        ok: false,
        proxyOk: false,
        steps: [{ step: "sign-in", ok: false, ms: 30, detail: null }],
        reason: "proxy.auth_refused",
        message: "407",
        proxyCertSha256: null,
      };
    });
    await user.click(await screen.findByRole("button", { name: "Add profile" }));
    const form = await screen.findByRole("form", { name: "New profile" });
    await user.type(within(form).getByRole("textbox", { name: "Name" }), "Firma");
    await user.type(
      within(form).getByRole("textbox", { name: "Proxy address" }),
      "http://proxy.example:3128",
    );
    await user.type(within(form).getByRole("textbox", { name: "User" }), "kalzit");
    const password = within(form).getByLabelText("Password");
    await user.type(password, "falsch");
    await user.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(password.getAttribute("aria-invalid")).toBe("true"));
    expect(within(form).queryByRole("button", { name: "Trust this certificate" })).toBeNull();
  });

  it("allows a save when only the optional target failed", async () => {
    const { user } = await open((network) => {
      network.testResult = {
        ok: false,
        proxyOk: true,
        steps: [
          { step: "connect", ok: true, ms: 8, detail: "10.1.4.20:3128" },
          { step: "request", ok: false, ms: 212, detail: "api.example.com" },
        ],
        reason: "proxy.refused",
        message: "the proxy refused CONNECT",
        proxyCertSha256: null,
      };
    });
    await user.click(await screen.findByRole("button", { name: "Add profile" }));
    const form = await screen.findByRole("form", { name: "New profile" });
    await user.type(within(form).getByRole("textbox", { name: "Name" }), "Firma");
    await user.type(
      within(form).getByRole("textbox", { name: "Proxy address" }),
      "http://proxy.example:3128",
    );
    await user.click(within(form).getByRole("button", { name: "Test" }));
    expect(
      await within(form).findByText(/The proxy refused the connection to the target/),
    ).toBeTruthy();
    expect(within(form).getByText(/The proxy is fine; the target did not answer/)).toBeTruthy();
    expect(within(form).getByRole("button", { name: "Save" })).toHaveProperty("disabled", false);
  });

  it("routes a service at once and undoes it", async () => {
    const { user, server } = await open((network) => {
      network.overview.profiles.push(
        profileView({ id: "firma", name: "Firma", proxyUrl: "https://gw.firma.example:8443" }),
      );
    });
    await screen.findByRole("heading", { name: "Routing" });
    const ai = await screen.findByRole("combobox", { name: /AI, all providers/ });
    await pickOption(user, ai, "firma");
    expect(await screen.findByText("AI, all providers now goes through “Firma”.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    const network = server.areas.network;
    await waitFor(() => expect(network.routeChanges).toHaveLength(2));
    expect(network.routeChanges).toEqual([
      { route: "ai", profile: "firma" },
      { route: "ai", profile: null },
    ]);
  });

  it("refuses to delete a profile in use and names what uses it", async () => {
    const { user, location } = await open((network) => {
      network.overview.profiles.push(
        profileView({
          id: "firma",
          name: "Firma",
          proxyUrl: "https://gw.firma.example:8443",
          usage: { routes: ["ai"], datasources: 2, contactPoints: 1 },
        }),
      );
      network.users.firma = {
        routes: ["ai"],
        datasources: [
          { id: "ds-shop", name: "Shop-Metriken", orgId: "o1", orgName: "Analytical Engines" },
          { id: "ds-two", name: "Lager", orgId: "o2", orgName: "Zweite Org" },
        ],
        contactPoints: [
          { id: "cp-1", name: "Bereitschaft", orgId: "o1", orgName: "Analytical Engines" },
        ],
      };
    });
    const list = await screen.findByRole("list", { name: "Profiles" });
    const row = within(list).getAllByRole("listitem")[2] as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete profile “Firma”" });
    expect(
      within(dialog).getByText(/still in use \(Services: 1, Data sources: 2, Contact points: 1\)/),
    ).toBeTruthy();
    // The server's refusal names every user, each with the way to switch it.
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    const sources = await within(dialog).findByRole("list", { name: "Data sources" });
    const rows = within(sources).getAllByRole("listitem");
    expect(rows[0]?.textContent).toContain("Shop-Metriken");
    expect(within(rows[0] as HTMLElement).getByRole("button", { name: "Change" })).toBeTruthy();
    expect(rows[1]?.textContent).toContain("Zweite Org");
    expect(
      within(rows[1] as HTMLElement).getByRole("button", { name: "Change in Zweite Org" }),
    ).toBeTruthy();
    const services = within(dialog).getByRole("list", { name: "Services" });
    expect(services.textContent).toContain("AI, all providers");
    const contacts = within(dialog).getByRole("list", { name: "Contact points" });
    expect(contacts.textContent).toContain("Bereitschaft");
    expect(within(dialog).queryByRole("button", { name: "Delete" })).toBeNull();
    // A source of this organization opens at once.
    await user.click(within(rows[0] as HTMLElement).getByRole("button", { name: "Change" }));
    await waitFor(() => expect(location().pathname).toBe("/data-sources/ds-shop"));
  });

  it("leads from a refused delete to the route's row on the page", async () => {
    const { user } = await open((network) => {
      network.overview.profiles.push(
        profileView({
          id: "firma",
          name: "Firma",
          proxyUrl: "https://gw.firma.example:8443",
          usage: { routes: ["map"], datasources: 0, contactPoints: 0 },
        }),
      );
    });
    const list = await screen.findByRole("list", { name: "Profiles" });
    const row = within(list).getAllByRole("listitem")[2] as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete profile “Firma”" });
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await user.click(await within(dialog).findByRole("button", { name: "Go to routing" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const map = screen.getByRole("combobox", { name: /Map images/ });
    await waitFor(() => expect(document.activeElement).toBe(map));
  });

  it("keeps a profile from kalzit.toml read-only", async () => {
    const { user } = await open((network) => {
      network.overview.profiles.push(
        profileView({
          id: "datei",
          name: "Aus Datei",
          origin: "file",
          locked: true,
          proxyUrl: "http://proxy.example:3128",
        }),
      );
    });
    const list = await screen.findByRole("list", { name: "Profiles" });
    const row = within(list).getAllByRole("listitem")[2] as HTMLElement;
    expect(row.textContent).toContain("from kalzit.toml");
    expect(within(row).queryByRole("button", { name: "Delete" })).toBeNull();
    await user.click(within(row).getByRole("button", { name: "Edit" }));
    const form = await screen.findByRole("form", { name: "Profile “Aus Datei”" });
    // The fieldsets are turned off, and with them every field in them.
    expect(within(form).getByRole("textbox", { name: "Proxy address" }).matches(":disabled")).toBe(
      true,
    );
    expect(within(form).getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
  });

  it("is found by searching for SOCKS and no_proxy", () => {
    const access = {
      permissions: { has: () => true, isServerAdmin: true, loaded: true },
      orgId: undefined,
    };
    const index = buildIndex(SECTIONS, access);
    expect(search(index, "socks")[0]?.sectionId).toBe("outbound");
    expect(search(index, "network.no_proxy")[0]?.sectionId).toBe("outbound");
  });
});

describe("lockText", () => {
  const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate("en", key, params);

  it("names no place for a built-in profile", () => {
    expect(lockText(t, "builtin", null)).toBeNull();
  });

  it("names kalzit.toml for a profile or route from the file", () => {
    expect(lockText(t, "file", "kalzit.toml")).toBe("from kalzit.toml");
  });

  it("names the variable for a value from the environment", () => {
    expect(lockText(t, "env", "KALZIT_NETWORK_ROUTE_UPDATES")).toBe(
      "from the environment (KALZIT_NETWORK_ROUTE_UPDATES)",
    );
  });
});
