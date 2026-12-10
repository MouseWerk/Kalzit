// The kit gallery's part of `npm run build` (board KitCss087, frame 13; ui/src/kitGallery).
//
//   KALZIT_KIT_GALLERY=1  builds the gallery next to the app (vite.kit.config.ts) into dist/__kit
//                         and checks that it is there; the builds that feed the e2e and visual
//                         runs set it
//   otherwise             checks that the build has no trace of it: no dist/__kit, and no text of
//                         the gallery in any file of dist; release builds never set the switch
//
// Both ways fail the build when the result is not what the switch says. On its own, after
// `vite build`: `node scripts/kit-gallery.mjs`.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Text only the gallery has: its page's class names and heading. */
export const MARKERS = ["kit-gallery__", "Kit gallery"];

/** The files below `dir`, with `skip` (a folder name below dir) left out. */
function listFiles(dir, skip) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => skip === undefined || !path.startsWith(join(dir, skip)));
}

/** Problems of a dist folder against the switch; empty when it is as the switch says. */
export function check(dist, enabled) {
  const problems = [];
  const page = join(dist, "__kit", "index.html");
  if (enabled) {
    if (!existsSync(page)) {
      problems.push("KALZIT_KIT_GALLERY=1, but dist/__kit/index.html is not there");
    }
    return problems;
  }
  if (existsSync(join(dist, "__kit"))) {
    problems.push("dist/__kit exists in a build without KALZIT_KIT_GALLERY=1");
  }
  for (const path of listFiles(dist)) {
    if (!/\.(js|css|html|json|txt|webmanifest)$/.test(path)) continue;
    const text = readFileSync(path, "utf8");
    for (const marker of MARKERS) {
      if (text.includes(marker)) {
        problems.push(`${path} holds "${marker}", text of the kit gallery, in a release build`);
      }
    }
  }
  return problems;
}

async function main() {
  const uiRoot = resolve(fileURLToPath(import.meta.url), "..", "..");
  const enabled = process.env.KALZIT_KIT_GALLERY === "1";
  if (enabled) {
    const { build } = await import("vite");
    // The config names its own root (the gallery's folder).
    await build({ configFile: join(uiRoot, "vite.kit.config.ts"), logLevel: "warn" });
  }
  const problems = check(join(uiRoot, "dist"), enabled);
  if (problems.length > 0) {
    process.stderr.write(`${problems.map((problem) => `kit gallery: ${problem}`).join("\n")}\n`);
    process.exit(1);
  }
  process.stdout.write(
    enabled ? "kit gallery: built into dist/__kit\n" : "kit gallery: not part of this build\n",
  );
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
