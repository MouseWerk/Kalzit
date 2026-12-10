import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";
import { DEFERRED_AREAS } from "./src/i18n/deferred";
import {
  getLanguage,
  loadAllLanguages,
  loadArea,
  setLanguage,
  whenAreasLoaded,
} from "./src/i18n/i18n";
import { setDefaultRegionalFormat, setRegionalFormat } from "./src/lib/regionalFormat";
import { setTimeZone, setWeekStart } from "./src/lib/timeSettings";
import { dismissToast } from "./src/lib/toasts";
import { resetInputModality } from "./src/shell/inputModality";
import { forgetPrimed } from "./src/shell/primedOrgs";
import { finishConsoleGuard, startConsoleGuard } from "./src/test/console";
import { finishDialogCloseGuard, startDialogCloseGuard } from "./src/test/dialogClose";
import { setTheme } from "./src/theme/theme";

// jsdom has no layout and reports scrollTo as "not implemented"; the router's scroll restoration
// calls it on every navigation, for the window and for the main area (the page's scroll container
// next to the sidebar). Scrolling has no observable effect without layout anyway.
window.scrollTo = () => undefined;
Element.prototype.scrollTo ??= () => undefined;

// The browser's regional format is the UI language's own, as in a browser set to that language;
// tests of other formats choose one.
Object.defineProperty(window.navigator, "languages", {
  configurable: true,
  get: () => [getLanguage()],
});

// The app loads a language's catalog when it is first shown; tests switch languages at will and
// expect the texts at once, so both are loaded before any test runs.
await loadAllLanguages();
// The areas that load with their pages (deferred.ts) too.
await Promise.all(DEFERRED_AREAS.map(loadArea));
await whenAreasLoaded();

beforeEach(() => {
  startConsoleGuard();
  startDialogCloseGuard();
  setLanguage("en");
  setTheme("system");
  setTimeZone(null);
  setWeekStart(null);
  setRegionalFormat(null);
  setDefaultRegionalFormat(null);
  dismissToast();
  resetInputModality();
  // Every test is a new page load: the sidebar's data loads before its first frame again.
  forgetPrimed();
  // Setting the defaults above stores them; start every test with nothing remembered.
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  // Every guard runs, whatever an earlier one found; their findings fail the test together.
  const errors: unknown[] = [];
  const run = (step: () => void) => {
    try {
      step();
    } catch (error) {
      errors.push(error);
    }
  };
  // Before cleanup: the dialogs still open at the end of the test are checked too.
  run(finishDialogCloseGuard);
  cleanup();
  run(finishConsoleGuard);
  if (errors.length === 1) {
    throw errors[0];
  }
  if (errors.length > 1) {
    throw new AggregateError(errors, errors.map(String).join("\n"));
  }
});
