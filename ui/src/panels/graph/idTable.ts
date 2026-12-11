/**
 * Positions by id for the graph model (model.ts), which looks up both ends of up to 500,000
 * edges among up to 100,000 node ids. In V8 a lookup by a string the page has not hashed before
 * (every id of a fresh result) costs far more than the lookup itself; 1,000,000 of them took
 * most of the model's time.
 *
 * Most sources number their nodes: Memgraph and Neo4j's legacy ids are numbers ("42"), Neo4j's
 * element ids end in one ("4:<database>:42"). Ids that are one shared prefix and a number in
 * its plain form (digits, no leading zero) are kept in an array by that number, which reading a
 * few characters finds without hashing. Every other id is kept by its text, in a table without
 * a prototype (a little faster than a Map for such ids); that table compares ids as text, as a
 * Map of strings does. An id finds the same position either
 * way: the plain form of a number is unique, so two ids of that form are equal exactly when
 * their numbers are. `get` and `set` choose the place by the same rule, so an id is always looked
 * for where it was kept.
 */

/** Numbers up to nine digits: exact, and the array stays small (see `numberedSize`). */
const MAX_DIGITS = 9;

/** The prefix of a numbered id: everything before its trailing digits; null without any. */
export function numberPrefix(id: string): string | null {
  let end = id.length;
  while (end > 0) {
    const c = id.charCodeAt(end - 1);
    if (c < 48 || c > 57) break;
    end--;
  }
  return end === id.length ? null : id.slice(0, end);
}

/** The number of `prefix` + number in its plain form; -1 for any other id. */
export function idNumber(id: unknown, prefix: string): number {
  if (typeof id !== "string") return -1;
  const start = prefix.length;
  const digits = id.length - start;
  if (digits < 1 || digits > MAX_DIGITS || !id.startsWith(prefix)) return -1;
  // "042" is another id than "42".
  if (digits > 1 && id.charCodeAt(start) === 48) return -1;
  let value = 0;
  for (let i = start; i < id.length; i++) {
    const c = id.charCodeAt(i) - 48;
    if (c < 0 || c > 9) return -1;
    value = value * 10 + c;
  }
  return value;
}

/**
 * How large the array of numbered ids may be for `count` ids: sparse numbers (ids picked from a
 * large database) are kept by their text instead.
 */
function numberedSize(count: number): number {
  return 4 * count + 1_024;
}

export class IdTable {
  private readonly named: Record<string, number | undefined> = Object.create(null);
  private readonly prefix: string;
  /** By number: position + 1, 0 for none; null when the ids are not numbered this way. */
  private readonly numbered: Int32Array | null;

  /** `ids`: the ids that will be kept (all of them, before any is set). */
  constructor(ids: readonly string[]) {
    const first = ids[0];
    const prefix = typeof first === "string" ? numberPrefix(first) : null;
    this.prefix = prefix ?? "";
    let top = -1;
    if (prefix !== null) {
      for (const id of ids) top = Math.max(top, idNumber(id, prefix));
    }
    this.numbered =
      prefix !== null && top >= 0 && top < numberedSize(ids.length)
        ? new Int32Array(top + 1)
        : null;
  }

  get(id: string): number | undefined {
    if (this.numbered !== null) {
      const n = idNumber(id, this.prefix);
      if (n >= 0 && n < this.numbered.length) {
        const at = this.numbered[n] as number;
        return at === 0 ? undefined : at - 1;
      }
    }
    return this.named[id];
  }

  set(id: string, at: number): void {
    if (this.numbered !== null) {
      const n = idNumber(id, this.prefix);
      if (n >= 0 && n < this.numbered.length) {
        this.numbered[n] = at + 1;
        return;
      }
    }
    this.named[id] = at;
  }
}
