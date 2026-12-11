import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import babel from "@rolldown/plugin-babel";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { i18nCatalogs, i18nGates } from "./scripts/i18n-split.mjs";
import { releaseNotes } from "./src/features/settings/releaseNotes/plugin.ts";
import { handbook } from "./src/handbook/build/plugin.ts";
import { sigmaSpread } from "./src/panels/graph/build/sigmaSpread.ts";

// The server's version, so links to the docs point at this release's tag (src/help/docs.ts).
const serverManifest = readFileSync(new URL("../server/Cargo.toml", import.meta.url), "utf8");
const version = /^version = "([^"]+)"$/m.exec(serverManifest)?.[1];
if (version === undefined) {
  throw new Error("no version in server/Cargo.toml");
}

// The Rust server listens here during development; the UI is served from the same origin in
// production, so the dev server proxies every server route instead of using CORS.
const SERVER = "http://127.0.0.1:3000";
const proxy = {
  // Live updates (docs/api/live.md) are a WebSocket under /api.
  "/api": { target: SERVER, ws: true },
  "/healthz": SERVER,
  "/readyz": SERVER,
};

// The React Compiler. The graph panel's body is compiled for the dev server and the build, but
// not in unit tests: compiling its 3,300 lines takes about 7 s (0.3 s without the compiler) on
// the transform thread of every cold test run, which holds up every other module waiting for a
// transform. The e2e runs test the compiled build (GraphPanelBody.tsx says more).
const NOT_COMPILED_IN_TESTS = /[\\/]src[\\/]panels[\\/]graph[\\/]GraphPanelBody\.tsx$/;
const compiler = reactCompilerPreset();
// An area's catalog file (src/i18n/<lang>/<area>.json), not the start catalogs in <lang>/start/.
const CATALOG_FILE = /[\\/]src[\\/]i18n[\\/](de|en)[\\/](\w+)\.json$/;
if (process.env.VITEST !== undefined) {
  compiler.rolldown.filter = {
    ...compiler.rolldown.filter,
    id: { exclude: NOT_COMPILED_IN_TESTS },
  };
}

export default defineConfig({
  // Relative, so the bundle works under any sub-path (`server.base_path`): the server writes the
  // prefix into index.html (`web::index_html`), and chunks find each other from their own URL.
  base: "./",
  plugins: [
    react(),
    babel({ presets: [compiler] }),
    // The built-in handbook: the guide's pages, pictures and search index (src/handbook).
    handbook(fileURLToPath(new URL(".", import.meta.url))),
    // The release notes on the About page, offline, one JSON file per version; the build fails without
    // the notes of this version (src/features/settings/releaseNotes).
    releaseNotes(fileURLToPath(new URL(".", import.meta.url)), version),
    // The texts of a lazy module load before it runs: each import() of a module that needs an
    // area's catalog waits for it (src/i18n/gates.json, scripts/i18n-split.mjs). Unit tests load
    // every area up front (vitest.setup.ts).
    ...(process.env.VITEST === undefined ? [i18nGates()] : []),
    // Each catalog file as a tree of its key segments, about a tenth smaller (src/i18n/flatten.ts).
    i18nCatalogs(),
    // Sigma's object spreads with the browser's own (src/panels/graph/build/sigmaSpread.ts).
    sigmaSpread(),
  ],
  define: { __KALZIT_VERSION__: JSON.stringify(version) },
  // The help pages before sign-in and the handbook are files of docs/ (src/help, src/handbook).
  server: { proxy, fs: { allow: [".", "../docs"] } },
  preview: { proxy },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // The bundle is embedded in the server binary; source maps would only add weight to it.
    sourcemap: false,
    // The handbook's pages, pictures and search index and the release notes stay files of their
    // own, fetched when shown: inlined, a small page would become part of the script that lists them.
    assetsInlineLimit: (file) =>
      /[\\/]docs[\\/]|kalzit-handbook|kalzit-release-notes/.test(file) ? false : undefined,
    modulePreload: {
      // index.html keeps its modulepreload links: the first page load needs those chunks at once.
      // A lazy chunk (a route, a dialog, the chart, the editor) fetches its scripts through the
      // import itself instead of `<link rel="modulepreload">` elements added right before it.
      // WebKit starts a 3 s timer at the load event whenever the page has link preloads (the
      // ones in index.html) and then warns "preloaded using link preload but not used" for every
      // link preload the module loader has not asked for yet. A route opened about 3 s after
      // the load, while its chunk is still loading, hit that with all of its dependencies.
      // Stylesheets of lazy chunks are still added (as stylesheets, which that timer ignores).
      // The cost: the first visit to a lazy route finds its imports one level at a time; assets
      // are cached as immutable and route preloading on hover starts the import early.
      resolveDependencies: (_filename, deps, { hostType }) =>
        hostType === "html" ? deps : deps.filter((dep) => dep.endsWith(".css")),
    },
    rolldownOptions: {
      output: {
        // An area's catalog is `i18n-<lang>-<area>`, so each has its own line in the bundle
        // budget (bundle-budget.json, `catalogs`); the files of both languages share a name.
        chunkFileNames: (chunk) => {
          const catalog = CATALOG_FILE.exec(chunk.facadeModuleId ?? "");
          return catalog === null
            ? "assets/[name]-[hash].js"
            : `assets/i18n-${catalog[1]}-${catalog[2]}-[hash].js`;
        },
      },
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./vitest.setup.ts"],
    // The e2e checks' own logic (layout rules, glitch sentinels) is tested here too.
    include: ["src/**/*.test.{ts,tsx}", "e2e/support/**/*.test.ts"],
    restoreMocks: true,
    unstubGlobals: true,
    // Half the cores: with every core busy, jsdom tests near the 5 s timeout under load.
    maxWorkers: "50%",
    // The reporter flags tests over 1 s as a warning. Speed up a flagged test (paste instead of
    // type, smaller fixtures) rather than raising the 5 s default timeout.
    slowTestThreshold: 1000,
  },
});
