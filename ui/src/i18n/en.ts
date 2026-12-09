// The English start catalog: the texts the modules of the first page load use.
// Its own module, so the bundle keeps each language in a chunk of its own and the page loads
// only the one it shows (i18n.ts); every other text loads with its area (deferred.ts).
// Written by scripts/i18n-split.mjs (npm run i18n:split), which moves each key between
// <lang>/start/<area>.json and <lang>/<area>.json by where it is used. Do not edit by hand.
import access from "./en/start/access.json";
import admin from "./en/start/admin.json";
import ai from "./en/start/ai.json";
import alerting from "./en/start/alerting.json";
import analyses from "./en/start/analyses.json";
import analysis from "./en/start/analysis.json";
import core from "./en/start/core.json";
import dashboards from "./en/start/dashboards.json";
import datasources from "./en/start/datasources.json";
import explore from "./en/start/explore.json";
import graph from "./en/start/graph.json";
import handbook from "./en/start/handbook.json";
import security from "./en/start/security.json";
import settings from "./en/start/settings.json";
import shell from "./en/start/shell.json";
import shortcuts from "./en/start/shortcuts.json";
import usage from "./en/start/usage.json";
import { flatten } from "./flatten";

export const en = {
  ...flatten(access),
  ...flatten(admin),
  ...flatten(ai),
  ...flatten(alerting),
  ...flatten(analyses),
  ...flatten(analysis),
  ...flatten(core),
  ...flatten(dashboards),
  ...flatten(datasources),
  ...flatten(explore),
  ...flatten(graph),
  ...flatten(handbook),
  ...flatten(security),
  ...flatten(settings),
  ...flatten(shell),
  ...flatten(shortcuts),
  ...flatten(usage),
};
