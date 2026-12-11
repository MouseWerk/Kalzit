import { afterEach, describe, expect, it, vi } from "vitest";
import { expectConsoleOutput } from "../test/console";
import { AREA_LOADERS, DEFERRED_AREAS } from "./deferred";
import {
  catalogs,
  forgetAreas,
  getLanguage,
  hasMessage,
  loadAllLanguages,
  loadArea,
  loadLanguage,
  setLanguage,
  translate,
  whenAreasLoaded,
} from "./i18n";

/**
 * The areas whose texts load with their pages (deferred.ts). The setup loads every area before
 * a test runs, as it loads both languages; these tests take that away again and load them the
 * way a page does. Which module needs which area is split.test.ts's part.
 */

/** German as a fresh page has it: not loaded, and no area asked for yet. */
function startOver(): void {
  delete catalogs.de;
  forgetAreas();
}

/** A loader that answers when the test says so. */
function held<T>(value: () => T) {
  let release = () => {};
  const gate = new Promise<void>((done) => {
    release = done;
  });
  return { load: () => gate.then(value), release };
}

afterEach(async () => {
  vi.restoreAllMocks();
  setLanguage("en");
  await loadAllLanguages();
  await Promise.all(DEFERRED_AREAS.map(loadArea));
  await whenAreasLoaded();
});

describe("areas that load with their pages", () => {
  it("joins a language that is still on its way, so no page shows raw keys", async () => {
    const texts = await AREA_LOADERS.sharing.de();
    startOver();
    // The area's chunk arrives late: long after the language began to load.
    const chunk = held(() => texts);
    vi.spyOn(AREA_LOADERS.sharing, "de").mockImplementation(chunk.load);
    const language = loadLanguage("de");
    // A page asks for its area while the language is on its way.
    const area = loadArea("sharing");
    chunk.release();
    await Promise.all([language, area]);
    expect(catalogs.de?.["sharing.copy"]).toBe("Kopieren");
    expect(translate("de", "sharing.copy")).toBe("Kopieren");
  });

  it("joins a language whose load began before the area was asked for", async () => {
    startOver();
    const language = loadLanguage("de");
    await language;
    setLanguage("de");
    // Loaded without the area; the page that needs it asks now.
    expect(catalogs.de?.["sharing.copy"]).toBeUndefined();
    await loadArea("sharing");
    expect(catalogs.de?.["sharing.copy"]).toBe("Kopieren");
    // And the other area stays out until a page of it is opened.
    expect(catalogs.de?.["provisioning.open"]).toBeUndefined();
  });

  it("comes along when the language is switched later", async () => {
    startOver();
    // Only English is loaded when the page opens; German follows with the switch.
    await loadArea("sharing");
    expect(catalogs.de).toBeUndefined();
    setLanguage("de");
    await loadLanguage("de");
    expect(translate("de", "sharing.copy")).toBe("Kopieren");
    expect(translate("en", "sharing.copy")).toBe("Copy");
  });

  it("reports a chunk that fails to who asked, keeps the language, and can be tried again", async () => {
    startOver();
    const failing = vi.spyOn(AREA_LOADERS.sharing, "de").mockRejectedValue(new Error("chunk gone"));
    // The language loads although one of its areas did not, and a switch to it goes ahead.
    const asked = loadArea("sharing");
    const german = await loadLanguage("de");
    await asked;
    expect(german["common.retry"]).toBe("Erneut versuchen");
    setLanguage("de");
    await vi.waitFor(() => expect(getLanguage()).toBe("de"));
    // The page that needs the area, shown in German, hears of the failure.
    await expect(loadArea("sharing")).rejects.toThrow("chunk gone");
    expect(catalogs.de?.["sharing.copy"]).toBeUndefined();
    // The next attempt fetches again.
    failing.mockRestore();
    await loadArea("sharing");
    expect(catalogs.de?.["sharing.copy"]).toBe("Kopieren");
  });
});

describe("the languages not shown", () => {
  it("get an area behind the shown one, and a switch waits for it", async () => {
    const texts = await AREA_LOADERS.sharing.de();
    startOver();
    await loadLanguage("de");
    // German is loaded (the settings search loads both) but English is shown.
    const chunk = held(() => texts);
    vi.spyOn(AREA_LOADERS.sharing, "de").mockImplementation(chunk.load);
    await loadArea("sharing");
    expect(catalogs.de?.["sharing.copy"]).toBeUndefined();
    setLanguage("de");
    expect(getLanguage()).toBe("en");
    chunk.release();
    await vi.waitFor(() => expect(getLanguage()).toBe("de"));
    expect(translate("de", "sharing.copy")).toBe("Kopieren");
  });
});

describe("hasMessage", () => {
  it("answers from the shown language and says so when the key's area is not loaded", async () => {
    startOver();
    await loadLanguage("de");
    setLanguage("de");
    expect(hasMessage("common.retry")).toBe(true);
    // Not loaded: a module asked before its area (gates.json); the fallback is not quiet. The
    // console guard holds the test to exactly this one line.
    expectConsoleOutput(/ No text for the message key sharing\.copy$/);
    expect(hasMessage("sharing.copy")).toBe(false);
    await loadArea("sharing");
    expect(hasMessage("sharing.copy")).toBe(true);
    // A key its loaded area lacks is an answer, not a fault.
    expect(hasMessage("sharing.notAKey")).toBe(false);
    // So is a key of a family the first page load spells, whose keys are all in the start
    // catalog: the shell asks for a text per change and has none for some.
    expect(hasMessage("shell.start.changeOf.setup.completed")).toBe(false);
  });
});
