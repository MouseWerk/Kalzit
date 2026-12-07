import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type Box,
  judge,
  judgeHeader,
  judgeOneLine,
  judgePopup,
  judgeRow,
  type Known,
  keyOf,
  type MeasuredHeader,
  type MeasuredOneLine,
  RULES,
  ratchet,
  ratchetMessage,
  type Seen,
  WIDTHS,
} from "./layout-rules";

const box = (x: number, y: number, width: number, height: number): Box => ({ x, y, width, height });

/**
 * An admin page header at 360 px: a 312 px row (24 px gutters), a gap of 12 px; the actions are
 * the "..." menu alone (32 px), as on the Team page on 5 Dec, or wider ones.
 */
const header = (actions: Box): MeasuredHeader => ({
  kind: "header",
  element: "div.admin-section__top > div.admin-section__header",
  row: box(24, 80, 312, 120),
  gap: 12,
  heading: box(24, 80, 190, 32),
  actions,
});

describe("header rule", () => {
  it("reports compact actions under the title: the bug of 5 Dec (#511)", () => {
    // Before #511 the heading took the whole row and the actions moved below its lead.
    const found = judgeHeader({ ...header(box(24, 168, 32, 32)), heading: box(24, 80, 312, 32) });
    expect(found).toEqual([
      expect.objectContaining({
        rule: "header-actions-wrapped",
        element: "div.admin-section__top > div.admin-section__header",
      }),
    ]);
    expect(found[0]?.detail).toBe(
      "actions 32 px wide stand under the title in a 312 px row (they fit beside it up to 113 px)",
    );
  });

  it("passes actions beside the title, aligned to it", () => {
    expect(judgeHeader(header(box(304, 80, 32, 32)))).toEqual([]);
  });

  it("passes wide actions that move below because they do not fit beside a title", () => {
    expect(judgeHeader(header(box(24, 168, 200, 32)))).toEqual([]);
  });

  it("passes a header without actions or without a visible title line", () => {
    expect(judgeHeader({ ...header(box(0, 0, 0, 0)), actions: null })).toEqual([]);
    expect(judgeHeader({ ...header(box(24, 168, 40, 32)), heading: null })).toEqual([]);
  });

  it("treats the share of the row as the limit, gap included", () => {
    // 0.4 * 312 = 124.8; with the gap of 12 px, 112 px of actions still count as compact.
    expect(judgeHeader(header(box(24, 168, 112, 32)))).toHaveLength(1);
    expect(judgeHeader(header(box(24, 168, 113, 32)))).toEqual([]);
  });
});

describe("row rules", () => {
  const item = (element: string, at: Box, button: string | null = "medium") => ({
    element,
    box: at,
    button,
  });

  it("passes buttons of one size and one height side by side", () => {
    expect(
      judgeRow({
        kind: "row",
        element: "div.dialog__footer",
        items: [item("button.a", box(0, 0, 80, 32)), item("button.b", box(88, 0, 80, 32))],
      }),
    ).toEqual([]);
  });

  it("reports buttons of one size with different heights", () => {
    const found = judgeRow({
      kind: "row",
      element: "div.dialog__footer",
      items: [item("button.a", box(0, 0, 80, 32)), item("button.b", box(88, 0, 80, 50))],
    });
    expect(found.map((one) => one.rule)).toEqual(["row-unequal-height"]);
    expect(found[0]?.detail).toBe("medium buttons of 32 px, 50 px in one row");
  });

  it("does not compare a small button with a medium one, or other items", () => {
    expect(
      judgeRow({
        kind: "row",
        element: "div.list__actions",
        items: [
          item("button.a", box(0, 0, 80, 32)),
          item("button.b", box(88, 0, 60, 24), "small"),
          item("div.select", box(160, 0, 120, 40), null),
        ],
      }),
    ).toEqual([]);
  });

  it("reports items that overlap, but not ones that only touch", () => {
    const touching = judgeRow({
      kind: "row",
      element: "div.page__actions",
      items: [item("button.a", box(0, 0, 80, 32)), item("button.b", box(80.5, 0, 80, 32))],
    });
    expect(touching).toEqual([]);
    const overlapping = judgeRow({
      kind: "row",
      element: "div.page__actions",
      items: [item("button.a", box(0, 0, 80, 32)), item("button.b", box(60, 0, 80, 32))],
    });
    expect(overlapping.map((one) => one.rule)).toEqual(["row-overlap"]);
  });
});

describe("one-line rules", () => {
  const control = (patch: Partial<MeasuredOneLine>): MeasuredOneLine => ({
    kind: "one-line",
    element: "div.page__actions > button.button.button--primary",
    content: box(10, 10, 100, 20),
    text: box(30, 12, 70, 16),
    lines: 1,
    cutWithTitle: false,
    ...patch,
  });

  it("passes a label on one line inside its box", () => {
    expect(judgeOneLine(control({}))).toEqual([]);
  });

  it("reports a label on two lines", () => {
    expect(judgeOneLine(control({ lines: 2 })).map((one) => one.rule)).toEqual(["one-line-wraps"]);
  });

  it("reports a label running past its box, unless cut with an ellipsis and titled", () => {
    const past = control({ text: box(30, 12, 120, 16) });
    expect(judgeOneLine(past).map((one) => one.rule)).toEqual(["text-overflow"]);
    expect(judgeOneLine({ ...past, cutWithTitle: true })).toEqual([]);
  });

  it("passes a control without text (an icon only)", () => {
    expect(judgeOneLine(control({ text: null, lines: 0 }))).toEqual([]);
  });
});

describe("popup rules", () => {
  const viewport = { width: 360, height: 800 };

  it("passes a popup inside the viewport next to its trigger", () => {
    expect(
      judgePopup({
        kind: "popup",
        element: "main > div.menu",
        box: box(150, 140, 200, 160),
        viewport,
        trigger: box(304, 100, 32, 32),
      }),
    ).toEqual([]);
  });

  it("reports a popup that sticks out of the viewport", () => {
    const found = judgePopup({
      kind: "popup",
      element: "main > div.menu",
      box: box(250, 140, 200, 160),
      viewport,
      trigger: null,
    });
    expect(found.map((one) => one.rule)).toEqual(["popup-outside-viewport"]);
    expect(found[0]?.detail).toBe("90 px outside the 360 x 800 viewport");
  });

  it("reports a popup far from the control that opened it", () => {
    const found = judgePopup({
      kind: "popup",
      element: "main > div.menu",
      box: box(10, 500, 200, 160),
      viewport,
      trigger: box(304, 100, 32, 32),
    });
    expect(found.map((one) => one.rule)).toEqual(["popup-away-from-trigger"]);
  });
});

describe("judge", () => {
  it("judges every kind it measured", () => {
    const found = judge([
      { ...header(box(24, 168, 32, 32)), heading: box(24, 80, 312, 32) },
      {
        kind: "one-line",
        element: "button.x",
        content: box(0, 0, 10, 10),
        text: box(0, 0, 10, 10),
        lines: 3,
        cutWithTitle: false,
      },
    ]);
    expect(found.map((one) => one.rule)).toEqual(["header-actions-wrapped", "one-line-wraps"]);
  });
});

describe("ratchet", () => {
  const violation = {
    rule: "header-actions-wrapped" as const,
    element: "div.admin-section__top > div.admin-section__header",
    detail: "...",
  };
  const seen = (width: number): Seen => ({ page: "team", width, where: "light", violation });
  const known = (width: number): Known => ({
    page: "team",
    width,
    rule: "header-actions-wrapped",
    element: violation.element,
    reason: "SEN-1",
  });

  it("fails on a new violation, once per key", () => {
    const result = ratchet("team", WIDTHS, [seen(360), { ...seen(360), where: "dark" }], []);
    expect(result.unexpected).toHaveLength(1);
    expect(result.fixed).toEqual([]);
    expect(ratchetMessage(result)).toContain(
      "new: team @360 header-actions-wrapped div.admin-section__top > div.admin-section__header (light)",
    );
  });

  it("passes a known violation", () => {
    expect(ratchet("team", WIDTHS, [seen(360)], [known(360)])).toEqual({
      unexpected: [],
      fixed: [],
    });
  });

  it("fails on a known violation that is gone, so the list only shrinks", () => {
    const result = ratchet("team", WIDTHS, [], [known(360)]);
    expect(result.fixed).toEqual([known(360)]);
    expect(ratchetMessage(result)).toContain("fixed, remove it from e2e/layout-rules.known.json");
  });

  it("leaves known entries of other pages and widths alone", () => {
    const other = { ...known(360), page: "members" };
    expect(ratchet("team", [768], [], [known(360), other])).toEqual({ unexpected: [], fixed: [] });
  });
});

describe("the list of known violations", () => {
  const list = JSON.parse(
    readFileSync(join(import.meta.dirname, "..", "layout-rules.known.json"), "utf8"),
  ) as Known[];

  it("names real rules and widths, each once, with a reason, in order", () => {
    for (const entry of list) {
      expect(RULES).toContain(entry.rule);
      expect(WIDTHS as readonly number[]).toContain(entry.width);
      expect(entry.reason.trim()).not.toBe("");
    }
    const keys = list.map(keyOf);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual([...keys].sort());
  });
});
