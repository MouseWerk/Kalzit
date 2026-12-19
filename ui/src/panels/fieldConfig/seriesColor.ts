import { luminance } from "./contrast";
import {
  type ColorScheme,
  type ColorValue,
  type FieldOptions,
  type HexColor,
  isHexColor,
  type ThresholdStep,
  type Tone,
  toneClass,
} from "./fieldConfig";
import "../panels.css";

/**
 * The colour of a series or a value as every panel draws it: a class (`viz.css`, `panels.css`)
 * and, for a free colour the user picked, the colour itself. A free colour takes the class
 * `series-free`, which reads the colour from `--free-color` on the drawn element or one around
 * it (`freeColorVars`, set through the CSSOM by `FreeColor.tsx`).
 */
export interface ColorLook {
  /** A tone, a palette entry, a ramp step, a monochrome class, or `series-free`. */
  colorClass: string;
  /** The free colour (`#rrggbb`) for `series-free`; else null. */
  freeColor: HexColor | null;
}

export const MONO_CLASS = "series-mono";
export const MONO_COMPARE_CLASS = "series-mono-compare";
export const FREE_CLASS = "series-free";

/** The ramps of the colour schemes, each in five steps (`--ramp-<name>-1` to `-5`). */
export const RAMPS = { greenYellowRed: "gyr", blues: "blues", grays: "grays" } as const;
export const RAMP_STEPS = 5;

/** The ramp step classes, for the canvas probes. */
export const RAMP_CLASSES = Object.values(RAMPS).flatMap((name) =>
  Array.from({ length: RAMP_STEPS }, (_, i) => `ramp-${name}-${i + 1}`),
);

/** Series `index` of `count` spread evenly along a ramp, first and last at its ends. */
export function rampClass(scheme: keyof typeof RAMPS, index: number, count: number): string {
  const step = count <= 1 ? 1 : Math.round((index * (RAMP_STEPS - 1)) / (count - 1)) + 1;
  return `ramp-${RAMPS[scheme]}-${step}`;
}

function isRamp(scheme: ColorScheme | undefined): scheme is keyof typeof RAMPS {
  return scheme !== undefined && Object.hasOwn(RAMPS, scheme);
}

/**
 * A stored colour as drawn: a free colour as itself, a tone by its class, none as the palette
 * entry for the index.
 */
export function colorLook(color: ColorValue | undefined, index = 0): ColorLook {
  return isHexColor(color)
    ? { colorClass: FREE_CLASS, freeColor: color }
    : { colorClass: toneClass(color, index), freeColor: null };
}

/** A threshold step's colour: its free colour where it has one, else its tone. */
export function stepColor(step: ThresholdStep): ColorLook {
  return colorLook(step.color ?? step.tone);
}

/**
 * The colour of one series, the one place it is decided: a colour of the series' own wins
 * (a tone or a free colour), then the scheme: the threshold scheme takes the base step's colour
 * (and the line follows the steps), one colour, a ramp step; then the monochrome look or the
 * palette. The editor clears the panel's colour when it picks a scheme that does not use it, so
 * a colour set here is the series' own or the one colour of the "single" scheme.
 */
export function seriesColor(
  options: FieldOptions,
  index: number,
  count: number,
  mono: boolean,
): ColorLook {
  if (options.color !== undefined) {
    return colorLook(options.color);
  }
  const scheme = options.colorScheme;
  const base = scheme === "thresholds" ? options.thresholds?.steps[0] : undefined;
  if (base !== undefined) {
    return stepColor(base);
  }
  if (scheme === "single") {
    return { colorClass: toneClass("chart-1"), freeColor: null };
  }
  if (isRamp(scheme)) {
    return { colorClass: rampClass(scheme, index, count), freeColor: null };
  }
  if (options.comparison === true) {
    return { colorClass: MONO_COMPARE_CLASS, freeColor: null };
  }
  return { colorClass: mono ? MONO_CLASS : toneClass(undefined, index), freeColor: null };
}

/**
 * Whether a panel that colours each value (the bar chart) takes the threshold steps: the scheme
 * "thresholds", or no scheme at all while thresholds are set, as such panels were drawn before
 * the choice existed. Any other stored scheme keeps the series' colour.
 */
export function colorsByThresholds(options: FieldOptions): boolean {
  return (
    options.colorScheme === "thresholds" ||
    (options.colorScheme === undefined && options.thresholds !== undefined)
  );
}

/** What `displayValue` says about a value's colour. */
type ValueTone = { tone: Tone | undefined; color?: HexColor | undefined } | undefined;

/**
 * The colour its mapping or its threshold step gives a value (a free colour of the step
 * included), or undefined when neither gives one.
 */
export function displayColor(display: ValueTone): ColorLook | undefined {
  if (display?.color !== undefined) {
    return { colorClass: FREE_CLASS, freeColor: display.color };
  }
  return display?.tone === undefined ? undefined : colorLook(display.tone);
}

/** The colour of one value: from its mapping or threshold step, else its series' or item's. */
export function valueColor(display: ValueTone, fallback: ColorLook): ColorLook {
  return displayColor(display) ?? fallback;
}

/** Share of the free colour in its tint (a stat's background, a table cell), as two hex digits. */
const TINT_ALPHA = "38";

/**
 * The custom properties a free colour needs where it is drawn: the colour, its tint (the colour
 * itself, translucent over the surface), and the text on a fill of it, black or white from the
 * tokens, whichever stands out more. Empty for every other colour.
 */
export function freeColorVars(freeColor: string | null | undefined): Record<string, string> {
  if (freeColor === null || freeColor === undefined || !isHexColor(freeColor)) {
    return {};
  }
  // WCAG contrast of white text (luminance 1) and of black text (0) on the colour.
  const light = luminance(freeColor) ?? 0;
  const whiteText = 1.05 / (light + 0.05);
  const blackText = (light + 0.05) / 0.05;
  return {
    "--free-color": freeColor,
    "--free-bg": `${freeColor}${TINT_ALPHA}`,
    "--free-on": whiteText > blackText ? "var(--free-on-dark)" : "var(--free-on-light)",
  };
}
