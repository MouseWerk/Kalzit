import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { de, en } from "./catalogs";

/**
 * Rules for the per-area catalog files, read from disk so a new area file is covered without
 * editing this test: each area's file (`<lang>/<area>.json`) and its start part
 * (`<lang>/start/<area>.json`, the texts of the first page load; split.test.ts checks which keys
 * go where). The language rules (parity, typography, glossary) run over the combined catalogs in
 * i18n.test.ts.
 */

const I18N_DIR = import.meta.dirname;
const LANGUAGES = ["de", "en"] as const;
const CORE = "core";
const START = "start/";

/** Every catalog file of a language: `admin` for `<lang>/admin.json`, `start/admin` for its start. */
function filesOf(language: string): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  for (const [dir, prefix] of [
    [resolve(I18N_DIR, language), ""],
    [resolve(I18N_DIR, language, "start"), START],
  ] as const) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).filter((file) => file.endsWith(".json"))) {
      out.set(
        `${prefix}${name.replace(/\.json$/, "")}`,
        JSON.parse(readFileSync(resolve(dir, name), "utf8")) as Record<string, string>,
      );
    }
  }
  return out;
}

/** The area a file belongs to: `admin` for both `admin` and `start/admin`. */
const areaOf = (name: string) => (name.startsWith(START) ? name.slice(START.length) : name);

const files = { de: filesOf("de"), en: filesOf("en") };
const names = [...files.en.keys()].sort();
const areas = names.filter((name) => !name.startsWith(START) && name !== CORE);

describe("area catalogs", () => {
  it("has the same files in every language, including core", () => {
    expect([...files.de.keys()].sort()).toEqual(names);
    expect(files.en.has(CORE)).toBe(true);
    expect(areas.length).toBeGreaterThan(0);
  });

  it("has a start part only for an area that has a file", () => {
    for (const name of names.filter((one) => one.startsWith(START))) {
      expect(files.en.has(areaOf(name)), `${name} has no area file`).toBe(true);
    }
  });

  it.each(names.filter((name) => areaOf(name) !== CORE))(
    "%s: every key starts with the area name",
    (name) => {
      for (const language of LANGUAGES) {
        for (const key of Object.keys(files[language].get(name) ?? {})) {
          expect(key.startsWith(`${areaOf(name)}.`), `${language}/${name}.json: ${key}`).toBe(
            true,
          );
        }
      }
    },
  );

  it.each(names)("%s: German and English have exactly the same keys", (name) => {
    const german = Object.keys(files.de.get(name) ?? {}).sort();
    const english = Object.keys(files.en.get(name) ?? {}).sort();
    expect(german).toEqual(english);
  });

  it("keeps area keys out of core", () => {
    for (const language of LANGUAGES) {
      for (const name of [CORE, `${START}${CORE}`]) {
        for (const key of Object.keys(files[language].get(name) ?? {})) {
          const prefix = key.split(".")[0] ?? "";
          expect(areas, `${language}/${name}.json: ${key} belongs in ${prefix}.json`).not.toContain(
            prefix,
          );
        }
      }
    }
  });

  it("puts no key into two files", () => {
    for (const language of LANGUAGES) {
      const owner = new Map<string, string>();
      for (const [name, catalog] of files[language]) {
        for (const key of Object.keys(catalog)) {
          expect(owner.get(key), `${language}: ${key} in ${name}.json`).toBeUndefined();
          owner.set(key, name);
        }
      }
    }
  });

  it("combines every file into the catalogs (none left out of en.ts, de.ts or deferred.ts)", () => {
    const combined = { de, en };
    for (const language of LANGUAGES) {
      const all = [...files[language].values()].flatMap((catalog) => Object.keys(catalog));
      expect(Object.keys(combined[language]).sort()).toEqual(all.sort());
    }
  });
});
