import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BABEL_OBJECT_SPREAD, NATIVE_OBJECT_SPREAD, withNativeSpread } from "./sigmaSpread";

const DIST = join(import.meta.dirname, "..", "..", "..", "..", "node_modules", "sigma", "dist");

/** Babel's helpers around `_objectSpread2`, as Sigma's file defines them. */
const BABEL_HELPERS = `
function _toPrimitive(t, r) {
  if ("object" != typeof t || !t) return t;
  var e = t[Symbol.toPrimitive];
  if (void 0 !== e) {
    var i = e.call(t, r || "default");
    if ("object" != typeof i) return i;
    throw new TypeError("@@toPrimitive must return a primitive value.");
  }
  return ("string" === r ? String : Number)(t);
}
function _toPropertyKey(t) {
  var i = _toPrimitive(t, "string");
  return "symbol" == typeof i ? i : i + "";
}
function _defineProperty(e, r, t) {
  return (r = _toPropertyKey(r)) in e ? Object.defineProperty(e, r, {
    value: t, enumerable: !0, configurable: !0, writable: !0
  }) : e[r] = t, e;
}
function ownKeys(e, r) {
  var t = Object.keys(e);
  if (Object.getOwnPropertySymbols) {
    var o = Object.getOwnPropertySymbols(e);
    r && (o = o.filter(function (r) {
      return Object.getOwnPropertyDescriptor(e, r).enumerable;
    })), t.push.apply(t, o);
  }
  return t;
}`;

type Spread = (...args: unknown[]) => Record<PropertyKey, unknown>;

function helper(source: string): Spread {
  return new Function(`${BABEL_HELPERS}\n${source}\nreturn _objectSpread2;`)() as Spread;
}

/** Own keys with their descriptors, in order: what two results must share. */
function shape(value: object) {
  return Reflect.ownKeys(value).map((key) => [key, Object.getOwnPropertyDescriptor(value, key)]);
}

describe("Sigma's object spread", () => {
  it("is found in the installed Sigma and replaced", () => {
    const files = readdirSync(DIST).filter((file) => file.endsWith(".esm.js"));
    const defining = files.filter((file) =>
      readFileSync(join(DIST, file), "utf8").includes("function _objectSpread2("),
    );
    expect(defining.length).toBeGreaterThan(0);
    for (const file of defining) {
      const replaced = withNativeSpread(readFileSync(join(DIST, file), "utf8"));
      expect(replaced, file).not.toBe("missing");
      expect(replaced).toContain(NATIVE_OBJECT_SPREAD);
      expect(replaced).not.toContain(BABEL_OBJECT_SPREAD);
    }
  });

  it("is called only on an object literal or another spread's result", () => {
    // The native helper returns a new object instead of filling its first argument: fine only
    // where nothing else holds that argument.
    for (const file of readdirSync(DIST).filter((f) => f.endsWith(".esm.js"))) {
      const code = readFileSync(join(DIST, file), "utf8");
      // Every call; the definition, `function _objectSpread2(e)`, is not one.
      for (const call of code.matchAll(/(?<!function )_objectSpread2\(([^)]{0,16})/g)) {
        const first = call[1] as string;
        // An object literal (`{}` or `{ key: ... }`) or another spread's result.
        expect(first.startsWith("{") || first.startsWith("_objectSpread2("), first).toBe(true);
      }
    }
  });

  it("leaves other files alone and reports a helper that changed", () => {
    expect(withNativeSpread("export const a = 1;")).toBeNull();
    expect(withNativeSpread("function _objectSpread2(e) { return e; }")).toBe("missing");
  });

  it("gives the same objects as Babel's helper", () => {
    const babel = helper(BABEL_OBJECT_SPREAD);
    const native = helper(NATIVE_OBJECT_SPREAD);
    const symbol = Symbol("s");
    const hidden = Symbol("h");
    const withSymbols: Record<PropertyKey, unknown> = { a: 1, [symbol]: "sym" };
    Object.defineProperty(withSymbols, hidden, { value: "no", enumerable: false });
    Object.defineProperty(withSymbols, "quiet", { value: "no", enumerable: false });
    const getter = {
      get g() {
        return 5;
      },
    };
    const cases: unknown[][] = [
      [{ x: 1, y: 2, size: 3 }],
      [{ x: 1, label: "a", color: "#000" }, { size: 4 }],
      [{ x: 1, y: 2 }, {}, { y: 3, z: 4 }],
      [withSymbols, { b: 2 }],
      [getter],
      [null, undefined],
      ["ab"],
      [{ toString: "own", constructor: 1, 2: "two", 1: "one" }],
      [{ __proto__: { inherited: 1 }, own: 2 }],
    ];
    for (const args of cases) {
      // Each its own new target, as Babel writes `_objectSpread2({}, ...)`.
      const a = babel({}, ...args);
      const b = native({}, ...args);
      expect(shape(b)).toEqual(shape(a));
      expect(Object.getPrototypeOf(b)).toBe(Object.getPrototypeOf(a));
    }
    // Nested, as Babel writes `{ ...data, ...reduced }`.
    const data = { x: 1, y: 2, size: 3, label: "n" };
    const reduced = { size: 6, color: "#fff", label: null };
    expect(shape(native(native({}, data), reduced))).toEqual(
      shape(babel(babel({}, data), reduced)),
    );
    // The inputs stay as they were.
    expect(data).toEqual({ x: 1, y: 2, size: 3, label: "n" });
  });
});
