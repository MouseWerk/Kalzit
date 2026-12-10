// Checks the built CSS (dist/) for what the cascade layers need (board KitCss087, frame 11):
// whichever order the bundler puts sheets and chunks in, the look stays the same only while
//
//   first     index.html links layers.css before any other stylesheet, so its statement names
//             the layer order for the page before a chunk can name a layer first
//   order     layers.css declares the order of public/layers.css, and every `@layer a, b;`
//             statement in a built sheet keeps that order
//   inside    every rule of every built sheet sits in a known layer; only @font-face and
//             @property may stand outside one (an unlayered rule beats every layer)
//
// src/styles/cascade.test.ts checks the sources; this checks what Vite and Lightning CSS made of
// them. `npm run build` runs it after `vite build`; on its own: `node scripts/built-layers.mjs`.

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** At-rules that hold rules and stand around layers: their blocks are read like the sheet. */
const GROUPS = /^@(media|supports|container|scope|starting-style)\b/i;
/** At-rules that may stand outside a layer. */
const FREE = /^@(font-face|property)\b/i;

/**
 * The sheet's top-level statements and blocks, in order: `{ prelude, body }`, where `body` is the
 * text inside the braces or `null` for a statement ending in `;`. Comments and strings are skipped.
 */
export function topLevel(css) {
  const items = [];
  let prelude = "";
  let depth = 0;
  let body = "";
  for (let i = 0; i < css.length; i += 1) {
    const char = css[i];
    if (char === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      i = end === -1 ? css.length : end + 1;
      continue;
    }
    if (char === '"' || char === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== char) j += css[j] === "\\" ? 2 : 1;
      const text = css.slice(i, j + 1);
      if (depth === 0) prelude += text;
      else body += text;
      i = j;
      continue;
    }
    if (depth === 0) {
      if (char === "{") {
        depth = 1;
        body = "";
      } else if (char === ";") {
        items.push({ prelude: prelude.trim(), body: null });
        prelude = "";
      } else {
        prelude += char;
      }
      continue;
    }
    if (char === "{") depth += 1;
    if (char === "}") depth -= 1;
    if (depth === 0) {
      items.push({ prelude: prelude.trim(), body });
      prelude = "";
    } else {
      body += char;
    }
  }
  if (prelude.trim() !== "") items.push({ prelude: prelude.trim(), body: null });
  return items;
}

/** The layer names of `@layer reset, tokens;` or `@layer kit.parts`, empty for an anonymous one. */
const layerNames = (prelude) =>
  prelude
    .replace(/^@layer\b/i, "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");

/** The order a layers file declares: every name, nested ones as "kit.parts", in order. */
export function declaredOrder(css) {
  return topLevel(css)
    .filter((item) => item.body === null && /^@layer\b/i.test(item.prelude))
    .flatMap((item) => layerNames(item.prelude));
}

/**
 * The problems of one built sheet against the declared order; empty when it fits. `parent` is the
 * layer the text stands in ("" at the top).
 */
export function checkSheet(file, css, order, parent = "") {
  const problems = [];
  const known = new Set(order);
  for (const item of topLevel(css)) {
    const { prelude, body } = item;
    if (/^@layer\b/i.test(prelude)) {
      const names = layerNames(prelude).map((name) => (parent === "" ? name : `${parent}.${name}`));
      for (const name of names) {
        if (!known.has(name)) problems.push(`${file}: unknown layer "${name}"`);
      }
      if (body === null) {
        const positions = names.map((name) => order.indexOf(name)).filter((at) => at !== -1);
        if (positions.some((at, index) => index > 0 && at < positions[index - 1])) {
          problems.push(`${file}: "${prelude}" names the layers out of order`);
        }
      } else if (names.length !== 1) {
        problems.push(`${file}: an anonymous layer ("${prelude}")`);
      } else {
        problems.push(...checkSheet(file, body, order, names[0]));
      }
      continue;
    }
    if (parent !== "") continue;
    if (GROUPS.test(prelude) && body !== null) {
      problems.push(...checkSheet(file, body, order, parent));
      continue;
    }
    if (FREE.test(prelude)) continue;
    if (/^@import\b/i.test(prelude)) {
      problems.push(`${file}: an @import was left in the built sheet ("${prelude}")`);
      continue;
    }
    if (/^@charset\b/i.test(prelude)) continue;
    problems.push(`${file}: "${prelude.slice(0, 80)}" stands outside every layer`);
  }
  return problems;
}

/** The stylesheet hrefs index.html links, in order. */
export function linkedSheets(html) {
  const sheets = [];
  for (const [tag] of html.matchAll(/<link\b[^>]*>/g)) {
    if (!/\brel="stylesheet"/.test(tag)) continue;
    const href = /\bhref="([^"]+)"/.exec(tag)?.[1];
    if (href !== undefined) sheets.push(href);
  }
  return sheets;
}

/** Every problem of the built bundle in `dist` against `public/layers.css`; empty when it fits. */
export function checkBundle(dist, source) {
  const problems = [];
  const order = declaredOrder(source);
  if (order.length === 0) return ["public/layers.css declares no layer order"];
  const html = readFileSync(join(dist, "index.html"), "utf8");
  const linked = linkedSheets(html);
  if (linked.length === 0 || !/(^|\/)layers\.css$/.test(linked[0])) {
    problems.push(`index.html links ${linked[0] ?? "no stylesheet"} first, not layers.css`);
  }
  const built = declaredOrder(readFileSync(join(dist, "layers.css"), "utf8"));
  if (built.join(",") !== order.join(",")) {
    problems.push(`dist/layers.css declares ${built.join(", ")}, not ${order.join(", ")}`);
  }
  const assets = readdirSync(join(dist, "assets")).filter((file) => file.endsWith(".css"));
  if (assets.length === 0) problems.push("dist/assets holds no stylesheet");
  for (const file of assets) {
    problems.push(
      ...checkSheet(`assets/${file}`, readFileSync(join(dist, "assets", file), "utf8"), order),
    );
  }
  return problems;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const problems = checkBundle(
    join(root, "dist"),
    readFileSync(join(root, "public", "layers.css"), "utf8"),
  );
  if (problems.length > 0) {
    process.stderr.write(
      `${problems.map((problem) => `built CSS and the layer order: ${problem}`).join("\n")}\n`,
    );
    process.exit(1);
  }
  const count = readdirSync(join(root, "dist", "assets")).filter((f) => f.endsWith(".css")).length;
  process.stdout.write(
    `built CSS and the layer order: ${count} sheets, every rule in a known layer\n`,
  );
}
