import type { EdgeDisplayData, NodeDisplayData } from "sigma/types";
import { type GraphPalette, hex, mix, type RampName, toRgb } from "./colors";
import { type DetailLevel, DOT_PX } from "./held/detail";
import { RING_TINT } from "./held/rings";
import { LABEL_PAD } from "./labelCollisions";
import type { LabelMode, ShowWhen } from "./options";
import { SHAPE_SCALE } from "./shapes";
import type { StyledView } from "./style/apply";
import {
  BORDER_ATTRIBUTE,
  BORDER_CODE,
  BORDER_COLOR_ATTRIBUTE,
  CLEAR,
  DASH_PATTERN,
  EDGE_DASH_ATTRIBUTE,
  EDGE_GAP_ATTRIBUTE,
  EDGE_PLAIN_ATTRIBUTE,
  ICON_ATTRIBUTE,
  ICON_COLOR_ATTRIBUTE,
} from "./style/attributes";
import { ruleColor } from "./style/colors";
import { iconRect, NO_ICON } from "./style/iconAtlas";
import type { StyleColor } from "./style/schema";
import { type GraphView, LABEL_BUDGET, labelAllowed, rampStep, type Visibility } from "./view";

/**
 * What the renderer draws, as pure functions of the panel's state, so they are tested without
 * WebGL (SigmaCanvas.tsx applies them in its reducers).
 */

export type Direction = "left" | "right" | "up" | "down";

/** How the panel draws: arrows, edge type labels, node labels (GraphPanelOptions). */
export interface DrawStyle {
  arrows: ShowWhen;
  edgeLabels: ShowWhen;
  labels: LabelMode;
  /** The largest nodes always labelled; 0 for none. */
  labelTop: number;
  /** The ramp of nodes colored by a number property. */
  ramp: RampName;
}

export const DEFAULT_STYLE: DrawStyle = {
  arrows: "always",
  edgeLabels: "never",
  labels: "zoom",
  labelTop: 0,
  ramp: "blues",
};

export interface DrawState {
  view: GraphView;
  palette: GraphPalette;
  visibility: Visibility;
  ranks: Int32Array;
  /** The selected nodes (view indexes); empty when nothing is selected. */
  selected: ReadonlySet<number>;
  /** Neighbours of the selection (view indexes), kept undimmed. */
  neighbours: ReadonlySet<number>;
  /** The selected edges (view indexes); absent or empty when none is. */
  selectedEdges?: ReadonlySet<number> | undefined;
  drawStyle: DrawStyle;
  /** What the style rules of the panel set, by view index (style/apply.ts); absent without rules. */
  styled?: StyledView | null | undefined;
  /** A path or a quick action's answer, held up while everything else is dimmed. */
  emphasis?: Emphasis | null | undefined;
  /**
   * What the filter bar dims (filters/, mode "dim"): 1 where a node or an edge does not match.
   * Dimmed like the rest of a selection, unnamed, never in a colour of its own.
   */
  faded?: Visibility | null | undefined;
  /**
   * The detail level of a held result's drawing (board Graph087, frame 10); absent draws
   * everything, as for every graph the browser holds whole.
   */
  detail?: DetailLevel | null | undefined;
}

/** Whether the filter bar dims a node or an edge (view indexes). */
function fadedNode(p: Pick<DrawState, "faded">, index: number): boolean {
  return p.faded?.nodes[index] === 1;
}

/**
 * What a quick action holds up (board Graph082, frames 9 and 10): its nodes and edges stay lit,
 * the edges of the chosen path are drawn strong in the text color, everything else is dimmed.
 * Never the accent color: it is a state of the view, not a property of the data.
 */
export interface Emphasis {
  /** View node indexes. */
  nodes: ReadonlySet<number>;
  /** View edge indexes, drawn lit. */
  edges: ReadonlySet<number>;
  /** View edge indexes of the chosen path, drawn strong. */
  strong: ReadonlySet<number>;
}

/** Whether something is singled out, so the rest is dimmed: a selected node or edge. */
export function singlesOut(p: Pick<DrawState, "selected" | "selectedEdges" | "emphasis">): boolean {
  return p.selected.size > 0 || (p.selectedEdges?.size ?? 0) > 0 || (p.emphasis ?? null) !== null;
}

/** Whether a node is lit: nothing singled out, or it is selected, a neighbour or held up. */
export function nodeLit(
  index: number,
  p: Pick<DrawState, "selected" | "selectedEdges" | "neighbours" | "emphasis" | "faded">,
): boolean {
  if (fadedNode(p, index) && !p.selected.has(index)) return false;
  if (p.emphasis !== null && p.emphasis !== undefined) return p.emphasis.nodes.has(index);
  return !singlesOut(p) || p.selected.has(index) || p.neighbours.has(index);
}

/** A selected edge is drawn this much wider. */
export const SELECTED_EDGE_SCALE = 1.75;

/** Space around a label's text on its background, in px (what the label check counts with). */
const LABEL_BACKGROUND_PADDING = LABEL_PAD;

function nodeColor(
  group: number,
  lit: boolean,
  p: Pick<DrawState, "palette" | "drawStyle">,
): string {
  const step = rampStep(group);
  if (step !== null) {
    return (
      (lit ? p.palette.ramps : p.palette.dimmedRamps)[p.drawStyle.ramp][step] ?? p.palette.neutral
    );
  }
  if (group < 0) return lit ? p.palette.neutral : p.palette.neutralDimmed;
  return (
    (lit ? p.palette.series : p.palette.dimmed)[group % p.palette.series.length] ??
    p.palette.neutral
  );
}

/**
 * A color by value: the tone mixed toward the canvas color the less saturated it is (`shade` 1 is
 * the tone itself). A color that cannot be read stays as it is.
 */
export function shaded(color: string, shade: number | undefined, background: string): string {
  if (shade === undefined || shade >= 1) return color;
  const key = `${color}|${shade}|${background}`;
  const known = SHADES.get(key);
  if (known !== undefined) return known;
  const tone = rgbOf(color);
  const canvas = rgbOf(background);
  const out = tone === null || canvas === null ? color : hex(mix(tone, canvas, 1 - shade));
  // Few tones and steps per theme: the renderer asks for the same ones on every frame.
  if (SHADES.size > 4096) SHADES.clear();
  SHADES.set(key, out);
  return out;
}

const SHADES = new Map<string, string>();

/** A color as RGB: hex and rgb() read directly, anything else through the canvas (`toRgb`). */
function rgbOf(color: string): [number, number, number] | null {
  const short = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (short !== null) {
    const n = Number.parseInt(short[1] as string, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(color.trim());
  if (rgb !== null) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  return toRgb(color);
}

/** A selected node is drawn this much larger. */
export const SELECTED_SCALE = 1.4;

/**
 * Whether a node's label shows: "visible" whatever it covers (selected, or labels set to always),
 * "auto" where there is room for it, "hidden" not at all (dimmed, or not at this zoom level).
 */
export function labelWish(
  index: number,
  p: Pick<
    DrawState,
    | "view"
    | "visibility"
    | "ranks"
    | "selected"
    | "neighbours"
    | "selectedEdges"
    | "drawStyle"
    | "emphasis"
    | "faded"
  >,
  ratio: number,
  budget: number = LABEL_BUDGET,
): "visible" | "auto" | "hidden" {
  const node = p.view.nodes[index];
  if (node === undefined || p.visibility.nodes[index] === 0) return "hidden";
  if (p.selected.has(index)) return "visible";
  // What the filters dim goes unnamed, so the matching nodes read first.
  if (fadedNode(p, index)) return "hidden";
  // A path's nodes carry their name tags; the rest of the drawing is dimmed and unnamed.
  if (p.emphasis !== null && p.emphasis !== undefined) {
    return p.emphasis.nodes.has(index) ? "visible" : "hidden";
  }
  if (singlesOut(p) && !p.neighbours.has(index)) return "hidden";
  const mode = p.drawStyle.labels;
  if (mode === "always") return "visible";
  const rank = p.ranks[index] ?? 0;
  const allowed =
    mode === "zoom" &&
    (rank < p.drawStyle.labelTop || labelAllowed(rank, ratio, node.cluster >= 0, budget));
  return allowed ? "auto" : "hidden";
}

/**
 * What the renderer draws for one node, from the panel's state. A selected node is shown quietly:
 * its label always, in the bold weight, on the neutral selection tint; everything that is neither
 * selected nor a neighbour is dimmed. No ring, glow or accent color. The node takes its label's
 * shape (shapes.ts), scaled so every shape covers about the area of the circle, and all nodes by
 * `nodeScale` in a panel too short for their size (spread.ts). Whether a label that may show has
 * room for it is decided per frame (labelRoom.ts).
 *
 * The reducers return only what they set: the renderer merges that into its own display data for
 * every node and edge, and a copy of `data` here would make it copy every field twice.
 */
export function nodeDisplay(
  index: number,
  data: NodeDisplayData,
  p: DrawState,
  ratio: number,
  budget: number = LABEL_BUDGET,
  nodeScale = 1,
  ringSize?: number,
): Partial<NodeDisplayData> {
  const node = p.view.nodes[index];
  if (node === undefined || p.visibility.nodes[index] === 0) {
    return { visibility: "hidden" };
  }
  const isSelected = p.selected.has(index);
  const lit = nodeLit(index, p);
  if (node.heldOpen === true && ringSize !== undefined) {
    return ringDisplay(data, node.group, isSelected, lit, p, ringSize);
  }
  // Far away a held result's opened nodes are dots in their label's colour, nameless and
  // without frames or icons; at middle distance they keep their size and colour, without the
  // rest (frame 10). What is selected or held up keeps everything.
  const level = node.node >= 0 && !singledOut(index, p) ? (p.detail ?? "full") : "full";
  if (level === "overview") {
    const bare = {
      [BORDER_ATTRIBUTE]: BORDER_CODE.none,
      [BORDER_COLOR_ATTRIBUTE]: CLEAR,
      [ICON_ATTRIBUTE]: NO_ICON,
      [ICON_COLOR_ATTRIBUTE]: CLEAR,
    };
    return {
      ...data,
      ...bare,
      color: nodeColor(node.group, lit, p),
      shape: "circle",
      size: DOT_PX,
      labelVisibility: "hidden",
      label: null,
      zIndex: 0,
    };
  }
  // What a rule set wins over the basis; a rule's size is in px, like the panel's size range.
  const look = p.styled?.nodes[index];
  const shape = look?.shape ?? node.shape;
  const color =
    look?.color === undefined
      ? nodeColor(node.group, lit, p)
      : shaded(ruleColor(p.palette, look.color, lit), look.shade, p.palette.background);
  const labelVisibility = labelWish(index, p, ratio, budget);
  const size = (look?.size ?? data.size) * SHAPE_SCALE[shape] * nodeScale;
  const caption = look?.caption ?? data.label;
  // What the style layers of the renderer read (style/sigmaLayers.ts). The frame is neutral, in
  // the text color, and the icon in the canvas color so it reads on every fill; the frame
  // follows the node when a selection dims it.
  const plain = level === "dots";
  const layers = {
    [BORDER_ATTRIBUTE]: BORDER_CODE[plain ? "none" : (look?.border ?? "none")],
    [BORDER_COLOR_ATTRIBUTE]: lit ? p.palette.text : p.palette.neutralDimmed,
    [ICON_ATTRIBUTE]: plain || look?.icon === undefined ? NO_ICON : iconRect(look.icon),
    [ICON_COLOR_ATTRIBUTE]: p.palette.background,
  };
  return {
    ...layers,
    color,
    labelColor: p.palette.text,
    // A label on the canvas color stays readable where it crosses edges or a neighbour node; a
    // selected node's label sits on the selection tint.
    labelBackgroundColor: isSelected ? p.palette.selection : p.palette.background,
    labelBackgroundPadding: LABEL_BACKGROUND_PADDING,
    shape,
    size: isSelected ? size * SELECTED_SCALE : size,
    labelVisibility,
    // A hidden label is dropped, not only hidden: the renderer lays out the glyphs of every
    // label it has, which for thousands of nodes takes seconds.
    label: labelVisibility === "hidden" ? null : caption,
    zIndex: isSelected ? 1 : 0,
    labelFont: isSelected ? `${p.palette.boldWeight} ${p.palette.font}` : p.palette.font,
  };
}

/** Whether a node keeps its name and edges at every detail level: selected or held up. */
function singledOut(index: number, p: Pick<DrawState, "selected" | "emphasis">): boolean {
  return p.selected.has(index) || p.emphasis?.nodes.has(index) === true;
}

/**
 * An open group of a held result, drawn as its ring (board Graph087, frames 6 and 24): as large
 * as the disc its opened nodes lie in (`size`, worked out per frame), its label's colour as a
 * tint of 15 % and as a thin edge, its name in the text colour. Selected reads in the name's
 * weight and the selection tint behind it, never in an accent. With forced colours the tint goes
 * and the edge takes the text colour: the name and the count carry the meaning.
 */
export function ringDisplay(
  data: NodeDisplayData,
  group: number,
  selected: boolean,
  lit: boolean,
  p: Pick<DrawState, "palette" | "drawStyle">,
  size: number,
): Partial<NodeDisplayData> {
  const tone = nodeColor(group, lit, p);
  const rgb = rgbOf(tone);
  const forced = p.palette.forced === true;
  const layers = {
    [BORDER_ATTRIBUTE]: BORDER_CODE.solid,
    [BORDER_COLOR_ATTRIBUTE]: forced ? p.palette.text : tone,
    [ICON_ATTRIBUTE]: NO_ICON,
    [ICON_COLOR_ATTRIBUTE]: CLEAR,
  };
  return {
    ...data,
    ...layers,
    color:
      forced || rgb === null
        ? CLEAR
        : `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${lit ? RING_TINT : RING_TINT / 2})`,
    shape: "circle",
    size,
    labelColor: p.palette.text,
    labelBackgroundColor: selected ? p.palette.selection : p.palette.background,
    labelBackgroundPadding: LABEL_BACKGROUND_PADDING,
    labelVisibility: "visible",
    labelFont: selected ? `${p.palette.boldWeight} ${p.palette.font}` : p.palette.font,
    // Beneath the opened nodes, also when selected: the ring never covers what lies in it.
    zIndex: 0,
  };
}

/**
 * Up to this many edges, selecting a node dims the edges it does not touch. Beyond it, edges keep
 * their color and only the nodes are dimmed: drawing every edge again on each selection would
 * stall the page for a noticeable moment.
 */
export const DIM_EDGES_UP_TO = 5_000;

export function dimsEdges(view: GraphView): boolean {
  return view.edges.length <= DIM_EDGES_UP_TO;
}

function touches(edge: { source: number; target: number }, selected: ReadonlySet<number>) {
  return selected.has(edge.source) || selected.has(edge.target);
}

/**
 * An edge's color: dimmed when a selection leaves it out (in graphs that dim edges). A selected
 * edge takes the text color: strong and neutral, never an accent, and over a rule's color too.
 * `rule` is the color a style rule set for it.
 */
export function edgeColor(
  edge: { source: number; target: number },
  p: Pick<DrawState, "view" | "palette" | "selected" | "selectedEdges" | "emphasis" | "faded">,
  index = -1,
  rule?: StyleColor,
): string {
  if (p.selectedEdges?.has(index) === true) return p.palette.text;
  if (p.faded?.edges[index] === 1) {
    return rule === undefined ? p.palette.edgeDimmed : ruleColor(p.palette, rule, false);
  }
  if (p.emphasis !== null && p.emphasis !== undefined) {
    if (p.emphasis.strong.has(index)) return p.palette.text;
    const held = p.emphasis.edges.has(index);
    if (rule !== undefined) return ruleColor(p.palette, rule, held);
    return held ? p.palette.edge : p.palette.edgeDimmed;
  }
  const lit = !singlesOut(p) || touches(edge, p.selected) || !dimsEdges(p.view);
  if (rule !== undefined) return ruleColor(p.palette, rule, lit);
  return lit ? p.palette.edge : p.palette.edgeDimmed;
}

/** What the renderer draws for one edge: color, arrow and type label by the panel's style. */
export function edgeDisplay(
  index: number,
  data: EdgeDisplayData,
  p: DrawState,
  curvature?: number,
): Partial<EdgeDisplayData> {
  const edge = p.view.edges[index];
  if (edge === undefined || p.visibility.edges[index] === 0) {
    return { visibility: "hidden" };
  }
  const isSelected = p.selectedEdges?.has(index) === true || p.emphasis?.strong.has(index) === true;
  const near = isSelected || touches(edge, p.selected);
  // Detail levels of a held result (frame 10): far away single edges rest and only the bundles
  // show; at middle distance edges are lines without arrows or names. What touches the
  // selection or is held up keeps everything.
  const kept = near || p.emphasis?.edges.has(index) === true;
  const level = edge.edge >= 0 && !kept ? (p.detail ?? "full") : "full";
  if (level === "overview") return { ...data, visibility: "hidden" };
  const plain = level === "dots";
  const shows = (when: ShowWhen) => !plain && (when === "always" || (when === "selection" && near));
  // What a rule set wins over the panel's options: its arrow and its text show always.
  const look = p.styled?.edges[index];
  const color = edgeColor(edge, p, index, look?.color);
  const arrow =
    !plain && (look?.arrow === undefined ? shows(p.drawStyle.arrows) : look.arrow === "direction");
  // A selected edge always names its type, where the panel draws edge labels at all.
  const typeLabel =
    (isSelected ? p.drawStyle.edgeLabels !== "never" : shows(p.drawStyle.edgeLabels)) &&
    edge.type !== ""
      ? edge.type
      : null;
  const pattern = plain || look?.dash === undefined ? null : DASH_PATTERN[look.dash];
  // What the edge layers of the renderer read: a dashed edge has no plain color (its gaps stay
  // clear), a solid one no dashes.
  const layers = {
    [EDGE_PLAIN_ATTRIBUTE]: pattern === null ? color : CLEAR,
    [EDGE_DASH_ATTRIBUTE]: pattern === null ? 0 : pattern[0],
    [EDGE_GAP_ATTRIBUTE]: pattern === null ? 0 : pattern[1],
  };
  return {
    ...layers,
    color,
    size: (look?.width ?? data.size) * (isSelected ? SELECTED_EDGE_SCALE : 1),
    ...(isSelected ? { zIndex: 1 } : {}),
    ...(arrow ? { head: "arrow" } : {}),
    // Between two open groups the edges run through a common waist (frame 11); a selected one
    // comes out of the strand as a straight line.
    ...(curvature === undefined || isSelected ? {} : { path: "curved", curvature }),
    label: plain ? null : (look?.label ?? typeLabel),
    labelColor: p.palette.text,
    labelBackgroundColor: p.palette.background,
  };
}

/**
 * Keyboard navigation in the drawing: the visible node whose screen position lies most nearly in
 * the direction, weighing distance along it and the offset across it. Without a selection the
 * most connected visible node comes first.
 */
export function nodeToward(
  view: GraphView,
  visibility: Visibility,
  ranks: Int32Array,
  from: number | null,
  direction: Direction,
  display: (node: number) => { x: number; y: number } | undefined,
  toViewport: (point: { x: number; y: number }) => { x: number; y: number },
): number | null {
  if (from === null || display(from) === undefined) {
    let best: number | null = null;
    for (let i = 0; i < view.nodes.length; i++) {
      if (visibility.nodes[i] === 1 && (best === null || (ranks[i] ?? 0) < (ranks[best] ?? 0))) {
        best = i;
      }
    }
    return best;
  }
  const origin = toViewport(display(from) as { x: number; y: number });
  let best: number | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let i = 0; i < view.nodes.length; i++) {
    if (i === from || visibility.nodes[i] === 0) continue;
    const data = display(i);
    if (data === undefined) continue;
    const point = toViewport(data);
    const dx = point.x - origin.x;
    const dy = point.y - origin.y;
    // Along: distance in the direction (screen y grows downwards); across: sideways offset.
    const along =
      direction === "right" ? dx : direction === "left" ? -dx : direction === "down" ? dy : -dy;
    const across = direction === "left" || direction === "right" ? Math.abs(dy) : Math.abs(dx);
    if (along <= 0) continue;
    const score = along + 2 * across;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}
