import type { ReactNode } from "react";
import type {
  DocumentSet,
  FieldDistribution,
  FieldType,
  Frame,
  GraphSet,
  QueryResult,
  Shape,
  TraceSet,
} from "../api/generated/shapes";
import type { PathStep } from "../documents/paths";
import type { MessageKey } from "../i18n/i18n";
import type { FieldConfig } from "./fieldConfig/fieldConfig";

/**
 * The contract of a panel type (docs/ARCHITECTURE.md, "UI structure"): each folder in
 * `ui/src/panels/<type>/` exports one of these, and `registry.ts` lists them.
 */
export interface PanelPlugin<Options = Record<string, unknown>> {
  type: string;
  /** Catalog key of the name shown in the panel picker. */
  name: MessageKey;
  /** Catalog key of the one-line description in the panel picker. */
  description?: MessageKey;
  /** Result shapes the panel can show; the picker offers matching panels first. */
  shapes: readonly Shape[];
  /** Fills in defaults for options stored by an older version or by hand. */
  options: (stored: unknown) => Options;
  Panel: (props: PanelProps<Options>) => ReactNode;
  Editor: (props: PanelEditorProps<Options>) => ReactNode;
  /**
   * Which of the shared field options (`fieldConfig`) the panel uses; the panel editor shows
   * those under the panel's own options. Absent: the panel uses none.
   */
  fieldOptions?: readonly FieldOptionGroup[];
  /** The panel draws without a query (text); it gets no frames. */
  standalone?: boolean;
  /**
   * The panel is as tall as its content (a table, a list, a document, text): outside dashboards
   * (Explore, a saved analysis) its box ends after the content, up to the room there is, and
   * scrolls inside beyond that. Absent: the panel draws into the room it gets (a chart, a graph,
   * a map), which fills the column.
   */
  sizing?: "content";
  /** A small drawing for the panel picker, made of palette classes only. */
  Preview?: () => ReactNode;
  /**
   * A panel of an installed panel plugin (`features/plugins/panel`): its name and description
   * come from the plugin's manifest, not from Kalzit's catalogs (`label`, `hint`), and it is
   * marked as a plugin in the picker (`badge`: the publisher it names). It gets `series`.
   */
  external?: true;
  label?: string;
  hint?: string;
  badge?: string;
}

/** One query's result in its native shape, or its error, for panels of plugins. */
export interface PanelSeries {
  refId: string;
  result?: QueryResult;
  error?: { code: string; reason?: string; message: string };
}

/**
 * Groups of the field options editor, so each panel shows only what it uses. `graphStyle` is how
 * series are drawn, the time series' graph style (`fieldConfig/graphStyle.ts`).
 */
export type FieldOptionGroup =
  | "graphStyle"
  /** The value axis: placement, label, scale, soft limits (`fieldConfig/axisOptions.ts`). */
  | "axes"
  | "standard"
  | "range"
  | "thresholds"
  | "mappings"
  | "color"
  /** In the colour section, "Color by": the series' colour or the threshold steps (bar chart). */
  | "colorBy"
  /** The time series' colours: scheme, free colours, per-series rows (`ColorsEditor`). */
  | "colors"
  | "table"
  | "overrides";

/**
 * A panel of any options type, as the registry holds them. Callers keep the pairing intact by
 * passing a panel only the options its own `options()` returned.
 */
// biome-ignore lint/suspicious/noExplicitAny: each panel has its own options type; the list erases it
export type AnyPanelPlugin = PanelPlugin<any>;

export interface PanelProps<Options> {
  /** Frames of every target that answered, in target order. */
  frames: readonly Frame[];
  options: Options;
  /** The resolved time range, Unix ms, for axes that should span it even with sparse data. */
  timeRange: { from: number; to: number };
  /** Accessible name of the visualization: the panel title. */
  title: string;
  /** The panel's field options, parsed; absent means none are set. */
  fieldConfig?: FieldConfig;
  /** Current values of the dashboard variables, for panels that show text. */
  variables?: Readonly<Record<string, string>>;
  /** Graphs of every target that answered with one, in target order (graph panels). */
  graphs?: readonly PanelGraph[] | undefined;
  /** Document sets of every target that answered with documents, in target order. */
  documents?: readonly DocumentSet[] | undefined;
  /** Traces of every target that answered with one, in target order (the trace panel). */
  traces?: readonly PanelTrace[] | undefined;
  /**
   * Click-to-filter on a value of document set `index`: there where the query can change
   * (Explore, the panel editor), absent on dashboards, where viewers only read.
   */
  onFilter?: ((filter: DocumentFilter) => void) | undefined;
  /**
   * The field distribution of document set `index` over its whole result, computed by the
   * source (docs/api/datasources.md, "Field distribution"). Panels use it for sets marked
   * `distributable`; without it they count the loaded documents.
   */
  distribution?: DistributionSource<number> | undefined;
  /**
   * Changes when another result arrives (a run, a page loaded after it); panels that keep a place
   * in the result, such as a drilldown, start over then.
   */
  revision?: string | number | undefined;
  /** Every query's result in its native shape or its error, in target order (`external` panels). */
  series?: readonly PanelSeries[] | undefined;
}

/** One target's graph, with the source it came from (explorer mode queries it again). */
export interface PanelGraph {
  refId: string;
  datasourceId: string;
  graph: GraphSet;
}

/** One target's trace, with the source it came from (a trace opens in Explore from there). */
export interface PanelTrace {
  refId: string;
  datasourceId: string;
  trace: TraceSet;
}

/** What a panel asks for: the field path as its keys (`null`: every array element) and sizes. */
export interface DistributionAsk {
  path: PathStep[];
  top?: number;
  bins?: number;
}

export type DistributionRunner<Of = number> = (
  of: Of,
  ask: DistributionAsk,
  signal: AbortSignal,
) => Promise<FieldDistribution>;

/**
 * Where a panel asks for field distributions, and what the answer is of. Counting a whole result
 * in the database is expensive, so an answer is kept for its `identity` (the query, variables and
 * time window as asked, not the moment a relative range resolved to): refreshing and loading
 * more pages reuse it, a refresh asks again once it is five minutes old, and `manual` (bumped by
 * an explicit refresh or run) asks again at once.
 */
export interface DistributionSource<Of = number> {
  identity: string;
  manual: number;
  /** `of`: the document set's index for a panel, the target's `refId` for the page. */
  run: DistributionRunner<Of>;
}

export interface DocumentFilter {
  /** Index into `documents`. */
  index: number;
  /** A filter path without array indexes (`items.price`). */
  path: string;
  value: unknown;
}

export interface PanelEditorProps<Options> {
  options: Options;
  onChange: (options: Options) => void;
  /**
   * The node labels of the preview's graph results with their counts, for options set per label
   * (a graph panel's colors). Absent where there is no preview.
   */
  graphLabels?: readonly { label: string; count: number; keys?: readonly string[] }[];
  /**
   * The fields of the preview's frames after the steps, each name once, for options that name a
   * field (the XY chart's X and Y). Absent where there is no preview.
   */
  fields?: readonly PanelField[];
  /**
   * The columns of the preview's tables after the steps, by shown name, for options set per
   * column (the table footer). Absent where there is no preview.
   */
  tableColumns?: readonly TableColumn[];
  /**
   * The slice names of the preview in data order, for the pie chart's own slice order. Absent
   * where there is no preview or the panel is no pie chart.
   */
  sliceNames?: readonly string[];
}

/** A field of the preview, by name and type. */
export interface PanelField {
  name: string;
  type: FieldType;
}

/** One column the panel shows: its shown name and its type. */
export interface TableColumn {
  name: string;
  type: FieldType;
}
