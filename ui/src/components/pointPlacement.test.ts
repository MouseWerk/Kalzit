import { describe, expect, it } from "vitest";
import { placeAtPoint } from "./pointPlacement";

describe("placing a context menu at a point", () => {
  const view = { width: 1440, height: 900 };
  const size = { width: 240, height: 300 };

  it("puts its top left corner 2 px from the pointer", () => {
    expect(placeAtPoint({ x: 100, y: 100 }, size, view)).toEqual({
      left: 102,
      top: 102,
      maxHeight: null,
    });
  });

  it("opens to the left with too little room on the right, upwards with too little below", () => {
    expect(placeAtPoint({ x: 1300, y: 800 }, size, view)).toEqual({
      left: 1060,
      top: 500,
      maxHeight: null,
    });
  });

  it("is as high as the window less the gaps when neither above nor below has room", () => {
    const tall = { width: 240, height: 1000 };
    expect(placeAtPoint({ x: 100, y: 450 }, tall, view)).toEqual({
      left: 102,
      top: 8,
      maxHeight: 884,
    });
  });

  it("keeps 8 px from every edge", () => {
    expect(placeAtPoint({ x: 1, y: 1 }, size, { width: 200, height: 200 }).left).toBe(8);
    const place = placeAtPoint({ x: 3, y: 3 }, size, { width: 300, height: 400 });
    expect(place.left).toBe(8);
    expect(place.top).toBe(8);
  });

  it("opens under a focused element for the keyboard, aligned to its left edge", () => {
    const box = { left: 300, top: 100, right: 700, bottom: 132 };
    expect(placeAtPoint(box, size, view, "keyboard")).toEqual({
      left: 300,
      top: 136,
      maxHeight: null,
    });
    // Near the lower edge: above the element.
    const low = { left: 300, top: 800, right: 700, bottom: 832 };
    expect(placeAtPoint(low, size, view, "keyboard").top).toBe(496);
  });

  it("opens 12 px above a finger, else below it, 12 px from the edges", () => {
    expect(placeAtPoint({ x: 100, y: 500 }, size, view, "touch")).toEqual({
      left: 100,
      top: 188,
      maxHeight: null,
    });
    expect(placeAtPoint({ x: 100, y: 200 }, size, view, "touch").top).toBe(212);
    expect(placeAtPoint({ x: 2, y: 500 }, size, { width: 360, height: 800 }, "touch").left).toBe(
      12,
    );
  });

  it("takes the larger side of a finger when the menu fits on neither, never under the finger", () => {
    const tall = { width: 240, height: 600 };
    // 400 px above the finger, 500 below in a 900 px window: below, as high as the room there.
    expect(placeAtPoint({ x: 100, y: 400 }, tall, view, "touch")).toEqual({
      left: 100,
      top: 412,
      maxHeight: 476,
    });
    // Lower in the window: above it, from the top edge to 12 px over the finger.
    expect(placeAtPoint({ x: 100, y: 550 }, tall, view, "touch")).toEqual({
      left: 100,
      top: 12,
      maxHeight: 526,
    });
  });
});
