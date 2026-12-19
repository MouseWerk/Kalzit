import { render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import type { Frame } from "../api/generated/shapes";
import { chooseOption } from "../test/select";
import { barColors, barData } from "./bar";
import { FieldConfigEditor } from "./fieldConfig/FieldConfigEditor";
import {
  DEFAULT_THRESHOLDS,
  type FieldConfig,
  type FieldOptions,
  type Thresholds,
} from "./fieldConfig/fieldConfig";
import { colorLook, colorsByThresholds, FREE_CLASS, seriesColor } from "./fieldConfig/seriesColor";
import { getPanel } from "./registry";
import type { AnyPanelPlugin } from "./types";

/** The panels that draw a legend of series and set it in the shared group "Legend". */
const LEGEND_PANELS = [
  "bar",
  "piechart",
  "timeseries",
  "histogram",
  "state-timeline",
  "status-history",
  "trend",
  "xy",
] as const;

const SHOWN_LEGEND = { legend: { mode: "list", placement: "bottom", values: [] } };

function renderEditor(type: string) {
  const plugin = getPanel(type) as AnyPanelPlugin;
  const { Editor } = plugin;
  return render(
    <Editor
      options={plugin.options(SHOWN_LEGEND)}
      onChange={() => undefined}
      graphLabels={[]}
      fields={[]}
      tableColumns={[]}
      sliceNames={[]}
    />,
  );
}

/** The title of the folding section an element stands in, or null outside every section. */
function sectionOf(element: Element): string | null {
  const details = element.closest("details");
  return details?.querySelector(":scope > summary")?.textContent ?? null;
}

describe("the legend options of every panel with a legend", () => {
  it.each(LEGEND_PANELS)("stand in the group Legend in the %s editor", (type) => {
    const { container } = renderEditor(type);
    const labels = [...container.querySelectorAll(".field__label, legend, label")].filter((l) =>
      /legend/i.test(l.textContent ?? ""),
    );
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      expect([label.textContent, sectionOf(label)]).toEqual([label.textContent, "Legend"]);
    }
  });

  it("puts the pie chart's value and percent under Legend values in the group Legend", () => {
    const { container } = renderEditor("piechart");
    const group = [...container.querySelectorAll("fieldset")].find(
      (f) => f.querySelector("legend")?.textContent === "Legend values",
    );
    expect(group).toBeDefined();
    expect(sectionOf(group as Element)).toBe("Legend");
    expect(within(group as HTMLElement).getAllByRole("checkbox")).toHaveLength(2);
  });

  it("show the bar chart's legend values in the group Legend, as the time series does", () => {
    for (const type of ["bar", "timeseries"]) {
      const { container, unmount } = renderEditor(type);
      const values = [...container.querySelectorAll(".legend-values")];
      expect(values).toHaveLength(1);
      expect(sectionOf(values[0] as Element)).toBe("Legend");
      unmount();
    }
  });
});

/** One query's result: a category per row and its value. */
function frame(rows: [string, number][]): Frame {
  return {
    fields: [
      { name: "region", type: "string", values: rows.map(([name]) => name) },
      { name: "value", type: "number", values: rows.map(([, value]) => value) },
    ],
  };
}

const STEPS: Thresholds = {
  mode: "absolute",
  steps: [
    { value: null, tone: "ok" },
    { value: 50, tone: "warn" },
    { value: 80, color: "#d62828", tone: "critical" },
  ],
};

const SALES = frame([
  ["north", 10],
  ["south", 60],
  ["west", 90],
]);

function renderBar(defaults: FieldOptions, frames: Frame[] = [SALES]) {
  const plugin = getPanel("bar") as AnyPanelPlugin;
  const { Panel } = plugin;
  return render(
    <Panel
      frames={frames}
      options={plugin.options(SHOWN_LEGEND)}
      fieldConfig={{ defaults, overrides: [] }}
      timeRange={{ from: 0, to: 100_000 }}
      title="Panel"
    />,
  );
}

/** The colour classes of the drawn bars, in order. */
function barClasses(container: HTMLElement): string[] {
  return [...container.querySelectorAll(".bar__rect")].map((r) =>
    (r.getAttribute("class") ?? "").replace("bar__rect", "").trim(),
  );
}

describe("the bar chart's colour by thresholds", () => {
  it("is on for the scheme thresholds, and for thresholds without a scheme", () => {
    expect(colorsByThresholds({ colorScheme: "thresholds", thresholds: STEPS })).toBe(true);
    // Panels saved before the choice existed keep their threshold colours.
    expect(colorsByThresholds({ thresholds: STEPS })).toBe(true);
    expect(colorsByThresholds({ colorScheme: "palette", thresholds: STEPS })).toBe(false);
    expect(colorsByThresholds({})).toBe(false);
  });

  it("colours each bar by the step its value falls in", () => {
    const { container } = renderBar({ colorScheme: "thresholds", thresholds: STEPS });
    const classes = barClasses(container);
    expect(classes[0]).toBe(colorLook("ok").colorClass);
    expect(classes[1]).toBe(colorLook("warn").colorClass);
    // A step's free colour wins over its tone.
    expect(classes[2]).toBe(FREE_CLASS);
  });

  it("keeps the series colour with Color by series, thresholds set or not", () => {
    const { container } = renderBar({
      colorScheme: "palette",
      color: "chart-3",
      thresholds: STEPS,
    });
    const own = colorLook("chart-3").colorClass;
    expect(barClasses(container)).toEqual([own, own, own]);
  });

  it("gives the legend and the tooltip the colours the bars are drawn in", () => {
    const two = {
      fields: [
        ...(SALES.fields as Frame["fields"]),
        { name: "orders", type: "number", values: [1, 2, 3] },
      ],
    } as Frame;
    const options: FieldOptions = { colorScheme: "thresholds", thresholds: STEPS };
    const data = barData([two], "en", { defaults: options, overrides: [] });
    // The legend's swatch is the base step's colour, the colour of the lowest values.
    expect(data?.series.map((s) => s.look.colorClass)).toEqual([
      colorLook("ok").colorClass,
      colorLook("ok").colorClass,
    ]);
    // Values are shown with the steps, so the tooltip takes each value's step colour.
    expect(data?.series[0]?.display.thresholds).toEqual(STEPS);
    // By series colour, the steps are left out of the shown values: no step colour anywhere.
    const plain = barColors({ ...options, colorScheme: "palette" }, 0, 2);
    expect(plain.display.thresholds).toBeUndefined();
    expect(plain.look).toEqual(seriesColor({ colorScheme: "palette" }, 0, 2, false));
  });
});

/** The field options editor of a bar chart with its own state, showing what it stores. */
function BarFieldOptions({ initial }: { initial: FieldConfig }) {
  const [config, setConfig] = useState(initial);
  const plugin = getPanel("bar") as AnyPanelPlugin;
  return (
    <>
      <FieldConfigEditor
        value={config}
        groups={plugin.fieldOptions ?? []}
        onChange={(next) => setConfig(next)}
      />
      <output data-testid="stored">{JSON.stringify(config.defaults)}</output>
    </>
  );
}

describe("the bar chart's Color by option", () => {
  it("switches between the series colour and the threshold steps", () => {
    render(<BarFieldOptions initial={{ defaults: {}, overrides: [] }} />);
    const stored = () => JSON.parse(screen.getByTestId("stored").textContent ?? "{}");
    const colorBy = screen.getByRole("combobox", { name: "Color by" });
    expect(colorBy.textContent).toContain("Series color");
    expect(screen.getByText("Series color", { selector: ".color-field__legend" })).toBeDefined();

    chooseOption(colorBy, "thresholds");
    // Thresholds start with the default steps, so the choice shows right away.
    expect(stored()).toEqual({ colorScheme: "thresholds", thresholds: DEFAULT_THRESHOLDS });
    // The series colour does nothing by thresholds and is not offered.
    expect(screen.queryByText("Series color", { selector: ".color-field__legend" })).toBeNull();

    chooseOption(screen.getByRole("combobox", { name: "Color by" }), "series");
    // The thresholds stay, the scheme says they no longer colour the bars.
    expect(stored()).toEqual({ colorScheme: "palette", thresholds: DEFAULT_THRESHOLDS });
  });

  it("is not offered in an override", () => {
    render(
      <BarFieldOptions
        initial={{
          defaults: {},
          overrides: [{ matcher: { type: "name", value: "value" }, properties: {} }],
        }}
      />,
    );
    expect(screen.getAllByLabelText("Color by")).toHaveLength(1);
  });
});
