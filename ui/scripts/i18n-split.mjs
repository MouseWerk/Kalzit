// Splits the language catalogs into the start catalog and one catalog per area, by where each key
// is used (owner decision of 2026-12-09: the texts load with their area, the start stays small).
//
//   src/i18n/<lang>/start/<area>.json   keys a module of the first page load uses: everything
//                                       main.tsx reaches through static imports (shell, sign-in
//                                       guard, Start, the shared reasons and errors); de.ts and
//                                       en.ts combine them into the language chunk
//   src/i18n/<lang>/<area>.json         every other key of the area: one chunk per area and
//                                       language, loaded with a lazy module that uses it
//   src/i18n/gates.json                 for each module loaded with import(), the areas whose
//                                       texts its static imports use; the build wraps each such
//                                       import() so it loads together with loadAreas(...)
//                                       (i18nGates below): a lazy page renders only once its
//                                       texts are there, and looks none up while it loads
//                                       (loadTimeLookups)
//
// A key counts as used where a string literal names it or a prefix of it with at least two
// segments ("alerting.state." builds `alerting.state.${state}`), or where a template literal can
// spell it (`admin.settings.${key}.label`). One-segment prefixes ("alerting.") are action and
// reason codes, not keys. Keys no module names (the server sends a few, such as a source kind's
// `hintKey`) load with their area.
//
//   node scripts/i18n-split.mjs          moves keys between the start and area files and writes
//                                        gates.json (npm run i18n:split)
//   node scripts/i18n-split.mjs --check  exits 1 when either is out of date (npm run build runs it)
//
// Both exit 1 when a gated module looks a text up while it loads.
//
// src/i18n/split.test.ts runs the same check in the unit tests.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "vite";

export const UI_ROOT = resolve(fileURLToPath(import.meta.url), "..", "..");
export const SRC = join(UI_ROOT, "src");
export const I18N = join(SRC, "i18n");
export const LANGUAGES = ["de", "en"];
/** The module index.html loads; what it reaches through static imports is the first page load. */
export const ENTRY = "main.tsx";

/** The app's modules below src, without tests and test helpers, as `dir/name.tsx` and text. */
export function readSources(src = SRC) {
  const files = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "test") walk(path);
      } else if (/\.tsx?$/.test(entry.name) && !/\.(test|d)\.tsx?$/.test(entry.name)) {
        files.set(relative(src, path).replaceAll("\\", "/"), readFileSync(path, "utf8"));
      }
    }
  };
  walk(src);
  return files;
}

/** The module a relative import of `from` names, if it is one of `names`. */
export function resolveImport(names, from, specifier) {
  if (!specifier.startsWith(".")) return undefined;
  const base = posix.join(posix.dirname(from), specifier);
  return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((name) =>
    names.has(name),
  );
}

/** The specifier of `import("...")`, or undefined when it is not a plain string. */
function dynamicSpecifier(text, request) {
  return /^(["'`])([^"'`$]*)\1$/.exec(text.slice(request.start, request.end).trim())?.[2];
}

/**
 * Each module's static imports (value imports; `import type` brings no code), its import() calls
 * with their place in the text, and the strings and templates that may name keys.
 */
export function moduleGraph(files) {
  const graph = new Map();
  for (const [name, text] of files) {
    const parsed = parseSync(name, text);
    const imports = new Set();
    const lazy = [];
    const unresolved = [];
    for (const one of parsed.module.staticImports) {
      if (/^import\s+type\b/.test(text.slice(one.start, one.end))) continue;
      const target = resolveImport(files, name, one.moduleRequest.value);
      if (target !== undefined) imports.add(target);
    }
    for (const one of parsed.module.staticExports) {
      for (const entry of one.entries) {
        if (entry.moduleRequest === null || entry.isType) continue;
        const target = resolveImport(files, name, entry.moduleRequest.value);
        if (target !== undefined) imports.add(target);
      }
    }
    for (const one of parsed.module.dynamicImports) {
      const specifier = dynamicSpecifier(text, one.moduleRequest);
      if (specifier === undefined) {
        unresolved.push(text.slice(one.start, one.end));
        continue;
      }
      const target = resolveImport(files, name, specifier);
      if (target !== undefined) lazy.push({ target, start: one.start, end: one.end });
    }
    const strings = [];
    const templates = [];
    const walk = (node) => {
      if (node === null || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const child of node) walk(child);
        return;
      }
      if (node.type === "Literal" && typeof node.value === "string") {
        strings.push(node.value);
      } else if (node.type === "TemplateLiteral" || node.type === "TSTemplateLiteralType") {
        const parts = node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw);
        if (parts.length === 1) strings.push(parts[0]);
        else templates.push(parts);
      }
      for (const key in node) {
        if (key !== "parent") walk(node[key]);
      }
    };
    walk(parsed.program);
    graph.set(name, { imports, lazy, unresolved, strings, templates });
  }
  return graph;
}

/** The modules `roots` reach through static imports, the roots included. */
export function staticClosure(graph, roots) {
  const seen = new Set();
  const stack = [...roots];
  while (stack.length > 0) {
    const name = stack.pop();
    if (seen.has(name)) continue;
    seen.add(name);
    for (const target of graph.get(name)?.imports ?? []) stack.push(target);
  }
  return seen;
}

const escapePattern = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// A literal that may name a key or a prefix of keys: at least `area.x`.
const KEY_LIKE = /^[A-Za-z][\w-]*\.[\w-][\w.-]*$/;
// A template that may spell a key: a dot next to a letter in its literal parts.
const TEMPLATE_KEY_LIKE = /[A-Za-z]\.|\.[A-Za-z]/;

/** A function giving the keys that a module's strings and templates may name. */
export function keyMatcher(allKeys) {
  const sorted = [...allKeys].sort();
  const withPrefix = (prefix) => {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (sorted[middle] < prefix) low = middle + 1;
      else high = middle;
    }
    const out = [];
    for (let index = low; index < sorted.length && sorted[index].startsWith(prefix); index += 1) {
      out.push(sorted[index]);
    }
    return out;
  };
  return (strings, templates) => {
    const used = new Set();
    for (const text of strings) {
      if (!KEY_LIKE.test(text)) continue;
      for (const key of withPrefix(text)) used.add(key);
    }
    for (const parts of templates) {
      if (!parts.some((part) => TEMPLATE_KEY_LIKE.test(part))) continue;
      const pattern = new RegExp(`^${parts.map(escapePattern).join("[\\w.-]*")}$`);
      for (const key of withPrefix(parts[0])) {
        if (pattern.test(key)) used.add(key);
      }
    }
    return used;
  };
}

/** The area a key belongs to: its first segment, or core for the shared keys. */
export function areaOfKey(key, areas) {
  const prefix = key.split(".")[0] ?? "";
  return areas.has(prefix) ? prefix : "core";
}

/**
 * Each language's catalog files: `start` and `area`, each a map from area to its texts in file
 * order. An area is a file `<lang>/<area>.json`; its start part may be missing.
 */
export function readCatalogs(i18n = I18N) {
  const read = (dir) => {
    const out = new Map();
    if (!existsSync(dir)) return out;
    for (const name of readdirSync(dir)
      .filter((file) => file.endsWith(".json"))
      .sort()) {
      out.set(name.replace(/\.json$/, ""), JSON.parse(readFileSync(join(dir, name), "utf8")));
    }
    return out;
  };
  return Object.fromEntries(
    LANGUAGES.map((language) => [
      language,
      { start: read(join(i18n, language, "start")), area: read(join(i18n, language)) },
    ]),
  );
}

/**
 * Where every key belongs and which areas each lazily loaded module needs. `startKeys` are the
 * keys the first page load uses; `gates` maps each module loaded with import() to the areas
 * whose remaining keys its static imports use (only modules that need one).
 */
export function analyze({ files = readSources(), catalogs = readCatalogs() } = {}) {
  const english = catalogs.en;
  const areas = new Set([...english.area.keys(), ...english.start.keys()]);
  // The area of each key: the file it is in (areas.test.ts holds the files to their prefixes).
  const areaOf = new Map();
  for (const part of [english.start, english.area]) {
    for (const [name, texts] of part) {
      for (const key of Object.keys(texts)) areaOf.set(key, name);
    }
  }
  const allKeys = new Set(areaOf.keys());
  const graph = moduleGraph(files);
  const match = keyMatcher(allKeys);
  const usage = new Map();
  for (const [name, module] of graph) usage.set(name, match(module.strings, module.templates));
  const start = staticClosure(graph, [ENTRY]);
  const startKeys = new Set();
  for (const name of start) {
    for (const key of usage.get(name) ?? []) startKeys.add(key);
  }
  const targets = new Set();
  const unresolved = [];
  for (const [name, module] of graph) {
    for (const one of module.lazy) targets.add(one.target);
    for (const text of module.unresolved) unresolved.push(`${name}: ${text}`);
  }
  const gates = {};
  for (const target of [...targets].sort()) {
    const needed = new Set();
    for (const name of staticClosure(graph, [target])) {
      if (start.has(name)) continue;
      for (const key of usage.get(name) ?? []) {
        if (!startKeys.has(key)) needed.add(areaOf.get(key) ?? areaOfKey(key, areas));
      }
    }
    if (needed.size > 0) gates[target] = [...needed].sort();
  }
  return {
    graph,
    usage,
    start,
    startKeys,
    startFamilies: startFamilies(graph, start, allKeys),
    gates,
    areas,
    unresolved,
  };
}

/**
 * The key families the first page load spells at run time, as patterns with `*` for what the
 * code fills in: a prefix (`"datasources.reason."`, as `datasources.reason.*`) or a template
 * (`shell.start.changeOf.${action}`, as `shell.start.changeOf.*`). Every key of such a family is
 * in the start catalog, so a key of one that the catalog lacks does not exist; `hasMessage` asks
 * for such keys without saying that their area is not loaded (src/i18n/i18n.ts).
 */
function startFamilies(graph, start, allKeys) {
  const keys = [...allKeys];
  const families = new Set();
  for (const name of start) {
    const module = graph.get(name);
    for (const text of module.strings) {
      if (KEY_LIKE.test(text) && text.endsWith(".") && keys.some((key) => key.startsWith(text))) {
        families.add(`${text}*`);
      }
    }
    for (const parts of module.templates) {
      if (!parts.some((part) => TEMPLATE_KEY_LIKE.test(part))) continue;
      const pattern = new RegExp(`^${parts.map(escapePattern).join("[\\w.-]*")}$`);
      if (keys.some((key) => pattern.test(key))) families.add(parts.join("*"));
    }
  }
  return [...families].sort();
}

/**
 * The files as they should be: per language, area and part (`start` or `area`) the texts in their
 * present order; a key moving into the start goes after the start's keys, one moving out before
 * the area's. Every area keeps its file, a start part only when it has keys. Both languages
 * split alike.
 */
export function plan(catalogs, startKeys) {
  const out = {};
  for (const language of LANGUAGES) {
    const { start, area } = catalogs[language];
    const files = { start: new Map(), area: new Map() };
    for (const name of [...new Set([...area.keys(), ...start.keys()])].sort()) {
      const combined = { ...start.get(name), ...area.get(name) };
      const inStart = {};
      const rest = {};
      for (const [key, text] of Object.entries(combined)) {
        if (startKeys.has(key)) inStart[key] = text;
        else rest[key] = text;
      }
      if (Object.keys(inStart).length > 0) files.start.set(name, inStart);
      files.area.set(name, rest);
    }
    out[language] = files;
  }
  return out;
}

export const GATES_FILE = join(I18N, "gates.json");

/** The file texts the split should have, keyed by path below src/i18n. */
export function expectedFiles(result, catalogs) {
  const files = new Map();
  const planned = plan(catalogs, result.startKeys);
  const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
  for (const language of LANGUAGES) {
    for (const [name, texts] of planned[language].start) {
      files.set(`${language}/start/${name}.json`, json(texts));
    }
    for (const [name, texts] of planned[language].area) {
      files.set(`${language}/${name}.json`, json(texts));
    }
  }
  files.set("gates.json", gatesJson(result.gates));
  for (const language of LANGUAGES) {
    files.set(`${language}.ts`, startModule(language, [...planned[language].start.keys()]));
  }
  const area = planned.en.area;
  const empty = [...area.keys()].filter((name) => Object.keys(area.get(name)).length === 0);
  files.set("areas.ts", areasModule([...area.keys()], empty, result.startFamilies));
  return files;
}

// Case-insensitive, as biome sorts imports, in a fixed locale so every machine writes the same.
const byName = (a, b) => a.toLowerCase().localeCompare(b.toLowerCase(), "en");
const LANGUAGE_NAMES = { de: "German", en: "English" };
const GENERATED = [
  "// Written by scripts/i18n-split.mjs (npm run i18n:split), which moves each key between",
  "// <lang>/start/<area>.json and <lang>/<area>.json by where it is used. Do not edit by hand.",
];

/** A list as biome writes it: on one line when it fits in 100 columns, else one item a line. */
function list(head, items, tail, separator = ",") {
  const line = `${head}${items.join(`${separator} `)}${tail}`;
  if (line.length <= 100 && !line.includes("\n")) return line;
  return `${head.trimEnd()}\n${items.map((item) => `  ${item}${separator}`).join("\n")}\n${tail.trimStart()}`;
}

/** gates.json as biome writes it: each module's list on one line when it fits. */
function gatesJson(gates) {
  const entries = Object.entries(gates).map(([name, areas]) => {
    const quoted = areas.map((area) => JSON.stringify(area));
    const line = `  ${JSON.stringify(name)}: [${quoted.join(", ")}]`;
    if (line.length + 1 <= 100) return line;
    return `  ${JSON.stringify(name)}: [\n${quoted.map((area) => `    ${area}`).join(",\n")}\n  ]`;
  });
  return entries.length === 0 ? "{}\n" : `{\n${entries.join(",\n")}\n}\n`;
}

/** de.ts and en.ts: the start catalog of one language, its own chunk. */
function startModule(language, names) {
  const sorted = [...names].sort(byName);
  return [
    `// The ${LANGUAGE_NAMES[language]} start catalog: the texts the modules of the first page load use.`,
    "// Its own module, so the bundle keeps each language in a chunk of its own and the page loads",
    "// only the one it shows (i18n.ts); every other text loads with its area (deferred.ts).",
    ...GENERATED,
    ...sorted.map((name) => `import ${name} from "./${language}/start/${name}.json";`),
    'import { flatten } from "./flatten";',
    "",
    `${list(
      `export const ${language} = { `,
      sorted.map((name) => `...flatten(${name})`),
      " };",
    )}`,
    "",
  ].join("\n");
}

/**
 * A catalog as a tree of its key segments, for the bundle: `{ admin: { users: { title: ... } } }`
 * leaves out the repeated prefixes. src/i18n/flatten.ts gives the flat object back in the same
 * order: a key that is also a prefix keeps its text under "", and a segment met again after
 * others, or one that is a number (objects list those first), gets a name ending in "|".
 */
export function nestCatalog(texts) {
  // Without a prototype, a segment such as "constructor" or "toString" is a child like any other.
  const root = Object.create(null);
  const state = new Map();
  const stateOf = (node) => {
    let one = state.get(node);
    if (one === undefined) {
      one = { last: undefined, open: new Map(), uses: new Map() };
      state.set(node, one);
    }
    return one;
  };
  // The child of `node` for `segment`: the open one when it was the last written, else a new one.
  const childName = (node, segment) => {
    const one = stateOf(node);
    const open = one.open.get(segment);
    if (open !== undefined && one.last === open) return { name: open, fresh: false };
    const uses = one.uses.get(segment) ?? 0;
    one.uses.set(segment, uses + 1);
    const name = uses > 0 ? `${segment}|${uses}` : /^\d+$/.test(segment) ? `${segment}|` : segment;
    one.open.set(segment, name);
    one.last = name;
    return { name, fresh: true };
  };
  for (const [key, text] of Object.entries(texts)) {
    // "__proto__" in an object literal sets the prototype instead (the bundle is one).
    if (key.includes("|") || key.split(".").some((part) => part === "" || part === "__proto__")) {
      throw new Error(`the key ${key} cannot be stored as a tree`);
    }
    const parts = key.split(".");
    let node = root;
    for (const segment of parts.slice(0, -1)) {
      const { name } = childName(node, segment);
      let child = Object.hasOwn(node, name) ? node[name] : undefined;
      if (typeof child === "string") {
        child = Object.assign(Object.create(null), { "": child });
        node[name] = child;
      } else if (child === undefined) {
        child = Object.create(null);
        node[name] = child;
      }
      node = child;
    }
    const { name, fresh } = childName(node, parts[parts.length - 1]);
    if (!fresh && Object.hasOwn(node, name) && typeof node[name] === "object") {
      node[name][""] = text;
    } else {
      node[name] = text;
    }
  }
  return root;
}

// A catalog file: src/i18n/<lang>/<area>.json or src/i18n/<lang>/start/<area>.json.
const CATALOG_FILE = /[\\/]src[\\/]i18n[\\/](de|en)[\\/](start[\\/])?\w+\.json$/;

/**
 * The Vite plugin that stores every catalog file as a tree (`nestCatalog`); i18n.ts, de.ts and
 * en.ts read them through `flatten`.
 */
export function i18nCatalogs() {
  return {
    name: "kalzit-i18n-catalogs",
    enforce: "pre",
    transform(code, id) {
      if (!CATALOG_FILE.test(id.split("?")[0] ?? id)) return null;
      return { code: JSON.stringify(nestCatalog(JSON.parse(code))), map: null };
    },
  };
}

/** areas.ts: every area's name and the type of its texts (the English files). */
function areasModule(names, empty, families) {
  const sorted = [...names].sort(byName);
  const types = sorted.map((name) => `typeof import("./en/${name}.json")`);
  return [
    "// The areas of the catalogs: one chunk per area and language (deferred.ts), for the keys no",
    "// module of the first page load uses.",
    ...GENERATED,
    "",
    list(
      "export const AREAS = [",
      sorted.map((name) => JSON.stringify(name)),
      "] as const;",
    ),
    "",
    "/** Areas whose texts are all in the start catalog: nothing of theirs is left to load. */",
    list(
      "export const START_ONLY_AREAS: readonly string[] = [",
      [...empty].sort(byName).map((name) => JSON.stringify(name)),
      "];",
    ),
    "",
    "/**",
    " * The key families the first page load spells at run time (`*` for what the code fills in): all",
    " * their keys are in the start catalog, so one it lacks does not exist.",
    " */",
    list(
      "export const START_FAMILIES: readonly string[] = [",
      families.map((family) => JSON.stringify(family)),
      "];",
    ),
    "",
    "/** The texts of every area's chunk, typed by the English files. */",
    `export type AreaMessages = ${types.join(" &\n  ")};`,
    "",
  ].join("\n");
}

/** The catalog and gate files under src/i18n now, keyed like `expectedFiles`. */
export function presentFiles(i18n = I18N) {
  const files = new Map();
  for (const language of LANGUAGES) {
    for (const [dir, prefix] of [
      [join(i18n, language), `${language}/`],
      [join(i18n, language, "start"), `${language}/start/`],
    ]) {
      if (!existsSync(dir)) continue;
      for (const name of readdirSync(dir).filter((file) => file.endsWith(".json"))) {
        files.set(`${prefix}${name}`, readFileSync(join(dir, name), "utf8"));
      }
    }
  }
  for (const name of ["gates.json", "de.ts", "en.ts", "areas.ts"]) {
    const path = join(i18n, name);
    if (existsSync(path)) files.set(name, readFileSync(path, "utf8"));
  }
  return files;
}

/** What differs between the files now and as they should be, one line each. */
export function differences(expected, present) {
  const out = [];
  for (const [path, text] of expected) {
    if (!present.has(path)) out.push(`${path} is missing`);
    else if (present.get(path) !== text) out.push(`${path} is out of date`);
  }
  for (const path of present.keys()) {
    if (!expected.has(path)) out.push(`${path} should not exist`);
  }
  return out.sort();
}

function main() {
  const catalogs = readCatalogs();
  const files = readSources();
  const result = analyze({ files, catalogs });
  if (result.unresolved.length > 0) {
    process.stderr.write(
      `import() with a specifier that is not a plain string cannot be gated:\n${result.unresolved.join("\n")}\n`,
    );
    process.exit(1);
  }
  const lookups = loadTimeLookups({ files, result });
  if (lookups.length > 0) {
    process.stderr.write(
      `a module the gates load with its areas looks a text up while it loads; move it into a function:\n${lookups.join("\n")}\n`,
    );
    process.exit(1);
  }
  const expected = expectedFiles(result, catalogs);
  const present = presentFiles();
  const changed = differences(expected, present);
  if (process.argv.includes("--check")) {
    if (changed.length > 0) {
      process.stderr.write(
        `the language catalogs are not split as used; run npm run i18n:split\n${changed.join("\n")}\n`,
      );
      process.exit(1);
    }
    return;
  }
  for (const path of present.keys()) {
    if (!expected.has(path)) rmSync(join(I18N, path));
  }
  for (const [path, text] of expected) {
    if (present.get(path) === text) continue;
    mkdirSync(dirname(join(I18N, path)), { recursive: true });
    writeFileSync(join(I18N, path), text);
  }
  process.stdout.write(
    `${result.startKeys.size} keys in the start catalogs, ${Object.keys(result.gates).length} gated imports; ${changed.length} files changed\n`,
  );
}

/**
 * The Vite plugin that makes the gates: every `import("./Page")` whose module needs area texts
 * (gates.json) becomes `Promise.all([loadAreas("a", "b"), import("./Page")])`, resolving to the
 * module: both load at once, and the page's texts are in the shown language's catalog before
 * it renders (it looks none up while it loads, `loadTimeLookups`). Not in unit tests:
 * vitest.setup.ts loads every area before a test runs.
 */
export function i18nGates({ src = SRC } = {}) {
  let gates = {};
  const names = new Set();
  return {
    name: "kalzit-i18n-gates",
    enforce: "pre",
    buildStart() {
      gates = JSON.parse(readFileSync(join(src, "i18n", "gates.json"), "utf8"));
      names.clear();
      for (const name of readSources(src).keys()) names.add(name);
    },
    transform(code, id) {
      const path = id.split("?")[0] ?? id;
      if (!/\.tsx?$/.test(path)) return null;
      const name = relative(src, path).replaceAll("\\", "/");
      if (name.startsWith("..") || !code.includes("import(")) return null;
      return gateImports(code, name, gates, names);
    },
  };
}

const TRANSLATES = /\b(?:translate|hasMessage)\s*\(/;
const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);

/**
 * Calls a module makes while it loads that may look up a text: the gate loads an area and the
 * module at the same time (`gateImports`), so a gated module may not translate at load, only
 * when it renders or runs. Checked for every module a gated import() reaches outside the start:
 * each call outside any function body (and outside class fields, which run per instance) whose
 * callee is `translate` or `hasMessage`, a function of the same module whose body looks one up,
 * or an import from a module that looks one up anywhere. Conservative: a helper that never
 * translates while sharing a module with one that does is named too.
 */
export function loadTimeLookups({ files = readSources(), result = analyze({ files }) } = {}) {
  const reached = new Set();
  for (const target of Object.keys(result.gates)) {
    for (const name of staticClosure(result.graph, [target])) {
      if (!result.start.has(name)) reached.add(name);
    }
  }
  const found = [];
  for (const name of [...reached].sort()) {
    const text = files.get(name) ?? "";
    if (!/\(/.test(text)) continue;
    const parsed = parseSync(name, text);
    const imported = new Map();
    for (const one of parsed.module.staticImports) {
      const from = resolveImport(files, name, one.moduleRequest.value);
      for (const entry of one.entries) {
        if (!entry.isType && from !== undefined) imported.set(entry.localName.value, from);
      }
    }
    // The module's own functions that look a text up, by name.
    const local = new Set();
    for (const statement of parsed.program.body) {
      const declaration = statement.declaration ?? statement;
      if (declaration.type === "FunctionDeclaration" && declaration.id !== null) {
        if (TRANSLATES.test(text.slice(declaration.start, declaration.end))) {
          local.add(declaration.id.name);
        }
      } else if (declaration.type === "VariableDeclaration") {
        for (const one of declaration.declarations) {
          if (
            one.id.type === "Identifier" &&
            one.init !== null &&
            FUNCTIONS.has(one.init.type) &&
            TRANSLATES.test(text.slice(one.init.start, one.init.end))
          ) {
            local.add(one.id.name);
          }
        }
      }
    }
    const rootName = (node) => {
      let callee = node;
      while (callee.type === "MemberExpression") callee = callee.object;
      return callee.type === "Identifier" ? callee.name : undefined;
    };
    const walk = (node) => {
      if (node === null || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const child of node) walk(child);
        return;
      }
      if (FUNCTIONS.has(node.type) || node.type === "PropertyDefinition") return;
      if (node.type === "CallExpression" || node.type === "NewExpression") {
        const callee = rootName(node.callee);
        const from = callee === undefined ? undefined : imported.get(callee);
        // A function the call is given or made of runs now too (`[...].map(() => ...)`, an IIFE).
        const runsNow = [node.callee, ...node.arguments].some((one) => {
          let inner = one;
          while (inner.type === "ParenthesizedExpression") inner = inner.expression;
          return FUNCTIONS.has(inner.type) && TRANSLATES.test(text.slice(inner.start, inner.end));
        });
        if (
          runsNow ||
          callee === "translate" ||
          callee === "hasMessage" ||
          (callee !== undefined && local.has(callee)) ||
          (from !== undefined && TRANSLATES.test(files.get(from) ?? ""))
        ) {
          found.push(`${name}: ${text.slice(node.start, node.end).split("\n")[0]}`);
        }
      }
      for (const key in node) {
        if (key !== "parent") walk(node[key]);
      }
    };
    walk(parsed.program);
  }
  return found;
}

/** `code` with every gated import() wrapped, or null when none is; exported for its test. */
export function gateImports(code, name, gates, names) {
  const parsed = parseSync(name, code);
  const edits = [];
  for (const one of parsed.module.dynamicImports) {
    const specifier = dynamicSpecifier(code, one.moduleRequest);
    if (specifier === undefined) continue;
    const target = resolveImport(names, name, specifier);
    const areas = target === undefined ? undefined : gates[target];
    if (areas === undefined || areas.length === 0) continue;
    edits.push({ start: one.start, end: one.end, areas });
  }
  if (edits.length === 0) return null;
  let out = code;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    const call = out.slice(edit.start, edit.end);
    const areas = edit.areas.map((area) => JSON.stringify(area)).join(", ");
    // Both at once: the module looks no text up while it loads (`loadTimeLookups`), only once
    // it runs, and by then its areas are in.
    const gated = `Promise.all([__kalzitLoadAreas(${areas}), ${call}]).then(([, module]) => module)`;
    out = `${out.slice(0, edit.start)}${gated}${out.slice(edit.end)}`;
  }
  let i18n = posix.relative(posix.dirname(name), "i18n/i18n.ts");
  if (!i18n.startsWith(".")) i18n = `./${i18n}`;
  // At the end, so every line keeps its number (imports are hoisted wherever they stand).
  return `${out}\nimport { loadAreas as __kalzitLoadAreas } from ${JSON.stringify(i18n)};\n`;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
