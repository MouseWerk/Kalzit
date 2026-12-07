import { describe, expect, it } from "vitest";
import {
  type Box,
  type Clipper,
  judgeClipping,
  judgeScroller,
  judgeText,
  type MeasuredScroller,
  type MeasuredText,
} from "./clipping";

const box = (x: number, y: number, width: number, height: number): Box => ({ x, y, width, height });

const clipper = (b: Box, scrolls = false, scrollTop = 0): Clipper => ({
  element: "div.panel-card",
  box: b,
  scrollsX: false,
  scrollsY: scrolls,
  scrollLeft: 0,
  scrollTop,
});

const text = (lines: Box[], clippers: Clipper[], ellipsis = false): MeasuredText => ({
  element: "li.bargauge__item > span.bargauge__name.truncate",
  text: "Thüringen",
  lines,
  ellipsis,
  clippers,
});

describe("text-clipped-by-ancestor", () => {
  it("passes a line that stands inside its clipping box", () => {
    expect(judgeText(text([box(10, 10, 60, 17)], [clipper(box(0, 0, 200, 40))]))).toEqual([]);
  });

  it("allows subpixel overhang within the tolerance", () => {
    expect(judgeText(text([box(10, -0.8, 60, 17)], [clipper(box(0, 0, 200, 18))]))).toEqual([]);
  });

  // The owner's report: the name of the only bar gauge row, its top cut by the panel.
  it("reports a name whose top a box without scrolling cuts", () => {
    const found = judgeText(text([box(10, -6, 60, 17)], [clipper(box(0, 0, 200, 18))]));
    expect(found).toHaveLength(1);
    expect(found[0]?.rule).toBe("text-clipped-by-ancestor");
    expect(found[0]?.detail).toContain("at the top");
  });

  it("reports a value whose bottom is cut", () => {
    const found = judgeText(text([box(10, 30, 60, 25)], [clipper(box(0, 0, 200, 40))]));
    expect(found[0]?.detail).toContain("at the bottom");
  });

  it("does not count a line wholly outside the box as cut", () => {
    expect(judgeText(text([box(10, 50, 60, 17)], [clipper(box(0, 0, 200, 40))]))).toEqual([]);
  });

  it("passes a line a scroll container cuts at its bottom: it can be scrolled to", () => {
    expect(judgeText(text([box(10, 30, 60, 17)], [clipper(box(0, 0, 200, 40), true)]))).toEqual([]);
  });

  it("passes a line scrolled partly out at the top", () => {
    const scrolled = clipper(box(0, 0, 200, 40), true, 20);
    expect(judgeText(text([box(10, -10, 60, 17)], [scrolled]))).toEqual([]);
  });

  // Centred rows in a scroll container: the part above the top edge is out of reach.
  it("reports a line a scroll container cuts above its start", () => {
    const found = judgeText(text([box(10, -10, 60, 17)], [clipper(box(0, 0, 200, 40), true)]));
    expect(found[0]?.rule).toBe("text-clipped-by-ancestor");
  });

  // A list that scrolls inside a panel card: a row below the list's edge is cut by the card too,
  // but scrolling the list brings it in.
  it("passes a line beyond a scroll container that an outer box cuts as well", () => {
    const list = clipper(box(0, 0, 200, 40), true);
    const card = { ...clipper(box(0, -20, 200, 72)), element: "article.panel-card" };
    expect(judgeText(text([box(10, 45, 60, 17)], [list, card]))).toEqual([]);
  });

  it("still reports an outer box that cuts the scroll container itself", () => {
    const list = clipper(box(0, 0, 200, 40), true);
    const card = { ...clipper(box(0, 0, 200, 30)), element: "article.panel-card" };
    expect(judgeText(text([box(10, 20, 60, 17)], [list, card]))[0]?.detail).toContain(
      "article.panel-card",
    );
  });

  it("reports a sideways cut without an ellipsis, and passes one with it", () => {
    const narrow = clipper(box(0, 0, 50, 40));
    expect(judgeText(text([box(10, 10, 60, 17)], [narrow]))[0]?.detail).toContain(
      "without an ellipsis",
    );
    expect(judgeText(text([box(10, 10, 60, 17)], [narrow], true))).toEqual([]);
  });

  it("checks every clipper, innermost first", () => {
    const inner = clipper(box(0, 0, 200, 100));
    const outer = { ...clipper(box(0, 0, 200, 20)), element: "article.panel-card" };
    const found = judgeText(text([box(10, 10, 60, 17)], [inner, outer]));
    expect(found[0]?.detail).toContain("article.panel-card");
  });
});

describe("scroll-origin-lost", () => {
  const scroller = (content: Box | null, scrollTop = 0): MeasuredScroller => ({
    element: "div.bargauge__box > ul.bargauge__list",
    box: box(0, 0, 200, 18),
    scrollsX: false,
    scrollsY: true,
    scrollLeft: 0,
    scrollTop,
    content,
  });

  it("passes content that starts at the top edge", () => {
    expect(judgeScroller(scroller(box(0, 0, 200, 440)))).toEqual([]);
  });

  // The director's probe: 16 rows (440 px) centred in an 18 px list.
  it("reports centred content that overflows above the top", () => {
    const found = judgeScroller(scroller(box(0, -211, 200, 440)));
    expect(found).toHaveLength(1);
    expect(found[0]?.detail).toContain("211 px above");
  });

  it("passes content above the edge that is scrolled past", () => {
    expect(judgeScroller(scroller(box(0, -100, 200, 440), 100))).toEqual([]);
  });

  it("ignores an empty scroller", () => {
    expect(judgeScroller(scroller(null))).toEqual([]);
  });
});

describe("judgeClipping", () => {
  it("joins both rules", () => {
    const found = judgeClipping({
      texts: [text([box(10, -6, 60, 17)], [clipper(box(0, 0, 200, 18))])],
      scrollers: [
        {
          element: "ul.bargauge__list",
          box: box(0, 0, 200, 18),
          scrollsX: false,
          scrollsY: true,
          scrollLeft: 0,
          scrollTop: 0,
          content: box(0, -15, 200, 48),
        },
      ],
    });
    expect(found.map((v) => v.rule)).toEqual(["text-clipped-by-ancestor", "scroll-origin-lost"]);
  });
});
