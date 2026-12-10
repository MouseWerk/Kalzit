import { pieceSource } from "../../../components/LazyPiece";
import type { Plugin, PluginDetail } from "../api";

/**
 * What the plugin pages show of an app, each with the texts of the app area: they load when an
 * app is looked at, since most servers have none.
 */
export const APP_GRANTS = pieceSource<{ plugin: Plugin }>(() =>
  import("./parts").then((module) => ({ default: module.PluginAppGrants })),
);

export const APP_CAPS = pieceSource<{ capabilities: readonly string[] }>(() =>
  import("./parts").then((module) => ({ default: module.CapabilityList })),
);

export const APP_CARD = pieceSource<{ plugin: PluginDetail; now: number }>(() =>
  import("./PluginAppCard").then((module) => ({ default: module.PluginAppCard })),
);
