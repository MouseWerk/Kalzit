import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { de, en } from "../../i18n/catalogs";
import { type Language, translate } from "../../i18n/i18n";
import { auditDetails } from "./components/auditDetails";

const SERVER = resolve(import.meta.dirname, "../../../../server/src");

function rustFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? rustFiles(path) : name.endsWith(".rs") ? [path] : [];
  });
}

/**
 * The audit actions the server writes as literals (`action: "datasource.ai_access_changed"`).
 * Actions built at run time (`format!("{kind}.saved")`) are not found here; their areas have
 * texts of their own.
 */
function serverActions(): string[] {
  const found = new Set<string>();
  for (const file of rustFiles(SERVER)) {
    for (const match of readFileSync(file, "utf8").matchAll(/\baction: "([a-z_]+\.[a-z_.]+)"/g)) {
      if (match[1] !== undefined) {
        found.add(match[1]);
      }
    }
  }
  return [...found].sort();
}

describe("audit texts", () => {
  it("name every audit action the server writes, in both languages (UIP-5)", () => {
    const actions = serverActions();
    // The scan must find the server's actions at all, or this test checks nothing.
    expect(actions.length).toBeGreaterThan(30);
    expect(actions).toContain("datasource.ai_access_changed");
    const catalogs: Record<string, Record<string, string>> = { en, de };
    const missing = Object.entries(catalogs).flatMap(([language, catalog]) =>
      actions
        .filter((action) => catalog[`admin.auditAction.${action}`] === undefined)
        .map((action) => `${language}: admin.auditAction.${action}`),
    );
    expect(missing).toEqual([]);
  });
});

describe("audit details", () => {
  const t = (language: Language) => (key: string, params?: Record<string, string | number>) =>
    translate(language, key as never, params);

  it("names the resource and leaves ids, nulls and empty values out of the line (UIP-6)", () => {
    const details = auditDetails(
      t("de"),
      {
        resourceType: "dashboard",
        resourceId: "01a24f53-3885-4a7e-9a52-6f0e1d2c3b4a",
        resourceName: "Umsatz",
        summary: { folderId: null, version: 1, note: "", tags: [] },
      },
      "de",
      "UTC",
    );
    expect(details.about).toBe("Dashboard „Umsatz“");
    expect(details.facts).toEqual(["Version: 1"]);
    expect(details.raw).toEqual(["dashboard 01a24f53-3885-4a7e-9a52-6f0e1d2c3b4a"]);
  });

  it("writes changed keys and roles in words and keeps ids apart", () => {
    const details = auditDetails(
      t("de"),
      {
        resourceType: "datasource",
        resourceId: "ds1",
        summary: {
          kind: "sqlite",
          secrets: [],
          fields: ["path"],
          groups: ["name", "ops"],
          role: "viewer",
          teamId: "t1",
          userId: "01a24f53-3885-4a7e-9a52-6f0e1d2c3b4a",
          readable: true,
          limits: { rows: 10 },
        },
      },
      "de",
      "UTC",
    );
    // A resource the viewer may not see, or one gone since, is named by its kind only.
    expect(details.about).toBe("Datenquelle");
    expect(details.facts).toEqual([
      "Art: sqlite",
      "Felder: Pfad",
      // A list of values stays as recorded, even an item that reads like a field ("name").
      "Gruppen: name, ops",
      "Rolle: Betrachter",
      "KI darf lesen: ja",
    ]);
    expect(details.raw).toEqual([
      "datasource ds1",
      "teamId: t1",
      "userId: 01a24f53-3885-4a7e-9a52-6f0e1d2c3b4a",
      'limits: {"rows":10}',
    ]);
  });

  it("shows times as dates and keeps unknown fields as recorded", () => {
    const details = auditDetails(
      t("en"),
      {
        resourceType: "future_thing",
        resourceId: null,
        summary: { expiresAt: Date.UTC(2026, 11, 7, 9, 30), shiny: "yes" },
      },
      "en",
      "UTC",
    );
    expect(details.about).toBe("future_thing");
    expect(details.facts).toEqual(["Expires: Dec 7, 2026, 9:30 AM", "shiny: yes"]);
    expect(details.raw).toEqual([]);
  });
});
