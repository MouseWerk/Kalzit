import type { ReactNode } from "react";
import "../panels.css";
import "../viz.css";

/**
 * Small drawings of each panel type for the panel picker. Every drawing is laid out on the same
 * 64 x 40 grid and drawn through one inset (`Frame`), so all of them keep the same margin inside
 * their box, centered, and nothing touches or crosses its edge. Colors come from one calm scale
 * (viz.css: `preview__ink`, `preview__mid`, `preview__soft` on the theme's heat steps) and the
 * neutral fills, so they follow the theme. Decorative: the picker names every type in text.
 */

/** The drawing grid and the inset every drawing is scaled into (a fifth of the box as margin). */
export const PREVIEW_VIEWBOX = "0 0 64 40";
export const PREVIEW_INSET = "translate(6.4 4) scale(0.8)";

export function Frame({ children }: { children: ReactNode }) {
  return (
    <svg className="preview" viewBox={PREVIEW_VIEWBOX} aria-hidden="true">
      <g className="preview__art" transform={PREVIEW_INSET}>
        {children}
      </g>
    </svg>
  );
}

export function TimeSeriesPreview() {
  return (
    <Frame>
      <path className="preview__line" d="M2 30L12 22L22 26L32 12L42 18L52 8L62 14" />
      <path
        className="preview__line preview__line--soft"
        d="M2 34L12 30L22 32L32 26L42 28L52 22L62 24"
      />
    </Frame>
  );
}

export function StatPreview() {
  return (
    <Frame>
      <rect className="preview__block" x="14" y="6" width="36" height="14" rx="2" />
      <path className="preview__area" d="M2 38L12 32L22 34L32 26L42 30L52 22L62 24L62 40L2 40Z" />
      <path className="preview__line" d="M2 38L12 32L22 34L32 26L42 30L52 22L62 24" />
    </Frame>
  );
}

export function BarPreview() {
  return (
    <Frame>
      {[14, 24, 10, 30, 20].map((h, i) => (
        <rect key={h} className="preview__ink" x={4 + i * 12} y={38 - h} width="8" height={h} />
      ))}
    </Frame>
  );
}

export function TablePreview() {
  return (
    <Frame>
      <rect className="preview__block" x="2" y="4" width="60" height="6" />
      {[14, 22, 30].map((y) => (
        <g key={y}>
          <rect className="preview__muted" x="2" y={y} width="26" height="4" />
          <rect className="preview__muted" x="34" y={y} width="28" height="4" />
        </g>
      ))}
    </Frame>
  );
}

/** A waterfall: a root span and the spans under it, one of them failed. */
export function TracePreview() {
  return (
    <Frame>
      <rect className="preview__block" x="2" y="5" width="60" height="4" />
      <rect className="preview__muted" x="6" y="13" width="30" height="4" />
      <rect className="preview__muted" x="10" y="21" width="12" height="4" />
      <rect className="preview__ink" x="26" y="29" width="34" height="4" />
    </Frame>
  );
}

export function GaugePreview() {
  return (
    <Frame>
      <path className="preview__track" d="M14 34A20 20 0 1 1 50 34" />
      <path className="preview__stroke" d="M14 34A20 20 0 0 1 38 15" />
    </Frame>
  );
}

export function BarGaugePreview() {
  return (
    <Frame>
      {[44, 30, 52].map((w, i) => (
        <g key={w}>
          <rect className="preview__muted" x="4" y={6 + i * 11} width="56" height="7" />
          <rect
            className={i === 2 ? "preview__ink" : "preview__mid"}
            x="4"
            y={6 + i * 11}
            width={w}
            height="7"
          />
        </g>
      ))}
    </Frame>
  );
}

export function PiePreview() {
  // Three slices of one circle (center 32 20, radius 18): 110, 125 and 125 degrees.
  return (
    <Frame>
      <path className="preview__ink" d="M32 20L32 2A18 18 0 0 1 48.91 26.16Z" />
      <path className="preview__mid" d="M32 20L48.91 26.16A18 18 0 0 1 17.26 30.32Z" />
      <path className="preview__soft" d="M32 20L17.26 30.32A18 18 0 0 1 32 2Z" />
    </Frame>
  );
}

export function HeatmapPreview() {
  const cells = [3, 5, 2, 7, 4, 1, 6, 8, 3, 5, 2, 4, 7, 6, 1, 3, 5, 8, 2, 4, 6, 3, 1, 5];
  return (
    <Frame>
      {cells.map((level, i) => (
        <rect
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed drawing
          key={i}
          className={`heat-${level}`}
          x={2 + (i % 8) * 7.6}
          y={4 + Math.floor(i / 8) * 11}
          width="7"
          height="10"
        />
      ))}
    </Frame>
  );
}

export function HistogramPreview() {
  return (
    <Frame>
      {[4, 10, 20, 30, 22, 12, 6, 2].map((h, i) => (
        <rect
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed drawing
          key={i}
          className="preview__soft"
          x={2 + i * 7.6}
          y={38 - h}
          width="7"
          height={h}
        />
      ))}
    </Frame>
  );
}

export function XYPreview() {
  const points: [number, number, string][] = [
    [8, 30, "preview__ink"],
    [14, 26, "preview__ink"],
    [20, 28, "preview__mid"],
    [26, 20, "preview__ink"],
    [32, 22, "preview__mid"],
    [38, 14, "preview__soft"],
    [44, 18, "preview__mid"],
    [50, 10, "preview__soft"],
    [56, 8, "preview__soft"],
  ];
  return (
    <Frame>
      {points.map(([x, y, color]) => (
        <circle key={`${x}-${y}`} className={color} cx={x} cy={y} r="2.5" />
      ))}
    </Frame>
  );
}

export function TrendPreview() {
  return (
    <Frame>
      <path className="preview__line" d="M2 8L10 14L20 20L32 25L44 28L62 31" />
      <path className="preview__line preview__line--soft" d="M2 16L10 22L20 27L32 31L44 33L62 35" />
    </Frame>
  );
}

export function StateTimelinePreview() {
  return (
    <Frame>
      <rect className="preview__mid" x="2" y="6" width="34" height="10" />
      <rect className="preview__soft" x="36" y="6" width="12" height="10" />
      <rect className="preview__mid" x="48" y="6" width="14" height="10" />
      <rect className="preview__mid" x="2" y="22" width="16" height="10" />
      <rect className="preview__ink" x="18" y="22" width="20" height="10" />
      <rect className="preview__mid" x="38" y="22" width="24" height="10" />
    </Frame>
  );
}

/** The states of the status drawings as steps of the one scale, the "worst" the strongest. */
const TONE_CLASS: Readonly<Record<string, string>> = {
  ok: "preview__mid",
  warn: "preview__soft",
  critical: "preview__ink",
};

export function StatusHistoryPreview() {
  const tones = ["ok", "ok", "warn", "ok", "critical", "ok", "ok", "ok"];
  return (
    <Frame>
      {[6, 22].map((y, row) =>
        tones.map((tone, i) => (
          <rect
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed drawing
            key={`${y}-${i}`}
            className={TONE_CLASS[row === 1 && i === 2 ? "ok" : tone] ?? "preview__mid"}
            x={2 + i * 7.6}
            y={y}
            width="6.6"
            height="10"
          />
        )),
      )}
    </Frame>
  );
}

export function TextPreview() {
  return (
    <Frame>
      <rect className="preview__block" x="4" y="6" width="34" height="6" />
      {[18, 25, 32].map((y, i) => (
        <rect key={y} className="preview__muted" x="4" y={y} width={i === 2 ? 36 : 56} height="3" />
      ))}
    </Frame>
  );
}

/** The node labels of the graph drawings as steps of the one scale. */
const NODE_CLASS: Readonly<Record<number, string>> = {
  1: "preview__ink",
  2: "preview__mid",
  3: "preview__soft",
};

/** Nodes as dots of their label's step, joined by neutral edges. */
function Nodes({ nodes, edges }: { nodes: [number, number, number][]; edges: [number, number][] }) {
  return (
    <>
      {edges.map(([from, to]) => {
        const a = nodes[from] as [number, number, number];
        const b = nodes[to] as [number, number, number];
        return (
          <line
            key={`${from}-${to}`}
            className="preview__edge"
            x1={a[0]}
            y1={a[1]}
            x2={b[0]}
            y2={b[1]}
          />
        );
      })}
      {nodes.map(([x, y, series]) => (
        <circle
          key={`${x}-${y}`}
          className={NODE_CLASS[series] ?? "preview__mid"}
          cx={x}
          cy={y}
          r="3.5"
        />
      ))}
    </>
  );
}

export function NetworkPreview() {
  return (
    <Frame>
      <Nodes
        nodes={[
          [10, 12, 1],
          [24, 26, 1],
          [8, 32, 2],
          [36, 10, 3],
          [42, 28, 2],
          [56, 16, 1],
          [54, 34, 3],
        ]}
        edges={[
          [0, 1],
          [1, 2],
          [1, 3],
          [1, 4],
          [3, 5],
          [4, 5],
          [4, 6],
        ]}
      />
    </Frame>
  );
}

export function HierarchyPreview() {
  return (
    <Frame>
      <Nodes
        nodes={[
          [32, 6, 1],
          [18, 20, 2],
          [46, 20, 2],
          [8, 34, 3],
          [24, 34, 3],
          [40, 34, 3],
          [56, 34, 3],
        ]}
        edges={[
          [0, 1],
          [0, 2],
          [1, 3],
          [1, 4],
          [2, 5],
          [2, 6],
        ]}
      />
    </Frame>
  );
}

export function PathPreview() {
  return (
    <Frame>
      {[12, 28].map((y, row) => (
        <g key={y}>
          {[0, 1, 2].map((i) => (
            <rect
              key={i}
              className={row === 0 ? "preview__block" : "preview__muted"}
              x={4 + i * 22}
              y={y - 4}
              width="12"
              height="8"
              rx="2"
            />
          ))}
          {[0, 1].map((i) => (
            <path key={i} className="preview__edge" d={`M${17 + i * 22} ${y}H${25 + i * 22}`} />
          ))}
        </g>
      ))}
    </Frame>
  );
}

/** A map: land, a filled country and three places. */
export function MapPreview() {
  return (
    <Frame>
      <path className="preview__block" d="M6 10L22 5L40 8L58 6L60 24L46 34L24 36L8 30Z" />
      <path className="preview__mid" d="M22 5L40 8L36 22L20 20Z" />
      <circle className="preview__ink" cx="18" cy="26" r="3" />
      <circle className="preview__ink" cx="34" cy="14" r="3" />
      <circle className="preview__ink" cx="50" cy="22" r="3" />
    </Frame>
  );
}

/** For panel types without a drawing of their own. */
export function GenericPreview() {
  return (
    <Frame>
      <rect className="preview__muted" x="4" y="4" width="56" height="32" rx="3" />
    </Frame>
  );
}

export function DocumentsPreview() {
  // A tree: documents, one opened, its fields indented.
  const rows: [number, number, number][] = [
    [2, 4, 30],
    [8, 12, 22],
    [8, 20, 26],
    [8, 28, 18],
    [2, 36, 30],
  ];
  return (
    <Frame>
      {rows.map(([x, y, w]) => (
        <g key={y}>
          <rect className="preview__block" x={x} y={y - 2} width="3" height="3" />
          <rect className="preview__muted" x={x + 6} y={y - 2} width={w} height="3" />
        </g>
      ))}
    </Frame>
  );
}

export function SchemaPreview() {
  // Field paths with how many documents have them.
  return (
    <Frame>
      {[
        [6, 50],
        [14, 40],
        [22, 22],
        [30, 34],
      ].map(([y, w]) => (
        <g key={y}>
          <rect className="preview__muted" x="2" y={y} width="22" height="4" />
          <rect className="preview__ink" x="28" y={y} width={((w ?? 0) * 34) / 50} height="4" />
        </g>
      ))}
    </Frame>
  );
}

export function DistributionPreview() {
  // A histogram over the most frequent values.
  return (
    <Frame>
      {[6, 14, 22, 16, 8].map((h, i) => (
        <rect
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed drawing
          key={i}
          className="preview__ink"
          x={4 + i * 8}
          y={26 - h}
          width="6"
          height={h}
        />
      ))}
      <rect className="preview__muted" x="46" y="6" width="16" height="3" />
      <rect className="preview__muted" x="46" y="12" width="12" height="3" />
      <rect className="preview__muted" x="46" y="18" width="8" height="3" />
      <rect className="preview__muted" x="4" y="32" width="56" height="3" />
    </Frame>
  );
}

export function DocumentCardPreview() {
  // One document readably: a title, then name and value per field.
  return (
    <Frame>
      <rect className="preview__block" x="6" y="4" width="32" height="6" />
      {[15, 22, 29, 36].map((y) => (
        <g key={y}>
          <rect className="preview__muted" x="6" y={y - 2} width="14" height="3" />
          <rect className="preview__muted" x="24" y={y - 2} width="34" height="3" />
        </g>
      ))}
    </Frame>
  );
}
