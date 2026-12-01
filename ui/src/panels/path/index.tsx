import { isRecord } from "../../api/client";
import { loadAreas } from "../../i18n/i18n";
import { type DataLink, parseDataLinks } from "../dataLinks";
import { MAX_OPTION_TEXT, optionText as text } from "../graph/options";
import { lazyPanel } from "../lazy";
import { PathPreview } from "../picker/previews";
import type { PanelPlugin } from "../types";

export interface PathOptions {
  caption: string;
  variable: string;
  variableProperty: string;
  /** Links from a node or edge property, offered with each step of a path. */
  dataLinks: DataLink[];
}

export function parsePathOptions(stored: unknown): PathOptions {
  const value = isRecord(stored) ? stored : {};
  return {
    caption: text(value.caption),
    variable: text(value.variable).replace(/^\$/, ""),
    variableProperty: text(value.variableProperty),
    dataLinks: parseDataLinks(value.dataLinks, MAX_OPTION_TEXT),
  };
}

/** Shortest paths and other paths as readable sequences (docs/PLAN.md, "Pfad-Panel"). */
export const pathPanel: PanelPlugin<PathOptions> = {
  type: "path",
  sizing: "content",
  name: "graph.panels.path",
  description: "panels.describe.path",
  shapes: ["graph"],
  options: parsePathOptions,
  Panel: lazyPanel(() =>
    loadAreas("graphStyle", "graphCanvas")
      .then(() => import("./PathPanel"))
      .then((m) => m.PathPanel),
  ),
  Editor: lazyPanel(() =>
    loadAreas("graphStyle", "graphCanvas")
      .then(() => import("./PathPanel"))
      .then((m) => m.PathEditor),
  ),
  Preview: PathPreview,
};
