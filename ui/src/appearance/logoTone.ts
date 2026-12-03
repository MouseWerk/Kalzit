import { contrast, DARK_SURFACE_LUMINANCE, LIGHT_SURFACE_LUMINANCE } from "./contrast";

/**
 * How an uploaded logo reads on the tile it stands on. A logo with see-through parts shows the
 * tile through them: a near-black mark vanishes on a dark tile and a near-white one on a light
 * tile. Such a logo gets a plate of the other scheme behind it (appearance.css, `data-tone`).
 *
 * - `dark`: its visible pixels are too dark for a dark tile.
 * - `light`: too light for a light tile.
 * - `opaque`: it brings its own background; the tile never shows through.
 * - `mixed`: it reads on both.
 */
export type LogoTone = "dark" | "light" | "opaque" | "mixed";

/** Below this contrast against the darkest dark or the lightest light surface, a mark vanishes. */
export const MIN_LOGO_CONTRAST = 1.5;
/** Pixels at most this opaque count as see-through (0-255). */
const SEE_THROUGH_ALPHA = 128;
/** A logo with fewer see-through pixels than this share brings its own background. */
const MIN_SEE_THROUGH_SHARE = 0.01;
/** The side of the square a logo is sampled at: enough for its overall tone, cheap to read. */
export const SAMPLE_SIZE = 32;

function linear(byte: number): number {
  const c = byte / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** The tone of RGBA pixels (as `ImageData.data` holds them). */
export function toneOf(pixels: ArrayLike<number>): LogoTone {
  const count = Math.floor(pixels.length / 4);
  let seeThrough = 0;
  let weight = 0;
  let sum = 0;
  for (let i = 0; i < count * 4; i += 4) {
    const alpha = pixels[i + 3] ?? 0;
    if (alpha <= SEE_THROUGH_ALPHA) {
      seeThrough += 1;
    }
    if (alpha === 0) {
      continue;
    }
    const a = alpha / 255;
    const luminance =
      0.2126 * linear(pixels[i] ?? 0) +
      0.7152 * linear(pixels[i + 1] ?? 0) +
      0.0722 * linear(pixels[i + 2] ?? 0);
    sum += a * luminance;
    weight += a;
  }
  if (count === 0 || weight === 0) {
    return "mixed";
  }
  if (seeThrough / count < MIN_SEE_THROUGH_SHARE) {
    return "opaque";
  }
  const luminance = sum / weight;
  if (contrast(luminance, DARK_SURFACE_LUMINANCE) < MIN_LOGO_CONTRAST) {
    return "dark";
  }
  if (contrast(luminance, LIGHT_SURFACE_LUMINANCE) < MIN_LOGO_CONTRAST) {
    return "light";
  }
  return "mixed";
}

const tones = new Map<string, LogoTone | null>();

/**
 * The tone of a loaded logo, read from a small copy of it; null when the browser cannot tell
 * (no canvas, or an image it may not read). Remembered per URL: the URL changes with the image.
 */
export function measureTone(image: HTMLImageElement): LogoTone | null {
  const key = image.currentSrc || image.src;
  const known = tones.get(key);
  if (known !== undefined) {
    return known;
  }
  let tone: LogoTone | null = null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = SAMPLE_SIZE;
    canvas.height = SAMPLE_SIZE;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (context !== null && image.naturalWidth > 0 && image.naturalHeight > 0) {
      // A large logo shrinks to the sample through all its pixels, not a few picked ones.
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.drawImage(image, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
      tone = toneOf(context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data);
    }
  } catch {
    tone = null;
  }
  tones.set(key, tone);
  return tone;
}
