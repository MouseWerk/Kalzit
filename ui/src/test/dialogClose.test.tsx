import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Button } from "../components/Button";
import { Dialog } from "../components/Dialog";
import { setLanguage } from "../i18n/i18n";
import { dialogsWithTwoCloses, finishDialogCloseGuard, startDialogCloseGuard } from "./dialogClose";

/**
 * The guard that every test runs (vitest.setup.ts): a dialog may have one Close only, the X in
 * its title line. Fed detached markup here, so the watcher on the page does not fail this test.
 */
function detached(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = html;
  return root;
}

describe("dialog-close guard", () => {
  it("finds a footer Close next to the X, in both languages", () => {
    const english = detached(`
      <div role="dialog" aria-label="Details">
        <button aria-label="Close">x</button>
        <p>Text</p>
        <button>Close</button>
      </div>`);
    expect(dialogsWithTwoCloses(english)).toEqual([{ title: "Details", count: 2 }]);
    const german = detached(`
      <div role="alertdialog" aria-labelledby="t"><h2 id="t">Einzelheiten</h2>
        <button aria-label="Schließen">x</button>
        <a href="/x">Schließen</a>
      </div>`);
    expect(dialogsWithTwoCloses(german)).toEqual([{ title: "Einzelheiten", count: 2 }]);
  });

  it("lets one Close and real actions pass, and skips hidden parts", () => {
    const root = detached(`
      <div role="dialog" aria-label="Install">
        <button aria-label="Close">x</button>
        <button>Cancel</button>
        <button>Install</button>
        <div hidden><button>Close</button></div>
      </div>`);
    expect(dialogsWithTwoCloses(root)).toEqual([]);
  });

  it("passes the kit dialog with a footer of real actions", () => {
    for (const language of ["en", "de"] as const) {
      setLanguage(language);
      const { unmount } = render(
        <Dialog title="Details" onClose={() => {}} footer={<Button variant="primary">Save</Button>}>
          <p>Text</p>
        </Dialog>,
      );
      expect(dialogsWithTwoCloses(document), language).toEqual([]);
      unmount();
    }
  });

  it("watches the page: a Close added to an open dialog, and a dialog that appears later", () => {
    // The guard of this test runs since vitest.setup.ts started it; each case ends it and starts
    // it again, so the test's own end finds the page clean.
    const page = document.createElement("div");
    page.innerHTML = `
      <div role="dialog" aria-label="Details"><button aria-label="Close">x</button></div>
      <section id="later"><button aria-label="Close">x</button></section>`;
    document.body.append(page);
    const footer = document.createElement("button");
    footer.textContent = "Close";
    page.querySelector('[role="dialog"]')?.append(footer);
    expect(() => finishDialogCloseGuard()).toThrow(/Dialog "Details" has 2 controls named Close/);
    startDialogCloseGuard();

    footer.remove();
    const later = page.querySelector("#later") as HTMLElement;
    later.append(footer);
    later.setAttribute("aria-label", "Later");
    later.setAttribute("role", "dialog");
    expect(() => finishDialogCloseGuard()).toThrow(/Dialog "Later" has 2 controls named Close/);
    startDialogCloseGuard();
    page.remove();
  });
});
