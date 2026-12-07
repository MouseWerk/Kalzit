import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

/**
 * Text typed over a selection, applied by CodeMirror instead of the browser. In a desktop browser
 * CodeMirror lets the browser change its contenteditable and reads the change back. When typed
 * text replaces a selection that starts in a highlighted token, Chrome keeps the token's look for
 * the new text by wrapping it in a `<span style="color: ...">`; the server's CSP
 * (`style-src 'self'`) refuses that attribute and the browser logs a violation (the select-all and
 * type of the panel editor and the documents stages). Here such input is turned into the same
 * transaction CodeMirror makes from the browser's change, input handlers and suggestions included,
 * so the browser never edits the highlighted markup. Typing at a caret, composition (IME) and
 * EditContext (Chrome on Android, where the browser does not edit the markup) stay with
 * CodeMirror's own handling.
 */
export const replaceSelectionInput: Extension = EditorView.domEventHandlers({
  beforeinput(event, view) {
    if (
      event.inputType !== "insertText" ||
      event.data === null ||
      event.isComposing ||
      !event.cancelable ||
      // Also right after compositionstart, and Safari's dead keys, which CodeMirror ends late.
      view.composing ||
      view.compositionStarted ||
      (view.contentDOM as HTMLElement & { editContext?: unknown }).editContext != null
    ) {
      return false;
    }
    const { state } = view;
    if (state.selection.ranges.every((range) => range.empty)) {
      return false;
    }
    event.preventDefault();
    // A read-only editor takes no typed text, as CodeMirror ignores the browser's change there.
    if (state.readOnly) {
      return true;
    }
    const text = event.data;
    const insert = () =>
      state.update(state.replaceSelection(text), {
        userEvent: "input.type",
        scrollIntoView: true,
      });
    const { from, to } = state.selection.main;
    const handled = state
      .facet(EditorView.inputHandler)
      .some((handler) => handler(view, from, to, text, insert));
    if (!handled) {
      view.dispatch(insert());
    }
    return true;
  },
});
