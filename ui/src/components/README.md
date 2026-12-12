# The Kalzit kit

Every screen of Kalzit is built from the components in this folder. It becomes the package
`@kalzit/ui` in M9 (board KitCss087, D11); until then it stays `ui/src/components`. There is no
external component library, and none will be added. The kit gallery (`ui/src/kitGallery`, a build
with `KALZIT_KIT_GALLERY=1` or the development server) shows each component in every state; this
page says when to use which.

## Rules for every screen

- **Kit components only.** No raw `<button>`, `<input>`, `<textarea>`, `<select>`, no own
  `role="dialog"`, `"menu"`, `"listbox"` or `"tooltip"`, and no hand-written kit classes
  (`className="button button--primary"`). The guards in `kit.test.ts` (kit classes per file) and
  the raw-element baseline only shrink; they reach zero at the end of the migration (step G).
- **Look through props, place through `className`** (D4). A component's look comes from its
  props and variants. `className` on a kit component may only place it: margin, grid, flex, order,
  alignment, widths. Never restyle a kit class or an inner part from an area's sheet; the cascade
  guard (`styles/cascade.test.ts`) blocks it. If a look is missing, add a variant to the kit.
- **Tokens only.** Colors, spacing, sizes, radii, font sizes, weights and durations come from
  `styles/tokens.css`. A new size gets a token with a comment saying where it is used.
- **No accent frames for state.** Selected, active, current and chosen are shown with a quiet
  neutral tint (`--bg-active`) and a stronger text weight. Never an accent-colored border,
  outline, left bar, glow or gradient border, and never a colored bar on the left, graph nodes
  included. `styles.test.ts` fails on a new one.
- **Focus only on `:focus-visible`**, neutral, from `base.css`. A component that clips its parts
  draws the ring inside (`outline-offset` negative); it never adds its own color.
- **Every text through i18n**, in German with "du" and in English. The kit's own words
  ("Schließen", "Abbrechen") come from `common.*`; a screen passes its words in as props.
- **Header actions.** Page actions stay in the page's title row, top right (`Page`,
  `PageActions`). A section with its own action is a `Card` with that action in its header, never
  a bare full-width row under the title. The heading takes the free space (`flex: 1`), so actions
  never wrap under a long lead. A dialog has one Close, the X in its title line; its footer holds
  only real actions.
- **Themes and forced colors.** Each component works in all six themes (light and dark, their
  variants, high contrast) and under `forced-colors: active`: a state
  that a fill shows there gets `Highlight`/`HighlightText` or a `CanvasText` frame.

## Which component

### Actions

| Need                                   | Use                                                                                                                                                      | Not                                     |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| An action in words                     | `Button` (`primary` once per view, `secondary`, `ghost`, `danger`, `ghost-danger`, `link`; `size="small"` in rows and toolbars; `loading` while it runs) | a styled `<button>` or `<a>`            |
| A link that looks like a button        | `LinkButton`                                                                                                                                             | `buttonClass()` on an `<a>` in a screen |
| An action as an icon                   | `IconButton` (its `label` is the name and the tooltip; `shortcut` shows the keys)                                                                        | an icon in a raw button                 |
| A few actions behind one button        | `ToolbarMenu` (`appearance="button"` with words, else an icon)                                                                                           | an own `role="menu"` list               |
| Actions on a right click or long press | `ContextMenu` with `useContextMenu` / `useRowContextMenu`                                                                                                | an own `onContextMenu`                  |
| A menu's entries                       | `MenuEntry` (`action`, `radio`, `checkbox`, `link`, `separator`) through `MenuEntries`                                                                   | hand-built `menu__item` rows            |

### Choices and input

| Need                                                              | Use                                                                                            | Not                                                  |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| A labelled field with help and error                              | `Field` around `Input`, `Textarea`, `NativeSelect` or `Select`; `TextField` for the plain case | a raw `<input>` with a local label                   |
| A field of several controls (label rows, a list of choices)       | `FieldGroup` (legend, hint and error for the group)                                            | a local fieldset with `field__label` written by hand |
| A hint or error line for a control a field cannot wrap            | `FieldHint`, `FieldError`                                                                      | `<p className="field__error">` by hand               |
| A choice from a list                                              | `Select` (searchable, kit popup) or `NativeSelect` (long, plain lists)                         | `<select>`                                           |
| On or off, applies at once                                        | `Switch`                                                                                       | a checkbox styled as a switch                        |
| On or off in a form, or several of a list                         | `Checkbox`                                                                                     | a raw checkbox                                       |
| One of two to five values, applies at once                        | `SegmentedControl` (`size="small"` in toolbars; `name` on a part that is only an icon)         | buttons with `aria-pressed` in a local group         |
| A value that can be chosen among several (a filter, a suggestion) | `Tag` with `selected` and `onToggle`                                                           | a local chip class                                   |
| A value that can be taken away (a label, a filter)                | `Tag` with `onRemove` and `removeLabel`                                                        | a chip with its own close button                     |

### Showing state and facts

| Need                                              | Use                                                                                                             | Not                             |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| A short word or count                             | `Badge` (`neutral`, `quiet`, `outlined`; `danger` and `warning` only for a problem state, always with its word) | a local `*-badge` class         |
| A value that belongs to something (`region = eu`) | `Tag` (`mono` for code and labels)                                                                              | a local chip                    |
| A message in the page                             | `Notice` (`info`, `warning`, `danger`)                                                                          | a colored box                   |
| An error that belongs to no field                 | `FormAlert`                                                                                                     | a red paragraph                 |
| A quiet hint under a control                      | `Hint`                                                                                                          | muted text in a local class     |
| A number of a summary                             | `FigureTile` in `FigureTiles`                                                                                   | a local tile                    |
| Progress                                          | `Progress`                                                                                                      | a local bar                     |
| Loading                                           | `Skeleton`                                                                                                      | a spinner of its own            |
| Nothing here yet                                  | `EmptyState` with its one action                                                                                | a lone sentence                 |
| Keys                                              | `Kbd`                                                                                                           | `<kbd>` with a local class      |
| A person                                          | `Avatar`                                                                                                        | initials in a circle of its own |

### Structure

| Need                          | Use                                                                                                           | Not                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| A page with title and actions | `Page`, `PageActions`, `Breadcrumbs`                                                                          | an own header row                                   |
| A section with its own action | `Card` (header with the action), `CardGrid`                                                                   | a bare row under the title                          |
| A list of things              | `List` and `Row`, with `ListToolbar`, `ListSearch`, `Pagination`                                              | `<ul>` with local rows                              |
| Rows and columns              | `Table` and its parts (sortable, compact, stacked on phones)                                                  | `<table>` with local classes                        |
| Views of one thing            | `Tabs` and `TabPanel` (`count` for a number, `disabled` for a tab not available now, `size="small"` in panes) | an own `role="tablist"`                             |
| Pages of one area as tabs     | `TabLinks` (links with their own address, the current page marked)                                            | a `<nav>` of links with `tabs__tab` written by hand |
| More that is folded away      | `Disclosure`                                                                                                  | `<details>` or a hand-made `aria-expanded`          |
| Two resizable parts           | `Splitter`                                                                                                    | a local drag handle                                 |
| Text that may be long         | `CutText`                                                                                                     | `text-overflow` in a local class                    |

### Layers

| Need                                                  | Use                                                                                         | Not                                          |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------- |
| A question before something that cannot be undone     | `ConfirmDialog` (focus starts on Cancel; `alert` for what is final)                         | a `Dialog` with its own buttons              |
| A form in a dialog                                    | `FormDialog` (fields, Cancel, one submit with the action's word; `busy`, `error`, `danger`) | a `Dialog` with a hand-built form and footer |
| A dialog of its own (a workspace, steps)              | `Dialog` (`size`, `footer`, `onSubmit`, `initialFocus`)                                     | `role="dialog"` on a `div`                   |
| Details beside the page (a sheet)                     | `Drawer`                                                                                    | a fixed panel of its own                     |
| Facts or a few controls next to a button              | `Popover` (`align`, `size="wide"`, `hideTitle` where the button already names it)           | a local popup                                |
| A control's name on hover and focus                   | `IconButton`'s tooltip, or `WithTooltip` around a control                                   | `title` alone                                |
| A text of a few lines about something (a description) | `Toggletip`                                                                                 | an own `role="tooltip"`                      |
| A note that something happened                        | `showToast` / `showErrorToast` (`lib/toasts`)                                               | a banner of its own                          |

`FloatingTooltip` is the placement engine for tooltips and chart readouts; screens do not use it
directly except for chart overlays (the time series tooltip).

## Keyboard and screen readers

Each component brings its keyboard handling; a screen adds none of its own.

- **Dialogs, drawers**: focus moves in on open (the first field, or `data-autofocus`), Tab stays
  inside, Escape closes only the topmost layer, focus returns to the opener. Escape and Back keep
  typed input in a dialog and say so; Cancel discards it.
- **Popover**: a non-modal dialog; focus to its heading; Escape returns focus to the button, a
  click outside or Tab out closes it.
- **Menus** (`ToolbarMenu`, `ContextMenu`): arrow keys, Home and End move, typing jumps, Escape and
  Tab close, focus returns to the button after a choice.
- **Tabs**: one tab stop (roving tabindex); arrow keys, Home and End move and choose, passing over
  disabled tabs.
- **SegmentedControl**: a `radiogroup` with one tab stop; arrow keys move and choose.
- **Tag**: a selectable tag is a toggle button (`aria-pressed`); a removable tag has a named
  remove button.
- **Toggletip**: the text is the button's description at all times; it shows on hover and focus,
  stays open after a press, and closes on the next press, Escape or blur.

## Adding a component

1. Check this page and the gallery first: most needs are a variant of an existing component. A
   new variant beats a new component.
2. Take the look from the newest approved board in `docs/design/blueprint/` that draws it. A new
   look needs a board first.
3. Write `Name.tsx` and `name.css` here. The sheet wraps its rules in `@layer kit.parts` (or
   `kit.composed` for a component built from others), uses tokens only, and has a
   `forced-colors` block when a fill carries meaning. The component imports only from the kit,
   `i18n`, `lib` and `shortcuts` (D11).
4. Register it: the sheet in `KIT_SHEETS` (`kit.test.ts`), the module in `KIT_MODULES`
   (`kitScan.ts`) if it writes kit classes, and its root classes in `KIT_ROOTS`
   (`test/cssCascade.ts`) if it takes a `className`.
5. Test it with Vitest next to it (`Name.test.tsx`): roles and names, every state, the keyboard,
   focus in and out.
6. Show it in the kit gallery in every state (hover and focus are taken by the visual
   comparison), and add it to the tables above.
7. Run `npm run typecheck`, `npm run check`, `npx vitest run --maxWorkers=2 src/components
   src/styles`, and the kit gallery's e2e and visual specs.
