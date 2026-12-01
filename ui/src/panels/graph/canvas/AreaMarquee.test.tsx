import { act, fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AreaMarquee } from "./AreaMarquee";

const at = (event: { clientX: number; clientY: number }) => [event.clientX, event.clientY] as const;

function marquee(tool: "rect" | "lasso" = "rect") {
  const onFinish = vi.fn();
  const onStart = vi.fn();
  const view = render(
    <AreaMarquee
      tool={tool}
      keyRect={null}
      corner={null}
      pointOf={at}
      onStart={onStart}
      onFinish={onFinish}
    />,
  );
  const svg = view.container.querySelector("svg") as SVGSVGElement;
  // A canvas of 400 x 300 px at the window's origin.
  svg.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
  const frames = () => view.container.querySelectorAll(".graph__area").length;
  const drag = (to: [number, number]) => {
    fireEvent.pointerDown(svg, { button: 0, pointerId: 1, clientX: 10, clientY: 20 });
    fireEvent.pointerMove(svg, { pointerId: 1, clientX: to[0], clientY: to[1] });
  };
  return { svg, frames, drag, onFinish, onStart };
}

describe("AreaMarquee", () => {
  it("draws the frame while dragging and removes it when the button is released", () => {
    const m = marquee();
    m.drag([120, 90]);
    expect(m.frames()).toBe(1);
    expect(m.onStart).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(m.svg, { pointerId: 1, clientX: 120, clientY: 90 });
    expect(m.frames()).toBe(0);
    expect(m.onFinish).toHaveBeenCalledWith(
      { kind: "rect", from: [10, 20], to: [120, 90] },
      "replace",
    );
    // A pointer move that arrives after the release does not bring the frame back.
    fireEvent.pointerMove(m.svg, { pointerId: 1, clientX: 200, clientY: 200 });
    expect(m.frames()).toBe(0);
  });

  it("keeps the frame inside the canvas when the pointer leaves it", () => {
    const m = marquee();
    m.drag([900, -50]);
    const rect = m.svg.querySelector("rect") as SVGRectElement;
    expect(rect.getAttribute("x")).toBe("10");
    expect(rect.getAttribute("y")).toBe("0");
    expect(rect.getAttribute("width")).toBe("390");
    expect(rect.getAttribute("height")).toBe("20");
    fireEvent.pointerUp(m.svg, { pointerId: 1, clientX: 900, clientY: -50 });
    expect(m.frames()).toBe(0);
  });

  it("ends without selecting on Escape, a cancelled pointer, a lost capture and a lost focus", () => {
    const m = marquee();
    m.drag([120, 90]);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(m.frames()).toBe(0);

    m.drag([120, 90]);
    fireEvent.pointerCancel(m.svg, { pointerId: 1 });
    expect(m.frames()).toBe(0);

    m.drag([120, 90]);
    fireEvent(
      m.svg,
      Object.assign(new Event("lostpointercapture", { bubbles: true }), { pointerId: 1 }),
    );
    expect(m.frames()).toBe(0);

    m.drag([120, 90]);
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(m.frames()).toBe(0);
    expect(m.onFinish).not.toHaveBeenCalled();
  });

  it("ends without selecting when the pointer leaves without a capture, and goes on with one", () => {
    const m = marquee();
    m.svg.hasPointerCapture = () => false;
    m.drag([120, 90]);
    fireEvent.pointerLeave(m.svg, { pointerId: 1, clientX: 450, clientY: 90 });
    expect(m.frames()).toBe(0);
    // The release outside arrives nowhere; a later move brings no frame back.
    fireEvent.pointerMove(m.svg, { pointerId: 1, clientX: 100, clientY: 100 });
    expect(m.frames()).toBe(0);

    m.svg.hasPointerCapture = () => true;
    m.drag([120, 90]);
    fireEvent.pointerLeave(m.svg, { pointerId: 1, clientX: 450, clientY: 90 });
    expect(m.frames()).toBe(1);
    fireEvent.pointerUp(m.svg, { pointerId: 1, clientX: 450, clientY: 90 });
    expect(m.frames()).toBe(0);
    expect(m.onFinish).toHaveBeenCalledTimes(1);
  });

  it("removes the lasso when it is released", () => {
    const m = marquee("lasso");
    m.drag([60, 60]);
    fireEvent.pointerMove(m.svg, { pointerId: 1, clientX: 90, clientY: 30 });
    expect(m.frames()).toBe(1);
    fireEvent.pointerUp(m.svg, { pointerId: 1, clientX: 90, clientY: 30, shiftKey: true });
    expect(m.frames()).toBe(0);
    expect(m.onFinish).toHaveBeenCalledWith(expect.objectContaining({ kind: "lasso" }), "add");
  });
});
