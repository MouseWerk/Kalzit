import { EditorView } from "@codemirror/view";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { EDITOR_LAYER, withEditorStyles } from "./editorStyles";

// jsdom has no constructed style sheets; this stand-in records the rules put into one.
class RecordingSheet {
  rules: string[] = [];
  insertRule(rule: string, index: number) {
    this.rules.splice(index, 0, rule);
    return index;
  }
}

const { getClientRects, getBoundingClientRect } = Range.prototype;
beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Object.defineProperty(document, "adoptedStyleSheets", { value: [], writable: true });
});
afterAll(() => {
  Range.prototype.getClientRects = getClientRects;
  Range.prototype.getBoundingClientRect = getBoundingClientRect;
  vi.unstubAllGlobals();
});

describe("editor styles under the content security policy", () => {
  it("puts CodeMirror's styles into one constructed sheet and writes no style element", () => {
    // Stubbed here: globals stubbed before the test are reset for each test.
    vi.stubGlobal("CSSStyleSheet", RecordingSheet);
    const styles = () => document.querySelectorAll("style").length;
    const before = styles();
    const theme = EditorView.theme({ "&": { color: "var(--text)" } });
    const view = withEditorStyles(
      () => new EditorView({ parent: document.body, doc: "SELECT 1", extensions: [theme] }),
    );
    // Nothing the policy (`style-src 'self'`) would refuse, so the browser logs no violation.
    expect(styles()).toBe(before);
    const adopted = document.adoptedStyleSheets as unknown as RecordingSheet[];
    expect(adopted).toHaveLength(1);
    const text = () => adopted[0]?.rules.join("\n") ?? "";
    expect(text()).toContain("cm-scroller");
    expect(text()).toContain("var(--text)");
    // Each rule stands in the layer for third-party CSS, under every sheet of Kalzit's own.
    const rules = adopted[0]?.rules ?? [];
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) {
      expect(rule.startsWith(`@layer ${EDITOR_LAYER} { `), rule).toBe(true);
    }
    expect(EDITOR_LAYER).toBe("vendor");

    // A later editor with a new theme adds its rules to the same sheet.
    const later = EditorView.theme({ "&": { color: "var(--text-muted)" } });
    const second = withEditorStyles(
      () => new EditorView({ parent: document.body, doc: "SELECT 2", extensions: [later] }),
    );
    expect(text()).toContain("var(--text-muted)");
    expect(document.adoptedStyleSheets).toHaveLength(1);
    expect(styles()).toBe(before);
    second.destroy();
    view.destroy();
  });
});
