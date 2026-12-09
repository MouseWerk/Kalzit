import deCore from "../i18n/de/core.json";
import enCore from "../i18n/en/core.json";

/**
 * Dialog-close guard for tests (owner rule of 2026-12-04: every dialog has exactly one Close,
 * the X in its title line; the footer holds only real actions). Two controls named Close in one
 * dialog confuse screen readers and break strict locators. What it checks is that part only: no
 * open dialog holds more than one control whose name is exactly the kit's close label ("Close",
 * "Schließen"). It does not check that an info-only dialog has no footer button, nor a footer
 * button with another name that only closes ("Done"); review covers those. While a test runs, a
 * watcher looks at every open dialog after each change of the page and remembers the first one
 * with more than one Close; the test fails at its end (vitest.setup.ts), like the console guard.
 */

const CONTROLS = 'button, [role="button"], a[href], [role="link"], [role="menuitem"]';
const DIALOGS = '[role="dialog"], [role="alertdialog"], dialog[open]';
/** The kit's close label in every UI language. */
const CLOSE_NAMES = [enCore["common.dialog.close"], deCore["common.dialog.close"]];

/** The element with this id: on the page, else near `from` (markup not on the page). */
function byId(from: Element, id: string): Element | null {
  return (
    from.ownerDocument.getElementById(id) ??
    from.closest(DIALOGS)?.querySelector(`[id="${CSS.escape(id)}"]`) ??
    null
  );
}

/**
 * The name a control is read by, in the order of the accessible-name rules: the text of what
 * labels it (`aria-labelledby`), else its label (`aria-label`), else its text.
 */
function nameOf(control: Element): string {
  const labelledBy = control.getAttribute("aria-labelledby");
  if (labelledBy !== null) {
    const text = labelledBy
      .split(/\s+/)
      .map((id) => byId(control, id)?.textContent ?? "")
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (text !== "") {
      return text;
    }
  }
  const label = control.getAttribute("aria-label");
  if (label !== null && label.trim() !== "") {
    return label.trim();
  }
  return (control.textContent ?? "").replace(/\s+/g, " ").trim();
}

/**
 * The dialogs under `root` that hold more than one control named Close (in any UI language), with
 * the names found; hidden parts (a tab panel that is not shown) are left out.
 */
export function dialogsWithTwoCloses(
  root: ParentNode,
  closeNames: readonly string[] = CLOSE_NAMES,
): { title: string; count: number }[] {
  return twoCloses(Array.from(root.querySelectorAll(DIALOGS)), closeNames);
}

/** As `dialogsWithTwoCloses`, for dialogs already found. */
function twoCloses(
  candidates: Iterable<Element>,
  closeNames: readonly string[] = CLOSE_NAMES,
): { title: string; count: number }[] {
  const names = new Set(closeNames.map((name) => name.toLowerCase()));
  const found: { title: string; count: number }[] = [];
  for (const dialog of candidates) {
    const closes = Array.from(dialog.querySelectorAll(CONTROLS)).filter(
      (control) =>
        control.closest("[hidden], [inert]") === null && names.has(nameOf(control).toLowerCase()),
    );
    if (closes.length > 1) {
      const titleId = dialog.getAttribute("aria-labelledby");
      const title =
        dialog.getAttribute("aria-label") ??
        (titleId === null ? null : byId(dialog, titleId)?.textContent) ??
        "(untitled)";
      found.push({ title, count: closes.length });
    }
  }
  return found;
}

let observer: MutationObserver | null = null;
let failure: string | null = null;
/**
 * The dialogs on the page, kept up to date from the changes: a dialog only appears with an added
 * node or a changed `role` or `open`. Searching the whole page for dialogs after every change
 * cost about 4 ms each on an app page in jsdom, a tenth of a test's time (Explore's guide test),
 * and under load that pushed long tests past their 5 s. Every known dialog is still counted
 * after every change, so a Close that appears, is renamed or shown anywhere is found as before.
 */
const dialogs = new Set<Element>();

/** Adds the dialogs at and under `node`. */
function collect(node: Node): void {
  if (!(node instanceof Element)) {
    return;
  }
  if (node.matches(DIALOGS)) {
    dialogs.add(node);
  }
  for (const dialog of Array.from(node.querySelectorAll(DIALOGS))) {
    dialogs.add(dialog);
  }
}

function check(records: MutationRecord[]): void {
  if (failure !== null) {
    return;
  }
  for (const record of records) {
    if (record.type === "childList") {
      record.addedNodes.forEach(collect);
    } else if (record.attributeName === "role" || record.attributeName === "open") {
      collect(record.target);
    }
  }
  for (const dialog of dialogs) {
    if (!dialog.isConnected || !dialog.matches(DIALOGS)) {
      dialogs.delete(dialog);
    }
  }
  const [first] = twoCloses(dialogs);
  if (first !== undefined) {
    failure = `Dialog "${first.title}" has ${first.count} controls named Close; it may have only the X in its title line (footer buttons are for real actions).`;
  }
}

export function startDialogCloseGuard(): void {
  failure = null;
  observer?.disconnect();
  dialogs.clear();
  collect(document.body);
  // The dialogs already on the page are counted now, not only after the next change.
  check([]);
  observer = new MutationObserver(check);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["aria-label", "hidden", "inert", "role", "open"],
  });
}

/** Ends the watch and fails the test when a dialog showed two Closes during it. */
export function finishDialogCloseGuard(): void {
  if (observer !== null) {
    // Changes not yet delivered to the watcher (the last render of the test).
    const records = observer.takeRecords();
    if (records.length > 0) {
      check(records);
    }
    observer.disconnect();
    observer = null;
    dialogs.clear();
  }
  const message = failure;
  failure = null;
  if (message !== null) {
    throw new Error(message);
  }
}
