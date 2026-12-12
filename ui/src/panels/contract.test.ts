import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_CALCS, NAMED_CALCS } from "./calcs";
import { type DataLink, MAX_DATA_LINK_TITLE, MAX_DATA_LINK_URL } from "./dataLinks";
import { AXIS_LIMITS } from "./fieldConfig/axisOptions";
import { newMapping, newOverride, newStep } from "./fieldConfig/FieldConfigEditor";
import { DEFAULT_THRESHOLDS, type FieldConfig } from "./fieldConfig/fieldConfig";
import { GRAPH_LIMITS } from "./fieldConfig/graphStyle";
import { LEGEND_LIMITS, TOOLTIP_LIMITS } from "./fieldConfig/legendOptions";
import { CUSTOM_PREFIX } from "./fieldConfig/units";
import { MAX_EXPAND_LIMIT } from "./graph/adapter";
import { MAX_FILTER_TEXT } from "./graph/filters/model";
import { CLUSTER_MODES, COLOR_BY, MAX_NODE_LIMIT, parseGraphOptions } from "./graph/options";
import { PANELS } from "./registry";

/**
 * The contract between the panel editor and the server's option checks: every panel's default
 * options, combined with the field options the editor writes, are stored in
 * `server/src/dashboards/panel_options_fixture.json`; the server test
 * `panel_options::tests::the_ui_fixture_passes` runs each through `check`. When this test fails
 * after a deliberate change, run it with UPDATE_FIXTURE=1 and commit the new fixture.
 */
const FIXTURE = resolve(
  import.meta.dirname,
  "../../../server/src/dashboards/panel_options_fixture.json",
);

/** Field options as the editor writes them, from empty to every kind of entry. */
function editorFieldConfigs(): FieldConfig[] {
  return [
    { defaults: {}, overrides: [] },
    // The colours editor: a scheme, steps with free colours shown in the chart, and a series
    // styled by its row (a free colour, a line style and an opacity in its own override).
    {
      defaults: {
        colorScheme: "thresholds",
        opacity: 90,
        thresholdDisplay: "linesAndAreas",
        thresholds: {
          mode: "percentage",
          steps: [
            { value: null, tone: "neutral", color: "#8a8a93" },
            { ...newStep(70), color: "#e8a33d" },
          ],
        },
      },
      overrides: [
        {
          matcher: { type: "name", value: "Vortag" },
          properties: { color: "#4fb3a9", lineStyle: "dashed", opacity: 0 },
        },
        { matcher: { type: "name", value: "Umsatz" }, properties: { color: "chart-1" } },
      ],
    },
    { defaults: { colorScheme: "single", color: "#6aa3d8", opacity: 100 }, overrides: [] },
    {
      defaults: {
        unit: CUSTOM_PREFIX,
        decimals: 0,
        min: 0,
        max: 100,
        thresholds: {
          ...DEFAULT_THRESHOLDS,
          steps: [...DEFAULT_THRESHOLDS.steps, newStep(80)],
        },
        mappings: [newMapping("value"), newMapping("range"), newMapping("regex")],
        noValue: "",
        displayName: "Name",
        color: "chart-3",
        cellDisplay: "link",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a placeholder users type
        link: "${__value}",
        width: 120,
      },
      overrides: [
        newOverride(),
        {
          matcher: { type: "regex", value: "^cpu" },
          properties: { unit: null, thresholds: null, mappings: null, decimals: 2 },
        },
      ],
    },
    // The graph style at both ends of every bound, and per series through overrides.
    {
      defaults: {
        drawStyle: "line",
        lineInterpolation: "smooth",
        lineWidth: GRAPH_LIMITS.maxLineWidth,
        lineStyle: "dotted",
        fill: "hatch",
        fillOpacity: 100,
        gradientMode: "scheme",
        showPoints: "always",
        pointSize: GRAPH_LIMITS.maxPointSize,
        connectGaps: "threshold",
        connectGapsBelow: GRAPH_LIMITS.maxDuration,
        breakAfter: GRAPH_LIMITS.minDuration,
        stack: "percent",
        stackGroup: "x".repeat(GRAPH_LIMITS.stackGroupChars),
        barAlignment: "after",
        barWidth: GRAPH_LIMITS.maxBarWidth,
        comparison: false,
      },
      overrides: [
        {
          matcher: { type: "name", value: "previous" },
          properties: {
            comparison: true,
            drawStyle: "bars",
            lineInterpolation: "stepBefore",
            lineWidth: 0,
            lineStyle: null,
            fill: "none",
            fillOpacity: 0,
            gradientMode: "hue",
            showPoints: "never",
            pointSize: GRAPH_LIMITS.minPointSize,
            connectGaps: "always",
            connectGapsBelow: GRAPH_LIMITS.minDuration,
            breakAfter: GRAPH_LIMITS.maxDuration,
            stack: "normal",
            stackGroup: "B",
            barAlignment: "before",
            barWidth: GRAPH_LIMITS.minBarWidth,
          },
        },
        {
          matcher: { type: "regex", value: "^p" },
          properties: { drawStyle: "points", stack: "none", gradientMode: "opacity", fill: null },
        },
      ],
    },
    // The axis group at both ends of every bound, and one field on the right through an override.
    {
      defaults: {
        axisPlacement: "left",
        axisLabel: "a".repeat(AXIS_LIMITS.labelChars),
        axisWidth: AXIS_LIMITS.maxWidth,
        axisGrid: "on",
        axisColor: "text",
        axisLine: false,
        axisScale: "log",
        axisLogBase: 10,
        axisCenteredZero: false,
        axisSoftMin: -1.5,
        axisSoftMax: 100,
      },
      overrides: [
        {
          matcher: { type: "name", value: "Bestellungen" },
          properties: {
            axisPlacement: "right",
            axisLabel: "Bestellungen",
            axisWidth: AXIS_LIMITS.minWidth,
            axisGrid: "off",
            axisColor: "series",
            axisLine: true,
            axisScale: "symlog",
            axisLogBase: 2,
            axisCenteredZero: true,
          },
        },
        {
          matcher: { type: "regex", value: "^p" },
          properties: { axisPlacement: "hidden", axisScale: null, axisSoftMax: null },
        },
      ],
    },
  ];
}

/** The legend and tooltip as their editors write them: every choice, both ends of each number. */
const LEGEND_TOOLTIP = [
  {
    legend: {
      mode: "table",
      placement: "right",
      values: ["last", "sum", "p95", "p1", "p99", "maxTime"],
      width: LEGEND_LIMITS.maxWidth,
      limit: LEGEND_LIMITS.minLimit,
    },
    tooltip: {
      mode: "all",
      sort: "desc",
      hideZeros: true,
      maxWidth: TOOLTIP_LIMITS.minSize,
      maxHeight: TOOLTIP_LIMITS.maxSize,
    },
  },
  {
    legend: {
      mode: "list",
      placement: "bottom",
      values: NAMED_CALCS.slice(-MAX_CALCS),
      width: LEGEND_LIMITS.minWidth,
      limit: LEGEND_LIMITS.maxLimit,
    },
    tooltip: { mode: "single", sort: "asc" },
  },
];

/** Text as long as the editors' fields take (`maxLength`). */
const LONGEST = "x".repeat(100);

/** Data links as their editor writes them, with the longest field a panel type takes. */
function dataLinks(field: string): DataLink[] {
  return [
    {
      field,
      title: "t".repeat(MAX_DATA_LINK_TITLE),
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a placeholder users type
      url: "/dashboards/d-1?var-customer=${__value}&f=${__field}",
      newTab: false,
    },
    {
      field: "id",
      title: "Shop",
      url: `https://shop.example/${"u".repeat(MAX_DATA_LINK_URL - 40)}/\${__value}`,
      newTab: true,
    },
  ];
}

/**
 * Options the graph editors write beyond the defaults: every choice and both ends of each
 * number. The network and hierarchy editors store what `parseGraphOptions` returns, the path
 * editor its three texts.
 */
function editorOptions(type: string): unknown[] {
  if (type === "network" || type === "hierarchy") {
    return [
      ...COLOR_BY.map((colorBy, i) =>
        parseGraphOptions({
          caption: LONGEST,
          colorBy,
          sizeBy: "size",
          edgeWidthBy: "weight",
          nodeLimit: MAX_NODE_LIMIT,
          cluster: CLUSTER_MODES[i],
          timeProperty: "since",
          explorer: true,
          expandLimit: MAX_EXPAND_LIMIT,
          variable: "$customer",
          variableProperty: LONGEST,
        }),
      ),
      parseGraphOptions({ sizeBy: "", nodeLimit: 1, expandLimit: 1, explorer: false }),
      // "Große Ergebnisse" (0.8.7): three levels, the most groups open on load, no bundles.
      parseGraphOptions({
        groupLevels: [
          { by: "label" },
          { by: "property", key: "since", label: "Customer", unit: "quarter" },
          { by: "property", key: LONGEST },
        ],
        openOnLoad: Array.from({ length: 20 }, (_, i) => `g:${i}:${"x".repeat(500)}`),
        bundleEdges: false,
      }),
      // Data links stored before actions, as the editor writes them back: as actions.
      parseGraphOptions({ dataLinks: dataLinks(LONGEST) }),
      // The filter bar (0.8.4): every kind of filter and target, the longest texts, hide.
      parseGraphOptions({
        filters: {
          mode: "hide",
          filters: [
            {
              id: "f".repeat(64),
              target: { kind: "node", label: "L".repeat(MAX_FILTER_TEXT) },
              property: "p".repeat(MAX_FILTER_TEXT),
              keepMissing: true,
              condition: { kind: "range", min: -1.5, max: 1e9 },
            },
            {
              id: "f2",
              target: { kind: "edge", type: "KAUFT" },
              property: "am",
              keepMissing: false,
              condition: { kind: "time", from: 0, to: 1_780_000_000_000 },
            },
            {
              id: "f3",
              target: { kind: "node" },
              property: "@label",
              keepMissing: true,
              condition: { kind: "values", values: ["Nord", "v".repeat(MAX_FILTER_TEXT)] },
            },
            {
              id: "f4",
              target: { kind: "edge" },
              property: "@type",
              keepMissing: true,
              condition: { kind: "values", values: [] },
            },
          ],
        },
      }),
      // The time bar (0.8.4): a lifetime and a time of change, every step, mode and playback.
      ...(["difference", "date", "range"] as const).map((mode, i) =>
        parseGraphOptions({
          filters: {
            mode: "dim",
            filters: [
              {
                id: "t1",
                target: { kind: "node", label: "Product" },
                property: "valid_from",
                keepMissing: true,
                condition: { kind: "time", from: 0, to: 1_780_000_000_000, until: "valid_to" },
              },
              {
                id: "t2",
                target: { kind: "edge", type: "KAUFT" },
                property: "tag",
                keepMissing: true,
                condition: {
                  kind: "time",
                  from: 0,
                  format: (["DD.MM.YYYY HH:mm:ss", "unixSeconds", "YYYYMMDD"] as const)[i],
                },
              },
            ],
          },
          timeBar: {
            sources: [
              { target: { kind: "edge", type: "KAUFT" }, property: "am" },
              {
                target: { kind: "edge", type: "KAUFT" },
                property: "tag",
                format: (["DD.MM.YYYY HH:mm:ss", "unixSeconds", "YYYYMMDD"] as const)[i],
              },
              {
                target: { kind: "node", label: "L".repeat(MAX_FILTER_TEXT) },
                property: "p".repeat(MAX_FILTER_TEXT),
                until: "u".repeat(MAX_FILTER_TEXT),
              },
              { target: { kind: "node" }, property: "changed_at", changed: true },
            ],
            source: i,
            step: (["auto", "day", "quarter"] as const)[i],
            mode,
            a: 1_772_323_200_000,
            b: 1_788_220_800_000,
            play: {
              kind: i === 0 ? "grow" : "window",
              speed: ([0.5, 2, 4] as const)[i],
              end: i === 0 ? "loop" : "stop",
            },
            followDashboard: i === 2,
          },
        }),
      ),
      // Actions of every target and parameter source, with the longest texts.
      parseGraphOptions({
        actions: [
          {
            title: "t".repeat(MAX_DATA_LINK_TITLE),
            label: LONGEST,
            target: "dashboard",
            dashboardId: "d".repeat(64),
            params: [
              { name: "p".repeat(100), from: "property", property: LONGEST },
              { name: "v", from: "variable", variable: LONGEST },
              { name: "c", from: "caption" },
              { name: "l", from: "label" },
              { name: "i", from: "id" },
            ],
            keepTime: true,
            newTab: true,
            public: false,
          },
          {
            title: "Page",
            label: "",
            target: "page",
            // biome-ignore lint/suspicious/noTemplateCurlyInString: a placeholder users type
            url: "/explore?k=${k}",
            params: [{ name: "k", from: "id" }],
            keepTime: true,
            newTab: false,
            public: false,
          },
          {
            title: "CRM",
            label: "Customer",
            target: "url",
            url: `https://crm.example/${"u".repeat(MAX_DATA_LINK_URL - 40)}/\${k}`,
            params: [{ name: "k", from: "property", property: "customerId" }],
            keepTime: false,
            newTab: true,
            public: true,
          },
          {
            title: "Mail",
            label: "",
            target: "url",
            // biome-ignore lint/suspicious/noTemplateCurlyInString: a placeholder users type
            url: "mailto:sales@example.org?subject=${name}",
            params: [{ name: "name", from: "caption" }],
            keepTime: false,
            newTab: true,
            public: false,
          },
        ],
      }),
    ];
  }
  if (type === "path") {
    return [
      { caption: LONGEST, variable: "customer", variableProperty: LONGEST },
      { caption: "", variable: "", variableProperty: "", dataLinks: dataLinks(LONGEST) },
    ];
  }
  const parse = (stored: unknown) => PANELS.find((panel) => panel.type === type)?.options(stored);
  // A click that sets a variable, with the longest texts each editor takes.
  if (type === "documents" || type === "document") {
    return [
      parse({ variable: "$customer", variablePath: "p".repeat(500) }),
      parse({ dataLinks: dataLinks("p".repeat(500)) }),
    ];
  }
  if (type === "table") {
    return [parse({ variable: "customer", variableColumn: "c".repeat(200) })];
  }
  // State panels: known state words switched off, as the editor's check box stores it.
  if (type === "state-timeline" || type === "status-history") {
    return [parse({ colorStateWords: false })];
  }
  // The other choice of each layout option, and a pie legend without values.
  if (type === "bar") {
    return [
      parse({ categoryLabels: "hidden", showValues: true }),
      ...LEGEND_TOOLTIP.map((stored) => parse(stored)),
    ];
  }
  if (type === "timeseries") {
    return LEGEND_TOOLTIP.map((stored) => parse(stored));
  }
  if (type === "bargauge") {
    return [
      parse({ valueDisplay: "color", namePlacement: "top" }),
      parse({ valueDisplay: "hidden", namePlacement: "hidden" }),
    ];
  }
  if (type === "piechart") {
    return [parse({ labelPlacement: "outside", legendValues: [] })];
  }
  // Every field the XY chart names, at the longest, and the other end of each bound.
  if (type === "xy") {
    const field = "f".repeat(200);
    return [
      parse({
        mapping: "manual",
        x: field,
        y: field,
        seriesBy: field,
        sizeBy: field,
        colorBy: field,
        sizeMin: 1,
        sizeMax: 40,
        show: "both",
        pointOpacity: 5,
      }),
      parse({ show: "lines", pointOpacity: 100, sizeMin: 40, sizeMax: 40 }),
    ];
  }
  if (type === "trend") {
    return [parse({ xField: "f".repeat(200) })];
  }
  return [];
}

function fixture(): string {
  // Every built-in panel; the server checks each type in `panel_options`. Field options are kept
  // when a panel changes type, so every panel is stored with every kind the editor writes.
  const entries = PANELS.flatMap((panel) => [
    ...editorFieldConfigs().map((fieldConfig) => ({
      type: panel.type,
      options: panel.options({}),
      fieldConfig,
    })),
    ...editorOptions(panel.type).map((options) => ({
      type: panel.type,
      options,
      fieldConfig: { defaults: {}, overrides: [] },
    })),
  ]);
  return `${JSON.stringify(entries, null, 2)}\n`;
}

describe("panel options contract", () => {
  it("matches the fixture the server checks", () => {
    const current = fixture();
    if (process.env.UPDATE_FIXTURE !== undefined) {
      writeFileSync(FIXTURE, current);
    }
    expect(readFileSync(FIXTURE, "utf8").replaceAll("\r\n", "\n")).toBe(current);
  });
});
