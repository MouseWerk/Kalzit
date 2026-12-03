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
const DEFAULT_FAVICON = "/favicon.svg";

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

/** Replaces the tab icon with a square copy of the logo once it has loaded. */
function squareFavicon(link: HTMLLinkElement, href: string): void {
  const image = new Image();
  image.onload = () => {
    if (link.getAttribute("href") !== href || image.naturalWidth === 0) {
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
      link.setAttribute("href", canvas.toDataURL("image/png"));
      link.dataset.logo = href;
    } catch {
      // The logo as it is stays the icon.
    }
  };
  image.src = href;
}

function applyFavicon(brand: Brand): void {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (link === null) {
    return;
  }
  const href = withBase(brand.logoUrl ?? DEFAULT_FAVICON);
  // A square copy made from this logo is already in place.
  if (link.getAttribute("href") !== href && link.dataset.logo !== href) {
    link.setAttribute("href", href);
    delete link.dataset.logo;
    // The logo is PNG, JPEG or WebP; the browser reads its type from the answer.
    if (brand.logoUrl === null) {
      link.setAttribute("type", "image/svg+xml");
    } else {
      link.removeAttribute("type");
      squareFavicon(link, href);
    }
  }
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
