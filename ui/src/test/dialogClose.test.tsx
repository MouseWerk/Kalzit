import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
});

/**
 * The watcher on the page keeps the set of dialogs from the changes (dialogClose.ts). The guard of
 * each test runs since vitest.setup.ts started it; every case ends it with its own page and starts
 * it again on a clean page, so the test's own end finds nothing.
 */
describe("dialog-close watcher", () => {
  let page: HTMLElement;

  /** The next task: the watcher has been told of every change made so far. */
  const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  function close(text = "Close"): HTMLButtonElement {
    const button = document.createElement("button");
    button.textContent = text;
    return button;
  }

  /** Ends the running guard, expecting it to have failed for `title`, and starts a clean one. */
  function expectFailure(title: string): void {
    expect(() => finishDialogCloseGuard()).toThrow(
      new RegExp(`Dialog "${title}" has 2 controls named Close`),
    );
    page.remove();
    startDialogCloseGuard();
  }

  beforeEach(() => {
    page = document.createElement("div");
  });

  afterEach(() => {
    page.remove();
  });

  it("finds a Close added later to a dialog it already knows", async () => {
    page.innerHTML = `<div role="dialog" aria-label="Details"><button aria-label="Close">x</button></div>`;
    document.body.append(page);
    finishDialogCloseGuard();
    startDialogCloseGuard();
    await nextTask();
    page.querySelector('[role="dialog"]')?.append(close());
    await nextTask();
    expectFailure("Details");
  });

  it("finds two Closes in a dialog element when it opens", async () => {
    page.innerHTML = `<dialog aria-label="Closed"><button aria-label="Close">x</button></dialog>`;
    document.body.append(page);
    const dialog = page.querySelector("dialog") as HTMLDialogElement;
    dialog.append(close());
    await nextTask();
    // Closed, it is no dialog on the page yet.
    finishDialogCloseGuard();
    startDialogCloseGuard();
    dialog.setAttribute("open", "");
    await nextTask();
    expectFailure("Closed");
  });

  it("finds a dialog with two Closes that was there before the watch started", () => {
    // Put on the page with no guard running, so only the start can find it.
    finishDialogCloseGuard();
    page.innerHTML = `
      <div role="dialog" aria-label="Before"><button aria-label="Close">x</button><button>Close</button></div>`;
    document.body.append(page);
    startDialogCloseGuard();
    expectFailure("Before");
  });

  it("forgets a dialog once it left the page", async () => {
    page.innerHTML = `
      <div role="dialog" aria-label="Gone"><button aria-label="Close">x</button><div hidden><button>Close</button></div></div>`;
    document.body.append(page);
    await nextTask();
    const dialog = page.querySelector('[role="dialog"]') as HTMLElement;
    dialog.remove();
    await nextTask();
    // Off the page, its second Close shows; a dialog still kept would count it at the next change.
    dialog.querySelector("[hidden]")?.removeAttribute("hidden");
    page.append(document.createElement("p"));
    await nextTask();
    expect(() => finishDialogCloseGuard()).not.toThrow();
    startDialogCloseGuard();
  });
});
