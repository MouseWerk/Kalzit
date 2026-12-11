import { describe, expect, it } from "vitest";
import { IdTable, idNumber, numberPrefix } from "./idTable";

/** A small seeded random source, so a failure repeats. */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return state / 4294967296;
  };
}

describe("idTable", () => {
  it("reads the prefix and the number of an id", () => {
    expect(numberPrefix("n42")).toBe("n");
    expect(numberPrefix("42")).toBe("");
    expect(numberPrefix("4:6f2d:42")).toBe("4:6f2d:");
    expect(numberPrefix("abc")).toBeNull();
    expect(numberPrefix("")).toBeNull();
    expect(idNumber("n42", "n")).toBe(42);
    expect(idNumber("n0", "n")).toBe(0);
    expect(idNumber("42", "")).toBe(42);
    expect(idNumber("4:6f2d:42", "4:6f2d:")).toBe(42);
  });

  it("takes only a number in its plain form after the same prefix", () => {
    // "n042" and "n42" are different ids and may not share a place.
    expect(idNumber("n042", "n")).toBe(-1);
    expect(idNumber("n00", "n")).toBe(-1);
    expect(idNumber("n", "n")).toBe(-1);
    expect(idNumber("m42", "n")).toBe(-1);
    expect(idNumber("n4x2", "n")).toBe(-1);
    expect(idNumber("n-1", "n")).toBe(-1);
    expect(idNumber("n1.5", "n")).toBe(-1);
    expect(idNumber("n１", "n")).toBe(-1);
    expect(idNumber("n1234567890", "n")).toBe(-1);
    expect(idNumber(42, "")).toBe(-1);
    expect(idNumber(undefined, "")).toBe(-1);
  });

  it("finds what a Map finds, for numbered, mixed and sparse ids", () => {
    const next = random(7);
    const kinds: (() => string)[] = [
      () => `n${Math.floor(next() * 2_000)}`,
      () => `n0${Math.floor(next() * 50)}`,
      () => `${Math.floor(next() * 2_000)}`,
      () => `4:db:${Math.floor(next() * 2_000)}`,
      () => `n${Math.floor(next() * 1e9)}`,
      () => `x${Math.floor(next() * 100)}y`,
      () =>
        ["", "n", "__proto__", "constructor", "toString", "0"][Math.floor(next() * 6)] as string,
    ];
    for (let round = 0; round < 40; round++) {
      // Each round mostly one kind of id (what the table is chosen by), with others mixed in.
      const main = kinds[round % kinds.length] as () => string;
      const make = () =>
        next() < 0.85 ? main() : (kinds[Math.floor(next() * kinds.length)] as () => string)();
      const ids = Array.from({ length: 1 + Math.floor(next() * 600) }, make);
      const table = new IdTable(ids);
      const map = new Map<string, number>();
      ids.forEach((id, i) => {
        if (next() < 0.8) {
          table.set(id, i);
          map.set(id, i);
        }
      });
      const probes = [...ids, ...Array.from({ length: 400 }, make)];
      for (const id of probes) expect(table.get(id), id).toBe(map.get(id));
    }
  });

  it("keeps the newest position of an id set twice", () => {
    const table = new IdTable(["n1", "n2", "n1"]);
    table.set("n1", 0);
    table.set("n2", 1);
    table.set("n1", 2);
    expect(table.get("n1")).toBe(2);
    expect(table.get("n2")).toBe(1);
    expect(table.get("n3")).toBeUndefined();
    expect(new IdTable([]).get("n1")).toBeUndefined();
  });
});
