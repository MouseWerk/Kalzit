import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { replaceSelectionInput } from "./editorInput";

const views: EditorView[] = [];

function editor(doc: string, extensions = [replaceSelectionInput]): EditorView {
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc, extensions }),
  });
  views.push(view);
  return view;
}

function type(view: EditorView, data: string): InputEvent {
  const event = new InputEvent("beforeinput", {
    inputType: "insertText",
    data,
    bubbles: true,
    cancelable: true,
  });
  view.contentDOM.dispatchEvent(event);
  return event;
}

afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
  }
});

describe("replaceSelectionInput", () => {
  it("replaces a selection itself, so the browser does not edit the highlighted markup", () => {
    const view = editor("SELECT 1");
    view.dispatch({ selection: EditorSelection.single(0, view.state.doc.length) });
    const event = type(view, "S");
    expect(event.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe("S");
    expect(view.state.selection.main.head).toBe(1);
  });

  it("goes through the input handlers, as typed text does", () => {
    const seen: string[] = [];
    const view = editor("abc", [
      replaceSelectionInput,
      EditorView.inputHandler.of((_view, from, to, text) => {
        seen.push(`${from}-${to}:${text}`);
        return false;
      }),
    ]);
    view.dispatch({ selection: EditorSelection.single(1, 3) });
    type(view, "x");
    expect(seen).toEqual(["1-3:x"]);
    expect(view.state.doc.toString()).toBe("ax");
  });

  it("types nothing over a selection in a read-only editor", () => {
    const view = editor("SELECT 1", [replaceSelectionInput, EditorState.readOnly.of(true)]);
    view.dispatch({ selection: EditorSelection.single(0, view.state.doc.length) });
    const event = type(view, "S");
    expect(event.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe("SELECT 1");
  });

  it("leaves typing at a caret to the browser and CodeMirror", () => {
    const view = editor("SELECT 1");
    view.dispatch({ selection: EditorSelection.cursor(8) });
    const event = type(view, "0");
    expect(event.defaultPrevented).toBe(false);
    expect(view.state.doc.toString()).toBe("SELECT 1");
  });
});
