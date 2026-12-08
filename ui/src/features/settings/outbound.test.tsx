import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { pickOption } from "../../test/select";
import { openAdmin } from "../admin/test/openAdmin";
import { buildIndex, search } from "./search";
import { SECTIONS } from "./sections";
import { type FakeNetworkState, profileView } from "./test/fakeNetwork";

const open = (setup?: (network: FakeNetworkState) => void) =>
  openAdmin("/settings/outbound", {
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
    expect(rows[1]?.textContent).toContain("Manual · https://proxy.shop.example:3128");
    expect(rows[1]?.textContent).toContain("Services: 7");
    // Direct has no actions; Standard is edited but never deleted.
    expect(within(rows[0] as HTMLElement).queryByRole("button")).toBeNull();
    expect(within(rows[1] as HTMLElement).getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(within(rows[1] as HTMLElement).queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.getByText(/A fresh installation has only Direct and Standard/)).toBeTruthy();
  });

  it("saves a new profile only after a passed test of its values", async () => {
    const { user, server } = await open();
    await user.click(await screen.findByRole("button", { name: "Add profile" }));
    const form = await screen.findByRole("form", { name: "New profile" });
    await user.type(within(form).getByRole("textbox", { name: "Name" }), "Labor");
    await user.type(
      within(form).getByRole("textbox", { name: "Proxy address" }),
      "socks5://10.20.0.5:1080",
    );
    const save = within(form).getByRole("button", { name: "Save" });
    expect(save).toHaveProperty("disabled", true);
    expect(within(form).getByText("Test the connection, then save.")).toBeTruthy();
    await user.click(within(form).getByRole("button", { name: "Test" }));
    expect(await within(form).findByText("Test passed.")).toBeTruthy();
    expect(within(form).getByText("Connected to the proxy 10.1.4.20:3128")).toBeTruthy();
    // A changed address needs the test again.
    await user.type(within(form).getByRole("textbox", { name: "Proxy address" }), "0");
    expect(within(form).getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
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
    const { user } = await open((network) => {
      network.overview.profiles.push(
        profileView({
          id: "firma",
          name: "Firma",
          proxyUrl: "https://gw.firma.example:8443",
          usage: { routes: [], datasources: 2, contactPoints: 0 },
        }),
      );
    });
    const list = await screen.findByRole("list", { name: "Profiles" });
    const row = within(list).getAllByRole("listitem")[2] as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete profile “Firma”" });
    expect(within(dialog).getByText(/still in use \(Data sources: 2\)/)).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Delete" })).toHaveProperty("disabled", true);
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
