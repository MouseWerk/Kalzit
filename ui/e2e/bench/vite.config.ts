import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import babel from "@rolldown/plugin-babel";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { sigmaSpread } from "../../src/panels/graph/build/sigmaSpread.ts";

/**
 * The pages the benchmarks open (`map/` and others): built for production with the same React
 * Compiler and Sigma's build step (sigmaSpread) as the app, so they measure what people run, and
 * served by `vite preview` (bench.config.ts). They need no Kalzit server.
 */
const serverManifest = readFileSync(new URL("../../../server/Cargo.toml", import.meta.url), "utf8");
const version = /^version = "([^"]+)"$/m.exec(serverManifest)?.[1] ?? "0.0.0";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "./",
  publicDir: fileURLToPath(new URL("../../public", import.meta.url)),
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), sigmaSpread()],
  define: { __KALZIT_VERSION__: JSON.stringify(version) },
  build: {
    outDir: fileURLToPath(new URL("../.output/bench-pages", import.meta.url)),
    emptyOutDir: true,
    target: "esnext",
    rollupOptions: {
      input: {
        map: fileURLToPath(new URL("map/index.html", import.meta.url)),
        graph: fileURLToPath(new URL("graph/index.html", import.meta.url)),
      },
    },
  },
});
