import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { grownAgainst, listCounts, MAIN_BASE, onMain } from "../../src/test/mainBase";
import {
  GLITCH_WIDTHS,
  judgeGlitch,
  judgeGlitches,
  type MeasuredChrome,
  type MeasuredClipped,
  type MeasuredClose,
  type MeasuredEdges,
  type MeasuredOutside,
  type MeasuredOverlap,
  type MeasuredPane,
  type MeasuredRingField,
  type MeasuredScroll,
  type MeasuredWrap,
} from "./glitch-rules";
import { type Box, type Known, keyOf, RULES } from "./layout-rules";

const box = (x: number, y: number, width: number, height: number): Box => ({ x, y, width, height });
const rules = (found: { rule: string }[]) => found.map((one) => one.rule);

describe("scroll-in-scroll", () => {
  const nested = (more: Partial<MeasuredScroll> = {}): MeasuredScroll => ({
    kind: "scroll",
    element: "div.pane > ul.list",
    box: box(0, 0, 300, 400),
    axis: "y",
    inner: 120,
    outer: 600,
    around: "main.shell__main",
    allow: null,
    ...more,
  });

  it("reports a list that scrolls down inside a main area that scrolls down", () => {
    expect(judgeGlitch(nested())).toEqual([
      expect.objectContaining({
        rule: "scroll-in-scroll",
        element: "div.pane > ul.list",
        detail:
          "scrolls down (120 px) inside main.shell__main, which scrolls the same way (600 px)",
      }),
    ]);
  });

  it("leaves it when either has nothing to scroll, or a reason allows it", () => {
    expect(judgeGlitch(nested({ outer: 1 }))).toEqual([]);
    expect(judgeGlitch(nested({ inner: 1 }))).toEqual([]);
    expect(judgeGlitch(nested({ allow: "a code editor scrolls its own text" }))).toEqual([]);
  });

  it("leaves a popup's list over the page that keeps its scrolling to itself", () => {
    expect(judgeGlitch(nested({ around: "the page", layered: true }))).toEqual([]);
    expect(judgeGlitch(nested({ around: "the page", layered: false }))).toHaveLength(1);
    expect(judgeGlitch(nested({ layered: true }))).toHaveLength(1);
  });

  it("names what makes the page itself scroll", () => {
    expect(
      judgeGlitch(
        nested({ around: "the page", grownBy: "li.start__source > span.visually-hidden" }),
      )[0]?.detail,
    ).toContain("the page grows by li.start__source > span.visually-hidden");
  });

  it("reports a scroller inside a scroll container that has nothing to scroll now", () => {
    expect(judgeGlitch(nested({ outer: 0 }))).toEqual([]);
    expect(judgeGlitch(nested({ outer: 0, container: true }))[0]?.detail).toBe(
      "scrolls down (120 px) inside main.shell__main, a scrolling box (with nothing to scroll now)",
    );
  });

  it("reports a scroller that lets hidden texts out, whatever the amounts", () => {
    expect(
      judgeGlitch(
        nested({
          element: "div.shell > main.shell__main",
          inner: 3,
          outer: 0,
          around: "the page",
          escapes: "li.start__source > span.visually-hidden",
        }),
      ),
    ).toEqual([
      expect.objectContaining({
        rule: "scroll-in-scroll",
        element: "div.shell > main.shell__main",
        detail:
          "lets 3 visually hidden texts (li.start__source > span.visually-hidden) be placed against the page outside it: as its content grows, they make the page scroll too",
      }),
    ]);
  });

  it("drops only the escape's own scroller from a page scroll the escape causes", () => {
    const page = {
      around: "the page",
      grownBy: "li.start__source > span.visually-hidden",
      grownFrom: "div.shell > main.shell__main",
    };
    expect(judgeGlitch(nested({ ...page, element: "div.shell > main.shell__main" }))).toEqual([]);
    expect(judgeGlitch(nested({ ...page, element: "div.pane > ul.list" }))).toEqual([
      expect.objectContaining({ rule: "scroll-in-scroll", element: "div.pane > ul.list" }),
    ]);
  });

  it("does not take an allow mark without a reason", () => {
    expect(judgeGlitch(nested({ allow: " " }))[0]?.detail).toContain("without a reason");
  });
});

describe("ring-partial", () => {
  // The dashboard Add pane's search (2026-12-15): the ring on the input only, the search icon and
  // the bordered box around both outside it.
  const addSearch: MeasuredRingField = {
    kind: "ring-field",
    element: "div.time-picker__search > input.input",
    box: box(126, 96, 264, 36),
    field: "section.dash-add > div.time-picker__search",
    fieldBox: box(100, 98, 288, 32),
    adornment: null,
    adornmentBox: null,
  };

  it("reports the Add pane's search: the ring leaves out the icon's side of the field", () => {
    expect(judgeGlitch(addSearch)).toEqual([
      expect.objectContaining({
        rule: "ring-partial",
        detail:
          "the focus ring leaves out part of the field section.dash-add > div.time-picker__search: left (26 px)",
      }),
    ]);
  });

  it("is quiet when the ring goes round the whole field", () => {
    expect(judgeGlitch({ ...addSearch, box: box(96, 94, 296, 40) })).toEqual([]);
  });

  it("reports an icon beside the ring in the same row", () => {
    const found = judgeGlitch({
      ...addSearch,
      field: null,
      fieldBox: null,
      adornment: "svg.icon",
      adornmentBox: box(104, 106, 16, 16),
    });
    expect(found[0]?.detail).toBe("the focus ring leaves out svg.icon beside it: left (22 px)");
  });
});

describe("double-frame", () => {
  // The graph canvas' "Most important nodes" (2026-12-15): a ghost button alone in a bordered,
  // filled box with 8 px at the sides and 2 px above and below.
  const top: MeasuredChrome = {
    kind: "chrome",
    element: "div.graph-quick > button.button",
    box: box(500, 600, 160, 28),
    frame: "div.graph-canvas__middle > div.graph-quick",
    gaps: { left: 8, right: 8, top: 2, bottom: 2 },
    framed: false,
  };

  it("reports the quick action alone in its box with uneven room", () => {
    expect(rules(judgeGlitch(top))).toEqual(["double-frame"]);
    expect(judgeGlitch(top)[0]?.detail).toContain("uneven");
  });

  it("reports a framed button in a frame just around it, even with even room", () => {
    const found = judgeGlitch({
      ...top,
      framed: true,
      gaps: { left: 4, right: 4, top: 4, bottom: 4 },
    });
    expect(found[0]?.detail).toContain("with a frame of its own");
  });

  it("leaves a box that fills with its control, and one with plenty of room", () => {
    expect(judgeGlitch({ ...top, gaps: { left: 0, right: 0, top: 0, bottom: 0 } })).toEqual([]);
    expect(judgeGlitch({ ...top, gaps: { left: 40, right: 40, top: 20, bottom: 20 } })).toEqual([]);
    expect(judgeGlitch({ ...top, gaps: { left: 6, right: 6, top: 5, bottom: 5 } })).toEqual([]);
  });
});

describe("overlap", () => {
  const pair = (other: Box): MeasuredOverlap => ({
    kind: "overlap",
    element: "div.row > button.b",
    box: box(100, 10, 80, 30),
    other: "span.a",
    otherBox: other,
  });

  it("reports siblings on top of each other", () => {
    expect(judgeGlitch(pair(box(150, 10, 80, 30)))[0]?.detail).toBe(
      "lies over span.a (30 px by 30 px)",
    );
  });

  it("leaves siblings that only touch", () => {
    expect(judgeGlitch(pair(box(179, 10, 80, 30)))).toEqual([]);
    expect(judgeGlitch(pair(box(100, 39, 80, 30)))).toEqual([]);
  });
});

describe("text-clipped", () => {
  const cut = (more: Partial<MeasuredClipped>): MeasuredClipped => ({
    kind: "clipped",
    element: "td > span.name",
    box: box(0, 0, 100, 20),
    axis: "x",
    by: 30,
    styled: false,
    ...more,
  });

  it("reports text cut without an ellipsis", () => {
    expect(judgeGlitch(cut({}))[0]?.detail).toBe(
      "text cut at the end by 30 px without an ellipsis",
    );
  });

  it("leaves a styled cut and rounding", () => {
    expect(judgeGlitch(cut({ styled: true }))).toEqual([]);
    expect(judgeGlitch(cut({ by: 1 }))).toEqual([]);
  });
});

describe("outside-frame", () => {
  const menu = (at: Box): MeasuredOutside => ({
    kind: "outside",
    element: "div.picker > div.menu",
    box: at,
    frame: "the viewport",
    frameBox: box(0, 0, 360, 900),
    how: "past the viewport",
  });

  it("reports a menu past the viewport", () => {
    expect(judgeGlitch(menu(box(300, 100, 200, 300)))[0]?.detail).toBe(
      "past the viewport the viewport on the right (140 px)",
    );
  });

  it("leaves one inside", () => {
    expect(judgeGlitch(menu(box(100, 100, 200, 300)))).toEqual([]);
  });
});

describe("pane-too-tall", () => {
  // The pane of "Most important nodes" (2026-12-15): the canvas' full height, content in the top.
  const pane = (more: Partial<MeasuredPane> = {}): MeasuredPane => ({
    kind: "pane",
    element: "div.graph__body > section.graph__details",
    box: box(900, 100, 320, 700),
    contentBottom: 380,
    fill: null,
    ...more,
  });

  it("reports the pane whose lower part is empty", () => {
    expect(judgeGlitch(pane())[0]?.detail).toBe("700 px high, the lowest 420 px empty (60 %)");
  });

  it("leaves a pane that is filled, low, or says it fills on purpose", () => {
    expect(judgeGlitch(pane({ contentBottom: 700 }))).toEqual([]);
    expect(judgeGlitch(pane({ box: box(0, 0, 300, 180), contentBottom: 40 }))).toEqual([]);
    expect(judgeGlitch(pane({ fill: "the canvas' detail pane keeps its height" }))).toEqual([]);
  });
});

describe("edge-misaligned", () => {
  // The measure buttons of the same pane: ghost buttons whose labels start 8 px right of the text.
  const edges = (controlLeft: number): MeasuredEdges => ({
    kind: "edges",
    element: "section.graph__details",
    box: box(900, 100, 320, 700),
    text: "h3.graph-quick__title",
    textLeft: 916,
    control: "button.button",
    controlLeft,
  });

  it("reports labels indented against the text above", () => {
    expect(judgeGlitch(edges(924))[0]?.detail).toBe(
      "button.button starts 8 px right of the text h3.graph-quick__title",
    );
  });

  it("leaves aligned edges and a clear indent", () => {
    expect(judgeGlitch(edges(917))).toEqual([]);
    expect(judgeGlitch(edges(950))).toEqual([]);
  });
});

describe("stray-close", () => {
  const close = (at: Box, more: Partial<MeasuredClose> = {}): MeasuredClose => ({
    kind: "close",
    element: "div.graph-quick__actions > button.button",
    box: at,
    container: "section.graph__details",
    heading: box(916, 116, 200, 24),
    titleX: false,
    ...more,
  });

  it("reports a Close at the foot of the pane, also beside a title X", () => {
    expect(judgeGlitch(close(box(916, 400, 60, 28)))[0]?.detail).toBe(
      "a Close below the title of section.graph__details; the title has no X",
    );
    expect(judgeGlitch(close(box(916, 400, 60, 28), { titleX: true }))[0]?.detail).toContain(
      "next to the X in the title",
    );
  });

  it("leaves the X in the title row", () => {
    expect(judgeGlitch(close(box(1180, 114, 28, 28)))).toEqual([]);
  });
});

describe("controls-wrap", () => {
  const wrap = (lines: number): MeasuredWrap => ({
    kind: "wrap",
    element: "section.graph__details > div.graph-quick__measures",
    box: box(0, 0, 300, 60),
    what: "group",
    lines,
    items: 3,
  });

  it("reports three buttons on two lines", () => {
    expect(judgeGlitch(wrap(2))[0]?.detail).toBe("3 buttons on 2 lines");
    expect(judgeGlitch(wrap(1))).toEqual([]);
  });
});

describe("judgeGlitches", () => {
  it("names each rule and element once", () => {
    const one: MeasuredOverlap = {
      kind: "overlap",
      element: "li > span.x",
      box: box(0, 0, 10, 10),
      other: "span.y",
      otherBox: box(0, 0, 10, 10),
    };
    expect(judgeGlitches([one, { ...one, other: "span.z" }])).toHaveLength(1);
  });
});

describe("glitch-rules.known.json", () => {
  const known = JSON.parse(
    readFileSync(join(import.meta.dirname, "..", "glitch-rules.known.json"), "utf8"),
  ) as Known[];

  it("is sorted, unique, with real rules, widths and a reason", () => {
    const keys = known.map(keyOf);
    expect(keys).toEqual([...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    expect(new Set(keys).size).toBe(keys.length);
    for (const entry of known) {
      expect(RULES).toContain(entry.rule);
      expect(GLITCH_WIDTHS as readonly number[]).toContain(entry.width);
      expect(entry.reason.trim()).not.toBe("");
    }
  });

  it("only shrinks against main: no more entries in all and per rule", (context) => {
    // Before the phone split (audit #712) main's list held other widths and the desktop tests
    // opened elsewhere, so the comparison starts with main's first phone list.
    const phone = onMain("ui/e2e/phone-rules.known.json");
    const main = onMain("ui/e2e/glitch-rules.known.json");
    for (const one of [phone, main]) {
      if (typeof one !== "string") {
        if (one.fail) {
          expect.fail(one.reason);
        }
        context.skip(one.reason);
        return;
      }
    }
    expect(
      grownAgainst(listCounts(known), listCounts(JSON.parse(main as string) as Known[])),
      `The list may only shrink against ${MAIN_BASE}: fix a new finding instead of listing it`,
    ).toEqual([]);
  });
});
