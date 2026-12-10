import type { Plugin } from "vite";

/**
 * Sigma 4 ships compiled for older browsers: every object spread in it goes through Babel's
 * `_objectSpread2` helper, which copies one key at a time through `forEach`, `_toPropertyKey`
 * and `in` checks. The renderer spreads each node's and edge's display data with what the
 * reducers return (`{ ...data, ...reduced }`) every time it processes them, and for 20,000 nodes
 * that helper alone took about a quarter of the first drawing (docs/PLAN.md, 0.8.7: 20,000
 * nodes drawn in under one second).
 *
 * The build replaces the helper in Sigma's files with one that does the same with the browser's
 * own spread, which copies an object's fields at once. Same result: a spread argument (odd
 * position) copies the enumerable own keys, strings then symbols, as data properties, exactly as
 * native spread does; a literal part (even position) keeps the helper's own code. The helper
 * returns a new object instead of filling its first argument: Babel calls it only as
 * `_objectSpread2({}, ...)` or on the result of another such call and uses what it returns
 * (checked in sigmaSpread.test.ts against the installed Sigma).
 *
 * To be checked on every Sigma upgrade: when the helper is no longer found the build warns and
 * the test fails; the renderer then works as before, only slower.
 */

/** The helper as Sigma 4.0.6 ships it (dist/loop-*.esm.js). */
export const BABEL_OBJECT_SPREAD = `function _objectSpread2(e) {
  for (var r = 1; r < arguments.length; r++) {
    var t = null != arguments[r] ? arguments[r] : {};
    r % 2 ? ownKeys(Object(t), !0).forEach(function (r) {
      _defineProperty(e, r, t[r]);
    }) : Object.getOwnPropertyDescriptors ? Object.defineProperties(e, Object.getOwnPropertyDescriptors(t)) : ownKeys(Object(t)).forEach(function (r) {
      Object.defineProperty(e, r, Object.getOwnPropertyDescriptor(t, r));
    });
  }
  return e;
}`;

/** The same helper with the browser's own spread. */
export const NATIVE_OBJECT_SPREAD = `function _objectSpread2(e) {
  for (var r = 1; r < arguments.length; r++) {
    var t = null != arguments[r] ? arguments[r] : {};
    e = r % 2 ? { ...e, ...t } : Object.defineProperties(e, Object.getOwnPropertyDescriptors(t));
  }
  return e;
}`;

const SIGMA_FILE = /[\\/]node_modules[\\/]sigma[\\/]dist[\\/][^\\/]+\.js$/;

/**
 * A Sigma file with the helper replaced; null when the file does not define it, and "missing"
 * when it defines a helper of that name that looks different (another Sigma).
 */
export function withNativeSpread(code: string): string | null | "missing" {
  if (!code.includes("function _objectSpread2(")) return null;
  const normalized = code.replaceAll("\r\n", "\n");
  if (!normalized.includes(BABEL_OBJECT_SPREAD)) return "missing";
  return normalized.replace(BABEL_OBJECT_SPREAD, NATIVE_OBJECT_SPREAD);
}

export function sigmaSpread(): Plugin {
  return {
    name: "kalzit-sigma-spread",
    transform: {
      filter: { id: SIGMA_FILE },
      handler(code, id) {
        if (!SIGMA_FILE.test(id)) return null;
        const replaced = withNativeSpread(code);
        if (replaced === null) return null;
        if (replaced === "missing") {
          this.warn(`Sigma's _objectSpread2 changed in ${id}; check build/sigmaSpread.ts`);
          return null;
        }
        return { code: replaced, map: null };
      },
    },
  };
}
