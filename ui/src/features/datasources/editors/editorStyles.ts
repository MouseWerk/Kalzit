import { StyleModule } from "style-mod";

/**
 * CodeMirror's base styles and themes reach the page through `style-mod`, which writes them into
 * a `<style>` element when it mounts them in a document and into a constructed style sheet only in
 * a shadow root. The server's Content-Security-Policy (`style-src 'self'`) refuses the element, so
 * the browser logged a violation for every page with an editor (UIP-36). Here a document is handed
 * to `style-mod` as a root without `head`: it then keeps the rules in one constructed sheet that it
 * adopts into the document, which the policy allows, and never writes a `<style>` element. The
 * policy stays as strict as it is. Where a browser has no constructed sheets (and in jsdom), the
 * document goes through unchanged.
 *
 * Every rule of that sheet goes into the cascade layer `vendor` (public/layers.css): third-party
 * CSS stands under everything of Kalzit's own, and the editor's look comes from an ordinary sheet
 * (editors.css) instead of a CodeMirror theme (board KitCss087, D3).
 */

/** The cascade layer CodeMirror's rules go into. */
export const EDITOR_LAYER = "vendor";

/** A window as `style-mod` sees it: only its constructed style sheets. */
interface SheetWindow {
  readonly CSSStyleSheet: typeof CSSStyleSheet;
}

/**
 * A document as `style-mod` sees it: no `head`, its adopted sheets passed through, and a window
 * whose constructed sheets put each rule into the layer.
 */
interface AdoptingRoot {
  readonly ownerDocument: { readonly defaultView: SheetWindow };
  adoptedStyleSheets: CSSStyleSheet[];
}

const roots = new WeakMap<Document, AdoptingRoot>();

function canAdopt(doc: Document): boolean {
  return (
    Array.isArray(doc.adoptedStyleSheets) && typeof doc.defaultView?.CSSStyleSheet === "function"
  );
}

/** Constructed sheets of `win` whose rules each land in the layer, one top-level rule each. */
function layeredSheets(win: Window & typeof globalThis): typeof CSSStyleSheet {
  return class LayeredSheet extends win.CSSStyleSheet {
    override insertRule(rule: string, index?: number): number {
      return super.insertRule(`@layer ${EDITOR_LAYER} { ${rule} }`, index);
    }
  };
}

/** One root per document: `style-mod` keeps its sheet on it and adds rules to that sheet. */
function adoptingRoot(doc: Document): AdoptingRoot {
  let root = roots.get(doc);
  if (root === undefined) {
    const win = doc.defaultView as Window & typeof globalThis;
    root = {
      ownerDocument: { defaultView: { CSSStyleSheet: layeredSheets(win) } },
      get adoptedStyleSheets() {
        return doc.adoptedStyleSheets;
      },
      set adoptedStyleSheets(sheets) {
        doc.adoptedStyleSheets = sheets;
      },
    };
    roots.set(doc, root);
  }
  return root;
}

function isDocument(root: unknown): root is Document {
  return typeof Document !== "undefined" && root instanceof Document;
}

let routed = false;

/** Sends `style-mod`'s mounts in a document to its constructed-sheet path, once per page. */
function routeToConstructedSheets(): void {
  if (routed) {
    return;
  }
  routed = true;
  const mount = StyleModule.mount.bind(StyleModule);
  StyleModule.mount = (root, modules, options) => {
    const target =
      isDocument(root) && canAdopt(root) ? (adoptingRoot(root) as unknown as Document) : root;
    mount(target, modules, options);
  };
}

/**
 * Runs `mount`, which creates a CodeMirror editor, with CodeMirror's styles going into a
 * constructed style sheet of the document, in the layer `vendor`, instead of a `<style>` element.
 */
export function withEditorStyles<T>(mount: () => T): T {
  routeToConstructedSheets();
  return mount();
}
