/**
 * Everything Tab can reach by itself: links, enabled form controls, the summary that opens a
 * `<details>` (a Disclosure), editable text and anything with a tab stop of its own.
 */
const FOCUSABLE = [
  "a[href]",
  "button:not(:disabled)",
  "input:not(:disabled)",
  "select:not(:disabled)",
  "textarea:not(:disabled)",
  "details > summary:first-of-type",
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

/** What Tab reaches in `root`: not disabled, and not inside a hidden or inert part (a tab panel). */
export function focusables(root: Element): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) => element.closest("[hidden], [inert]") === null,
  );
}
