import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";
import {
  compareVersions,
  parseReleaseNotes,
  type ReleaseNotes,
  releaseOf,
  versionOfFile,
} from "./parse.ts";

/**
 * The release notes on the About page, made at build time from docs/releases/v<version>.md.
 *
 * `virtual:kalzit-release-notes` lists the version this build belongs to and every earlier one,
 * newest first, each with the address of its notes in the bundle. The notes of one version are a
 * JSON file of their own, fetched when the page shows them, as the handbook's pages are: none of
 * the text is part of a script or of the language catalogs, and none comes from the internet.
 *
 * The build fails when the notes of this build's version are missing or show nothing: a release
 * cannot ship without its notes on the About page.
 */

export const RELEASE_NOTES_MODULE = "virtual:kalzit-release-notes";
const RESOLVED = `\0${RELEASE_NOTES_MODULE}`;

export interface BuiltReleaseNotes {
  /** The release of this build (its version without a pre-release suffix). */
  current: string;
  /** This version and every earlier one with notes, newest first. */
  releases: ReleaseNotes[];
}

/** Reads the notes of `current` and every earlier version; `docs` is the repository's docs folder. */
export function buildReleaseNotes(docs: string, version: string): BuiltReleaseNotes {
  const current = releaseOf(version);
  const dir = join(docs, "releases");
  const releases: ReleaseNotes[] = [];
  for (const name of readdirSync(dir)) {
    const release = versionOfFile(name);
    if (release === null || compareVersions(release, current) > 0) continue;
    const source = readFileSync(join(dir, name), "utf8");
    releases.push(parseReleaseNotes(release, `releases/${name}`, source));
  }
  releases.sort((a, b) => compareVersions(b.version, a.version));
  const own = releases[0];
  if (own?.version !== current) {
    throw new Error(
      `release notes: docs/releases/v${current}.md is missing; the About page shows the notes of ` +
        "the running version, so a release needs them (docs/process.md)",
    );
  }
  if (own.sections.length === 0) {
    throw new Error(
      `release notes: docs/releases/v${current}.md has no "## Improved" or "## Fixed" section`,
    );
  }
  return { current, releases };
}

/** The ids Vite gets for a file: absolute, with forward slashes. */
function fileId(path: string): string {
  return path.replaceAll("\\", "/");
}

/**
 * Writes a file of the cache only when its content changed, and then through a temporary file
 * and a rename: a build or test run that reads it at the same time never sees half a file.
 */
export function writeIfChanged(file: string, content: string): void {
  if (existsSync(file) && readFileSync(file, "utf8") === content) return;
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, content);
  renameSync(temporary, file);
}

/**
 * The source of `virtual:kalzit-release-notes`. Each version's notes go to a JSON file in `cache`
 * that the module imports as an address (`?url`), as the handbook's search index does.
 */
export function indexSource(built: BuiltReleaseNotes, cache: string): string {
  mkdirSync(cache, { recursive: true });
  const imports: string[] = [];
  const entries = built.releases.map((notes, index) => {
    const file = join(cache, `kalzit-release-notes-${notes.version}.json`);
    writeIfChanged(file, JSON.stringify(notes));
    imports.push(`import u${index} from ${JSON.stringify(`${fileId(file)}?url`)};`);
    return `{ version: ${JSON.stringify(notes.version)}, url: u${index} }`;
  });
  return [
    ...imports,
    `export const CURRENT = ${JSON.stringify(built.current)};`,
    `export const RELEASES = [\n${entries.join(",\n")}\n];`,
    "",
  ].join("\n");
}

/** The Vite plugin; `ui` is the UI's folder, whose parent holds docs/; `version` is this build's. */
export function releaseNotes(ui: string, version: string): Plugin {
  const docs = join(resolve(ui, ".."), "docs");
  const cache = join(ui, "node_modules", ".cache", "kalzit-release-notes");
  return {
    name: "kalzit-release-notes",
    resolveId(id) {
      return id === RELEASE_NOTES_MODULE ? RESOLVED : undefined;
    },
    load(id) {
      if (id !== RESOLVED) return undefined;
      const built = buildReleaseNotes(docs, version);
      for (const release of built.releases) {
        this.addWatchFile(join(docs, "releases", `v${release.version}.md`));
      }
      return indexSource(built, cache);
    },
  };
}
