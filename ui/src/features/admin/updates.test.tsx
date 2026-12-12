import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { pickOption } from "../../test/select";
import type { Setting } from "./api";
import { nextWindow } from "./server/UpdatesPage";
import type { UpdateStatus } from "./server/updatesApi";
import { openAdmin } from "./test/openAdmin";

/** A status as docs/api/updates.md describes it: 0.1.0 installed, 0.2.0 downloaded and verified. */
function status(change: Partial<UpdateStatus> = {}): UpdateStatus {
  return {
    installed: { version: "0.1.0", platform: "linux", arch: "x64", since: null },
    channel: "stable",
    checkDaily: false,
    window: "02:00-04:00",
    lastCheck: { at: 1_800_000_000_000, latest: "0.2.0", error: null },
    available: {
      version: "0.2.0",
      channel: "stable",
      size: 48_200_000,
      sha256: "9f3c00000000000000000000000000000000000000000000000000000000a71e",
      notes: "Faster dashboards.",
      notesUrl: "https://github.com/MouseWerk/Kalzit/releases/tag/v0.2.0",
      highlights: [
        { kind: "new", text: "Panel editor on its own page" },
        { kind: "improved", text: "Faster typing" },
        { kind: "security", text: "Sessions renew after a role change" },
      ],
      releasedAt: "2026-10-22T00:00:00Z",
      minimumVersion: null,
      keyId: "17e204d64429eae4",
      staged: true,
    },
    skipped: null,
    staged: {
      version: "0.2.0",
      source: "online",
      size: 48_200_000,
      sha256: "9f3c00000000000000000000000000000000000000000000000000000000a71e",
      keyId: "17e204d64429eae4",
      notes: "Faster dashboards.",
      notesUrl: null,
      highlights: [],
    },
    job: { phase: "idle" },
    mode: { automatic: true, reason: null },
    database: "sqlite",
    schedule: null,
    trustedKeys: ["17e204d64429eae4"],
    preflight: {
      backupBytes: 312_000_000,
      freeBytes: 2_100_000_000,
      activeUsers: 3,
      healthTimeoutSecs: 60,
    },
    maxPackageBytes: 512 * 1024 * 1024,
    backups: [
      {
        file: "kalzit-0.0.9-1.db",
        size: 298_000_000,
        version: "0.0.9",
        at: 1_799_000_000_000,
        kind: "switch",
        by: null,
      },
      {
        file: "manual-0.1.0-2.db",
        size: 281_000_000,
        version: "0.1.0",
        at: 1_799_500_000_000,
        kind: "manual",
        by: "u1",
      },
    ],
    history: [
      {
        version: "0.1.0",
        from: "0.0.9",
        at: 1_799_000_100_000,
        kind: "update",
        outcome: "installed",
        reason: null,
        reasonCode: null,
        source: "online",
        scheduled: true,
        actor: "u1",
        durationMs: 41_000,
      },
      {
        version: "0.0.9",
        from: "0.0.8",
        at: 1_798_000_000_000,
        kind: "update",
        outcome: "installed",
        reason: null,
        reasonCode: null,
        source: "online",
        scheduled: false,
        actor: "u1",
        durationMs: 38_000,
      },
      {
        version: "0.0.9",
        from: "0.0.8",
        at: 1_797_000_000_000,
        kind: "update",
        outcome: "aborted",
        reason: "the signature does not match",
        reasonCode: "updates.signature_invalid",
        source: "offline",
        scheduled: false,
        actor: null,
        durationMs: null,
      },
    ],
    people: [{ id: "u1", name: "Ada Lovelace" }],
    rollbackTargets: [
      {
        version: "0.0.9",
        keptAt: 1_799_000_000_000,
        needsDatabaseRestore: true,
        restorePossible: true,
      },
    ],
    ...change,
  };
}

/** An update setting as GET /api/admin/settings lists it; stored nowhere yet unless `extra` says. */
function updateSetting(key: string, value: unknown, extra: Partial<Setting> = {}): Setting {
  return {
    key,
    scope: "server",
    value,
    default: value,
    source: "default",
    editable: true,
    version: 0,
    description: `The setting ${key}`,
    updatedAt: null,
    updatedBy: null,
    ...extra,
  };
}

interface Call {
  method: string;
  path: string;
  body: unknown;
}

/** Answers the update routes in front of the fake server; `answer` decides per call. */
function updatesRoutes(
  initial: UpdateStatus,
  answer?: (call: Call, current: UpdateStatus) => UpdateStatus | Response,
) {
  const calls: Call[] = [];
  let current = initial;
  const next = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (!path.startsWith("/api/admin/updates")) {
        return next(input, init);
      }
      const method = init?.method ?? "GET";
      const body =
        init?.body instanceof FormData
          ? init.body
          : typeof init?.body === "string"
            ? (JSON.parse(init.body) as unknown)
            : undefined;
      const call = { method, path, body };
      calls.push(call);
      const result = answer === undefined || method === "GET" ? current : answer(call, current);
      if (result instanceof Response) {
        return result;
      }
      current = result;
      return new Response(JSON.stringify(current), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
  return calls;
}

describe("updates page", () => {
  it("shows the installed version, the release with its notes and the checks before it", async () => {
    await openAdmin("/admin/server/updates", {
      isServerAdmin: true,
      setup: () => updatesRoutes(status()),
    });
    expect(await screen.findByRole("heading", { level: 1, name: "Updates" })).toBeTruthy();
    const release = screen.getByRole("region", { name: "Available release" });
    expect(within(release).getByText("0.2.0")).toBeTruthy();
    expect(within(release).getByText("Signature verified (Ed25519)")).toBeTruthy();
    expect(within(release).getByText("Panel editor on its own page")).toBeTruthy();
    expect(within(release).getByText("Security")).toBeTruthy();
    const checks = screen.getByRole("region", { name: "Before the update" });
    expect(within(checks).getByText("Ready")).toBeTruthy();
    expect(within(checks).getByText("Active users in the last 30 minutes: 3")).toBeTruthy();
    const daily = screen.getByRole("switch", { name: "Check automatically" });
    expect(daily.getAttribute("aria-checked")).toBe("false");
    // The shared switch of the settings, not one with its own sizes.
    expect(daily.classList.contains("settings-switch")).toBe(true);
  });

  it("installs after a confirmation", async () => {
    let calls: Call[] = [];
    const { user } = await openAdmin("/admin/server/updates", {
      isServerAdmin: true,
      setup: () => {
        calls = updatesRoutes(status(), (call, current) =>
          call.path.endsWith("/apply")
            ? { ...current, job: { phase: "restarting", version: "0.2.0" } }
            : current,
        );
      },
    });
    await user.click(await screen.findByRole("button", { name: "Install now" }));
    const dialog = screen.getByRole("dialog", { name: "Install 0.2.0 now?" });
    expect(within(dialog).getByText(/returns to 0.1.0 on its own/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Install now" }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === "POST")).toEqual({
        method: "POST",
        path: "/api/admin/updates/apply",
        body: { version: "0.2.0" },
      }),
    );
    expect(await screen.findByText("Restarting with 0.2.0")).toBeTruthy();
  });

  it("asks for a confirmed PostgreSQL backup before installing", async () => {
    let calls: Call[] = [];
    const { user } = await openAdmin("/admin/server/updates", {
      isServerAdmin: true,
      setup: () => {
        calls = updatesRoutes(
          status({ database: "postgres", backups: [] }),
          (_, current) => current,
        );
      },
    });
    await user.click(await screen.findByRole("button", { name: "Install now" }));
    // No backups: no "0 kept · 0 byte" beside the title.
    expect(screen.queryByText(/kept ·/)).toBeNull();
    const dialog = screen.getByRole("dialog");
    const install = within(dialog).getByRole("button", { name: "Install now" });
    expect((install as HTMLButtonElement).disabled).toBe(true);
    await user.click(within(dialog).getByRole("checkbox"));
    await user.click(install);
    await waitFor(() =>
      expect(calls.find((c) => c.method === "POST")?.body).toEqual({
        version: "0.2.0",
        acknowledgeNoBackup: true,
      }),
    );
  });

  it("plans on PostgreSQL only after the own backup is confirmed", async () => {
    let calls: Call[] = [];
    const { user } = await openAdmin("/admin/server/updates", {
      isServerAdmin: true,
      setup: () => {
        calls = updatesRoutes(
          status({ database: "postgres", backups: [] }),
          (_, current) => current,
        );
      },
    });
    await user.click(await screen.findByRole("button", { name: /^Plan for (today|tomorrow)/ }));
    const dialog = screen.getByRole("dialog");
    const plan = within(dialog).getByRole("button", { name: "Plan the update" });
    expect((plan as HTMLButtonElement).disabled).toBe(true);
    await user.click(within(dialog).getByRole("checkbox"));
    await user.click(plan);
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PUT")?.body).toMatchObject({
        version: "0.2.0",
        acknowledgeNoBackup: true,
      }),
    );
  });

  it("names the command where the server does not install on its own", async () => {
    await openAdmin("/admin/server/updates", {
      isServerAdmin: true,
      setup: () =>
        updatesRoutes(
          status({ mode: { automatic: false, reason: "updates.mode_windows_service" } }),
        ),
    });
    expect(await screen.findByText("kalzit update apply")).toBeTruthy();
    expect(screen.getByText(/Kalzit does not run as its Windows service/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Install now" })).toBeNull();
  });

  it("names the package for the server's processor when a package manager owns the binary", async () => {
    await openAdmin("/admin/server/updates", {
      isServerAdmin: true,
      setup: () =>
        updatesRoutes(
          status({
            installed: { version: "0.1.0", platform: "linux", arch: "arm64", since: null },
            mode: { automatic: false, reason: "updates.mode_deb" },
          }),
        ),
    });
    expect(await screen.findByText("sudo apt install ./kalzit-0.2.0-linux-arm64.deb")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Install now" })).toBeNull();
  });

  it("uploads an offline package", async () => {
    let calls: Call[] = [];
    const { user } = await openAdmin("/admin/server/updates", {
      isServerAdmin: true,
      setup: () => {
        calls = updatesRoutes(status({ available: null, staged: null }), (_, current) => current);
      },
    });
    const input = await screen.findByLabelText(/Drop the package here/);
    const file = new File(["package"], "kalzit-0.2.0-linux-x64.kalzit-update");
    await user.upload(input as HTMLInputElement, file);
    await waitFor(() =>
      expect(calls.some((c) => c.path === "/api/admin/updates/upload")).toBe(true),
    );
    const sent = calls.find((c) => c.path === "/api/admin/updates/upload")?.body as FormData;
    expect((sent.get("bundle") as File).name).toBe("kalzit-0.2.0-linux-x64.kalzit-update");
    expect(await screen.findByText("The package is verified and ready to install.")).toBeTruthy();
  });

  it("shows a refused upload with its reason", async () => {
    const { user } = await openAdmin("/admin/server/updates", {
      isServerAdmin: true,
      setup: () =>
        updatesRoutes(
          status(),
          () =>
            new Response(
              JSON.stringify({
                error: {
                  code: "validation",
                  message: "the package does not match its signed SHA-256",
                  reason: "updates.hash_mismatch",
                },
              }),
              { status: 422, headers: { "Content-Type": "application/json" } },
            ),
        ),
    });
    const input = await screen.findByLabelText(/Drop the package here/);
    await user.upload(input as HTMLInputElement, new File(["x"], "bad.kalzit-update"));
    expect(
      await screen.findByText(
        "The package does not match its signed checksum. Nothing was installed.",
      ),
    ).toBeTruthy();
  });

  it("lists backups and history, and returns to a kept version after a warning", async () => {
    let calls: Call[] = [];
    const { user } = await openAdmin("/admin/server/updates", {
      isServerAdmin: true,
      setup: () => {
        calls = updatesRoutes(status(), (_, current) => current);
      },
    });
    const backups = await screen.findByRole("list", { name: "Backups" });
    expect(within(backups).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText(/^2 kept · /)).toBeTruthy();
    expect(
      within(backups).getByRole("link", { name: "Download backup Manual" }).getAttribute("href"),
    ).toBe("/api/admin/updates/backups/manual-0.1.0-2.db");
    const history = screen.getByRole("region", { name: "History" });
    expect(within(history).getByText("Stopped, nothing changed")).toBeTruthy();
    expect(
      within(history).getByText(
        "The signature does not match the release files. Nothing was installed.",
      ),
    ).toBeTruthy();
    await user.click(within(history).getByRole("button", { name: "Offline" }));
    expect(within(history).getAllByRole("row")).toHaveLength(2);
    await user.click(within(history).getByRole("button", { name: "All" }));
    await user.click(within(history).getByRole("button", { name: "Return to this version" }));
    const dialog = screen.getByRole("dialog", { name: "Return to 0.0.9?" });
    expect(within(dialog).getByText(/everything changed since then is lost/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Return to this version" }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === "POST")?.body).toEqual({
        version: "0.0.9",
        restoreDatabase: true,
      }),
    );
  });

  it("plans the update for the next maintenance window", async () => {
    let calls: Call[] = [];
    const { user } = await openAdmin("/admin/server/updates", {
      isServerAdmin: true,
      setup: () => {
        calls = updatesRoutes(status(), (call, current) =>
          call.method === "PUT"
            ? { ...current, schedule: { version: "0.2.0", at: 1, until: 2 } }
            : current,
        );
      },
    });
    await user.click(await screen.findByRole("button", { name: /^Plan for (today|tomorrow)/ }));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    const body = calls.find((c) => c.method === "PUT")?.body as {
      version: string;
      at: number;
      until: number;
    };
    expect(body.version).toBe("0.2.0");
    expect(body.until - body.at).toBe(2 * 3_600_000);
    expect(body.at).toBeGreaterThan(Date.now());
  });

  it("applies the channel at once, with undo", async () => {
    const { user, admin } = await openAdmin("/admin/server/updates", {
      isServerAdmin: true,
      setup: (admin) => {
        updatesRoutes(status());
        admin.serverSettings.push(updateSetting("updates.channel", "stable"));
      },
    });
    const channel = await screen.findByRole("combobox", { name: "Channel" });
    await waitFor(() => expect((channel as HTMLSelectElement).disabled).toBe(false));
    await pickOption(user, channel, "preview");
    expect(await screen.findByText("“Update channel” was saved.")).toBeTruthy();
    const stored = admin.serverSettings.find((s) => s.key === "updates.channel");
    expect(stored).toMatchObject({ value: "preview", version: 1 });
    expect((channel as HTMLSelectElement).value).toBe("preview");
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(stored).toMatchObject({ value: "stable", source: "default" }));
  });

  it("shows settings from kalzit.toml turned off, with where they are set", async () => {
    const { user } = await openAdmin("/admin/server/updates", {
      isServerAdmin: true,
      setup: (admin) => {
        updatesRoutes(status());
        admin.serverSettings.push(
          updateSetting("updates.channel", "stable", { source: "file", editable: false }),
          updateSetting("updates.check_daily", false, { source: "env", editable: false }),
          updateSetting("updates.window", "02:00-04:00"),
        );
      },
    });
    const channel = (await screen.findByRole("combobox", { name: "Channel" })) as HTMLSelectElement;
    await waitFor(() => expect(channel.disabled).toBe(true));
    const fileHint = "Set in kalzit.toml. Change it there; it cannot be changed here.";
    expect(screen.getByText(fileHint)).toBeTruthy();
    expect(channel.getAttribute("aria-describedby")).toBe(screen.getByText(fileHint).id);
    const daily = screen.getByRole("switch", { name: "Check automatically" }) as HTMLButtonElement;
    expect(daily.disabled).toBe(true);
    expect(screen.getByText(/^Set by an environment variable \(KALZIT_\*\)/)).toBeTruthy();
    // The window is stored in the database: it stays changeable.
    const change = screen.getByRole("button", { name: "Change" }) as HTMLButtonElement;
    expect(change.disabled).toBe(false);
    await user.click(daily);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("shows the conflict dialog when someone else changed the channel in the meantime", async () => {
    const { user, admin } = await openAdmin("/admin/server/updates", {
      isServerAdmin: true,
      setup: (admin) => {
        updatesRoutes(status());
        admin.serverSettings.push(updateSetting("updates.channel", "stable"));
      },
    });
    const channel = (await screen.findByRole("combobox", { name: "Channel" })) as HTMLSelectElement;
    await waitFor(() => expect(channel.disabled).toBe(false));
    // Saved elsewhere after the page loaded.
    Object.assign(admin.serverSettings.find((s) => s.key === "updates.channel") ?? {}, {
      value: "preview",
      version: 3,
      source: "database",
    });
    await pickOption(user, channel, "preview");
    const dialog = await screen.findByRole("dialog", { name: "Changed in the meantime" });
    await user.click(within(dialog).getByRole("button", { name: "Overwrite with mine" }));
    await waitFor(() =>
      expect(admin.serverSettings.find((s) => s.key === "updates.channel")).toMatchObject({
        value: "preview",
        version: 4,
      }),
    );
  });

  it("shows a refused value under its setting", async () => {
    const { user } = await openAdmin("/admin/server/updates", {
      isServerAdmin: true,
      setup: (admin) => {
        updatesRoutes(status());
        admin.serverSettings.push(
          updateSetting("updates.channel", "stable"),
          updateSetting("updates.check_daily", false),
          updateSetting("updates.window", "02:00-04:00"),
        );
      },
    });
    const refused = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === "PATCH" && String(input).endsWith("/updates.window")
        ? new Response(
            JSON.stringify({
              error: { code: "validation", field: "value", message: "invalid window" },
            }),
            { status: 422, headers: { "Content-Type": "application/json" } },
          )
        : refused(input, init),
    );
    const change = await screen.findByRole("button", { name: "Change" });
    await waitFor(() => expect((change as HTMLButtonElement).disabled).toBe(false));
    await user.click(change);
    const dialog = screen.getByRole("dialog", { name: "Maintenance window" });
    await user.click(within(dialog).getByRole("button", { name: "Save window" }));
    const error = await waitFor(() => {
      const note = document.querySelector<HTMLElement>(".updates-strip__note.field__error");
      if (note === null) throw new Error("no refusal shown");
      return note;
    });
    expect(error.textContent).not.toBe("");
    expect(change.getAttribute("aria-describedby")).toBe(error.id);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("says when a setting of the strip could not be loaded", async () => {
    await openAdmin("/admin/server/updates", {
      isServerAdmin: true,
      setup: () => updatesRoutes(status()),
    });
    const channel = (await screen.findByRole("combobox", { name: "Channel" })) as HTMLSelectElement;
    const reason = await screen.findAllByText(
      "This setting could not be loaded. Reload the page to change it.",
    );
    expect(reason).toHaveLength(3);
    expect(channel.disabled).toBe(true);
    expect(channel.getAttribute("aria-describedby")).toBe(reason[0]?.id);
  });

  it("opens at the setting a settings search found", async () => {
    const { user } = await openAdmin("/admin/server/appearance", {
      isServerAdmin: true,
      setup: (admin) => {
        updatesRoutes(status());
        admin.serverSettings.push(updateSetting("updates.channel", "stable"));
      },
    });
    await user.type(await screen.findByRole("combobox", { name: "Search settings" }), "channel");
    const results = await screen.findByRole("listbox", { name: "Matching settings" });
    await user.click(within(results).getByRole("option", { name: /Update channel/ }));
    expect(await screen.findByRole("heading", { level: 1, name: "Updates" })).toBeTruthy();
    const channel = await screen.findByRole("combobox", { name: "Channel" });
    const cell = document.getElementById("updates.channel");
    expect(cell?.contains(channel)).toBe(true);
    expect(cell?.className).toContain("updates-strip__cell--found");
    await waitFor(() => expect(document.activeElement).toBe(channel));
  });

  it("is closed to members who are not server admins", async () => {
    await openAdmin("/admin/server/updates", { isServerAdmin: false });
    expect(await screen.findByText("No access")).toBeTruthy();
  });
});

describe("maintenance window", () => {
  it("starts today when the window is still ahead, else tomorrow", () => {
    const morning = Date.UTC(2026, 9, 24, 1, 0);
    expect(nextWindow("02:00-04:00", morning, "UTC")).toEqual({
      at: Date.UTC(2026, 9, 24, 2, 0),
      until: Date.UTC(2026, 9, 24, 4, 0),
    });
    const noon = Date.UTC(2026, 9, 24, 12, 0);
    expect(nextWindow("02:00-04:00", noon, "UTC")?.at).toBe(Date.UTC(2026, 9, 25, 2, 0));
    // A window over midnight ends the next day.
    expect(nextWindow("23:00-01:00", noon, "UTC")).toEqual({
      at: Date.UTC(2026, 9, 24, 23, 0),
      until: Date.UTC(2026, 9, 25, 1, 0),
    });
    expect(nextWindow("nonsense", noon, "UTC")).toBeUndefined();
  });
});
