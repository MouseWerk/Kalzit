import { describe, expect, it } from "vitest";
import { keepInView } from "./keepInView";

/** A list of `height` px showing `content` px, scrolled to `scrollTop`, at the top of the page. */
function list(height: number, content: number, scrollTop = 0): HTMLElement {
  const element = document.createElement("ul");
  Object.defineProperty(element, "clientHeight", { value: height });
  Object.defineProperty(element, "scrollHeight", { value: content });
  element.scrollTop = scrollTop;
  element.getBoundingClientRect = () => new DOMRect(0, 100, 200, height);
  return element;
}

/** An item `top` px below the page's top, 24 px high. */
function item(top: number): HTMLElement {
  const element = document.createElement("li");
  element.getBoundingClientRect = () => new DOMRect(0, top, 200, 24);
  return element;
}

describe("keepInView", () => {
  it("scrolls the list down to an item below its visible part", () => {
    const box = list(300, 900);
    keepInView(box, item(500));
    // The item ends at 524, the list at 400: 124 px further down.
    expect(box.scrollTop).toBe(124);
  });

  it("scrolls the list up to an item above its visible part", () => {
    const box = list(300, 900, 200);
    keepInView(box, item(60));
    expect(box.scrollTop).toBe(160);
  });

  it("leaves the list alone when the item is visible or nothing scrolls", () => {
    const visible = list(300, 900, 50);
    keepInView(visible, item(200));
    expect(visible.scrollTop).toBe(50);

    const short = list(300, 300);
    keepInView(short, item(500));
    expect(short.scrollTop).toBe(0);
  });
});
