// The areas of the catalogs: one chunk per area and language (deferred.ts), for the keys no
// module of the first page load uses.
// Written by scripts/i18n-split.mjs (npm run i18n:split), which moves each key between
// <lang>/start/<area>.json and <lang>/<area>.json by where it is used. Do not edit by hand.

export const AREAS = [
  "access",
  "admin",
  "ai",
  "alerting",
  "analyses",
  "analysis",
  "annotations",
  "apps",
  "core",
  "dashboards",
  "dashboardTools",
  "datasources",
  "dependencies",
  "documents",
  "explore",
  "graph",
  "graphCanvas",
  "graphPatterns",
  "graphSteps",
  "graphStyle",
  "handbook",
  "help",
  "interplay",
  "jira",
  "libraryPanels",
  "live",
  "logs",
  "map",
  "panelPlugins",
  "panels",
  "panelSave",
  "playlists",
  "plugins",
  "provisioning",
  "reports",
  "security",
  "serverAdmin",
  "settings",
  "sharing",
  "shell",
  "shortcuts",
  "sso",
  "toolbar",
  "traces",
  "usage",
] as const;

/** Areas whose texts are all in the start catalog: nothing of theirs is left to load. */
export const START_ONLY_AREAS: readonly string[] = [];

/**
 * The key families the first page load spells at run time (`*` for what the code fills in): all
 * their keys are in the start catalog, so one it lacks does not exist.
 */
export const START_FAMILIES: readonly string[] = [
  "admin.auditAction.*",
  "admin.role.*",
  "admin.settings.*.*",
  "admin.settings.*.label",
  "analysis.export.formatName.*",
  "analysis.export.shape.*",
  "analysis.valueType.*",
  "datasources.reason.*",
  "datasources.status.*",
  "errors.*",
  "language.*",
  "shell.start.changeAny.*",
  "shell.start.changeOf.*",
  "shell.start.since.*.*",
  "theme.*",
];

/** The texts of every area's chunk, typed by the English files. */
export type AreaMessages = typeof import("./en/access.json") &
  typeof import("./en/admin.json") &
  typeof import("./en/ai.json") &
  typeof import("./en/alerting.json") &
  typeof import("./en/analyses.json") &
  typeof import("./en/analysis.json") &
  typeof import("./en/annotations.json") &
  typeof import("./en/apps.json") &
  typeof import("./en/core.json") &
  typeof import("./en/dashboards.json") &
  typeof import("./en/dashboardTools.json") &
  typeof import("./en/datasources.json") &
  typeof import("./en/dependencies.json") &
  typeof import("./en/documents.json") &
  typeof import("./en/explore.json") &
  typeof import("./en/graph.json") &
  typeof import("./en/graphCanvas.json") &
  typeof import("./en/graphPatterns.json") &
  typeof import("./en/graphSteps.json") &
  typeof import("./en/graphStyle.json") &
  typeof import("./en/handbook.json") &
  typeof import("./en/help.json") &
  typeof import("./en/interplay.json") &
  typeof import("./en/jira.json") &
  typeof import("./en/libraryPanels.json") &
  typeof import("./en/live.json") &
  typeof import("./en/logs.json") &
  typeof import("./en/map.json") &
  typeof import("./en/panelPlugins.json") &
  typeof import("./en/panels.json") &
  typeof import("./en/panelSave.json") &
  typeof import("./en/playlists.json") &
  typeof import("./en/plugins.json") &
  typeof import("./en/provisioning.json") &
  typeof import("./en/reports.json") &
  typeof import("./en/security.json") &
  typeof import("./en/serverAdmin.json") &
  typeof import("./en/settings.json") &
  typeof import("./en/sharing.json") &
  typeof import("./en/shell.json") &
  typeof import("./en/shortcuts.json") &
  typeof import("./en/sso.json") &
  typeof import("./en/toolbar.json") &
  typeof import("./en/traces.json") &
  typeof import("./en/usage.json");
