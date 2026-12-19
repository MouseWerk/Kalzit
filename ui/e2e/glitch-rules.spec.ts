import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import {
  CLOSE_LABELS,
  FIELD_FOCUSABLE,
  GLITCH_THEMES,
  GLITCH_WIDTHS,
  type GlitchTheme,
  type GlitchViolation,
  judgeGlitches,
  measureFieldRings,
  measureGlitches,
  WRAP_MAX_ITEMS,
  WRAP_MIN_WIDTH,
  WRAP_SHORT_LABEL,
} from "./support/glitch-rules";
import { GLITCH_STATES, PLUGIN_BINARY } from "./support/glitch-states";
import { fixGuardClock } from "./support/guard-clock";
import { openSweepPage, readKnown, settle } from "./support/guard-pages";
import {
  DATA_GRID,
  FIELD_TEXT_PX,
  judge,
  measurePhone,
  PHONE_CONTEXT,
  PHONE_WIDTHS,
  phoneHeight,
  ratchet,
  ratchetByElement,
  ratchetMessage,
  type Seen,
  TAP_TARGET_PX,
} from "./support/layout-rules";
import { readRouteSeed } from "./support/routeSeed";
import { expect, signInOwner, test } from "./support/test";
import { SWEEP_PAGES } from "./sweep/pages";

/**
 * The glitch rules (support/glitch-rules.ts: scroll inside scroll, a focus ring that leaves out
 * part of its field, a double frame, overlap, clipped text, outside its frame, a pane taller than
 * its content, misaligned start edges, a Close at a dialog's foot, buttons broken over lines) on
 * every page of the sweep's list and on the opened states of support/glitch-states.ts, at 360,
 * 390, 900, 1280, 1500 and 2560 px, in the light and the dark theme. On each page the menus, pickers
 * and popovers of the main area (on Start also those of the shell) are opened one by one at 360
 * and 1280 px and checked in both themes. The focus rings are measured in the light theme (the
 * ring's geometry does not change with the colours).
 *
 * 360 and 390 px run on a phone: a test of their own per page and state, in a phone context
 * (touch, mobile viewport, so `pointer: coarse` applies) at the phones' heights. There the phone
 * rules of support/layout-rules.ts (`measurePhone`: page-overflow-x, tabs-cut, tap-target,
 * field-zoom, table-sideways) are checked too, in the light theme, on the page and on every opened
 * state, against a list of their own keyed by element (phone-rules.known.json, `ratchetByElement`).
 *
 * Tagged @glitch; the full suite runs all of them, the fast gate the @smoke subset (four pages,
 * the Add pane and the graph canvas' "Most important nodes"). A violation fails the test unless
 * it is known (glitch-rules.known.json); a known one that is gone fails it too, until its entry
 * is removed, so the list only shrinks.
 *
 * With `KALZIT_GLITCH_SWEEP=<folder>` every finding is also written to `<folder>/findings/` with a
 * picture of the screen in which it is outlined (`ui/e2e/tools/glitch-sweep-report.mjs` turns
 * them into the findings file and the seed of the list).
 */

const LIST = "glitch-rules.known.json";
const KNOWN = readKnown(LIST);
const PHONE_LIST = "phone-rules.known.json";
const PHONE_KNOWN = readKnown(PHONE_LIST);
/** The widths on a desktop; the phone widths run in tests of their own. */
const DESKTOP_WIDTHS: readonly number[] = GLITCH_WIDTHS.filter(
  (width) => !PHONE_WIDTHS.includes(width),
);
/** A width's viewport height: the phone's own, 900 px on a desktop. */
const heightAt = (width: number) => (PHONE_WIDTHS.includes(width) ? phoneHeight(width) : 900);
const SWEEP_DIR = process.env.KALZIT_GLITCH_SWEEP ?? "";

/** The fast gate's pages: Start with the shell's menus, a dashboard, the settings frame. */
const SMOKE = new Set(["home", "dashboard", "general settings", "account"]);
/** The widths at which every menu, picker and popover of a page is opened. */
const TRIGGER_WIDTHS: readonly number[] = [360, 1280];
/** Triggers opened per page and width. */
const MAX_TRIGGERS = 6;
/** Elements focused one by one for the rings, per state. */
const MAX_FIELD_RINGS = 300;
/**
 * How long a dialog may take to show after its button (Share loads its code on the first open,
 * about 300 ms). A trigger that tells nothing about being open (`aria-haspopup="dialog"` without
 * `aria-expanded`) is waited on until its dialog shows, or skipped: measured before, the state was the page
 * without it, and the Escape that closes it came before it, so it stayed open over the next
 * widths and swallowed every click there.
 */
const DIALOG_OPEN_MS = 5_000;
/** Settled: two measurements, a frame apart, find the same. At most this many tries. */
const SETTLE_TRIES = 10;
/**
 * Left out: the help tips. Whether one shows depends on what the owner account, which every test
 * shares, has seen and closed before (help/tips.ts), so the same page differs from run to run.
 */
const VOLATILE = ".help-tip";
/** What opens something: a menu, a listbox, a dialog, a disclosure. */
const TRIGGER =
  'button[aria-haspopup]:not([aria-haspopup="false"]):not([disabled]), button[aria-expanded="false"]:not([disabled])';

// A state that does not exist at a width (a button only on wide screens) fails fast, not at the
// test's timeout.
// On the guard server and its seed alone (support/guard-server.ts): what other specs make on the
// run's server never reaches the pages measured here.
test.use({ reducedMotion: "reduce", actionTimeout: 15_000, guardServer: true });
// The same times at every hour of a run (support/guard-clock.ts).
test.beforeEach(async ({ context }) => {
  await fixGuardClock(context);
});

test("every known glitch names a page or state and a width this spec checks @smoke @glitch", () => {
  const names = new Set([
    ...SWEEP_PAGES.map((one) => one.name),
    ...GLITCH_STATES.map((s) => s.name),
  ]);
  const strays = KNOWN.filter(
    (entry) =>
      !names.has(entry.page) ||
      !(GLITCH_WIDTHS as readonly number[]).includes(entry.width) ||
      entry.reason.trim() === "",
  ).map((entry) => `${entry.page} at ${entry.width} px: ${entry.rule} ${entry.element}`);
  expect(strays, `entries in ${LIST} this spec never checks`).toEqual([]);
  const phoneStrays = PHONE_KNOWN.filter(
    (entry) =>
      !names.has(entry.page) || !PHONE_WIDTHS.includes(entry.width) || entry.reason.trim() === "",
  ).map((entry) => `${entry.page} at ${entry.width} px: ${entry.rule} ${entry.element}`);
  expect(phoneStrays, `entries in ${PHONE_LIST} this spec never checks`).toEqual([]);
});

interface Finding {
  page: string;
  state: string;
  width: number;
  theme: GlitchTheme;
  rule: string;
  element: string;
  detail: string;
  shot: string;
}

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

async function measure(page: Page, width: number, rings: boolean): Promise<GlitchViolation[]> {
  let last = "";
  let violations: GlitchViolation[] = [];
  for (let attempt = 0; attempt < SETTLE_TRIES; attempt += 1) {
    await settle(page);
    violations = judgeGlitches(
      await page.evaluate(measureGlitches, {
        width,
        closeLabels: CLOSE_LABELS,
        volatile: VOLATILE,
        wrapMinWidth: WRAP_MIN_WIDTH,
        wrapMaxItems: WRAP_MAX_ITEMS,
        wrapShortLabel: WRAP_SHORT_LABEL,
      }),
    );
    const text = violations
      .map((one) => `${one.rule} ${one.element}`)
      .sort()
      .join("\n");
    if (text === last) {
      break;
    }
    last = text;
    await page.waitForTimeout(100);
  }
  if (rings) {
    // A key first: focus() then shows the ring as keyboard focus does.
    await page.keyboard.press("Shift");
    violations.push(
      ...judgeGlitches(
        await page.evaluate(measureFieldRings, { focus: FIELD_FOCUSABLE, max: MAX_FIELD_RINGS }),
      ),
    );
  }
  return violations;
}

/** A picture of the screen with the found elements outlined; returns its path. */
async function shoot(page: Page, file: string, violations: GlitchViolation[]): Promise<string> {
  const path = join(SWEEP_DIR, "shots", file);
  await page.evaluate(
    (boxes) => {
      for (const box of boxes) {
        const mark = document.createElement("div");
        mark.setAttribute("data-glitch-mark", "");
        Object.assign(mark.style, {
          position: "fixed",
          left: `${box.x - 2}px`,
          top: `${box.y - 2}px`,
          width: `${box.width + 4}px`,
          height: `${box.height + 4}px`,
          outline: "2px solid #e0249a",
          pointerEvents: "none",
          zIndex: "2147483647",
        });
        document.body.append(mark);
      }
    },
    violations.map((one) => one.box),
  );
  await page.screenshot({ path, timeout: 15_000 }).catch(() => {});
  await page.evaluate(() => {
    for (const mark of document.querySelectorAll("[data-glitch-mark]")) mark.remove();
  });
  return path;
}

/** The phone rules of a page as it stands, once two measurements a frame apart agree. */
async function measurePhoneRules(page: Page): Promise<Seen["violation"][]> {
  let last = "";
  let violations: Seen["violation"][] = [];
  for (let attempt = 0; attempt < SETTLE_TRIES; attempt += 1) {
    await settle(page);
    violations = judge(
      await page.evaluate(measurePhone, {
        tapTargetPx: TAP_TARGET_PX,
        fieldTextPx: FIELD_TEXT_PX,
        dataGrid: DATA_GRID,
      }),
    );
    const text = violations
      .map((one) => `${one.rule} ${one.element}`)
      .sort()
      .join("\n");
    if (text === last) {
      break;
    }
    last = text;
    await page.waitForTimeout(100);
  }
  return violations;
}

class Sweep {
  readonly seen: Seen[] = [];
  /** What the phone rules found (phone widths, light theme). */
  readonly phoneSeen: Seen[] = [];
  readonly findings: Finding[] = [];
  constructor(readonly name: string) {}

  async check(page: Page, width: number, theme: GlitchTheme, state: string): Promise<void> {
    await page.emulateMedia({ colorScheme: theme });
    const violations = await measure(page, width, theme === "light");
    const where = state === "" ? theme : `${theme}, ${state}`;
    if (theme === "light" && PHONE_WIDTHS.includes(width)) {
      for (const violation of await measurePhoneRules(page)) {
        this.phoneSeen.push({ page: this.name, width, where, violation });
      }
    }
    for (const violation of violations) {
      this.seen.push({
        page: this.name,
        width,
        where,
        violation: { rule: violation.rule, element: violation.element, detail: violation.detail },
      });
    }
    if (SWEEP_DIR !== "" && violations.length > 0) {
      const file = `${slug(this.name)}--${width}-${theme}${state === "" ? "" : `--${slug(state)}`}.png`;
      const shot = await shoot(page, file, violations);
      for (const violation of violations) {
        this.findings.push({
          page: this.name,
          state,
          width,
          theme,
          rule: violation.rule,
          element: violation.element,
          detail: violation.detail,
          shot,
        });
      }
    }
  }

  write(): void {
    if (SWEEP_DIR === "") return;
    mkdirSync(join(SWEEP_DIR, "findings"), { recursive: true });
    writeFileSync(
      join(SWEEP_DIR, "findings", `${slug(this.name)}.json`),
      `${JSON.stringify(this.findings, null, 2)}\n`,
    );
  }
}

interface TriggerKey {
  /** Where it sits (parent and own tag and classes) and its name with data parts left out. */
  key: string;
  /** Its name as shown, for the state's label. */
  label: string;
}

/**
 * Runs in the page: the visible triggers in `scope` in document order, each with a key that stays
 * the same while menus open and close and from run to run: rows' own names (quoted parts, words
 * with digits) are left out, so a list of rows' action menus is one key. With `mark`, the first
 * trigger with that key gets `data-glitch-trigger` (and no other element keeps it).
 */
function readTriggers(args: {
  scope: string;
  selector: string;
  mark: string | null;
}): TriggerKey[] {
  const STATE = /--|^is-|active|open|selected|current|pressed|checked|expanded/;
  const part = (element: Element) => {
    const classes = Array.from(element.classList)
      .filter((name) => !STATE.test(name))
      .slice(0, 2);
    return [element.tagName.toLowerCase(), ...classes].join(".");
  };
  const nameOf = (element: Element) => {
    const labelledBy = (element.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
    return (
      element.getAttribute("aria-label") ??
      (labelledBy.trim() === "" ? null : labelledBy) ??
      element.getAttribute("title") ??
      element.textContent ??
      ""
    )
      .replace(/\s+/g, " ")
      .trim();
  };
  const plain = (name: string) =>
    name
      .replace(/[“"„'‚‘][^”"“'’‘]*[”"“'’‘]/g, "…")
      .split(" ")
      .map((word) => (/\d/.test(word) ? "#" : word))
      .join(" ")
      .slice(0, 40);
  for (const old of document.querySelectorAll("[data-glitch-trigger]")) {
    old.removeAttribute("data-glitch-trigger");
  }
  const found: TriggerKey[] = [];
  for (const root of document.querySelectorAll(args.scope)) {
    for (const element of root.querySelectorAll(args.selector)) {
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (!element.checkVisibility({ visibilityProperty: true })) continue;
      const parent = element.parentElement;
      let key = `${parent === null ? "" : `${part(parent)} > `}${part(element)} ${plain(nameOf(element))}`;
      // Without a name (an icon alone), siblings alike are told apart by their place among them.
      if (nameOf(element) === "" && parent !== null) {
        const alike = Array.from(parent.children).filter(
          (other) =>
            other.matches(args.selector) && part(other) === part(element) && nameOf(other) === "",
        );
        key += `#${alike.indexOf(element) + 1}`;
      }
      if (args.mark !== null && key === args.mark && !found.some((one) => one.key === key)) {
        element.setAttribute("data-glitch-trigger", "");
      }
      found.push({ key, label: nameOf(element).slice(0, 40) });
    }
  }
  return found;
}

/** The triggers to open on a page: collected once, one per key, at most MAX_TRIGGERS. */
async function collectTriggers(page: Page, scope: string): Promise<TriggerKey[]> {
  const all = await page.evaluate(readTriggers, { scope, selector: TRIGGER, mark: null });
  const keys = new Set<string>();
  return all
    .filter((one) => {
      if (keys.has(one.key)) return false;
      keys.add(one.key);
      return true;
    })
    .slice(0, MAX_TRIGGERS);
}

/**
 * Opens the first trigger with this key; returns the state's label, or null when there is no such
 * trigger now, it did not open, or it led elsewhere.
 */
async function openTrigger(page: Page, scope: string, wanted: TriggerKey): Promise<string | null> {
  const now = await page.evaluate(readTriggers, { scope, selector: TRIGGER, mark: wanted.key });
  if (!now.some((one) => one.key === wanted.key)) return null;
  const trigger = page.locator("[data-glitch-trigger]");
  const url = page.url();
  const opensDialog =
    (await trigger.getAttribute("aria-haspopup")) === "dialog" &&
    (await trigger.getAttribute("aria-expanded")) === null;
  const dialogsBefore = await page.locator(".dialog-backdrop").count();
  const clicked = await trigger.click({ timeout: 3_000 }).then(
    () => true,
    () => false,
  );
  if (!clicked) return null;
  // A dialog that never showed is no opened state: skipped, as a click that failed.
  const shown =
    !opensDialog ||
    (await page
      .locator(".dialog-backdrop")
      .nth(dialogsBefore)
      .waitFor({ state: "visible", timeout: DIALOG_OPEN_MS })
      .then(
        () => true,
        () => false,
      ));
  await settle(page);
  if (page.url() !== url) {
    await page.goBack();
    await settle(page);
    return null;
  }
  if (!shown) return null;
  return wanted.label === "" ? wanted.key : wanted.label;
}

/** Closes what a trigger opened: Escape, and a click on what is still expanded. */
async function closeTrigger(page: Page, scope: string, url: string): Promise<void> {
  await page.keyboard.press("Escape");
  await settle(page);
  const still = page
    .locator(scope)
    .locator('button[aria-expanded="true"]')
    .filter({ visible: true });
  if ((await still.count()) > 0) {
    await still
      .first()
      .click({ timeout: 2_000 })
      .catch(() => {});
    await settle(page);
  }
  if (page.url() !== url) {
    await page.goto(url);
    await settle(page);
  }
}

/**
 * Checks a page at every width and theme. `reopen` opens a named state again at each width (a
 * popover closes when the window changes); it answers false where the state does not exist at
 * that width (the Add button lives in the overflow menu on a phone).
 */
async function sweepState(
  page: Page,
  sweep: Sweep,
  widths: readonly number[],
  triggerScope: string | null,
  reopen?: () => Promise<boolean>,
): Promise<void> {
  for (const width of widths) {
    await page.setViewportSize({ width, height: heightAt(width) });
    if (reopen !== undefined && !(await reopen())) {
      test.info().annotations.push({ type: "not at this width", description: String(width) });
      continue;
    }
    const url = page.url();
    for (const theme of GLITCH_THEMES) {
      await sweep.check(page, width, theme, "");
    }
    if (triggerScope === null || !TRIGGER_WIDTHS.includes(width)) continue;
    await page.emulateMedia({ colorScheme: "light" });
    for (const wanted of await collectTriggers(page, triggerScope)) {
      const label = await openTrigger(page, triggerScope, wanted);
      if (label === null) continue;
      for (const theme of GLITCH_THEMES) {
        await sweep.check(page, width, theme, `opened "${label}"`);
      }
      await page.emulateMedia({ colorScheme: "light" });
      await closeTrigger(page, triggerScope, url);
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
}

function verdict(sweep: Sweep, widths: readonly number[]): void {
  sweep.write();
  const result = ratchet(sweep.name, widths, sweep.seen, KNOWN);
  const phone = ratchetByElement(sweep.name, widths, sweep.phoneSeen, PHONE_KNOWN);
  const message = [
    ratchetMessage(result, `e2e/${LIST}`),
    ratchetMessage(phone, `e2e/${PHONE_LIST}`),
  ]
    .filter((part) => part !== "")
    .join("\n");
  expect(
    result.unexpected.length + result.fixed.length + phone.unexpected.length + phone.fixed.length,
    message,
  ).toBe(0);
}

/** The two runs of every page and state: on a phone, then on a desktop. */
const DEVICES = [
  { label: "on a phone", widths: PHONE_WIDTHS, context: PHONE_CONTEXT, openAt: 360 },
  {
    label: "on a desktop",
    widths: DESKTOP_WIDTHS,
    context: { isMobile: false, hasTouch: false },
    // A desktop window narrowed to 360 px, then widened, as the walk did before the phone tests:
    // some pages keep what they were opened at (an editor's collapsed split, a narrow trace
    // grid), and the list holds what they show then.
    openAt: 360,
  },
] as const;

for (const device of DEVICES) {
  test.describe(device.label, () => {
    test.use({
      ...device.context,
      viewport: { width: device.widths[0] ?? 0, height: heightAt(device.widths[0] ?? 0) },
    });
    const at = `${device.widths.join(", ")} px`;

    for (const one of SWEEP_PAGES) {
      const tag = SMOKE.has(one.name) ? " @smoke" : "";
      test(`${one.name}: no glitches at ${at}, light and dark @glitch${tag}`, async ({
        page,
        browser,
      }) => {
        test.setTimeout(10 * 60_000);
        const { opened, close } = await openSweepPage(page, browser, one, device.openAt, {
          height:
            PHONE_WIDTHS.includes(device.openAt) && device.context.isMobile
              ? phoneHeight(device.openAt)
              : 900,
          context: device.context,
        });
        const sweep = new Sweep(one.name);
        try {
          await sweepState(opened, sweep, device.widths, one.name === "home" ? "body" : "main");
        } finally {
          await close();
        }
        verdict(sweep, device.widths);
      });
    }

    for (const state of GLITCH_STATES) {
      const tag = state.smoke === true ? " @smoke" : "";
      test(`${state.name}: no glitches at ${at}, light and dark @glitch${tag}`, async ({
        page,
        consoleGuard,
      }) => {
        // Software WebGL's performance note while Sigma reads its picking buffer (graph.spec.ts).
        if (state.plugin === true) {
          consoleGuard.allow(
            /^warning: \[\.WebGL-0x[0-9a-f]+\]GL Driver Message \(OpenGL, Performance, GL_CLOSE_PATH_NV, High\): GPU stall due to ReadPixels/,
          );
        }
        test.skip(
          state.plugin === true && PLUGIN_BINARY === "",
          "KALZIT_E2E_PLUGIN_BINARY is not set: the test plugin was not built",
        );

        test.setTimeout(10 * 60_000);
        const first = device.widths[0] ?? 0;
        await page.setViewportSize({ width: first, height: heightAt(first) });
        await signInOwner(page, "en");
        const world = readRouteSeed().world;
        const sweep = new Sweep(state.name);
        let reached = 0;
        await sweepState(page, sweep, device.widths, null, async () => {
          const opened = await state.open(page, world).then(
            () => true,
            () => false,
          );
          if (opened) reached += 1;
          return opened;
        });
        expect(reached, `${state.name} did not open at any width`).toBeGreaterThan(0);
        verdict(sweep, device.widths);
      });
    }
  });
}
