# UI building blocks: inventory (2026-12-03)

Owner decision of 2026-12-03 (0.8.4): the UI is built from shared components. This file lists
every variant of the basic controls in use on `main` (e7e1b7ff), where it lives, what is
inconsistent, and the component that replaces it. Line numbers refer to `main` at e7e1b7ff.

The look of every component is the look already approved in the boards
(`SettingsRedesign.dc.html` for rows, cards, options and buttons in Verwaltung and Konto,
`MobileNav.dc.html` and `StartRedesign.dc.html` for the shell menus, `Shortcuts.dc.html` for the
shortcut help, `Auth.dc.html` and `Identity.dc.html` for the security cards). No new visuals.

## Where the kit lives

| Component | Module | Sheet |
| --- | --- | --- |
| Button, LinkButton, `buttonClass()` | `ui/src/components/Button.tsx` | `ui/src/components/button.css` |
| Field, Input, Textarea, NativeSelect, `useFieldControl()` | `ui/src/components/Field.tsx` | `ui/src/components/field.css` |
| Menu, MenuItem, MenuItemContent, MenuSeparator, MenuHeading, MenuGroup, MenuAccount | `ui/src/components/Menu.tsx` | `ui/src/components/menu.css` |
| List, Row, `useRowKeys()` | `ui/src/components/List.tsx` | `ui/src/components/list.css` |
| Card | `ui/src/components/Card.tsx` | `ui/src/components/card.css` |
| Badge | `ui/src/components/Badge.tsx` | `ui/src/components/badge.css` |
| Notice | `ui/src/components/Notice.tsx` | `ui/src/components/notice.css` |

The sheets are imported once by `ui/src/styles/index.css`, inside `@layer components`, so they
are always there and never depend on which screen loaded first. `ui/src/components/kit.test.ts`
guards two things: no other sheet restyles a kit class as a bare compound selector (contextual
selectors such as `.toolbar .button` stay allowed), and no module writes more raw kit classes
(`className="button button--primary"` and friends) than its entry in
`ui/src/components/kitBaseline.json`. The baseline only shrinks: after a migration
`npm run kit:baseline` lowers the counts (each module keeps the lower of its recorded and its
current count, no module is added), refuses and lists any module that grew, and the test fails
while the baseline is stale. Only a change of the scan itself (`kitScan.ts` finding more kit
classes) may write higher counts, with `npm run kit:baseline -- --new-scan`; such a pull request
says so in its description, and review rejects a raised count for any other reason. The test
also compares the baseline with main's (`git show origin/main:...`): a count above main's fails
unless `kitScan.ts` changed its scan (comments and whitespace do not count), and `KIT_MODULES`
may only gain new kit components, never a screen. Without git or `origin/main` that test fails in
CI (`CI=true`; both CI paths fetch main) and is skipped on a developer's machine; while main has
no baseline yet it is skipped everywhere. The guard also
catches a kit class restyled inside `:is()` or `:where()`, on an element
(`button.button--danger`) or under an ancestor every element has (`body .button`,
`:root .button--danger`; a theme such as `:root[data-theme]` stays a context); the scan covers
`.ts` helpers, the `select`, `form`, `menu`, `list`, `card` and `badge` families, and bare words
such as `"button"` on the line after `className=`, as a `className:` property or in `cx()` and
`clsx()`.

Raw kit classes in modules: 2381 in 274 modules on `main`, 2272 in 257 modules after PR 1
(2327 in 263 modules after the scan was widened in the review round).

## Findings

Severity: high = visible inconsistency or a11y defect; medium = drift that already caused or
easily causes one; low = duplication without visible effect.

### UC-1 Buttons (medium)

- Where: `styles/components.css:360-440` (`.button`, `--primary`, `--secondary`, `--ghost`,
  `--danger`, `--small`, `--block`), 983 class tokens in TSX (secondary 474, small 429, ghost 310,
  primary 172, block 46, danger 14); 44 router `Link`s and some `<a>` carry the same classes.
- Variants in use: primary, secondary, ghost, danger, small, block, icon plus label, link style
  (`admin-link-button`), ghost in danger colour (two private copies).
- Inconsistencies:
  - `.button--danger` defined twice: `styles/components.css:409` and
    `features/dashboards/ui/shared.css:8`; the second one only applies once the dashboards chunk
    is loaded, so the hover underline of a danger button changed after visiting a dashboard.
  - Ghost buttons in danger colour are two local recipes: `.security-remove.button--ghost`
    (`features/security/security.css:282`) and `.admin-danger-text.button--ghost`
    (`features/admin/admin.css:973`).
  - Busy or disabled ghost buttons with `aria-disabled="true"` are not muted
    (`styles/components.css:374-390` covers only primary and secondary), so they look active.
  - Link-styled buttons are `admin-link-button` (`features/admin/admin.css:496`), only reachable
    from screens that load `admin.css`.
  - 11 bare `className="button"` without a variant (for example `auth/LoginPage.tsx:769`,
    `auth/ResetPasswordPage.tsx:203`, `auth/SetupPage.tsx:624`) rely on the base rule only.
  - Busy state is mixed: some buttons use native `disabled` (focus is lost), most use
    `aria-disabled`.
- Proposed API (built): `<Button variant="primary|secondary|ghost|danger|ghost-danger|link"
  size="medium|small" block icon iconEnd loading>`; `<LinkButton href>` for anchors;
  `buttonClass({variant, size, block})` for router `Link`s. `loading` sets `aria-busy` and
  `aria-disabled` and swallows the click, so focus stays.
- Status: fixed in PR 1 (component, one sheet, duplicate danger rules removed, ghost-danger
  variant, muted ghost when aria-disabled, `.link-button` in the kit). Migrated: shell, Konto,
  shared dialogs. Remaining screens: PR 2.

### UC-2 Fields (medium)

- Where: `styles/components.css:470-600` (`.form`, `.field`, `.field__label`, `.field__hint`,
  `.field__error`, `.input`, `.input--mono`, `.select`), `components/TextField.tsx`,
  `components/Select.tsx`; tokens in TSX: `field__hint` 344, `field__label` 280, `field` 229,
  `input` 216, `field__error` 130, `input--mono` 82.
- Inconsistencies:
  - `.select` defined twice in the same sheet (`styles/components.css:515` and `:575`), the
    second overriding parts of the first.
  - `field__hint` is used 344 times, more often than `field` (229): most of these are muted
    paragraphs outside any field (for example `shell/PinnedSection.tsx`, empty results).
  - Each screen wires `id`, `htmlFor` and `aria-describedby` by hand; several hints and errors are
    not connected to their control.
  - Three error looks: `.field__error`, `.admin-error` (`features/admin/admin.css:215`) and
    `.notice--danger` (`styles/components.css:625`).
- Proposed API (built): `<Field label hint error required readOnlyValue>` around `<Input>`,
  `<Textarea>`, `<NativeSelect>` or `Select`; the field gives the control its id,
  `aria-describedby` (hint and error), `aria-invalid` and `aria-required` through context.
  `TextField` is now `Field` plus `Input`.
- Status: fixed in PR 1 for the component and the duplicate `.select` rule; migrated in Konto and
  the shell. `field__hint` used as plain text and `admin-error`: PR 2 (a `Text tone="muted"`
  helper and `Field error` respectively).

### UC-3 Menus (high)

- Where: `styles/components.css:1380-1470` (`.menu`, `.menu__item`, `.menu__check`,
  `.menu__separator`, `.menu__label`, `.menu__group`, `.menu__account`),
  `components/iconButton.css:60-100` (`.toolbar-menu__*`), `components/ToolbarMenu.tsx`,
  `shell/UserMenu.tsx`, `shell/OrgSwitcher.tsx`, `shell/PinnedSection.tsx`.
- Inconsistencies:
  - Two separator styles: `.menu__separator` (`styles/components.css:1462`, a spaced background
    line that disappears in forced colours) and `.toolbar-menu__separator`
    (`components/iconButton.css:88`).
  - Two check mechanisms: `.menu__check` (`styles/components.css:1453`, user menu and org
    switcher) and the icon slot `.toolbar-menu__check` (toolbar menus).
  - `.toolbar-menu__item--danger` (`components/iconButton.css:84`) and `.menu__item` have the same
    specificity in different files; which colour wins depends on load order.
  - Org switcher: link items have no icon slot, so their labels start further left than the
    radio items above them.
  - Pin menu items use native `disabled` while busy, so they leave the roving focus order.
- Proposed API (built): `<Menu label>` with `<MenuItem kind="action|radio|checkbox" icon checked
  label description shortcut note danger disabled onSelect>`, `<MenuSeparator>`,
  `<MenuHeading>`, `<MenuGroup label>`, `<MenuAccount name detail>`; `menuItemClass()` and
  `<MenuItemContent>` for router links inside a menu. `ToolbarMenu` renders the kit.
- Status: fixed in PR 1 (one separator as a border line, one check slot, danger as a compound in
  the kit sheet, icon slot for link items, `aria-disabled` while busy). Migrated: user menu, org
  switcher, pins, every `ToolbarMenu`.

### UC-4 Lists and rows (medium)

- Where: `.admin-list` and `.admin-row` (`features/admin/admin.css:71`, `:250`, `:260`),
  `.settings-row` (`features/settings/settings.css:287`, `:297`), `.security-row`
  (`features/security/security.css:202`), data tables (`.data-table`).
- Inconsistencies:
  - `.admin-row` defined twice in `admin.css` (`:71` and `:250`); #489 settled hover to the
    overview lists only.
  - Three row looks with different gaps: admin rows `space-2 space-4`, settings rows,
    security rows `space-3`.
  - Inner corner radius at the list edges only in some lists.
- Proposed API (built): `<List label flush>` with `<Row title titleAs meta leading actions
  density="compact|comfortable" interactive found>`; hover only on `interactive` rows, the inner
  radius (`--radius-lg-inner`) on the first and last row, `:focus-visible` neutral and inset.
  `useRowKeys()` moved into the kit for arrow-key moves between rows.
- Status: component built in PR 1; Konto sessions, organizations and teams migrated (they keep
  the #489 record-row behaviour: no hover). Settings rows, security rows and Verwaltung lists:
  PR 2.

### UC-5 Cards (low)

- Where: `.settings-card` and `.settings-card__heading` (`features/settings/settings.css:277`),
  `.security-card` and `.security-card__head` (`features/security/security.css:243`),
  `.admin-section`.
- Inconsistencies: two heading recipes with different weights and paddings for the same board
  element (`SettingsRedesign.dc.html`, card).
- Proposed API (built): `<Card title titleAs headerEnd padded>`; a titled card is a `section`
  labelled by its heading; a `List` right after the head gets the divider.
- Status: component built in PR 1; adoption in the settings and security screens: PR 2.

### UC-6 Badges, pills and chips (low)

- Where: `.admin-badge` (`features/admin/admin.css:331`), `.settings-badge`
  (`features/settings/settings.css:360`, `bg-active`, 2xs), `.security-chip`
  (`features/security/security.css:258`), `.security-count` (`:272`, no padding),
  `.admin-row__status`.
- Inconsistencies: four recipes for one board element; sizes and paddings differ.
- Proposed API (built): `<Badge tone="neutral|quiet|outlined" icon>`: neutral is the admin badge,
  quiet the muted inline note, outlined the security chip.
- Status: component built in PR 1; Konto "Dieser Browser" migrated; the rest: PR 2.

### UC-7 Notices and errors (medium)

- Where: `.notice`, `.notice--danger` (`styles/components.css:610-640`), `.form-alert`,
  `components/FormAlert.tsx`, `features/admin/components/Notice.tsx`, `.admin-error`, the
  dashboards dialog error line, `.toast.notice--danger` (`shell/shellUx.css:27`).
- Inconsistencies: danger notices without the alert icon next to info notices with one; notices
  with actions lay out their buttons differently per screen; three error looks (see UC-2).
- Proposed API (built): `<Notice tone="info|danger" icon actions>`; the body grows, actions wrap
  below on narrow widths. `FormAlert` and the admin inline notice use it.
- Status: fixed in PR 1 for `FormAlert`, the admin notice and the dashboards dialog error (now
  with its icon). `admin-error`: PR 2.

### UC-8 Dialogs (medium)

- Where: `features/admin/components/Dialog.tsx` (`.admin-dialog`) and
  `features/dashboards/ui/Dialog.tsx`.
- Inconsistencies: two dialog components; the dashboards dialog closes with a "×" text glyph
  and a native `title`, the admin dialog with the close icon.
- Proposed API: one `Dialog` in the kit (PR 2). PR 1 aligns the close button (icon button with
  the kit tooltip) and the footers (kit buttons).
- Status: partly fixed in PR 1; merge of the two components: PR 2.

### UC-9 Icon buttons (low)

- Where: `components/IconButton.tsx`, `components/iconButton.css`; close buttons in
  `shell/ShortcutsHelp.tsx` and the dashboards dialog were raw buttons with a native `title`.
- Status: fixed in PR 1 for those two (now `IconButton` with the kit tooltip); `IconButton`
  builds its class with `buttonClass()`.

## Status after PR 2 (Verwaltung and settings)

PR 2 (branch `ux/ui-components-2`) moves these screens: `features/admin`, `features/settings`,
`features/ai/admin`, `features/plugins`, `features/sharing`, `features/reports`,
`features/provisioning` (without the Grafana import page of #491) and `features/security`. Raw
kit classes: 2327 in 263 modules before, 1915 in 243 modules after.

- UC-1 Buttons: fixed for these screens. 266 raw buttons became `Button`, every router `Link`
  with button classes uses `buttonClass()`. Confirm dialogs use the kit's `loading`.
- UC-2 Fields: partly fixed. Admin errors (`admin-error`, 19 places) are the kit's danger
  `Notice` (the look of `FormAlert`, with its icon); `field__hint` paragraphs outside a field
  are the new `Hint` component (32 places). Not fixed, moved to PR 3: about 60 hand-wired
  `field` blocks with hints and errors (sso, mail, map, AI provider, reports, backups), the
  `settings-row` rows of `features/settings/rows.tsx` and the forms drawn as settings cards
  (ACME, backups, mail, map); one `admin-error` that is a field message (`OrgsPage`, no owner).
- UC-4 Lists and rows: fixed for roles, teams, team members, organizations and access grants
  (`List` and `Row`, with a new `detail` column). Not fixed, PR 3: the users list and the audit
  log (several lines per record, a second-factor badge), the security factor card (its passkey
  table sits between the rows).
- UC-5 Cards: fixed. 42 settings and security cards are `Card` (named sections stay sections);
  the security cards use the card's own title line. `AboutSection` keeps its own `Card`.
- UC-6 Badges: fixed for `admin-badge` spans and `security-chip` (`Badge`, `Badge
  tone="outlined"`); `settings-badge` (2) and `security-count` (1) stay, PR 3.
- UC-8 Dialogs: fixed. One kit `Dialog` (`components/Dialog.tsx`, `dialog.css`): the admin and
  dashboards dialogs are wrappers; admin form dialogs pass `onSubmit` and `footer` instead of
  an inline footer, so every dialog has its buttons in the bar at the bottom.

## Plan for PR 2

1. Verwaltung and settings screens (`features/admin`, `features/settings`, `features/ai/admin`,
   `features/plugins`, `features/sharing`, `features/reports`, `features/provisioning`): Button,
   Field, List and Row, Card, Badge.
2. Security cards and rows to Card and Row; `security-chip` and `security-count` to Badge.
3. One Dialog component; `admin-error` to `Field error` or `Notice`.
4. A muted text helper for the 344 `field__hint` uses outside fields.
5. Auth pages after the sign-in redesign lands (bare `button` classes).
6. Left out on purpose until their own work: `ui/src/panels/graph`, `ui/src/panels/interplay`,
   the Grafana import UI and the panel error display.

## Status after PR 3 (graph, panels, Explore, import; check boxes; header actions)

PR 3 (branch `ux/kit-3`) moves `ui/src/panels/**` (graph and interplay included),
`features/graphPatterns`, `features/explore`, the graph algorithm steps and the Grafana import
(page and dialog) to Button, Field, Input, NativeSelect, Hint, Notice and Menu, and adds a kit
`Checkbox` (`components/Checkbox.tsx`, `checkbox.css`): label, description (read with the box),
disabled, indeterminate, its own `id`, any input attribute (`role="switch"` for a box that is a
switch in meaning), forced colors and a neutral `:focus-visible` ring. Every hand-written check
box outside the Team, Members, Roles, Users and Organizations pages uses it; those five follow
with the rights PRs.

- The scan changed: it now also counts `<input type="checkbox">` written by hand (switches with
  `role="switch"` or `settings-switch` are their own control and do not count) and the
  `checkbox`, `checkbox__*` and `checkbox-field` classes. The baseline was written once with
  `--new-scan` for that; the only counts above main's are the hand-written check boxes of the
  excluded rights pages (`RoleEditorPage` +1, `TeamPage` +1, `UsersPage` +3).
- Raw kit classes: 1972 in 244 modules before, 1521 in 221 modules after.
- Header actions (owner decision 2026-12-05): page, admin and settings headings grow into the row
  (`--size-header-heading`), so a long lead wraps its own lines and the actions stay beside the
  title, aligned to it; settings headers align to the title instead of the end of the lead.
- Left raw, with reasons: fieldset legends drawn as `field__label`, `field__error` lines outside a
  `Field` (the kit's error adds an icon), fields whose hint stands above the control
  (`OptionField`), `menu-anchor` wrappers and popups that are not menus, a `field__hint` on a
  `span` or `caption` (Hint is a paragraph), and the `form` wrapper (no component yet).
