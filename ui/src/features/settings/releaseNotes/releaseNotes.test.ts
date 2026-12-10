import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CURRENT, RELEASES } from "virtual:kalzit-release-notes";
import { describe, expect, it } from "vitest";
import { dockerContext } from "../../../handbook/build/dockerContext";
import type { Block, Inline } from "../../../handbook/markdown";
import { readHandbookHref } from "./link";
import {
  compareVersions,
  handbookHref,
  parseReleaseNotes,
  type ReleaseNotes,
  releaseOf,
  versionOfFile,
} from "./parse";
import { buildReleaseNotes, writeIfChanged } from "./plugin";
import { notesFile } from "./test/serveNotes";

/**
 * The release notes on the About page: what the build keeps of a file of docs/releases, and that
 * the bundle has the notes of the version it belongs to, so a release cannot ship without them.
 */

const DOCS = resolve(import.meta.dirname, "../../../../../docs");
const SERVER_VERSION = /^version = "([^"]+)"$/m.exec(
  readFileSync(resolve(DOCS, "../server/Cargo.toml"), "utf8"),
)?.[1];

const SAMPLE = `# Kalzit 9.9.9

A short lead with a [guide link](../guide/explore.md#steps) and a picture ![chart](../screenshots/x.png).

## Improved

- Something new, see [Graph filters](../guide/graph-filters.md).
- An API change ([Data sources API](../api/datasources.md)) and [the site](https://kalzit.dev/).

## Fixed

- A **fixed** bug in \`code\`.

## Checklist for Windows (manual)

- Install the MSI and check the signature.

## Install

- Download from GitHub.
`;

function text(nodes: readonly Inline[]): string {
  return nodes
    .map((node) =>
      node.type === "text" || node.type === "code"
        ? node.text
        : node.type === "image"
          ? node.alt
          : text(node.children),
    )
    .join("");
}

function allText(blocks: readonly Block[]): string {
  return blocks
    .map((block) => {
      switch (block.type) {
        case "heading":
        case "paragraph":
          return text(block.content);
        case "list":
          return block.items.map(allText).join("\n");
        case "quote":
          return allText(block.children);
        default:
          return "";
      }
    })
    .join("\n");
}

function links(blocks: readonly Block[]): string[] {
  const out: string[] = [];
  const walkInline = (nodes: readonly Inline[]) => {
    for (const node of nodes) {
      if (node.type === "link") out.push(node.href);
      if (node.type === "link" || node.type === "strong" || node.type === "em") {
        walkInline(node.children);
      }
    }
  };
  const walk = (list: readonly Block[]) => {
    for (const block of list) {
      if (block.type === "paragraph" || block.type === "heading") walkInline(block.content);
      if (block.type === "list") block.items.forEach(walk);
      if (block.type === "quote") walk(block.children);
    }
  };
  walk(blocks);
  return out;
}

const everything = (notes: ReleaseNotes) => [
  ...notes.lead,
  ...notes.sections.flatMap((section) => section.blocks),
];

describe("reading a file of docs/releases", () => {
  const notes = parseReleaseNotes("9.9.9", "releases/v9.9.9.md", SAMPLE);

  it("keeps the lead, Improved and Fixed, in the file's order", () => {
    expect(notes.version).toBe("9.9.9");
    expect(notes.sections.map((section) => section.kind)).toEqual(["improved", "fixed"]);
    expect(allText(notes.lead)).toContain("A short lead");
  });

  it("leaves out the checklist for Windows and any other section", () => {
    const shown = everything(notes)
      .map((block) => allText([block]))
      .join("\n");
    expect(shown).not.toContain("Install the MSI");
    expect(shown).not.toContain("Download from GitHub");
    expect(shown).not.toContain("Checklist");
  });

  it("links into the handbook and turns every other link and picture into text", () => {
    expect(links(everything(notes))).toEqual(["handbook:explore#steps", "handbook:graph-filters"]);
    const shown = allText(everything(notes));
    expect(shown).toContain("An API change (Data sources API) and the site.");
    expect(shown).toContain("a picture chart.");
    expect(shown).not.toContain("http");
  });

  it("keeps emphasis and code", () => {
    const fixed = notes.sections[1]?.blocks[0];
    expect(fixed?.type).toBe("list");
    expect(allText(fixed === undefined ? [] : [fixed])).toBe("A fixed bug in code.");
  });

  it("drops a section that has nothing in it", () => {
    const empty = parseReleaseNotes("1.0.0", "releases/v1.0.0.md", "# Kalzit 1.0.0\n\n## Fixed\n");
    expect(empty.sections).toEqual([]);
  });
});

describe("helpers", () => {
  it("reads the version from a file name", () => {
    expect(versionOfFile("v0.8.5.md")).toBe("0.8.5");
    expect(versionOfFile("v0.8.5.txt")).toBeNull();
    expect(versionOfFile("README.md")).toBeNull();
  });

  it("reads a pre-release as the release it leads to and refuses what is no version", () => {
    expect(releaseOf("0.9.0-rc.1")).toBe("0.9.0");
    expect(releaseOf("0.9.0+build.7")).toBe("0.9.0");
    expect(releaseOf("0.8.5")).toBe("0.8.5");
    expect(compareVersions("0.9.0-rc.1", "0.9.0")).toBe(0);
    expect(compareVersions("0.9.0-rc.1", "0.8.5")).toBeGreaterThan(0);
    expect(() => releaseOf("next")).toThrow(/"next" is not a version/);
    expect(() => releaseOf("1.2")).toThrow(/not a version/);
  });

  it("orders versions by number, not by text", () => {
    expect(compareVersions("0.10.0", "0.9.0")).toBeGreaterThan(0);
    expect(compareVersions("0.8.5", "0.8.5")).toBe(0);
    expect(compareVersions("0.7.5", "0.8.1")).toBeLessThan(0);
  });

  it("finds handbook pages from either language and refuses everything else", () => {
    expect(handbookHref("releases/v1.md", "../guide/de/explore.md")).toBe("handbook:explore");
    expect(handbookHref("releases/v1.md", "../api/datasources.md")).toBeNull();
    expect(handbookHref("releases/v1.md", "https://kalzit.dev/")).toBeNull();
    expect(handbookHref("releases/v1.md", "#improved")).toBeNull();
    expect(readHandbookHref("handbook:explore#steps")).toEqual({
      page: "explore",
      section: "steps",
    });
    expect(readHandbookHref("handbook:explore")).toEqual({ page: "explore" });
    expect(readHandbookHref("https://kalzit.dev/")).toBeNull();
  });
});

describe("the build", () => {
  function docsWith(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "kalzit-notes-"));
    mkdirSync(join(dir, "releases"));
    for (const [name, source] of Object.entries(files)) {
      writeFileSync(join(dir, "releases", name), source);
    }
    return dir;
  }

  it("fails when the notes of the build's version are missing", () => {
    const docs = docsWith({ "v1.0.0.md": "# Kalzit 1.0.0\n\n## Fixed\n\n- One.\n" });
    expect(() => buildReleaseNotes(docs, "1.1.0")).toThrow(/v1\.1\.0\.md is missing/);
  });

  it("fails when the notes of the build's version show nothing", () => {
    const docs = docsWith({
      "v1.1.0.md": "# Kalzit 1.1.0\n\n## Checklist for Windows (manual)\n\n- Check.\n",
    });
    expect(() => buildReleaseNotes(docs, "1.1.0")).toThrow(/no "## Improved" or "## Fixed"/);
  });

  it("lists this version and the earlier ones, newest first, never a later one", () => {
    const docs = docsWith({
      "v1.0.0.md": "# Kalzit 1.0.0\n\n## Fixed\n\n- One.\n",
      "v1.10.0.md": "# Kalzit 1.10.0\n\n## Fixed\n\n- Later.\n",
      "v1.2.0.md": "# Kalzit 1.2.0\n\n## Improved\n\n- Two.\n",
      "notes.md": "not a release",
    });
    const built = buildReleaseNotes(docs, "1.2.0");
    expect(built.releases.map((notes) => notes.version)).toEqual(["1.2.0", "1.0.0"]);
  });

  it("builds a release candidate with the notes of the release it leads to", () => {
    const docs = docsWith({
      "v1.1.0.md": "# Kalzit 1.1.0\n\n## Fixed\n\n- One.\n",
      "v1.2.0.md": "# Kalzit 1.2.0\n\n## Improved\n\n- Two.\n",
    });
    const built = buildReleaseNotes(docs, "1.2.0-rc.1");
    expect(built.current).toBe("1.2.0");
    expect(built.releases.map((notes) => notes.version)).toEqual(["1.2.0", "1.1.0"]);
    expect(() => buildReleaseNotes(docs, "1.3.0-rc.1")).toThrow(/v1\.3\.0\.md is missing/);
  });

  it("writes a cache file whole, and not again when it is the same", () => {
    const dir = mkdtempSync(join(tmpdir(), "kalzit-notes-cache-"));
    const file = join(dir, "notes.json");
    writeIfChanged(file, "{}");
    const first = statSync(file).mtimeMs;
    writeIfChanged(file, "{}");
    expect(statSync(file).mtimeMs).toBe(first);
    writeIfChanged(file, '{"a":1}');
    expect(readFileSync(file, "utf8")).toBe('{"a":1}');
    expect(readdirSync(dir)).toEqual(["notes.json"]);
  });

  it("reads every file of docs/releases", () => {
    const built = buildReleaseNotes(DOCS, SERVER_VERSION ?? "");
    for (const notes of built.releases) {
      expect(notes.sections.length, `v${notes.version}.md`).toBeGreaterThan(0);
    }
  });

  it("reaches the container image's build: every file of notes passes .dockerignore and a COPY", () => {
    const { inContext, inCopy } = dockerContext(resolve(DOCS, ".."));
    const files = readdirSync(join(DOCS, "releases")).filter(
      (name) => versionOfFile(name) !== null,
    );
    expect(files.length).toBeGreaterThan(0);
    for (const name of files) {
      const path = `docs/releases/${name}`;
      expect(inContext(path), `${path} in .dockerignore`).toBe(true);
      expect(inCopy(path), `${path} in a COPY of the Dockerfile`).toBe(true);
    }
    // The fragments of the next release are not built into the UI.
    expect(inContext("docs/releases/unreleased/1-topic.md")).toBe(false);
  });
});

describe("the bundle", () => {
  it("has the notes of the version it belongs to, first, with what users read", async () => {
    // A release bumps server/Cargo.toml and adds docs/releases/v<version>.md in one pull request;
    // without the notes the build and this test fail.
    expect(SERVER_VERSION).toBeDefined();
    const release = releaseOf(SERVER_VERSION ?? "");
    expect(CURRENT).toBe(release);
    expect(RELEASES[0]?.version).toBe(release);
    const notes = JSON.parse(
      readFileSync(notesFile(RELEASES[0]?.url ?? ""), "utf8"),
    ) as ReleaseNotes;
    expect(notes.version).toBe(release);
    expect(notes.sections.length).toBeGreaterThan(0);
    expect(JSON.stringify(notes)).not.toContain("Checklist for Windows");
  });

  it("lists the earlier versions, newest first", () => {
    const versions = RELEASES.map((release) => release.version);
    expect(versions.length).toBeGreaterThan(1);
    expect([...versions].sort((a, b) => compareVersions(b, a))).toEqual(versions);
  });
});
