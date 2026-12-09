// Areas whose texts load with their pages instead of with the language: the catalogs of an area
// that only its own lazy pages show (sharing, provisioning, reports, traces, ...) stay out of the language chunk every
// page waits for. Their keys are part of `MessageKey` like all others; i18n.ts merges an area
// into the loaded catalogs when a page asks for it (`loadArea`).
import type enApps from "./en/apps.json";
import type enDependencies from "./en/dependencies.json";
import type enGraphCanvas from "./en/graphCanvas.json";
import type enGraphPatterns from "./en/graphPatterns.json";
import type enGraphSteps from "./en/graphSteps.json";
import type enGraphStyle from "./en/graphStyle.json";
import type enHandbook from "./en/handbook.json";
import type enInterplay from "./en/interplay.json";
import type enJira from "./en/jira.json";
import type enMap from "./en/map.json";
import type enPanelSave from "./en/panelSave.json";
import type enProvisioning from "./en/provisioning.json";
import type enReports from "./en/reports.json";
import type enServerAdmin from "./en/serverAdmin.json";
import type enSharing from "./en/sharing.json";
import type enTraces from "./en/traces.json";

export type DeferredMessages = typeof enSharing &
  typeof enProvisioning &
  typeof enReports &
  typeof enTraces &
  typeof enServerAdmin &
  typeof enApps &
  typeof enGraphStyle &
  typeof enGraphSteps &
  typeof enGraphCanvas &
  typeof enHandbook &
  typeof enMap &
  typeof enGraphPatterns &
  typeof enInterplay &
  typeof enJira &
  typeof enPanelSave &
  typeof enDependencies;

export const DEFERRED_AREAS = [
  "sharing",
  "provisioning",
  "reports",
  // The trace screens: the search form, the trace panel and the forms of the trace steps.
  "traces",
  // The server sections of 0.7.5 (CORS, self-registration with the visitor's pages, backups).
  "serverAdmin",
  "apps",
  // The style rules of graph data: the graph panels and tables made from a graph load them.
  "graphStyle",
  // The graph panels' canvas (tools, search, minimap, info card, node and edge sheets, the table
  // view): the graph panels load it together with the style rules (loadAreas).
  "graphCanvas",
  // The graph algorithm steps (board Graph082): their catalog entries, forms and sentences; the
  // steps editor loads them once a query answered a graph.
  "graphSteps",
  // The built-in handbook: its page, the search and the article's parts (src/handbook).
  "handbook",
  // The map panel: its texts, options and hints load with the first map.
  "map",
  // Graph patterns (board Graph083): the pattern builder, the schema as a graph, the query plan
  // and the inputs of search templates load with the first of them.
  "graphPatterns",
  // The interplay group of the panel editor (Graph084, frame 20): its texts load with its code,
  // which the panel editor fetches as it opens.
  "interplay",
  // Jira (board Jira): the query and annotation forms and the contact point's form load with
  // their texts. Jira's reasons stay in the language catalogs, as shared code shows them.
  "jira",
  // Saving a panel edited from the normal view (board ContextMenus086, D12, D13): the dialogs
  // for leaving with a change and for someone else's newer version load with their texts, once
  // such an editor opens.
  "panelSave",
  // The dependencies of a dashboard's variables, a tab of their settings: the table and the graph
  // load with their texts when the tab opens.
  "dependencies",
] as const;
export type DeferredArea = (typeof DEFERRED_AREAS)[number];

type Messages = Record<string, string>;

const pick = (module: { default: Messages }): Messages => module.default;

/** One chunk per area and language, fetched when the area is first shown in that language. */
export const AREA_LOADERS: Record<DeferredArea, Record<"de" | "en", () => Promise<Messages>>> = {
  sharing: {
    de: () => import("./de/sharing.json").then(pick),
    en: () => import("./en/sharing.json").then(pick),
  },
  provisioning: {
    de: () => import("./de/provisioning.json").then(pick),
    en: () => import("./en/provisioning.json").then(pick),
  },
  reports: {
    de: () => import("./de/reports.json").then(pick),
    en: () => import("./en/reports.json").then(pick),
  },
  traces: {
    de: () => import("./de/traces.json").then(pick),
    en: () => import("./en/traces.json").then(pick),
  },
  serverAdmin: {
    de: () => import("./de/serverAdmin.json").then(pick),
    en: () => import("./en/serverAdmin.json").then(pick),
  },
  apps: {
    de: () => import("./de/apps.json").then(pick),
    en: () => import("./en/apps.json").then(pick),
  },
  graphStyle: {
    de: () => import("./de/graphStyle.json").then(pick),
    en: () => import("./en/graphStyle.json").then(pick),
  },
  graphCanvas: {
    de: () => import("./de/graphCanvas.json").then(pick),
    en: () => import("./en/graphCanvas.json").then(pick),
  },
  graphSteps: {
    de: () => import("./de/graphSteps.json").then(pick),
    en: () => import("./en/graphSteps.json").then(pick),
  },
  handbook: {
    de: () => import("./de/handbook.json").then(pick),
    en: () => import("./en/handbook.json").then(pick),
  },
  map: {
    de: () => import("./de/map.json").then(pick),
    en: () => import("./en/map.json").then(pick),
  },
  graphPatterns: {
    de: () => import("./de/graphPatterns.json").then(pick),
    en: () => import("./en/graphPatterns.json").then(pick),
  },
  interplay: {
    de: () => import("./de/interplay.json").then(pick),
    en: () => import("./en/interplay.json").then(pick),
  },
  jira: {
    de: () => import("./de/jira.json").then(pick),
    en: () => import("./en/jira.json").then(pick),
  },
  panelSave: {
    de: () => import("./de/panelSave.json").then(pick),
    en: () => import("./en/panelSave.json").then(pick),
  },
  dependencies: {
    de: () => import("./de/dependencies.json").then(pick),
    en: () => import("./en/dependencies.json").then(pick),
  },
};
