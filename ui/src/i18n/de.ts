// The German start catalog: the texts the modules of the first page load use.
// Its own module, so the bundle keeps each language in a chunk of its own and the page loads
// only the one it shows (i18n.ts); every other text loads with its area (deferred.ts).
// Written by scripts/i18n-split.mjs (npm run i18n:split), which moves each key between
// <lang>/start/<area>.json and <lang>/<area>.json by where it is used. Do not edit by hand.
import access from "./de/start/access.json";
import admin from "./de/start/admin.json";
import ai from "./de/start/ai.json";
import alerting from "./de/start/alerting.json";
import analyses from "./de/start/analyses.json";
import analysis from "./de/start/analysis.json";
import core from "./de/start/core.json";
import dashboards from "./de/start/dashboards.json";
import datasources from "./de/start/datasources.json";
import explore from "./de/start/explore.json";
import graph from "./de/start/graph.json";
import handbook from "./de/start/handbook.json";
import security from "./de/start/security.json";
import settings from "./de/start/settings.json";
import shell from "./de/start/shell.json";
import shortcuts from "./de/start/shortcuts.json";
import usage from "./de/start/usage.json";
import { flatten } from "./flatten";

export const de = {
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
