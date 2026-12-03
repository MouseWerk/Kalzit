import { afterEach, describe, expect, it } from "vitest";
import { FAVICON_SIZE, setBrand, squareFit } from "./brand";

describe("the tab icon made from a logo", () => {
  it("keeps a wide or tall logo's aspect ratio, centred in the square", () => {
    expect(squareFit(1200, 200, FAVICON_SIZE)).toEqual({ x: 0, y: 27, width: 64, height: 11 });
    expect(squareFit(200, 1200, FAVICON_SIZE)).toEqual({ x: 27, y: 0, width: 11, height: 64 });
  });

  it("scales a tiny or a huge logo to the square", () => {
    expect(squareFit(16, 16, FAVICON_SIZE)).toEqual({ x: 0, y: 0, width: 64, height: 64 });
    expect(squareFit(4000, 4000, FAVICON_SIZE)).toEqual({ x: 0, y: 0, width: 64, height: 64 });
  });

  it("never draws a side of zero", () => {
    expect(squareFit(5000, 1, FAVICON_SIZE).height).toBe(1);
    expect(squareFit(0, 0, FAVICON_SIZE).width).toBeGreaterThan(0);
  });
});

describe("the tab icons", () => {
  afterEach(() => {
    setBrand({ productName: "Kalzit", logoUrl: null });
    for (const link of document.querySelectorAll('link[rel="icon"]')) link.remove();
  });

  /** The two icons of index.html: an ICO first, then the SVG. */
  function addIcons(): HTMLLinkElement[] {
    const ico = document.createElement("link");
    ico.rel = "icon";
    ico.setAttribute("href", "/favicon.ico");
    ico.setAttribute("sizes", "32x32");
    const svg = document.createElement("link");
    svg.rel = "icon";
    svg.setAttribute("type", "image/svg+xml");
    svg.setAttribute("href", "/favicon.svg");
    document.head.append(ico, svg);
    return [ico, svg];
  }

  it("all become the logo, so the browser cannot pick the Kalzit mark beside it", () => {
    const [ico, svg] = addIcons();
    setBrand({ productName: "Kalzit", logoUrl: "/api/branding/logo?v=0123456789abcdef" });
    for (const link of [ico, svg]) {
      expect(link?.getAttribute("href")).toBe("/api/branding/logo?v=0123456789abcdef");
      expect(link?.hasAttribute("type")).toBe(false);
      expect(link?.hasAttribute("sizes")).toBe(false);
    }
  });

  it("come back as they were when the logo is removed", () => {
    const [ico, svg] = addIcons();
    setBrand({ productName: "Kalzit", logoUrl: "/api/branding/logo?v=0123456789abcdef" });
    setBrand({ productName: "Kalzit", logoUrl: null });
    expect(ico?.getAttribute("href")).toBe("/favicon.ico");
    expect(ico?.getAttribute("sizes")).toBe("32x32");
    expect(ico?.hasAttribute("type")).toBe(false);
    expect(svg?.getAttribute("href")).toBe("/favicon.svg");
    expect(svg?.getAttribute("type")).toBe("image/svg+xml");
  });

  it("include an old-style shortcut icon", () => {
    const shortcut = document.createElement("link");
    shortcut.rel = "shortcut icon";
    shortcut.setAttribute("href", "/favicon.ico");
    document.head.append(shortcut);
    try {
      setBrand({ productName: "Kalzit", logoUrl: "/api/branding/logo?v=0123456789abcdef" });
      expect(shortcut.getAttribute("href")).toBe("/api/branding/logo?v=0123456789abcdef");
      setBrand({ productName: "Kalzit", logoUrl: null });
      expect(shortcut.getAttribute("href")).toBe("/favicon.ico");
    } finally {
      shortcut.remove();
    }
  });

  it("stay as they are without a logo", () => {
    const [ico, svg] = addIcons();
    setBrand({ productName: "Other", logoUrl: null });
    expect(ico?.getAttribute("href")).toBe("/favicon.ico");
    expect(svg?.getAttribute("href")).toBe("/favicon.svg");
  });
});
