import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Frame } from "../api/generated/shapes";
import { answerKey, barData } from "./bar";
import { displayValue, type FieldConfig, type Thresholds } from "./fieldConfig/fieldConfig";
import {
  colorLook,
  displayColor,
  FREE_CLASS,
  freeColorVars,
  seriesColor,
  valueColor,
} from "./fieldConfig/seriesColor";
import { nameFrame } from "./frame";
import { pieSlices } from "./piechart";
import { getPanel } from "./registry";
import type { AnyPanelPlugin } from "./types";

const NONE: FieldConfig = { defaults: {}, overrides: [] };
const FREE = "#2a9d8f";

/** One query's result: a category per row and its value, named like the panel's query. */
function query(refId: string, rows: [string, number][]): Frame {
  const frame: Frame = {
    fields: [
      { name: "region", type: "string", values: rows.map(([name]) => name) },
      { name: "value", type: "number", values: rows.map(([, value]) => value) },
    ],
  };
  nameFrame(frame, refId);
  return frame;
}

function renderPanel(
  type: string,
  frames: Frame[],
  fieldConfig: FieldConfig = NONE,
  options: Record<string, unknown> = {},
) {
  const plugin = getPanel(type) as AnyPanelPlugin;
  const { Panel } = plugin;
  return render(
    <div>
      <Panel
        frames={frames}
        options={plugin.options(options)}
        fieldConfig={fieldConfig}
        timeRange={{ from: 0, to: 100_000 }}
        title="Panel"
        variables={{}}
      />
    </div>,
  );
}

/** The free colour in effect on an element: its own `--free-color` or the nearest around it. */
function freeColorOf(element: Element): string {
  for (let at: Element | null = element; at !== null; at = at.parentElement) {
    const value = (at as HTMLElement).style?.getPropertyValue("--free-color");
    if (value !== undefined && value !== "") return value;
  }
  return "";
}

describe("a bar chart with several queries", () => {
  const a = query("A", [
    ["north", 1],
    ["south", 2],
  ]);
  const b = query("B", [
    ["north", 3],
    ["south", 4],
  ]);
  const c = query("C", [
    ["south", 6],
    ["west", 5],
  ]);

  it("draws a series for every query, not only one", () => {
    const data = barData([a, b, c], "en");
    expect(data?.series.map((s) => s.name)).toEqual(["value (A)", "value (B)", "value (C)"]);
    expect(data?.categories).toEqual(["north", "south", "west"]);
    // Each query's values stand under the category of the same name.
    expect(data?.series.map((s) => s.values)).toEqual([
      [1, 2, null],
      [3, 4, null],
      [null, 6, 5],
    ]);
    // Each bar's category remembers the result and row it came from.
    expect(data?.origins.map((o) => [frameRef(o.frame, [a, b, c]), o.row])).toEqual([
      ["A", 0],
      ["A", 1],
      ["C", 1],
    ]);
  });

  it("matches a category a result has twice in order, as one result keeps every row", () => {
    const twice = query("A", [
      ["x", 1],
      ["x", 2],
    ]);
    const other = query("B", [
      ["x", 3],
      ["y", 4],
    ]);
    const data = barData([twice, other], "en");
    expect(data?.categories).toEqual(["x", "x", "y"]);
    expect(data?.series.map((s) => s.values)).toEqual([
      [1, 2, null],
      [3, null, 4],
    ]);
  });

  it("keeps a single query's look: one series in the monochrome look, several in the palette", () => {
    expect(barData([a], "en")?.series.map((s) => s.look.colorClass)).toEqual(["series-mono"]);
    expect(barData([a, b, c], "en")?.series.map((s) => s.look.colorClass)).toEqual([
      "series-1",
      "series-2",
      "series-3",
    ]);
  });

  it("draws the bars of all three queries", () => {
    const { container } = renderPanel("bar", [a, b, c]);
    const bars = [...container.querySelectorAll(".bar__rect")];
    // north: A, B; south: A, B, C; west: C.
    expect(bars).toHaveLength(6);
    for (const tone of ["series-1", "series-2", "series-3"]) {
      expect(
        bars.some((bar) => bar.classList.contains(tone)),
        tone,
      ).toBe(true);
    }
  });
});

describe("a bar chart's names and answers", () => {
  it("keeps the names of one query's labelled fields as they are", () => {
    const labelled: Frame = {
      fields: [
        { name: "host", type: "string", values: ["a", "b"] },
        { name: "cpu", type: "number", labels: { instance: "a" }, values: [1, 2] },
        { name: "cpu", type: "number", labels: { instance: "b" }, values: [3, 4] },
      ],
    };
    expect(barData([labelled], "en")?.series.map((s) => s.name)).toEqual([
      'cpu{instance="a"}',
      'cpu{instance="b"}',
    ]);
  });

  it("gives a new answer key when any query's result changes, the same key for the same results", () => {
    const a = query("A", [["north", 1]]);
    const b = query("B", [["north", 2]]);
    const key = answerKey([a, b]);
    expect(answerKey([a, b])).toBe(key);
    expect(answerKey([a, query("B", [["north", 3]])])).not.toBe(key);
    expect(answerKey([query("A", [["north", 1]]), b])).not.toBe(key);
  });
});

function frameRef(frame: Frame, frames: Frame[]): string {
  return ["A", "B", "C"][frames.indexOf(frame)] ?? "?";
}

describe("a pie chart with several queries", () => {
  it("takes the slices of every result of categories", () => {
    const slices = pieSlices(
      [
        query("A", [
          ["north", 1],
          ["south", 2],
        ]),
        query("B", [
          ["east", 3],
          ["west", 4],
        ]),
      ],
      NONE,
      "last",
      "en",
    );
    expect(slices.map((s) => [s.name, s.value])).toEqual([
      ["north", 1],
      ["south", 2],
      ["east", 3],
      ["west", 4],
    ]);
  });

  it("tells slices of the same name from several results apart by their query", () => {
    const slices = pieSlices(
      [
        query("A", [
          ["north", 1],
          ["south", 2],
        ]),
        query("B", [
          ["north", 3],
          ["west", 4],
        ]),
      ],
      NONE,
      "last",
      "en",
    );
    expect(slices.map((s) => s.name)).toEqual(["north (A)", "south", "north (B)", "west"]);
  });

  it("numbers them by position when the queries are not named", () => {
    const plain = (rows: [string, number][]): Frame => ({
      fields: [
        { name: "region", type: "string", values: rows.map(([name]) => name) },
        { name: "value", type: "number", values: rows.map(([, value]) => value) },
      ],
    });
    const slices = pieSlices(
      [
        plain([
          ["north", 1],
          ["south", 2],
        ]),
        plain([
          ["north", 3],
          ["east", 4],
        ]),
      ],
      NONE,
      "last",
      "en",
    );
    expect(slices.map((s) => s.name)).toEqual(["north (1)", "south", "north (2)", "east"]);
  });
});

describe("free colours", () => {
  const steps: Thresholds = {
    mode: "absolute",
    steps: [
      { value: null, tone: "ok" },
      { value: 50, tone: "critical", color: "#e0115f" },
    ],
  };

  it("are drawn as series-free with the colour, tones and the palette as their classes", () => {
    expect(colorLook(FREE)).toEqual({ colorClass: FREE_CLASS, freeColor: FREE });
    expect(colorLook("warn")).toEqual({ colorClass: "tone--warn", freeColor: null });
    expect(colorLook(undefined, 2)).toEqual({ colorClass: "series-3", freeColor: null });
    expect(seriesColor({ color: FREE }, 0, 3, false)).toEqual({
      colorClass: FREE_CLASS,
      freeColor: FREE,
    });
  });

  it("come from a threshold step, and a mapping's tone wins over the step", () => {
    const high = displayValue(80, "number", { thresholds: steps }, "en");
    expect(high.color).toBe("#e0115f");
    expect(displayColor(high)).toEqual({ colorClass: FREE_CLASS, freeColor: "#e0115f" });
    const low = displayValue(10, "number", { thresholds: steps }, "en");
    expect(low.color).toBeUndefined();
    expect(valueColor(low, colorLook(FREE))).toEqual({ colorClass: "tone--ok", freeColor: null });
    const mapped = displayValue(
      80,
      "number",
      { thresholds: steps, mappings: [{ type: "value", value: "80", tone: "warn" }] },
      "en",
    );
    expect(displayColor(mapped)).toEqual({ colorClass: "tone--warn", freeColor: null });
    expect(valueColor(undefined, colorLook(FREE)).freeColor).toBe(FREE);
  });

  it("carry their tint and black or white text from the tokens", () => {
    expect(freeColorVars(null)).toEqual({});
    expect(freeColorVars("#ffeb3b")).toEqual({
      "--free-color": "#ffeb3b",
      "--free-bg": "#ffeb3b38",
      "--free-on": "var(--free-on-light)",
    });
    expect(freeColorVars("#1a237e")["--free-on"]).toBe("var(--free-on-dark)");
  });

  const override: FieldConfig = {
    defaults: {},
    overrides: [{ matcher: { type: "name", value: "value" }, properties: { color: FREE } }],
  };
  const timed: Frame = {
    fields: [
      { name: "time", type: "time", values: [0, 50_000, 100_000] },
      { name: "value", type: "number", values: [4, 8, 6] },
    ],
  };
  const words: Frame = {
    fields: [
      { name: "time", type: "time", values: [0, 50_000] },
      { name: "value", type: "string", values: ["blue", "green"] },
    ],
  };
  const cases: [string, Frame[], string, Record<string, unknown>][] = [
    ["bar", [query("A", [["north", 1]])], ".bar__rect", {}],
    ["piechart", [timed], ".pie__slice", {}],
    ["stat", [timed], ".stat__item", { colorMode: "background" }],
    ["stat", [timed], ".stat__sparkline g", { graphMode: "area" }],
    ["gauge", [timed], ".gauge__value-arc", {}],
    ["bargauge", [timed], ".bargauge__fill", {}],
    ["histogram", [timed], ".bar__rect", {}],
    ["state-timeline", [words], ".state__cell", {}],
  ];

  it.each(cases)("reach the %s panel through an override", (type, frames, selector, options) => {
    const { container } = renderPanel(type, frames, override, options);
    const marks = [...container.querySelectorAll(selector)];
    expect(marks.length, `${type} draws ${selector}`).toBeGreaterThan(0);
    for (const mark of marks) {
      expect(mark.classList.contains(FREE_CLASS), `${type}: ${mark.getAttribute("class")}`).toBe(
        true,
      );
      expect(freeColorOf(mark)).toBe(FREE);
    }
  });
});
