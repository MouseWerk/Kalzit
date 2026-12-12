import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { check } from "../../scripts/kit-gallery.mjs";

/** The check that a build has the kit gallery exactly when KALZIT_KIT_GALLERY=1 says so. */

const roots: string[] = [];
function dist(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "kit-gallery-"));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
  }
  return root;
}
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("the kit gallery check of a build", () => {
  it("passes a release build without any trace of the gallery", () => {
    expect(check(dist({ "index.html": "<html></html>", "assets/a.js": "x" }), false)).toEqual([]);
  });

  it("fails a release build with the gallery's folder or text", () => {
    expect(check(dist({ "__kit/index.html": "<html></html>" }), false)).toHaveLength(1);
    expect(check(dist({ "assets/a.js": 'class="kit-gallery__row"' }), false)).toHaveLength(1);
  });

  it("wants the gallery's page when the switch is set", () => {
    expect(check(dist({ "index.html": "<html></html>" }), true)).toHaveLength(1);
    expect(check(dist({ "__kit/index.html": "<html></html>" }), true)).toEqual([]);
  });
});
