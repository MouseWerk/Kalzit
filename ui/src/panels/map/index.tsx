import { loadArea } from "../../i18n/i18n";
import { lazyPanel } from "../lazy";
import { MapPreview } from "../picker/previews";
import type { PanelPlugin } from "../types";
import { type MapOptions, parseMapOptions } from "./options";
import "../panels.css";
import "../viz.css";

/**
 * The map ("Karte", docs/guide/panels.md): layers of points and areas over the outlines that ship
 * with Kalzit. Rows and documents are placed by coordinates, a geohash or a country code, a
 * graph's nodes by their `point`; each shape is read as it is. The panel, its texts and the
 * outlines load with the first map, and no request leaves the server.
 */
export const mapPanel: PanelPlugin<MapOptions> = {
  type: "map",
  name: "panels.type.map",
  description: "panels.describe.map",
  shapes: ["frame", "documents", "graph"],
  options: parseMapOptions,
  fieldOptions: ["standard", "thresholds"],
  Panel: lazyPanel(() =>
    loadArea("map")
      .then(() => import("./MapPanel"))
      .then((m) => m.MapPanel),
  ),
  Editor: lazyPanel(() =>
    loadArea("map")
      .then(() => import("./MapEditor"))
      .then((m) => m.MapEditor),
  ),
  Preview: MapPreview,
};
