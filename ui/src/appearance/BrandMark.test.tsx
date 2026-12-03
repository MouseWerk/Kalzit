import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrandMark, LogoImage } from "./BrandMark";
import { setBrand } from "./brand";
import { measureTone } from "./logoTone";

vi.mock("./logoTone", async (original) => ({
  ...(await original<typeof import("./logoTone")>()),
  measureTone: vi.fn(() => null),
}));

afterEach(() => {
  act(() => setBrand({ productName: "Kalzit", logoUrl: null }));
  vi.mocked(measureTone).mockReset();
});

describe("the brand mark", () => {
  it("shows the Kalzit mark without a logo", () => {
    const { container } = render(<BrandMark />);
    expect(container.querySelector("svg")).not.toBeNull();
    expect(container.querySelector("img")).toBeNull();
  });

  it("shows the uploaded logo, and the Kalzit mark again when it cannot be loaded", () => {
    act(() =>
      setBrand({ productName: "Kalzit", logoUrl: "/api/branding/logo?v=0123456789abcdef" }),
    );
    const { container } = render(<BrandMark />);
    const image = container.querySelector("img");
    expect(image?.getAttribute("src")).toBe("/api/branding/logo?v=0123456789abcdef");
    // A broken image would show the browser's own placeholder in the tile.
    fireEvent.error(image as HTMLImageElement);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
    // A new logo gets its own chance.
    act(() =>
      setBrand({ productName: "Kalzit", logoUrl: "/api/branding/logo?v=fedcba9876543210" }),
    );
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      "/api/branding/logo?v=fedcba9876543210",
    );
  });
});

describe("a logo on its tile", () => {
  it("is marked with its tone once loaded, so a vanishing mark gets a plate", () => {
    vi.mocked(measureTone).mockReturnValue("dark");
    const { container, rerender } = render(<LogoImage src="/a.png" alt="" />);
    const image = container.querySelector("img") as HTMLImageElement;
    expect(image.className).toBe("brand-mark__img");
    expect(image.hasAttribute("data-tone")).toBe(false);
    fireEvent.load(image);
    expect(image.getAttribute("data-tone")).toBe("dark");
    // Another image keeps no tone of the one before until it has loaded itself.
    rerender(<LogoImage src="/b.png" alt="" />);
    expect(image.hasAttribute("data-tone")).toBe(false);
    vi.mocked(measureTone).mockReturnValue(null);
    fireEvent.load(image);
    expect(image.hasAttribute("data-tone")).toBe(false);
  });
});
