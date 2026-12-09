import { describe, expect, it } from "vitest";
import {
  analyze,
  differences,
  ENTRY,
  expectedFiles,
  gateImports,
  keyMatcher,
  nestCatalog,
  presentFiles,
  readCatalogs,
  readSources,
} from "../../scripts/i18n-split.mjs";
import { expectConsoleOutput } from "../test/console";
import { AREAS } from "./areas";
import { de as deStart } from "./de";
import { AREA_LOADERS } from "./deferred";
import { en as enStart } from "./en";
import { flatten } from "./flatten";
import { translate } from "./i18n";

/**
 * The split of the catalogs (scripts/i18n-split.mjs): the start catalog holds exactly the keys the
 * modules of the first page load use, every other key loads with its area, and every import() of
 * a module that uses an area's keys waits for that area. Read from the sources, since the unit
 * tests load every area up front (vitest.setup.ts) and would hide a key that is missing on a page.
 */

const files = readSources();
const catalogs = readCatalogs();
const result = analyze({ files, catalogs });

describe("the split of the catalogs", () => {
  it("is up to date with the code (else run npm run i18n:split)", () => {
    expect(differences(expectedFiles(result, catalogs), presentFiles())).toEqual([]);
  });

  it("measures something: the shell is in the first page load, the lazy pages are not", () => {
    expect(result.start.has(ENTRY)).toBe(true);
    expect(result.start.has("shell/AppShell.tsx")).toBe(true);
    expect(result.start.has("features/dashboards/DashboardPage.tsx")).toBe(false);
    expect(result.start.has("features/alerting/RulesPage.tsx")).toBe(false);
    expect(result.startKeys.size).toBeGreaterThan(100);
    expect(Object.keys(result.gates).length).toBeGreaterThan(20);
  });

  it("keeps out of the start catalog every key only lazy modules use", () => {
    for (const [language, start] of [
      ["de", deStart],
      ["en", enStart],
    ] as const) {
      const lazyOnly = Object.keys(start).filter((key) => !result.startKeys.has(key));
      expect(lazyOnly, `${language}: start keys no module of the first page load uses`).toEqual([]);
    }
  });

  it("has every key a module of the first page load uses in the start catalog", () => {
    for (const [language, start] of [
      ["de", deStart],
      ["en", enStart],
    ] as const) {
      const missing = [...result.startKeys].filter((key) => !Object.hasOwn(start, key));
      expect(missing, `${language}: keys the first page load uses outside the start`).toEqual([]);
    }
  });

  it("gates only imports whose module the analysis can read", () => {
    // import(variable) could load anything; its texts could not be known before it runs.
    expect(result.unresolved).toEqual([]);
  });

  it("wraps every import() of a gated module in loadAreas with its areas", () => {
    let wrapped = 0;
    for (const [name, module] of result.graph) {
      const gated = module.lazy.filter((one) => result.gates[one.target] !== undefined);
      if (gated.length === 0) continue;
      const out = gateImports(files.get(name) ?? "", name, result.gates, files) ?? "";
      for (const one of gated) {
        const areas = (result.gates[one.target] ?? []).map((area) => `"${area}"`).join(", ");
        const call = (files.get(name) ?? "").slice(one.start, one.end);
        expect(out, `${name}: ${call}`).toContain(
          `__kalzitLoadAreas(${areas}).then(() => ${call})`,
        );
        wrapped += 1;
      }
    }
    // Every gate is reached from somewhere, so the walk is not vacuous.
    expect(wrapped).toBeGreaterThanOrEqual(Object.keys(result.gates).length);
  });

  it("names only areas that exist", () => {
    for (const [target, areas] of Object.entries(result.gates)) {
      for (const area of areas) {
        expect(AREAS, `${target} needs ${area}`).toContain(area);
      }
    }
  });

  it.each(AREAS)("%s: the loader brings exactly the area's own file", async (area) => {
    const english = await AREA_LOADERS[area].en();
    const german = await AREA_LOADERS[area].de();
    expect(Object.keys(english).sort()).toEqual(
      Object.keys(catalogs.en?.area.get(area) ?? {}).sort(),
    );
    expect(Object.keys(german).sort()).toEqual(Object.keys(english).sort());
  });
});

describe("a catalog stored as a tree", () => {
  it("gives back every file exactly, in its order", () => {
    for (const language of ["de", "en"] as const) {
      for (const part of [catalogs[language]?.start, catalogs[language]?.area]) {
        for (const [name, texts] of part ?? []) {
          const back = flatten(nestCatalog(texts));
          expect(Object.entries(back), `${language}/${name}`).toEqual(Object.entries(texts));
        }
      }
    }
  });

  it("keeps the order where a prefix comes back, a key is a prefix or a segment is a number", () => {
    const texts = {
      "a.b.c": "1",
      "a.x": "2",
      "a.b.d": "3",
      "a.b": "4",
      "a.b.e": "5",
      "n.10.t": "6",
      "n.2.t": "7",
    };
    expect(Object.entries(flatten(nestCatalog(texts)))).toEqual(Object.entries(texts));
  });

  it("passes a flat object as it is", () => {
    expect(flatten({ "a.b": "1", "c.d": "2" })).toEqual({ "a.b": "1", "c.d": "2" });
  });
});

describe("the gate of an import", () => {
  const names = new Set(["pages/A.tsx", "pages/B.tsx", "shell/Shell.tsx"]);
  const gates = { "pages/A.tsx": ["admin", "core"] };

  it("waits for the areas, keeps every line where it was and leaves other imports alone", () => {
    const code = [
      'const a = () => import("../pages/A");',
      'const b = () => import("../pages/B");',
      "export { a, b };",
    ].join("\n");
    const out = gateImports(code, "shell/Shell.tsx", gates, names) ?? "";
    const lines = out.split("\n");
    expect(lines[0]).toBe(
      'const a = () => __kalzitLoadAreas("admin", "core").then(() => import("../pages/A"));',
    );
    expect(lines[1]).toBe('const b = () => import("../pages/B");');
    expect(lines[2]).toBe("export { a, b };");
    expect(out).toContain('import { loadAreas as __kalzitLoadAreas } from "../i18n/i18n.ts";');
  });

  it("changes nothing when no import needs an area", () => {
    expect(gateImports('import("./B");', "pages/A.tsx", gates, names)).toBeNull();
  });
});

describe("the keys a module names", () => {
  const keys = [
    "alerting.state.firing",
    "alerting.state.ok",
    "alerting.title",
    "admin.settings.mail.label",
    "admin.settings.mail.description",
  ];
  const match = keyMatcher(keys);

  it("counts a key and a prefix of two segments or more", () => {
    expect([...match(["alerting.title"], [])]).toEqual(["alerting.title"]);
    expect([...match(["alerting.state."], [])].sort()).toEqual([
      "alerting.state.firing",
      "alerting.state.ok",
    ]);
  });

  it("does not count a one-segment prefix: those are action and reason codes", () => {
    expect([...match(["alerting."], [])]).toEqual([]);
  });

  it("counts what a template can spell", () => {
    expect([...match([], [["admin.settings.", ".label"]])]).toEqual(["admin.settings.mail.label"]);
    expect([...match([], [["", ".title"]])]).toEqual(["alerting.title"]);
  });
});

describe("a key no catalog has", () => {
  it("shows as itself and says so in the console", () => {
    expectConsoleOutput(/No text for the message key test\.notAKey/);
    expect(translate("en", "test.notAKey" as never)).toBe("test.notAKey");
  });
});
