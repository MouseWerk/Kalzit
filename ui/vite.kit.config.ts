import { fileURLToPath } from "node:url";
import babel from "@rolldown/plugin-babel";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * The kit gallery's own build (src/kitGallery, board KitCss087 frame 13), run by
 * scripts/kit-gallery.mjs after the app's build and only with KALZIT_KIT_GALLERY=1. It is a build
 * of its own, below dist/__kit, so the app's bundle is the same bytes with the gallery and without:
 * a second entry in the app's build would have moved shared code between the app's chunks. The
 * page loads layers.css and theme-boot.js from the app's dist, where it stands beside it.
 */
export default defineConfig({
  root: fileURLToPath(new URL("src/kitGallery", import.meta.url)),
  base: "./",
  publicDir: false,
  plugins: [react(), babel({ presets: [reactCompilerPreset()] })],
  define: { __KALZIT_VERSION__: JSON.stringify("kit-gallery") },
  build: {
    outDir: fileURLToPath(new URL("dist/__kit", import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
  },
});
