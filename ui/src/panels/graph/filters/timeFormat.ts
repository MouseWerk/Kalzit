import { fromWall } from "../../../lib/zonedTime";

/**
 * "Als Zeit lesen" (board Graph084, frames 2, 7 and 25): a time that stands in the data as a
 * number or as text other than ISO 8601, read with a format the person picks. A format is either
 * a count since 1970 (`unixSeconds`, `unixMillis`) or a pattern of the parts `YYYY`, `MM`, `DD`,
 * `HH`, `mm`, `ss` with the separators `.`, `/`, `-`, `:`, `,`, `T` and spaces, such as
 * `DD.MM.YYYY` or `MM/DD/YYYY HH:mm`. Text is read on the wall clock of the account's time
 * zone, as ISO dates without a zone are. The server checks the same grammar
 * (`server/src/dashboards/graph_timebar.rs`, `check_time_format`).
 */

export const EPOCH_FORMATS = ["unixSeconds", "unixMillis"] as const;

/** The patterns offered by name; any other pattern of the grammar may be typed. */
export const TEXT_FORMATS = [
  "DD.MM.YYYY",
  "DD.MM.YYYY HH:mm",
  "DD/MM/YYYY",
  "MM/DD/YYYY",
  "MM/DD/YYYY HH:mm",
  "YYYY/MM/DD",
  "DD-MM-YYYY",
  "YYYYMMDD",
] as const;

/** The longest pattern kept (`MAX_TIME_FORMAT_CHARS` on the server). */
export const MAX_TIME_FORMAT_CHARS = 32;

type Part = "YYYY" | "MM" | "DD" | "HH" | "mm" | "ss";
const PARTS: readonly Part[] = ["YYYY", "MM", "DD", "HH", "mm", "ss"];
const SEPARATORS = new Set([".", "/", "-", ":", ",", "T", " "]);

type Piece = { part: Part } | { text: string };

/** The pieces of a pattern, or null where it is none of the grammar. */
function piecesOf(format: string): Piece[] | null {
  if (format.length === 0 || format.length > MAX_TIME_FORMAT_CHARS) return null;
  const pieces: Piece[] = [];
  const seen = new Set<Part>();
  let i = 0;
  while (i < format.length) {
    const part = PARTS.find((p) => format.startsWith(p, i));
    if (part !== undefined) {
      if (seen.has(part)) return null;
      seen.add(part);
      pieces.push({ part });
      i += part.length;
      continue;
    }
    const char = format[i] as string;
    if (!SEPARATORS.has(char)) return null;
    pieces.push({ text: char });
    i++;
  }
  // A date at least; minutes only with hours, seconds only with minutes.
  if (!seen.has("YYYY") || !seen.has("MM") || !seen.has("DD")) return null;
  if (seen.has("mm") && !seen.has("HH")) return null;
  if (seen.has("ss") && !seen.has("mm")) return null;
  return pieces;
}

/** Whether a format is one the bar reads: a count since 1970 or a pattern of the grammar. */
export function validTimeFormat(format: unknown): format is string {
  if (typeof format !== "string") return false;
  return (EPOCH_FORMATS as readonly string[]).includes(format) || piecesOf(format) !== null;
}

/** A pattern as a regular expression with one group per part, in the order of `parts`. */
function compile(pieces: Piece[]): { pattern: RegExp; parts: Part[] } {
  const parts: Part[] = [];
  let source = "^";
  pieces.forEach((piece, index) => {
    if ("text" in piece) {
      source += piece.text === " " ? "\\s+" : `\\${piece.text}`;
      return;
    }
    parts.push(piece.part);
    if (piece.part === "YYYY") {
      source += "(\\d{4})";
      return;
    }
    // Next to another part without a separator a part has its two digits; otherwise one will do.
    const before = pieces[index - 1];
    const after = pieces[index + 1];
    const tight =
      (before !== undefined && "part" in before) || (after !== undefined && "part" in after);
    source += tight ? "(\\d{2})" : "(\\d{1,2})";
  });
  return { pattern: new RegExp(`${source}$`), parts };
}

const compiled = new Map<string, { pattern: RegExp; parts: Part[] } | null>();

function compiledOf(format: string) {
  let found = compiled.get(format);
  if (found === undefined) {
    const pieces = piecesOf(format);
    found = pieces === null ? null : compile(pieces);
    compiled.set(format, found);
  }
  return found;
}

/** The number a value holds, also as text or as a typed number; null for anything else. */
function numberIn(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(value)) return Number(value);
  if (typeof value === "object" && value !== null && "$type" in value && "value" in value) {
    const inner = (value as { value: unknown }).value;
    return typeof inner === "string" || typeof inner === "number" ? numberIn(inner) : null;
  }
  return null;
}

/** Whether a day exists: no 31 April, no 29 February outside a leap year. */
function realDay(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const last = new Date(Date.UTC(2000, month, 0)).getUTCDate();
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return day <= (leap ? 29 : 28);
  }
  return day <= last;
}

/**
 * A value read with a format, in Unix ms; null where it is no time in that format (text that
 * does not fit, a day that does not exist, a number for a pattern).
 */
export function readTimeAs(value: unknown, format: string): number | null {
  if (format === "unixSeconds" || format === "unixMillis") {
    const n = numberIn(value);
    if (n === null) return null;
    const ms = format === "unixSeconds" ? n * 1000 : n;
    // Within what a date can hold (about 275,000 years either way).
    return Math.abs(ms) <= 8.64e15 ? Math.floor(ms) : null;
  }
  if (typeof value !== "string") return null;
  const found = compiledOf(format);
  if (found === null) return null;
  const match = found.pattern.exec(value.trim());
  if (match === null) return null;
  const got: Partial<Record<Part, number>> = {};
  found.parts.forEach((part, i) => {
    got[part] = Number(match[i + 1]);
  });
  const year = got.YYYY ?? 0;
  const month = got.MM ?? 0;
  const day = got.DD ?? 0;
  const hour = got.HH ?? 0;
  const minute = got.mm ?? 0;
  const second = got.ss ?? 0;
  if (!realDay(year, month, day) || hour > 23 || minute > 59 || second > 59) return null;
  return fromWall({ year, month, day, hour, minute, second, millisecond: 0 });
}
