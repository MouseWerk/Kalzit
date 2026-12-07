import { afterEach, describe, expect, it, vi } from "vitest";
import { endAlignedLeft, placeMenu, placeUnderButton, tokenPx } from "./menuPlacement";

/** An element whose box is the given rectangle. */
function boxed(x: number, y: number, width: number, height: number): HTMLElement {
  const element = document.createElement("div");
  element.getBoundingClientRect = () => new DOMRect(x, y, width, height);
  return element;
}

/** A menu of `items` items 36 px high and 8 px of padding, `width` wide. */
function menuOf(items: number, width: number): HTMLElement {
  const list = boxed(0, 0, width, items * 36 + 8);
  for (let i = 0; i < items; i += 1) {
    const item = boxed(0, 4 + i * 36, width, 36);
    item.setAttribute("role", "menuitem");
    list.append(item);
  }
  return list;
}

function placed(list: HTMLElement) {
  return {
    left: Number.parseFloat(list.style.getPropertyValue("--menu-left")),
    top: Number.parseFloat(list.style.getPropertyValue("--menu-top")),
  };
}

function viewport(width: number, height: number) {
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(height);
}

afterEach(() => vi.restoreAllMocks());

describe("placing a menu next to its button", () => {
  it("puts it under the button, right edges aligned, with room below", () => {
    viewport(1000, 800);
    const list = boxed(0, 0, 200, 100);
    placeMenu(boxed(500, 100, 30, 30), list);
    expect(placed(list)).toEqual({ left: 330, top: 134 });
  });

  it("flips it above the button near the bottom edge", () => {
    viewport(1000, 800);
    const list = boxed(0, 0, 200, 100);
    placeMenu(boxed(500, 740, 30, 30), list);
    expect(placed(list)).toEqual({ left: 330, top: 636 });
  });

  it("puts it beside the button, and flips it to the left near the right edge", () => {
    viewport(1000, 800);
    const list = boxed(0, 0, 200, 100);
    placeMenu(boxed(200, 300, 24, 24), list, "beside");
    expect(placed(list)).toEqual({ left: 228, top: 300 });
    placeMenu(boxed(900, 300, 24, 24), list, "beside");
    expect(placed(list)).toEqual({ left: 696, top: 300 });
  });

  it("flips a menu beside the button up near the bottom edge", () => {
    viewport(1000, 800);
    const list = boxed(0, 0, 200, 100);
    placeMenu(boxed(200, 760, 24, 24), list, "beside");
    expect(placed(list)).toEqual({ left: 228, top: 684 });
  });

  it("clamps it inside the visible width, without the scroll bar", () => {
    viewport(360, 640);
    const list = boxed(0, 0, 200, 100);
    // The button at the left edge: right-aligned, the menu would start off screen.
    placeMenu(boxed(10, 100, 30, 30), list);
    expect(placed(list).left).toBe(16);
    // No room on either side of a button in the middle of a phone: below it instead.
    placeMenu(boxed(160, 600, 30, 30), list, "beside");
    expect(placed(list)).toEqual({ left: 16, top: 496 });
  });

  it("opens a row menu low on a phone upwards, whole, a gutter from the edge", () => {
    // UIP-3: a row's "..." 60 px above the bottom of a 360 x 900 window, a menu of seven items.
    viewport(360, 900);
    const list = menuOf(7, 200);
    placeMenu(boxed(300, 816, 24, 24), list);
    expect(placed(list)).toEqual({ left: 124, top: 816 - 4 - 260 });
    expect(list.style.getPropertyValue("--menu-max")).toBe("");
  });

  it("caps a menu that fits on neither side to the side with more room", () => {
    viewport(360, 640);
    const list = menuOf(20, 200);
    // More room above the button: from the gutter down to the button, scrolling in itself.
    placeMenu(boxed(300, 400, 24, 24), list);
    expect(placed(list)).toEqual({ left: 124, top: 16 });
    expect(list.style.getPropertyValue("--menu-max")).toBe(`${400 - 4 - 16}px`);
    // More room below: under the button, down to the gutter.
    placeMenu(boxed(300, 200, 24, 24), list);
    expect(placed(list)).toEqual({ left: 124, top: 228 });
    expect(list.style.getPropertyValue("--menu-max")).toBe(`${640 - 224 - 4 - 16}px`);
    // A menu that fits again loses the cap.
    const short = menuOf(3, 200);
    short.style.setProperty("--menu-max", "10px");
    placeMenu(boxed(300, 200, 24, 24), short);
    expect(short.style.getPropertyValue("--menu-max")).toBe("");
  });

  it("scrolls the button up first when the larger side shows fewer than five items", () => {
    viewport(360, 640);
    const list = menuOf(7, 200);
    // A short window with the button in its middle: 100 px either side, less than five items.
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(260);
    let top = 120;
    const button = document.createElement("button");
    button.getBoundingClientRect = () => new DOMRect(300, top, 24, 24);
    const scrolled = vi.fn(() => {
      top = 20;
    });
    button.scrollIntoView = scrolled;
    placeMenu(button, list);
    expect(scrolled).toHaveBeenCalledWith({ block: "center", inline: "nearest" });
    // Placed from where the button is after the scroll: below it, capped to the room there.
    expect(placed(list)).toEqual({ left: 124, top: 48 });
    expect(list.style.getPropertyValue("--menu-max")).toBe(`${260 - 44 - 4 - 16}px`);
    // With room for five items, the page stays where it is.
    scrolled.mockClear();
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(900);
    top = 816;
    placeMenu(button, list);
    expect(scrolled).not.toHaveBeenCalled();
  });
});

describe("a popover with its right edge on its button's", () => {
  const GUTTER = 16;
  const GAP = 4;
  // The time range picker: 44rem wide.
  const picker = { width: 704, height: 480 };

  it("keeps the right edges aligned when there is room on the left", () => {
    expect(endAlignedLeft(1400, 704, 1440, GUTTER)).toBe(696);
  });

  it("moves right, a gutter from the left edge, when the button is near the left edge", () => {
    // The dashboard toolbar at 1440: the picker's button ends at 541.5 (the UI test kit's -162.5).
    expect(endAlignedLeft(541.5, 704, 1440, GUTTER)).toBe(GUTTER);
    expect(endAlignedLeft(10, 200, 1024, GUTTER)).toBe(GUTTER);
  });

  it("moves left, a gutter from the right edge, when the button reaches past it", () => {
    expect(endAlignedLeft(1030, 200, 1024, GUTTER)).toBe(808);
  });

  it("starts at the gutter when it is as wide as the room", () => {
    expect(endAlignedLeft(300, 328, 360, GUTTER)).toBe(GUTTER);
  });

  it("opens under the button with room below, limited to the room down to the gutter", () => {
    const place = placeUnderButton(
      { top: 60, bottom: 92, right: 541.5 },
      picker,
      { width: 1024, height: 768 },
      GUTTER,
      GAP,
    );
    expect(place).toEqual({ left: GUTTER, top: 96, maxHeight: 768 - 92 - GAP - GUTTER });
  });

  it("stays under the button when the room below is short but larger than above", () => {
    const place = placeUnderButton(
      { top: 60, bottom: 92, right: 900 },
      picker,
      { width: 1024, height: 400 },
      GUTTER,
      GAP,
    );
    expect(place.top).toBe(96);
    expect(place.bottom).toBeUndefined();
    expect(place.maxHeight).toBe(400 - 92 - GAP - GUTTER);
  });

  it("opens above the button, anchored by its bottom, when there is more room there", () => {
    const place = placeUnderButton(
      { top: 700, bottom: 732, right: 900 },
      picker,
      { width: 1440, height: 800 },
      GUTTER,
      GAP,
    );
    expect(place).toEqual({ left: 196, bottom: 800 - 700 + GAP, maxHeight: 700 - GAP - GUTTER });
  });

  it("stays inside every width from a phone to an ultrawide screen", () => {
    for (const width of [360, 390, 768, 1024, 1440, 1920, 2560, 3440]) {
      const shown = Math.min(704, width - 2 * GUTTER);
      for (const right of [0, 40, 541.5, width / 2, width - 10, width + 20]) {
        const left = endAlignedLeft(right, shown, width, GUTTER);
        expect(left).toBeGreaterThanOrEqual(GUTTER);
        expect(left + shown).toBeLessThanOrEqual(width - GUTTER);
      }
    }
  });
});

describe("a length token in pixels", () => {
  it("reads px, rem and em values, and counts a missing token or another unit as 0", () => {
    const element = document.createElement("div");
    element.style.setProperty("--a", "4px");
    element.style.setProperty("--b", "1rem");
    element.style.setProperty("--c", "auto");
    element.style.setProperty("--d", "0.5em");
    element.style.setProperty("--e", "2vw");
    element.style.setProperty("--f", "0");
    element.style.setProperty("--g", "calc(1rem + 2px)");
    document.body.append(element);
    vi.spyOn(window, "getComputedStyle").mockImplementation((target) => {
      const style = (target as HTMLElement).style;
      return {
        // The root at 16 px, the element itself at 20 px: rem and em differ.
        fontSize: target === document.documentElement ? "16px" : "20px",
        getPropertyValue: (name: string) => style.getPropertyValue(name),
      } as CSSStyleDeclaration;
    });
    expect(tokenPx(element, "--a")).toBe(4);
    expect(tokenPx(element, "--b")).toBe(16);
    expect(tokenPx(element, "--c")).toBe(0);
    expect(tokenPx(element, "--d")).toBe(10);
    expect(tokenPx(element, "--e")).toBe(0);
    expect(tokenPx(element, "--f")).toBe(0);
    expect(tokenPx(element, "--g")).toBe(0);
    expect(tokenPx(element, "--missing")).toBe(0);
    element.remove();
  });
});
