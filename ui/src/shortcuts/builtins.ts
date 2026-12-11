import { combo, keySet, sequence } from "./keyNames";
import type { AreaDef, ShortcutDef } from "./registry";

/**
 * The app's own shortcuts, by area, in the help's fixed order (board Shortcuts, frame 4). A new
 * shortcut is defined here (or with `defineShortcut` from its feature) and matched with
 * `matchesShortcut`; the help, tooltips and `aria-keyshortcuts` follow on their own.
 *
 * The graph canvas of M8 adds its keys to the "graph" area the same way.
 */
export const BUILTIN_AREAS: readonly AreaDef[] = [
  { id: "everywhere", title: "shortcuts.area.everywhere" },
  { id: "lists", title: "shortcuts.area.lists" },
  { id: "palette", title: "shortcuts.area.palette" },
  {
    id: "time",
    title: "shortcuts.area.time",
    sequence: true,
    page: '[data-shortcuts~="time"]',
  },
  {
    id: "dashboard",
    title: "shortcuts.area.dashboard",
    detail: "shortcuts.area.dashboardDetail",
    page: "[data-panel-id]",
  },
  {
    id: "dashboardEdit",
    title: "shortcuts.area.dashboardEdit",
    page: '[data-shortcuts~="dashboardEdit"]',
  },
  { id: "panelEditor", title: "shortcuts.area.panelEditor", page: ".dashboard--editor" },
  { id: "explore", title: "shortcuts.area.explore", page: ".explore" },
  { id: "editors", title: "shortcuts.area.editors", focus: ".cm-editor, .code-editor" },
  {
    id: "charts",
    title: "shortcuts.area.charts",
    detail: "shortcuts.area.chartsDetail",
    focus: ".ts__plot, .readout",
  },
  {
    id: "graph",
    title: "shortcuts.area.graph",
    detail: "shortcuts.area.graphDetail",
    focus: ".graph__stage",
  },
  { id: "map", title: "shortcuts.area.map", detail: "shortcuts.area.mapDetail", focus: ".map" },
  {
    id: "graphStyle",
    title: "shortcuts.area.graphStyle",
    detail: "shortcuts.area.graphStyleDetail",
    page: ".graph-style-editor",
  },
  {
    id: "graphFilters",
    title: "shortcuts.area.graphFilters",
    detail: "shortcuts.area.graphFiltersDetail",
    focus: ".graph-filterbar",
  },
  {
    id: "graphTime",
    title: "shortcuts.area.graphTime",
    detail: "shortcuts.area.graphTimeDetail",
    focus: ".graph-timebar__area",
  },
  {
    id: "traces",
    title: "shortcuts.area.traces",
    detail: "shortcuts.area.tracesDetail",
    focus: ".trace-grid",
  },
  {
    id: "analyses",
    title: "shortcuts.area.analyses",
    detail: "shortcuts.area.analysesDetail",
    page: ".analyses-layout",
  },
  { id: "policies", title: "shortcuts.area.policies", page: '[data-shortcuts~="policies"]' },
  { id: "providers", title: "shortcuts.area.providers", page: '[data-shortcuts~="providers"]' },
  { id: "ask", title: "shortcuts.area.ask", page: ".ask__main" },
  { id: "fields", title: "shortcuts.area.fields" },
  { id: "handbook", title: "shortcuts.area.handbook", page: ".hb" },
];

const ARROWS_UD = ["ArrowUp", "ArrowDown"];
const ARROWS_LR = ["ArrowLeft", "ArrowRight"];
const ARROWS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];

export const BUILTIN_SHORTCUTS = [
  // Everywhere
  {
    id: "palette.open",
    area: "everywhere",
    keys: [combo("Mod", "K"), combo("/")],
    label: "shortcuts.palette.open",
    note: "shortcuts.note.notKiosk",
  },
  // The key cap in the top bar's search field.
  { id: "palette.key", area: "everywhere", keys: [combo("Mod", "K")], partOf: "palette.open" },
  // "/" alone: search, never taken from a code editor or a list with its own search.
  { id: "palette.slash", area: "everywhere", keys: [combo("/")], partOf: "palette.open" },
  { id: "help.toggle", area: "everywhere", keys: [combo("?")], label: "shortcuts.help.toggle" },
  // Kalzit's own context menu of the focused thing (board ContextMenus086, frame 8); Shift and
  // a right click give the browser's menu, as the note says.
  {
    id: "context.menu",
    area: "everywhere",
    keys: [combo("Shift", "F10")],
    label: "shortcuts.context.menu",
    note: "shortcuts.context.browserMenu",
  },
  // The keyboard's menu key does the same.
  { id: "context.menuKey", area: "everywhere", keys: [combo("Menu")], partOf: "context.menu" },
  {
    id: "layer.close",
    area: "everywhere",
    keys: [combo("Esc")],
    label: "shortcuts.layer.close",
    note: "shortcuts.layer.closeNote",
  },
  {
    id: "regions.next",
    area: "everywhere",
    keys: [combo("F6"), combo("Shift", "F6")],
    label: "shortcuts.regions",
  },
  {
    id: "sidebar.toggle",
    area: "everywhere",
    keys: [combo("Mod", "B")],
    label: "shortcuts.sidebar.toggle",
    note: "shortcuts.note.wide",
  },
  {
    id: "sidebar.focus",
    area: "everywhere",
    keys: [combo("Mod", "Shift", "B")],
    label: "shortcuts.sidebar.focus",
    note: "shortcuts.note.wide",
  },

  // Menus, lists and tabs: the same keys in every menu, list, tree and tab row.
  {
    id: "lists.move",
    area: "lists",
    keys: [keySet([], ...ARROWS_UD)],
    label: "shortcuts.lists.move",
  },
  {
    id: "lists.ends",
    area: "lists",
    keys: [keySet([], "Home", "End")],
    label: "shortcuts.lists.ends",
  },
  {
    id: "lists.sideways",
    area: "lists",
    keys: [keySet([], ...ARROWS_LR)],
    label: "shortcuts.lists.sideways",
  },
  {
    id: "lists.choose",
    area: "lists",
    keys: [combo("Enter"), combo("Space")],
    label: "shortcuts.lists.choose",
  },
  // Enter on a list's row opens what it names: the hint at Open in the row's menu.
  {
    id: "lists.open",
    area: "lists",
    keys: [combo("Enter")],
    partOf: "lists.choose",
    context: "listRow",
  },

  // Command palette
  {
    id: "palette.move",
    area: "palette",
    keys: [keySet([], ...ARROWS_UD)],
    label: "shortcuts.palette.move",
  },
  {
    id: "palette.page",
    area: "palette",
    keys: [keySet([], "PgUp", "PgDn")],
    label: "shortcuts.palette.page",
  },
  { id: "palette.run", area: "palette", keys: [combo("Enter")], label: "shortcuts.palette.run" },

  // Time range: one key after the other.
  {
    id: "time.back",
    area: "time",
    keys: [sequence("T", "ArrowLeft")],
    label: "shortcuts.time.back",
  },
  {
    id: "time.forward",
    area: "time",
    keys: [sequence("T", "ArrowRight")],
    label: "shortcuts.time.forward",
  },
  { id: "time.zoomOut", area: "time", keys: [sequence("T", "Z")], label: "shortcuts.time.zoomOut" },
  { id: "time.copy", area: "time", keys: [sequence("T", "C")], label: "shortcuts.time.copy" },
  { id: "time.paste", area: "time", keys: [sequence("T", "V")], label: "shortcuts.time.paste" },

  // A panel on the dashboard, in the normal view and in edit mode (board Panels, decision 2).
  { id: "panel.view", area: "dashboard", keys: [combo("V")], label: "shortcuts.panel.view" },
  {
    id: "panel.inspect",
    area: "dashboard",
    keys: [combo("I")],
    label: "shortcuts.panel.inspect",
  },

  // Edit dashboard
  { id: "panel.edit", area: "dashboard", keys: [combo("E")], label: "shortcuts.panel.edit" },
  {
    id: "panel.duplicate",
    area: "dashboardEdit",
    keys: [combo("Mod", "D")],
    label: "shortcuts.panel.duplicate",
  },
  {
    id: "panel.copy",
    area: "dashboardEdit",
    keys: [combo("Mod", "C")],
    label: "shortcuts.panel.copy",
  },
  {
    id: "panel.paste",
    area: "dashboardEdit",
    keys: [combo("Mod", "V")],
    label: "shortcuts.panel.paste",
  },
  {
    id: "panel.remove",
    area: "dashboardEdit",
    keys: [combo("Del")],
    label: "shortcuts.panel.remove",
    note: "shortcuts.panel.removeNote",
  },
  {
    id: "panel.move",
    area: "dashboardEdit",
    keys: [keySet([], ...ARROWS)],
    label: "shortcuts.panel.move",
    context: "handle",
  },
  {
    id: "panel.resize",
    area: "dashboardEdit",
    keys: [keySet(["Shift"], ...ARROWS)],
    label: "shortcuts.panel.resize",
    context: "handle",
  },
  {
    id: "row.move",
    area: "dashboardEdit",
    keys: [keySet([], ...ARROWS_UD)],
    label: "shortcuts.row.move",
    context: "rowHandle",
  },
  // The keys of the move in a row's context menu (board ContextMenus086, frame 4).
  {
    id: "row.moveUp",
    area: "dashboardEdit",
    keys: [combo("ArrowUp")],
    partOf: "row.move",
    context: "rowHandle",
  },
  {
    id: "row.moveDown",
    area: "dashboardEdit",
    keys: [combo("ArrowDown")],
    partOf: "row.move",
    context: "rowHandle",
  },
  // Enter on a row's header opens or closes it, as on every list entry.
  {
    id: "row.toggle",
    area: "dashboard",
    keys: [combo("Enter")],
    partOf: "lists.choose",
    context: "rowHeader",
  },

  // Panel editor
  {
    id: "panelEditor.run",
    area: "panelEditor",
    keys: [combo("Mod", "Enter")],
    label: "shortcuts.query.run",
    note: "shortcuts.note.inEditor",
  },
  {
    id: "panelEditor.back",
    area: "panelEditor",
    keys: [combo("Esc")],
    label: "shortcuts.panelEditor.back",
    note: "shortcuts.panelEditor.backNote",
    overrides: "layer.close",
  },
  {
    id: "panelEditor.save",
    area: "panelEditor",
    keys: [combo("Mod", "S")],
    label: "shortcuts.panelEditor.save",
    note: "shortcuts.panelEditor.saveNote",
  },

  // Explore
  {
    id: "explore.run",
    area: "explore",
    keys: [combo("Mod", "Enter")],
    label: "shortcuts.query.run",
    note: "shortcuts.note.inEditor",
    context: "editor",
  },
  {
    id: "explore.helpPanel",
    area: "explore",
    keys: [combo("Shift", "F1"), combo("Mod", "/")],
    label: "shortcuts.explore.helpPanel",
  },
  // Ctrl+/ comments lines out in a code editor and stays the editor's there.
  {
    id: "explore.helpPanelSlash",
    area: "explore",
    keys: [combo("Mod", "/")],
    partOf: "explore.helpPanel",
  },
  {
    id: "explore.save",
    area: "explore",
    keys: [combo("Mod", "S")],
    label: "shortcuts.explore.save",
  },
  {
    id: "explore.saveAs",
    area: "explore",
    keys: [combo("Mod", "Shift", "S")],
    label: "shortcuts.explore.saveAs",
  },
  {
    id: "explore.open",
    area: "explore",
    keys: [combo("Mod", "O")],
    label: "shortcuts.explore.open",
  },
  {
    id: "explore.aiDraft",
    area: "explore",
    keys: [combo("Mod", "Enter")],
    label: "shortcuts.explore.aiDraft",
    note: "shortcuts.explore.aiDraftNote",
    context: "aiField",
  },
  {
    id: "explore.aiStop",
    area: "explore",
    keys: [combo("Esc")],
    label: "shortcuts.explore.aiStop",
    note: "shortcuts.explore.aiStopNote",
    overrides: "layer.close",
  },
  {
    id: "explore.logsLevel",
    area: "explore",
    keys: [combo("Mod", "Click")],
    label: "shortcuts.explore.logsLevel",
    note: "shortcuts.explore.logsLevelNote",
  },

  // Query editors
  {
    id: "editor.suggest",
    area: "editors",
    keys: [combo("Ctrl", "Space")],
    label: "shortcuts.editor.suggest",
  },
  {
    id: "editor.suggestClose",
    area: "editors",
    keys: [combo("Esc")],
    label: "shortcuts.editor.suggestClose",
    overrides: "layer.close",
  },
  { id: "editor.undo", area: "editors", keys: [combo("Mod", "Z")], label: "shortcuts.editor.undo" },
  {
    id: "editor.redo",
    area: "editors",
    // Both everywhere; the platform's own first (board Shortcuts, decision 4).
    keys: (platform) =>
      platform === "mac"
        ? [combo("Mod", "Shift", "Z"), combo("Mod", "Y")]
        : [combo("Mod", "Y"), combo("Mod", "Shift", "Z")],
    label: "shortcuts.editor.redo",
  },
  {
    id: "editor.comment",
    area: "editors",
    keys: [combo("Mod", "/")],
    label: "shortcuts.editor.comment",
  },

  // Charts, with the focus on the chart
  {
    id: "chart.readout",
    area: "charts",
    keys: [keySet([], ...ARROWS_LR)],
    label: "shortcuts.chart.readout",
  },
  {
    id: "chart.readoutFast",
    area: "charts",
    keys: [keySet(["Shift"], ...ARROWS_LR)],
    label: "shortcuts.chart.readoutFast",
  },
  {
    id: "chart.ends",
    area: "charts",
    keys: [keySet([], "Home", "End")],
    label: "shortcuts.chart.ends",
  },
  {
    id: "chart.readoutEnd",
    area: "charts",
    keys: [combo("Esc")],
    label: "shortcuts.chart.readoutEnd",
    overrides: "layer.close",
  },
  {
    id: "chart.annotate",
    area: "charts",
    keys: [combo("A"), combo("Mod", "Click")],
    label: "shortcuts.chart.annotate",
  },
  {
    id: "chart.annotateClick",
    area: "charts",
    keys: [combo("Mod", "Click")],
    partOf: "chart.annotate",
  },
  { id: "chart.annotateKey", area: "charts", keys: [combo("A")], partOf: "chart.annotate" },

  // Graph, with the focus on the canvas (Graph 0.8.1 board, frame 20). The M3 keys keep their
  // meaning; the canvas's new actions take free keys only and never a global shortcut ("/", "?",
  // "E" for the panel editor, Ctrl+F for the browser's search, Shift+L for "Rearrange"). E is
  // "Erklären" only where no panel editor is (Explore), and only while AI can explain.
  { id: "graph.next", area: "graph", keys: [keySet([], ...ARROWS)], label: "shortcuts.graph.next" },
  { id: "graph.open", area: "graph", keys: [combo("Enter")], label: "shortcuts.graph.open" },
  { id: "graph.select", area: "graph", keys: [combo("Space")], label: "shortcuts.graph.select" },
  // Shift+click on a node does the same with the pointer (the selection's hint names it).
  {
    id: "graph.selectClick",
    area: "graph",
    keys: [combo("Shift", "Click")],
    partOf: "graph.select",
  },
  { id: "graph.edges", area: "graph", keys: [combo("K")], label: "shortcuts.graph.edges" },
  {
    id: "graph.neighbours",
    area: "graph",
    keys: [combo("N")],
    label: "shortcuts.graph.neighbours",
  },
  // A note on the node (board Graph084, frame 16): N stays "neighbours", so Shift+N.
  { id: "graph.note", area: "graph", keys: [combo("Shift", "N")], label: "shortcuts.graph.note" },
  {
    id: "graph.selectAll",
    area: "graph",
    keys: [combo("Mod", "A")],
    label: "shortcuts.graph.selectAll",
  },
  { id: "graph.invert", area: "graph", keys: [combo("Mod", "I")], label: "shortcuts.graph.invert" },
  { id: "graph.only", area: "graph", keys: [combo("S")], label: "shortcuts.graph.only" },
  {
    id: "graph.clear",
    area: "graph",
    keys: [combo("Esc")],
    label: "shortcuts.graph.clear",
    overrides: "layer.close",
  },
  {
    id: "graph.nudge",
    area: "graph",
    keys: [keySet(["Alt"], ...ARROWS)],
    label: "shortcuts.graph.nudge",
  },
  // With Shift held too, in larger steps.
  {
    id: "graph.nudgeBig",
    area: "graph",
    keys: [keySet(["Alt", "Shift"], ...ARROWS)],
    partOf: "graph.nudge",
  },
  { id: "graph.pin", area: "graph", keys: [combo("P")], label: "shortcuts.graph.pin" },
  { id: "graph.hide", area: "graph", keys: [combo("H")], label: "shortcuts.graph.hide" },
  {
    id: "graph.showAll",
    area: "graph",
    keys: [combo("Shift", "H")],
    label: "shortcuts.graph.showAll",
  },
  { id: "graph.undo", area: "graph", keys: [combo("Mod", "Z")], label: "shortcuts.graph.undo" },
  {
    id: "graph.redo",
    area: "graph",
    // Both everywhere; the platform's own first, as in the editors.
    keys: (platform) =>
      platform === "mac"
        ? [combo("Mod", "Shift", "Z"), combo("Mod", "Y")]
        : [combo("Mod", "Y"), combo("Mod", "Shift", "Z")],
    label: "shortcuts.graph.redo",
  },
  {
    id: "graph.tools",
    area: "graph",
    keys: [keySet([], "V", "R", "L")],
    label: "shortcuts.graph.tools",
  },
  { id: "graph.toolPointer", area: "graph", keys: [combo("V")], partOf: "graph.tools" },
  { id: "graph.toolRect", area: "graph", keys: [combo("R")], partOf: "graph.tools" },
  { id: "graph.toolLasso", area: "graph", keys: [combo("L")], partOf: "graph.tools" },
  { id: "graph.search", area: "graph", keys: [combo("F")], label: "shortcuts.graph.search" },
  // The filter bar (board Graph084, frame 26): "F" is the search, so Shift+F opens the bar.
  {
    id: "graph.filters",
    area: "graph",
    keys: [combo("Shift", "F")],
    label: "shortcuts.graph.filters",
  },
  // The time bar (board Graph084, frame 3): T on its own; T and an arrow stay the time range's.
  { id: "graph.timeBar", area: "graph", keys: [combo("T")], label: "shortcuts.graph.timeBar" },
  // In the canvas's search field: to the next and the previous match.
  { id: "graph.searchNext", area: "graph", keys: [combo("Enter")], partOf: "graph.search" },
  {
    id: "graph.searchPrevious",
    area: "graph",
    keys: [combo("Shift", "Enter")],
    partOf: "graph.search",
  },
  // The canvas's context menu is the general one (context.menu); these name its keys there.
  { id: "graph.menu", area: "graph", keys: [combo("Shift", "F10")], partOf: "context.menu" },
  { id: "graph.menuKey", area: "graph", keys: [combo("Menu")], partOf: "context.menu" },
  { id: "graph.card", area: "graph", keys: [combo("I")], label: "shortcuts.graph.card" },
  { id: "graph.minimap", area: "graph", keys: [combo("M")], label: "shortcuts.graph.minimap" },
  {
    id: "graph.zoom",
    area: "graph",
    keys: [keySet([], "+", "-", "0")],
    label: "shortcuts.graph.zoom",
  },
  // "=" is "+" without Shift on US keyboards.
  { id: "graph.zoomIn", area: "graph", keys: [combo("+"), combo("=")], partOf: "graph.zoom" },
  { id: "graph.zoomOut", area: "graph", keys: [combo("-")], partOf: "graph.zoom" },
  { id: "graph.zoomReset", area: "graph", keys: [combo("0")], partOf: "graph.zoom" },
  { id: "graph.view", area: "graph", keys: [combo("A")], label: "shortcuts.graph.view" },
  // Quick actions of the canvas (board Graph082, frame 20, decision 13).
  { id: "graph.path", area: "graph", keys: [combo("W")], label: "shortcuts.graph.path" },
  { id: "graph.nextPath", area: "graph", keys: [combo("J")], label: "shortcuts.graph.nextPath" },
  {
    id: "graph.previousPath",
    area: "graph",
    keys: [combo("Shift", "J")],
    label: "shortcuts.graph.previousPath",
  },
  { id: "graph.top", area: "graph", keys: [combo("G")], label: "shortcuts.graph.top" },
  // "Erklären" for the selection (board Graph088, D11).
  { id: "graph.explain", area: "graph", keys: [combo("E")], label: "shortcuts.graph.explain" },
  // A result the server holds, drawn as groups (board Graph087, frame 25): G takes over from the
  // quick action there.
  {
    id: "graph.groups",
    area: "graph",
    keys: [combo("G")],
    context: "held",
    label: "shortcuts.graph.groups",
  },
  { id: "graph.bundles", area: "graph", keys: [combo("B")], label: "shortcuts.graph.bundles" },
  {
    id: "graph.closeGroup",
    area: "graph",
    keys: [combo("Backspace")],
    label: "shortcuts.graph.closeGroup",
  },
  {
    id: "graph.suggestions",
    area: "graph",
    keys: [combo("U")],
    label: "shortcuts.graph.suggestions",
  },
  // The layout menu's "Arrange again".
  {
    id: "graph.rearrange",
    area: "graph",
    keys: [combo("Shift", "L")],
    label: "shortcuts.graph.rearrange",
  },

  // A graph panel's style rules, with the focus on a rule's header
  {
    id: "graphStyle.move",
    area: "graphStyle",
    keys: [keySet(["Alt"], ...ARROWS_UD)],
    label: "shortcuts.graphStyle.move",
  },
  {
    id: "graphStyle.moveUp",
    area: "graphStyle",
    keys: [combo("Alt", "ArrowUp")],
    partOf: "graphStyle.move",
  },
  {
    id: "graphStyle.moveDown",
    area: "graphStyle",
    keys: [combo("Alt", "ArrowDown")],
    partOf: "graphStyle.move",
  },

  // A graph panel's filter bar, with the focus on a filter's chip
  {
    id: "graphFilters.remove",
    area: "graphFilters",
    keys: [combo("Del")],
    label: "shortcuts.graphFilters.remove",
  },

  // A graph panel's time bar, with the focus on its histogram (board Graph084, frame 3)
  {
    id: "graphTime.shift",
    area: "graphTime",
    keys: [keySet([], ...ARROWS_LR)],
    label: "shortcuts.graphTime.shift",
  },
  {
    id: "graphTime.moveTo",
    area: "graphTime",
    keys: [keySet(["Shift"], ...ARROWS_LR)],
    label: "shortcuts.graphTime.moveTo",
  },
  {
    id: "graphTime.moveFrom",
    area: "graphTime",
    keys: [keySet(["Alt"], ...ARROWS_LR)],
    label: "shortcuts.graphTime.moveFrom",
  },
  {
    id: "graphTime.play",
    area: "graphTime",
    keys: [combo("Space")],
    label: "shortcuts.graphTime.play",
  },
  {
    id: "graphTime.ends",
    area: "graphTime",
    keys: [keySet([], "Home", "End")],
    label: "shortcuts.graphTime.ends",
  },
  {
    id: "graphTime.zoom",
    area: "graphTime",
    keys: [keySet([], "+", "-")],
    label: "shortcuts.graphTime.zoom",
  },
  { id: "graphTime.zoomIn", area: "graphTime", keys: [combo("+")], partOf: "graphTime.zoom" },
  { id: "graphTime.zoomOut", area: "graphTime", keys: [combo("-")], partOf: "graphTime.zoom" },
  // With a range set, Escape clears it before it closes anything around the bar.
  {
    id: "graphTime.clear",
    area: "graphTime",
    keys: [combo("Esc")],
    label: "shortcuts.graphTime.clear",
    overrides: "layer.close",
  },

  // Map, with the focus on the map; the arrow keys read the places as in every chart
  { id: "map.zoom", area: "map", keys: [keySet([], "+", "-", "0")], label: "shortcuts.map.zoom" },
  { id: "map.zoomIn", area: "map", keys: [combo("+"), combo("=")], partOf: "map.zoom" },
  { id: "map.zoomOut", area: "map", keys: [combo("-")], partOf: "map.zoom" },
  { id: "map.zoomReset", area: "map", keys: [combo("0")], partOf: "map.zoom" },

  // Traces, with the focus on the waterfall
  {
    id: "trace.move",
    area: "traces",
    keys: [keySet([], ...ARROWS_UD)],
    label: "shortcuts.trace.move",
  },
  {
    id: "trace.toggle",
    area: "traces",
    keys: [keySet([], ...ARROWS_LR)],
    label: "shortcuts.trace.toggle",
  },
  { id: "trace.open", area: "traces", keys: [combo("Enter")], label: "shortcuts.trace.open" },
  {
    id: "trace.close",
    area: "traces",
    keys: [combo("Esc")],
    label: "shortcuts.trace.close",
    overrides: "layer.close",
  },

  // Analyses, the list
  {
    id: "analyses.search",
    area: "analyses",
    keys: [combo("/")],
    label: "shortcuts.analyses.search",
    note: "shortcuts.analyses.searchNote",
    overrides: "palette.open",
  },
  {
    id: "analyses.rows",
    area: "analyses",
    keys: [keySet([], "J", "K")],
    label: "shortcuts.analyses.rows",
  },
  { id: "analyses.rowNext", area: "analyses", keys: [combo("J")], partOf: "analyses.rows" },
  { id: "analyses.rowPrevious", area: "analyses", keys: [combo("K")], partOf: "analyses.rows" },

  // Alerting: notification policies
  {
    id: "policies.open",
    area: "policies",
    keys: [combo("Enter")],
    label: "shortcuts.policies.open",
  },
  {
    id: "policies.move",
    area: "policies",
    keys: [keySet(["Alt"], ...ARROWS_UD)],
    label: "shortcuts.policies.move",
  },
  {
    id: "policies.moveUp",
    area: "policies",
    keys: [combo("Alt", "ArrowUp")],
    partOf: "policies.move",
  },
  {
    id: "policies.moveDown",
    area: "policies",
    keys: [combo("Alt", "ArrowDown")],
    partOf: "policies.move",
  },
  // Alt+Left and Right are the browser's Back and Forward; step 2 of board Shortcuts moves
  // indenting to Alt+Shift with the arrows (decision 6). Only these definitions change then.
  {
    id: "policies.indent",
    area: "policies",
    keys: [keySet(["Alt"], "ArrowRight", "ArrowLeft")],
    label: "shortcuts.policies.indent",
  },
  {
    id: "policies.indentIn",
    area: "policies",
    keys: [combo("Alt", "ArrowRight")],
    partOf: "policies.indent",
  },
  {
    id: "policies.outdent",
    area: "policies",
    keys: [combo("Alt", "ArrowLeft")],
    partOf: "policies.indent",
  },

  // Administration: sign-in providers, with the focus on a row's handle
  {
    id: "providers.move",
    area: "providers",
    keys: [keySet(["Alt"], ...ARROWS_UD)],
    label: "shortcuts.providers.move",
  },
  {
    id: "providers.moveUp",
    area: "providers",
    keys: [combo("Alt", "ArrowUp")],
    partOf: "providers.move",
  },
  {
    id: "providers.moveDown",
    area: "providers",
    keys: [combo("Alt", "ArrowDown")],
    partOf: "providers.move",
  },

  // Ask
  { id: "ask.send", area: "ask", keys: [combo("Enter")], label: "shortcuts.ask.send" },
  {
    id: "ask.newline",
    area: "ask",
    keys: [combo("Shift", "Enter")],
    label: "shortcuts.ask.newline",
  },
  {
    id: "ask.stop",
    area: "ask",
    keys: [combo("Esc")],
    label: "shortcuts.ask.stop",
    overrides: "layer.close",
  },

  // Text fields that take a value on their own (a name, an address list)
  { id: "field.confirm", area: "fields", keys: [combo("Enter")], label: "shortcuts.field.confirm" },
  {
    id: "field.cancel",
    area: "fields",
    keys: [combo("Esc")],
    label: "shortcuts.field.cancel",
    overrides: "layer.close",
  },

  // Handbook: brackets need AltGr on German keyboards, so K and J turn the pages too.
  {
    id: "handbook.search",
    area: "handbook",
    keys: [combo("/")],
    label: "shortcuts.handbook.search",
    overrides: "palette.open",
  },
  {
    id: "handbook.pages",
    area: "handbook",
    keys: [keySet([], "[", "]", "K", "J")],
    label: "shortcuts.handbook.pages",
  },
  {
    id: "handbook.turnBack",
    area: "handbook",
    keys: [combo("["), combo("K")],
    partOf: "handbook.pages",
  },
  {
    id: "handbook.turnForward",
    area: "handbook",
    keys: [combo("]"), combo("J")],
    partOf: "handbook.pages",
  },
] as const satisfies readonly ShortcutDef[];

/** The id of a built-in shortcut (registry.ts adds those registered later). */
export type BuiltinShortcutId = (typeof BUILTIN_SHORTCUTS)[number]["id"];
