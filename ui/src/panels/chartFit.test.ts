import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { fitAxisLabels } from "./axis";
import { categoryLabels, clampLabel, FLAT_HEIGHT } from "./categoryAxis";
import { legendFit, MIN_PLOT_HEIGHT } from "./fieldConfig/Legend";
import { axisTickFormat } from "./fieldConfig/units";
import { shortenText } from "./measure";
import { outsideLabelsFit, pieGeometry } from "./piechart";
import { NAME_FROM_REM, PADDED_FROM_REM, statLayout } from "./stat";

const NBSP = " ";
/** Seven px per character, as the charts estimate where text cannot be measured. */
const estimate = (text: string) => text.length * 7;

describe("value axis ticks", () => {
  const axis = (ticks: number[], unit?: string, decimals?: number, language = "en") =>
    ticks.map(axisTickFormat(ticks, unit, decimals, language));

  it("write round currency ticks without decimals, whatever the field's decimals", () => {
    expect(axis([0, 500, 1000, 1500], "currency:EUR")).toEqual(["€0", "€500", "€1,000", "€1,500"]);
    expect(axis([0, 500, 1000, 1500], "currency:EUR", 2)).toEqual([
      "€0",
      "€500",
      "€1,000",
      "€1,500",
    ]);
    expect(axis([1000, 1500], "currency:EUR", 2, "de")).toEqual([`1.000${NBSP}€`, `1.500${NBSP}€`]);
  });

  it("keep the digits a tick needs, and ticks distinct", () => {
    expect(axis([0, 0.25, 0.5, 0.75], "currency:USD")).toEqual(["$0", "$0.25", "$0.5", "$0.75"]);
    expect(axis([0, 2.5, 5], "percent", 3)).toEqual(["0%", "2.5%", "5%"]);
    expect(axis([0, 1500, 3000], "celsius", 2)).toEqual([
      `0${NBSP}°C`,
      `1,500${NBSP}°C`,
      `3,000${NBSP}°C`,
    ]);
    // Close ticks of a large value: all take the digits that tell them apart.
    const close = axis([1000.1, 1000.2, 1000.3]);
    expect(new Set(close).size).toBe(3);
  });

  it("keep close ticks above a million apart", () => {
    const close = axis([1_234_500, 1_234_600, 1_234_700]);
    expect(new Set(close).size).toBe(3);
    expect(close[0]).toBe(`1.2345${NBSP}M`);
  });

  it("keep dates as the unit writes them", () => {
    const at = Date.UTC(2026, 0, 2);
    expect(axis([at], "dateIso")).toEqual(["2026-01-02T00:00:00.000Z"]);
  });
});

describe("value axis labels in a narrow chart", () => {
  it("keep their unit while it fits", () => {
    expect(
      fitAxisLabels([0, 20_000, 40_000], "suffix:orders", undefined, "en", 200, estimate),
    ).toEqual(["0", `20${NBSP}k${NBSP}orders`, `40${NBSP}k${NBSP}orders`]);
  });

  it("never turn dates into epoch numbers, only shorten them", () => {
    const at = Date.UTC(2026, 0, 2);
    const labels = fitAxisLabels([at, at + 86_400_000], "dateIso", undefined, "en", 70, estimate);
    expect(labels.every((text) => text.startsWith("2026-01-0"))).toBe(true);
    expect(labels.every((text) => estimate(text) <= 70)).toBe(true);
  });

  it("drop the unit, then shorten, instead of taking half the width", () => {
    expect(
      fitAxisLabels([0, 20_000, 40_000], "suffix:orders", undefined, "en", 40, estimate),
    ).toEqual(["0", `20${NBSP}k`, `40${NBSP}k`]);
    const cut = fitAxisLabels([0, 2_500_000], undefined, undefined, "en", 21, estimate);
    expect(cut.every((text) => estimate(text) <= 21)).toBe(true);
  });
});

describe("category names under bars", () => {
  const names = ["Calcite Lamp", "Spar Pen", "Quartz Mug", "Feldspar Pad", "Mica Cup", "Opal Box"];
  const widths = names.map(estimate);

  it("stand straight under their bars while they fit", () => {
    const fit = categoryLabels(widths, 120, 100, 300);
    expect(fit).toMatchObject({ every: 1, turned: false, height: FLAT_HEIGHT });
  });

  it("turn in a narrow chart, so all six show instead of two", () => {
    // Six categories in about 230 px of plot: 38 px each, the longest name is 84 px.
    const fit = categoryLabels(widths, 38, 60, 200);
    expect(fit.turned).toBe(true);
    expect(fit.every).toBe(1);
    // Shortened to the room under the plot (40 % of the height) and left of the first one.
    expect(fit.maxWidth).toBeLessThanOrEqual(60 / Math.SQRT1_2);
    expect(fit.height).toBeLessThanOrEqual(200 * 0.4 + 1);
  });

  it("thin out evenly where even turned names would be stubs, never overlapping", () => {
    const group = 12;
    const firstX = 10;
    const lastRoom = 14;
    const width = 300;
    const fit = categoryLabels(widths, group, firstX, 60, lastRoom);
    expect(fit.turned).toBe(false);
    expect(fit.every).toBeGreaterThanOrEqual(Math.ceil((84 + 12) / group));
    expect(fit.maxWidth).toBeLessThanOrEqual(fit.every * group - 12);
    // Shown names, clamped inside the chart, keep the gap to their neighbours.
    const count = Math.floor((width - firstX - lastRoom) / group) + 1;
    const boxes = [];
    for (let row = 0; row < count; row += fit.every) {
      const w = Math.min(widths[row % widths.length] as number, fit.maxWidth);
      const x = clampLabel(firstX + row * group, w, width);
      boxes.push([x - w / 2, x + w / 2] as const);
    }
    for (let i = 1; i < boxes.length; i++) {
      expect((boxes[i] as readonly number[])[0]).toBeGreaterThanOrEqual(
        (boxes[i - 1] as readonly number[])[1] as number,
      );
    }
  });

  it("move a straight name at the edge inward instead of cutting it", () => {
    expect(clampLabel(10, 60, 300)).toBe(30);
    expect(clampLabel(295, 60, 300)).toBe(270);
    expect(clampLabel(150, 60, 300)).toBe(150);
  });

  it("shorten a name with an ellipsis to the room it has", () => {
    expect(shortenText("Spar Pen", 100, null)).toBe("Spar Pen");
    const short = shortenText("Calcite Lamp", 50, null);
    expect(short.endsWith("…")).toBe(true);
    expect(estimate(short)).toBeLessThanOrEqual(50);
    expect(shortenText("Calcite Lamp", 3, null)).toBe("");
  });
});

describe("legend in a small panel", () => {
  it("goes below a narrow drawing and leaves it its least height", () => {
    const fit = legendFit(300, 200, "right");
    expect(fit.stacked).toBe(true);
    expect(fit.room).toBe(200 - MIN_PLOT_HEIGHT - 4);
    expect(fit.hidden).toBe(false);
    // Narrow but not low (as on a phone): the values stay.
    expect(fit.namesOnly).toBe(false);
    // The gap follows the root font size.
    expect(legendFit(300, 200, "right", 20).room).toBe(200 - MIN_PLOT_HEIGHT - 5);
  });

  it("stays beside a wide drawing with its values", () => {
    expect(legendFit(800, 200, "right")).toEqual({
      stacked: false,
      room: null,
      hidden: false,
      namesOnly: false,
    });
  });

  it("stays beside the drawing in a short, wide panel, names only", () => {
    // 6 x 4 grid units at 1440 px: about 280 x 130 px.
    expect(legendFit(280, 130, "right")).toEqual({
      stacked: false,
      room: null,
      hidden: false,
      namesOnly: true,
    });
  });

  it("is left out where not even a line fits", () => {
    expect(legendFit(300, 100, "bottom").hidden).toBe(true);
  });
});

describe("pie in a narrow panel", () => {
  it("keeps a readable circle and drops outside labels that would shrink it to a dot", () => {
    expect(outsideLabelsFit(600, 300, 60)).toBe(true);
    expect(outsideLabelsFit(160, 160, 60)).toBe(false);
    // The circle always fits its box.
    const { cx, cy, radius } = pieGeometry(160, 120, 0);
    expect(cx - radius).toBeGreaterThanOrEqual(0);
    expect(cx + radius).toBeLessThanOrEqual(160);
    expect(cy + radius).toBeLessThanOrEqual(120);
  });
});

describe("stat values", () => {
  it("stand side by side in a short panel instead of being cut off below", () => {
    // Two values (orders, refunds) at 6 x 4 grid units.
    const layout = statLayout(2, 300, 110);
    expect(layout.columns).toBe(2);
    expect(layout.compact).toBe(true);
  });

  it("stack in a tall narrow panel and keep their trend lines", () => {
    const layout = statLayout(2, 200, 400);
    expect(layout.columns).toBe(1);
    expect(layout.compact).toBe(false);
    expect(layout.small).toBe(false);
  });

  it("write the number smaller where a box is tight", () => {
    expect(statLayout(4, 300, 60).small).toBe(true);
  });

  // PANEL-45: a panel 3 grid rows high has a 58 px body, 2 rows an 18 px one (16 px rem).
  it("let the names give way before name and value are cut, then the padding", () => {
    const three = statLayout(3, 440, 58);
    expect(three).toMatchObject({ nameless: true, tiny: false });
    const two = statLayout(1, 440, 18);
    expect(two).toMatchObject({ nameless: true, tiny: true });
    expect(statLayout(1, 440, 66)).toMatchObject({ nameless: false, tiny: false });
  });

  it("follow the root font size", () => {
    expect(statLayout(1, 440, 58, 12).nameless).toBe(false);
    expect(statLayout(1, 440, 58, 20).nameless).toBe(true);
  });

  it("give nothing up before the box is measured", () => {
    expect(statLayout(1, 0, 0)).toMatchObject({ nameless: false, tiny: false });
  });

  // The steps are written in rem; they must follow the type and space tokens they come from.
  it("take their steps from the type and space tokens", () => {
    const tokens = readFileSync(resolve(import.meta.dirname, "../styles/tokens.css"), "utf8");
    const token = (name: string) => {
      const found = new RegExp(`--${name}:\\s*([\\d.]+)(rem)?;`).exec(tokens);
      if (found === null) throw new Error(`token --${name} not found`);
      return Number(found[1]);
    };
    const smallValue = token("font-size-xl") * token("line-height-tight");
    const padding = 2 * token("space-2");
    const nameAndValue =
      token("font-size-sm") * token("line-height") + token("space-1") + smallValue + padding;
    expect(PADDED_FROM_REM).toBeCloseTo(smallValue + padding, 4);
    expect(NAME_FROM_REM).toBeGreaterThanOrEqual(nameAndValue);
    expect(NAME_FROM_REM - nameAndValue).toBeLessThan(0.125);
  });
});
