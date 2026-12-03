import { useSyncExternalStore } from "react";
import { withBase } from "../lib/basePath";
import { readPreference, writePreference } from "../lib/storage";

/**
 * The product name and logo an admin set (`appearance.product_name`, the logo upload). The name
 * fills `{product}` in every message (the window title among them) and stands in the sidebar and
 * on the sign-in page; the logo replaces the Kalzit mark there and becomes the tab's icon.
 */
export interface Brand {
  productName: string;
  /** The logo's same-origin URL, or null for the Kalzit mark. */
  logoUrl: string | null;
}

export const DEFAULT_PRODUCT_NAME = "Kalzit";
const BRAND_STORAGE_KEY = "kalzit.brand";

function stored(): Brand {
  try {
    const value = JSON.parse(readPreference(BRAND_STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    return {
      productName:
        typeof value.productName === "string" && value.productName.trim() !== ""
          ? value.productName
          : DEFAULT_PRODUCT_NAME,
      logoUrl:
        typeof value.logoUrl === "string" && value.logoUrl.startsWith("/api/branding/logo")
          ? value.logoUrl
          : null,
    };
  } catch {
    return { productName: DEFAULT_PRODUCT_NAME, logoUrl: null };
  }
}

let current: Brand = stored();
const listeners = new Set<() => void>();

/** The side of the square tab icon made from a logo, in pixels (enough for 2x and 3x screens). */
export const FAVICON_SIZE = 64;

/**
 * A logo's size centred in a square of `side`, keeping its aspect ratio: browsers squeeze a tab
 * icon into a square, so a wide or tall logo would come out stretched.
 */
export function squareFit(
  width: number,
  height: number,
  side: number,
): { x: number; y: number; width: number; height: number } {
  const scale = side / Math.max(width, height, 1);
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  return { x: Math.round((side - w) / 2), y: Math.round((side - h) / 2), width: w, height: h };
}

/**
 * The page's tab icons (index.html has an ICO and an SVG one; a proxy's page may use the old
 * "shortcut icon"); the Apple touch icon stays.
 */
function iconLinks(): HTMLLinkElement[] {
  return Array.from(
    document.querySelectorAll<HTMLLinkElement>('link[rel="icon"], link[rel="shortcut icon"]'),
  );
}

/** Remembers a tab icon's own attributes, so removing the logo brings the Kalzit icons back. */
function keepDefault(link: HTMLLinkElement): void {
  if (link.dataset.defaultHref !== undefined) {
    return;
  }
  link.dataset.defaultHref = link.getAttribute("href") ?? "";
  link.dataset.defaultType = link.getAttribute("type") ?? "";
  link.dataset.defaultSizes = link.getAttribute("sizes") ?? "";
}

function restoreDefault(link: HTMLLinkElement): void {
  link.setAttribute("href", link.dataset.defaultHref ?? "");
  for (const [name, value] of [
    ["type", link.dataset.defaultType],
    ["sizes", link.dataset.defaultSizes],
  ] as const) {
    if (value === undefined || value === "") {
      link.removeAttribute(name);
    } else {
      link.setAttribute(name, value);
    }
  }
}

/** Replaces the tab icons with a square copy of a non-square logo once it has loaded. */
function squareFavicon(links: readonly HTMLLinkElement[], href: string): void {
  const image = new Image();
  image.onload = () => {
    const still = links.filter((link) => link.dataset.logo === href);
    if (still.length === 0 || image.naturalWidth === 0) {
      return;
    }
    if (image.naturalWidth === image.naturalHeight) {
      return;
    }
    try {
      const canvas = document.createElement("canvas");
      canvas.width = FAVICON_SIZE;
      canvas.height = FAVICON_SIZE;
      const context = canvas.getContext("2d");
      if (context === null) {
        return;
      }
      const fit = squareFit(image.naturalWidth, image.naturalHeight, FAVICON_SIZE);
      context.drawImage(image, fit.x, fit.y, fit.width, fit.height);
      const square = canvas.toDataURL("image/png");
      for (const link of still) {
        link.setAttribute("href", square);
      }
    } catch {
      // The logo as it is stays the icon.
    }
  };
  image.src = href;
}

/**
 * The logo as every tab icon (a browser picks one of several, so one left as the Kalzit mark
 * would win), or the page's own icons again without a logo. Before, only the first icon (the
 * ICO) changed, and it turned into the SVG even without a logo.
 */
function applyFavicon(brand: Brand): void {
  const links = iconLinks();
  for (const link of links) {
    keepDefault(link);
  }
  if (brand.logoUrl === null) {
    for (const link of links) {
      if (link.dataset.logo !== undefined) {
        delete link.dataset.logo;
        restoreDefault(link);
      }
    }
    return;
  }
  const href = withBase(brand.logoUrl);
  const changed = links.filter((link) => link.dataset.logo !== href);
  if (changed.length === 0) {
    return;
  }
  for (const link of changed) {
    link.dataset.logo = href;
    link.setAttribute("href", href);
    // The logo is PNG, JPEG or WebP at any size; the browser reads its type from the answer.
    link.removeAttribute("type");
    link.removeAttribute("sizes");
  }
  squareFavicon(changed, href);
}

applyFavicon(current);

export function getBrand(): Brand {
  return current;
}

export function setBrand(next: Brand): void {
  if (next.productName === current.productName && next.logoUrl === current.logoUrl) {
    return;
  }
  current = next;
  writePreference(BRAND_STORAGE_KEY, JSON.stringify(next));
  applyFavicon(next);
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeBrand(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useBrand(): Brand {
  return useSyncExternalStore(subscribeBrand, getBrand, getBrand);
}

/** The logo's URL for a hash: it changes with every new image, so caches never show an old one. */
export function logoUrlFor(sha256: string): string {
  return `/api/branding/logo?v=${encodeURIComponent(sha256.slice(0, 16))}`;
}
