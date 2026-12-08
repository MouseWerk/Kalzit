import { HANDBOOK_PAGES } from "../../../handbook/catalog.ts";
import {
  type Block,
  type Inline,
  parseBlocks,
  plainText,
  resolveRepoPath,
} from "../../../handbook/markdown.ts";
import { HANDBOOK_SCHEME } from "./link.ts";

/**
 * The release notes of docs/releases/v<version>.md as the About page shows them, made at build
 * time (./plugin.ts) and in tests; no imports beyond the handbook's Markdown, so Node runs it.
 *
 * Only what is written for the people who use Kalzit stays: the lead under the title and the
 * sections "Improved" and "Fixed". The checklist for Windows and any other section are left out.
 * A link into the user guide becomes a link into the built-in handbook (`handbook:<slug>#<anchor>`);
 * every other link (the API docs, GitHub, the website) and every picture becomes its text, so
 * nothing on the page needs the internet.
 */

export type ReleaseSectionKind = "improved" | "fixed";

export interface ReleaseSection {
  kind: ReleaseSectionKind;
  blocks: Block[];
}

export interface ReleaseNotes {
  /** "0.8.5" */
  version: string;
  /** The paragraphs between the title and the first section. */
  lead: Block[];
  sections: ReleaseSection[];
}

/** The sections shown, by their heading in the file, in the order the file has them. */
const SHOWN: Record<string, ReleaseSectionKind> = { improved: "improved", fixed: "fixed" };

/** The file name of a version's notes below docs/releases ("v0.8.5.md"), or null. */
export function versionOfFile(name: string): string | null {
  return /^v(\d+\.\d+\.\d+)\.md$/.exec(name)?.[1] ?? null;
}

/**
 * The release a version belongs to: a pre-release or build suffix (`0.9.0-rc.1`, `0.9.0+abc`)
 * is cut off, so a release candidate shows the notes of the release it leads to. Fails on
 * anything that is not `major.minor.patch` with such a suffix.
 */
export function releaseOf(version: string): string {
  const release = /^(\d+\.\d+\.\d+)(?:[-+][0-9A-Za-z.+-]*)?$/.exec(version.trim())?.[1];
  if (release === undefined) {
    throw new Error(`release notes: "${version}" is not a version (major.minor.patch)`);
  }
  return release;
}

/** Orders versions by their release: negative when `a` is older than `b`. */
export function compareVersions(a: string, b: string): number {
  const parts = (version: string) =>
    releaseOf(version)
      .split(".")
      .map((part) => Number(part));
  const left = parts(a);
  const right = parts(b);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** Where a link of the notes leads in Kalzit: a page of the handbook, or nowhere (null). */
export function handbookHref(from: string, href: string): string | null {
  const target = href.trim();
  if (/^[a-z][\w+.-]*:/i.test(target) || target.startsWith("#")) return null;
  const [path = "", anchor] = target.split("#");
  const repoPath = resolveRepoPath(from, path);
  if (repoPath === null) return null;
  const page = HANDBOOK_PAGES.find(
    (candidate) => `docs/${candidate.en}` === repoPath || `docs/${candidate.de}` === repoPath,
  );
  if (page === undefined) return null;
  return `${HANDBOOK_SCHEME}${page.slug}${anchor === undefined || anchor === "" ? "" : `#${anchor}`}`;
}

function inlineOffline(from: string, nodes: readonly Inline[]): Inline[] {
  const out: Inline[] = [];
  const push = (node: Inline) => {
    const last = out.at(-1);
    // Text next to text is one node, so a link that became text reads as one run.
    if (node.type === "text" && last?.type === "text") {
      out[out.length - 1] = { type: "text", text: last.text + node.text };
    } else {
      out.push(node);
    }
  };
  for (const node of nodes) {
    switch (node.type) {
      case "link": {
        const children = inlineOffline(from, node.children);
        const href = handbookHref(from, node.href);
        if (href === null) {
          for (const child of children) push(child);
        } else {
          push({ type: "link", href, children });
        }
        break;
      }
      case "image":
        if (node.alt !== "") push({ type: "text", text: node.alt });
        break;
      case "strong":
      case "em":
        push({ type: node.type, children: inlineOffline(from, node.children) });
        break;
      default:
        push(node);
    }
  }
  return out;
}

function blocksOffline(from: string, blocks: readonly Block[]): Block[] {
  const out: Block[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "heading":
      case "paragraph":
        out.push({ ...block, content: inlineOffline(from, block.content) });
        break;
      case "list":
        out.push({ ...block, items: block.items.map((item) => blocksOffline(from, item)) });
        break;
      case "quote":
        out.push({ ...block, children: blocksOffline(from, block.children) });
        break;
      case "table":
        out.push({
          ...block,
          head: block.head.map((cell) => inlineOffline(from, cell)),
          rows: block.rows.map((row) => row.map((cell) => inlineOffline(from, cell))),
        });
        break;
      case "image":
        // A picture of the notes would be a file outside the bundle: its text stays.
        if (block.alt !== "")
          out.push({ type: "paragraph", content: [{ type: "text", text: block.alt }] });
        break;
      default:
        out.push(block);
    }
  }
  return out;
}

/**
 * Reads one file of docs/releases. `file` is its path below docs/ ("releases/v0.8.5.md"), against
 * which its relative links resolve.
 */
export function parseReleaseNotes(version: string, file: string, source: string): ReleaseNotes {
  const blocks = parseBlocks(source);
  const lead: Block[] = [];
  const sections: ReleaseSection[] = [];
  // Before the first "##": the lead. Under a shown section: its blocks. Elsewhere: left out.
  let into: Block[] | null = lead;
  for (const block of blocks) {
    if (block.type === "heading" && block.level === 1) continue;
    if (block.type === "heading" && block.level === 2) {
      const kind = SHOWN[plainText(block.content).trim().toLowerCase()];
      if (kind === undefined) {
        into = null;
      } else {
        const section: ReleaseSection = { kind, blocks: [] };
        sections.push(section);
        into = section.blocks;
      }
      continue;
    }
    into?.push(block);
  }
  return {
    version,
    lead: blocksOffline(file, lead),
    sections: sections
      .map((section) => ({ kind: section.kind, blocks: blocksOffline(file, section.blocks) }))
      .filter((section) => section.blocks.length > 0),
  };
}
