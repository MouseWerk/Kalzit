import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { grownAgainst, listCounts, MAIN_BASE, onMain } from "../../src/test/mainBase";
import {
  BLOCKING_RULES,
  type Box,
  judge,
  judgeField,
  judgeHeader,
  judgeOneLine,
  judgeOverflow,
  judgePane,
  judgePanel,
  judgePopup,
  judgeRow,
  judgeSheet,
  judgeTable,
  judgeTabs,
  judgeTarget,
  type Known,
  keyOf,
  type MeasuredHeader,
  type MeasuredOneLine,
  type MeasuredPane,
  type MeasuredPanel,
  type MeasuredSheet,
  PAGE_KEYED_RULES,
  PHONE_RULES,
  PHONE_VIEWPORTS,
  PHONE_WIDTHS,
  phoneHeight,
  RULES,
  ratchet,
  ratchetByElement,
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

  it("reports a list of results running past the bottom (M-17) or taller than the viewport", () => {
    const results = (at: Box) =>
      judgePopup({
        kind: "popup",
        element: "div.settings-search__popup > ul.settings-search__results",
        box: at,
        viewport: { width: 360, height: 780 },
        trigger: null,
      }).map((one) => one.detail);
    expect(results(box(16, 147, 328, 684))).toEqual(["51 px outside the 360 x 780 viewport"]);
    expect(results(box(16, 60, 328, 900))).toEqual([
      "900 px tall, taller than the 360 x 780 viewport: 180 px outside it",
    ]);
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

/**
 * The dashboard of issue #637 at 1280 px in edit mode: the inspector's drawer at the canvas' right
 * edge (x 900 to 1260), a table's sticky heading row reaching under it, and a graph panel with its
 * toolbar and its style sheet.
 */
describe("sheet rule", () => {
  const sheet = (sheetOnTop: boolean, at = box(700, 140, 300, 32)): MeasuredSheet => ({
    kind: "sheet",
    element: "div.dash-canvas > div.dash-inspector",
    box: box(900, 120, 360, 640),
    stickies: [{ element: "table.vt > thead.vt__head", box: at, sheetOnTop }],
    overlay: false,
    viewport: { width: 1280, height: 800 },
  });

  it("reports a sticky table heading drawn over the sheet: the bug of #637", () => {
    expect(judgeSheet(sheet(false))).toEqual([
      {
        rule: "sheet-under-sticky",
        element: "div.dash-canvas > div.dash-inspector",
        detail: "table.vt > thead.vt__head is drawn over the sheet (100 px x 32 px)",
      },
    ]);
  });

  it("passes a sticky heading under the sheet", () => {
    expect(judgeSheet(sheet(true))).toEqual([]);
  });

  it("passes a sticky part that only touches the sheet", () => {
    expect(judgeSheet(sheet(false, box(600, 140, 300, 32)))).toEqual([]);
  });

  it("reports a sheet over the page that reaches past the viewport", () => {
    const over = { ...sheet(true), overlay: true, box: box(0, 300, 360, 600) };
    expect(judgeSheet({ ...over, viewport: { width: 360, height: 780 } })).toEqual([
      {
        rule: "popup-outside-viewport",
        element: "div.dash-canvas > div.dash-inspector",
        detail: "120 px outside the 360 x 780 viewport",
      },
    ]);
  });

  it("passes a docked sheet that the page scrolls, however long it is", () => {
    const docked = { ...sheet(true), box: box(900, 120, 360, 2000) };
    expect(judgeSheet(docked)).toEqual([]);
  });
});

describe("panel rule", () => {
  const panel = (at: Box, visible = box(240, 0, 1040, 800)): MeasuredPanel => ({
    kind: "panel",
    element: "div.dash-grid > article.panel-card",
    box: at,
    visible,
  });

  it("passes a panel inside what is visible", () => {
    expect(judgePanel(panel(box(264, 160, 600, 400)))).toEqual([]);
    // Below the window: the page scrolls down to it, nothing is cut sideways.
    expect(judgePanel(panel(box(264, 1600, 600, 400)))).toEqual([]);
  });

  it("reports a panel cut off at the left: the bug of #637", () => {
    expect(judgePanel(panel(box(180, 160, 600, 400)))).toEqual([
      {
        rule: "panel-cut-off",
        element: "div.dash-grid > article.panel-card",
        detail: "cut off 60 px at the left",
      },
    ]);
  });

  it("reports a panel cut off at the right", () => {
    expect(judgePanel(panel(box(700, 160, 600, 400)))[0]?.detail).toBe(
      "cut off 20 px at the right",
    );
  });
});

describe("pane rule", () => {
  const pane = (at: Box, visible = box(-1e9, 150, 2e9, 450)): MeasuredPane => ({
    kind: "pane",
    element: "div.graph__body > section.graph__details",
    box: at,
    toolbar: box(280, 160, 560, 32),
    visible,
  });

  it("passes a pane below the toolbar, its top visible", () => {
    expect(judgePane(pane(box(600, 200, 240, 360)))).toEqual([]);
  });

  it("reports a pane whose top lies under the toolbar: the bug of #637", () => {
    expect(judgePane(pane(box(600, 176, 240, 360)))).toEqual([
      {
        rule: "pane-top-hidden",
        element: "div.graph__body > section.graph__details",
        detail: "its top 16 px lies under the toolbar",
      },
    ]);
  });

  it("reports a pane whose top is scrolled away inside its panel", () => {
    expect(judgePane(pane(box(600, 120, 240, 360), box(-1e9, 200, 2e9, 400)))[0]?.detail).toBe(
      "its top 80 px is clipped by a box around it",
    );
  });

  it("passes a pane beside the toolbar, not under it", () => {
    expect(
      judgePane({ ...pane(box(900, 150, 240, 360)), visible: box(-1e9, -1e9, 2e9, 2e9) }),
    ).toEqual([]);
  });

  it("passes a pane without a toolbar", () => {
    expect(judgePane({ ...pane(box(600, 200, 240, 360)), toolbar: null })).toEqual([]);
  });
});

/** The measurements of the phone audit of 18 Dec 2026 (docs/quality/ui/mobile-2026-12). */
describe("phone rules", () => {
  it("runs on two phones, each at its own height", () => {
    expect(PHONE_WIDTHS).toEqual([360, 390]);
    expect(PHONE_VIEWPORTS.map(({ width }) => phoneHeight(width))).toEqual([780, 844]);
    expect(() => phoneHeight(768)).toThrow("not a phone width");
    for (const width of PHONE_WIDTHS) {
      expect(WIDTHS as readonly number[]).toContain(width);
    }
  });

  it("page-overflow-x: reports the page, the main area or an element past the side", () => {
    expect(
      judgeOverflow({ kind: "overflow", element: "html", overflow: 40, what: "document" }),
    ).toEqual([
      { rule: "page-overflow-x", element: "html", detail: "the page scrolls 40 px sideways" },
    ]);
    expect(
      judgeOverflow({
        kind: "overflow",
        element: "div.shell > main.shell__main",
        overflow: 36,
        what: "main",
      })[0]?.detail,
    ).toBe("the main area scrolls 36 px sideways");
    expect(
      judgeOverflow({
        kind: "overflow",
        element: "div.toolbar > button.button",
        overflow: 12,
        what: "element",
      })[0]?.detail,
    ).toBe("12 px past the window's side, no box around it clips it");
  });

  it("page-overflow-x: names what sets the page's width, when it is known", () => {
    expect(
      judgeOverflow({
        kind: "overflow",
        element: "html",
        overflow: 41,
        what: "document",
        cause: "td.alert-table__cell > span.visually-hidden",
      })[0]?.detail,
    ).toBe(
      "the page scrolls 41 px sideways, as far as td.alert-table__cell > span.visually-hidden reaches",
    );
  });

  it("page-overflow-x: passes subpixel rounding", () => {
    expect(
      judgeOverflow({ kind: "overflow", element: "html", overflow: 1, what: "document" }),
    ).toEqual([]);
  });

  const tabs = (contentWidth: number, cut: string[] = []) => ({
    kind: "tabs" as const,
    element: "div.alerting > div.tabs",
    contentWidth,
    boxWidth: 328,
    cut,
  });

  it("tabs-cut: reports the alerting tabs of M-1, 582 px in a 328 px row, the last ones cut", () => {
    expect(judgeTabs(tabs(582, ["Silences", "History"]))).toEqual([
      {
        rule: "tabs-cut",
        element: "div.alerting > div.tabs",
        detail: "582 px of tabs in a 328 px row; cut: Silences, History",
      },
    ]);
  });

  it("tabs-cut: reports a tab cut by the window though the row itself fits its box", () => {
    expect(judgeTabs(tabs(328, ["Snapshot"]))[0]?.detail).toBe("cut: Snapshot");
  });

  it("tabs-cut: passes tabs that fit", () => {
    expect(judgeTabs(tabs(300))).toEqual([]);
    expect(judgeTabs(tabs(329))).toEqual([]);
  });

  const target = (width: number, height: number) => ({
    kind: "target" as const,
    element: "button.dash-star",
    width,
    height,
    label: "Star",
  });

  it("tap-target: reports a control under 44 px either way (the dashboard star of M-20)", () => {
    expect(judgeTarget(target(24, 24))).toEqual([
      {
        rule: "tap-target",
        element: "button.dash-star",
        detail: '24 px x 24 px ("Star"), under 44 x 44 px',
      },
    ]);
    expect(judgeTarget(target(120, 32))).toHaveLength(1);
    expect(judgeTarget(target(32, 120))).toHaveLength(1);
  });

  it("tap-target-tiny: a control under 24 px is a rule of its own", () => {
    expect(judgeTarget(target(20, 20))).toEqual([
      {
        rule: "tap-target-tiny",
        element: "button.dash-star",
        detail: '20 px x 20 px ("Star"), under 24 x 24 px',
      },
    ]);
    expect(judgeTarget(target(120, 16))[0]?.rule).toBe("tap-target-tiny");
    expect(judgeTarget(target(23.5, 40))[0]?.rule).toBe("tap-target");
    expect(judgeTarget(target(24, 24))[0]?.rule).toBe("tap-target");
  });

  it("tap-target: passes 44 px and more, subpixel rounding included", () => {
    expect(judgeTarget(target(44, 44))).toEqual([]);
    expect(judgeTarget(target(200, 43.5))).toEqual([]);
  });

  it("field-zoom: reports a field under 16 px (M-21), passes 16 px", () => {
    expect(judgeField({ kind: "field", element: "input.input", fontSize: 14 })).toEqual([
      {
        rule: "field-zoom",
        element: "input.input",
        detail: "text of 14 px, under 16 px: iOS zooms in on focus",
      },
    ]);
    expect(judgeField({ kind: "field", element: "input.input", fontSize: 16 })).toEqual([]);
  });

  it("table-sideways: reports the plugins table of M-4, 807 px in a 326 px frame", () => {
    expect(
      judgeTable({
        kind: "table",
        element: "div.plugins > table.plugins-table",
        width: 807,
        frame: 326,
      }),
    ).toEqual([
      {
        rule: "table-sideways",
        element: "div.plugins > table.plugins-table",
        detail: "807 px wide in a 326 px frame, not marked as a data grid",
      },
    ]);
  });

  it("table-sideways: passes a table inside its frame (a stacked one)", () => {
    expect(
      judgeTable({ kind: "table", element: "div.x > table.data-table", width: 326, frame: 326 }),
    ).toEqual([]);
  });

  it("judge: judges the phone kinds", () => {
    const found = judge([
      { kind: "overflow", element: "html", overflow: 20, what: "document" },
      tabs(582),
      target(24, 24),
      { kind: "field", element: "input.input", fontSize: 14 },
      { kind: "table", element: "div.x > table.t", width: 500, frame: 300 },
    ]);
    expect(found.map((one) => one.rule)).toEqual([
      "page-overflow-x",
      "tabs-cut",
      "tap-target",
      "field-zoom",
      "table-sideways",
    ]);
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
    const more = judge([
      {
        kind: "sheet",
        element: "div.s",
        box: box(0, 0, 100, 100),
        stickies: [{ element: "thead.t", box: box(50, 0, 100, 20), sheetOnTop: false }],
        overlay: false,
        viewport: { width: 500, height: 500 },
      },
      {
        kind: "panel",
        element: "article.p",
        box: box(-10, 0, 100, 100),
        visible: box(0, 0, 500, 500),
      },
      {
        kind: "pane",
        element: "section.q",
        box: box(0, 10, 100, 100),
        toolbar: box(0, 0, 100, 20),
        visible: box(0, 0, 500, 500),
      },
    ]);
    expect(more.map((one) => one.rule)).toEqual([
      "sheet-under-sticky",
      "panel-cut-off",
      "pane-top-hidden",
    ]);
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

describe("ratchet by element", () => {
  const violation = { rule: "tap-target" as const, element: "button.dash-star", detail: "..." };
  const seen = (page: string, width: number): Seen => ({ page, width, where: "light", violation });
  const known: Known = {
    page: "dashboard",
    width: 360,
    rule: "tap-target",
    element: "button.dash-star",
    reason: "M-20",
  };

  it("passes a listed element on any page, not only its witness", () => {
    expect(ratchetByElement("dashboards", [360, 390], [seen("dashboards", 390)], [known])).toEqual({
      unexpected: [],
      fixed: [],
    });
  });

  it("fails on an element not listed, once per rule and element", () => {
    const other = { ...violation, element: "button.button" };
    const result = ratchetByElement(
      "dashboard",
      [360, 390],
      [
        seen("dashboard", 360),
        { ...seen("dashboard", 360), violation: other },
        { ...seen("dashboard", 390), violation: other },
      ],
      [known],
    );
    expect(result.unexpected.map((one) => one.violation.element)).toEqual(["button.button"]);
    expect(ratchetMessage(result, "e2e/phone-rules.known.json")).toBe(
      "new: dashboard @360 tap-target button.button (light): ...",
    );
  });

  it("fails on its witness page when the element is gone there, so the list only shrinks", () => {
    const result = ratchetByElement("dashboard", [360, 390], [seen("dashboards", 360)], [known]);
    expect(result.fixed).toEqual([known]);
    expect(ratchetMessage(result, "e2e/phone-rules.known.json")).toBe(
      "fixed, remove it from e2e/phone-rules.known.json: dashboard @360 tap-target button.dash-star",
    );
  });

  it("keys page-overflow-x by page, width and cause: one listed page does not cover another", () => {
    const overflow = {
      rule: "page-overflow-x" as const,
      element: "div.alert-timeline__axis > span",
      detail: "the page scrolls 40 px sideways",
    };
    const listed: Known = {
      page: "alert history",
      width: 360,
      rule: "page-overflow-x",
      element: overflow.element,
      reason: "M-29",
    };
    const on = (page: string, element = overflow.element): Seen => ({
      page,
      width: 360,
      where: "light",
      violation: { ...overflow, element },
    });
    expect(ratchetByElement("alert history", [360], [on("alert history")], [listed])).toEqual({
      unexpected: [],
      fixed: [],
    });
    // The same cause on another page is new there.
    expect(
      ratchetByElement("alerts", [360], [on("alerts")], [listed]).unexpected.map((one) => one.page),
    ).toEqual(["alerts"]);
    // A page widened by the html element itself, with no cause found, is new as well.
    const html = ratchetByElement("members", [360], [on("members", "html")], [listed]);
    expect(ratchetMessage(html, "e2e/phone-rules.known.json")).toBe(
      "new: members @360 page-overflow-x html (light): the page scrolls 40 px sideways",
    );
    // And gone on its page is fixed there.
    expect(ratchetByElement("alert history", [360], [], [listed]).fixed).toEqual([listed]);
  });

  it("leaves entries witnessed by other pages or widths alone", () => {
    expect(ratchetByElement("members", [360, 390], [], [known])).toEqual({
      unexpected: [],
      fixed: [],
    });
    expect(ratchetByElement("dashboard", [768], [], [known])).toEqual({
      unexpected: [],
      fixed: [],
    });
  });
});

describe("the phone list (phone-rules.known.json)", () => {
  const list = JSON.parse(
    readFileSync(join(import.meta.dirname, "..", "phone-rules.known.json"), "utf8"),
  ) as Known[];

  it("names phone rules at a phone width, one entry per rule and element, with a reason, in order", () => {
    for (const entry of list) {
      expect(PHONE_RULES).toContain(entry.rule);
      expect(PHONE_WIDTHS).toContain(entry.width);
      expect(entry.reason.trim()).not.toBe("");
    }
    const elements = list
      .filter((entry) => !PAGE_KEYED_RULES.includes(entry.rule))
      .map((entry) => `${entry.rule} ${entry.element}`);
    expect(new Set(elements).size).toBe(elements.length);
    const keys = list.map(keyOf);
    expect(keys).toEqual([...keys].sort());
  });

  it("has no entry of a blocking rule: those fail at once", () => {
    expect(list.filter((entry) => BLOCKING_RULES.includes(entry.rule))).toEqual([]);
  });

  it("only shrinks against main: no more entries in all and per rule", (context) => {
    const main = onMain("ui/e2e/phone-rules.known.json");
    if (typeof main !== "string") {
      if (main.fail) {
        expect.fail(main.reason);
      }
      context.skip(main.reason);
      return;
    }
    expect(
      grownAgainst(listCounts(list), listCounts(JSON.parse(main) as Known[])),
      `The list may only shrink against ${MAIN_BASE}: fix a new finding instead of listing it`,
    ).toEqual([]);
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
