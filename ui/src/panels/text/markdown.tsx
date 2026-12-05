import type { ReactNode } from "react";
import { isSafeHref } from "../fieldConfig/fieldConfig";
import "../viz.css";

/**
 * A small Markdown renderer that builds React elements and never HTML strings, so nothing a
 * panel's text contains can become markup or script: raw HTML shows as the text it is. It knows
 * headings, paragraphs, emphasis, inline code, code blocks, lists, quotes, rules, tables and
 * links. Links are kept only for web, mail and same-site addresses.
 */

export function safeHref(href: string): string | null {
  const trimmed = href.trim();
  return isSafeHref(trimmed) ? trimmed : null;
}

type Variables = Readonly<Record<string, string>>;
const NONE: Variables = {};

/**
 * How links are shown: followed (`follow`), or, for text nobody here wrote (a model's answer),
 * only those that stay on this server; one that leaves it is plain text with its host
 * (`external-as-text`), so a crafted link cannot carry data away with one click.
 */
export type LinkMode = "follow" | "external-as-text";

/** The place an address leads to when it leaves this server, else undefined. */
function externalHost(href: string): string | undefined {
  const origin = globalThis.location?.origin ?? "http://kalzit.invalid";
  try {
    const url = new URL(href, origin);
    if (url.protocol === "mailto:") {
      return url.pathname;
    }
    return url.origin === new URL(origin).origin ? undefined : url.host;
  } catch {
    return href;
  }
}

/** `$name`, `${name}` and `[[name]]` replaced by the variable's value; unknown names stay. */
export function interpolate(text: string, variables: Readonly<Record<string, string>>): string {
  return text.replace(
    /\$\{(\w+)\}|\[\[(\w+)\]\]|\$(\w+)/g,
    (
      match,
      braced: string | undefined,
      bracketed: string | undefined,
      plain: string | undefined,
    ) => {
      const name = braced ?? bracketed ?? plain ?? "";
      return Object.hasOwn(variables, name) ? (variables[name] as string) : match;
    },
  );
}

// Every part has an upper length, so a long run of "[", "*" or "`" without a closing mark costs
// a bounded scan per position instead of one to the end of the text: parsing stays linear. A
// backslash keeps a mark as text only before the marks themselves (`\*`, `\_`, `` \` ``, `\[`,
// `\]`), and two backslashes become one only in a run that ends at such a mark (`\\\*` is `\*`),
// so other backslashes stay as typed: `C:\Users\me\.ssh`, `\\server\share`, `\\\`, `\$name`.
// A run of backslashes is matched whole, of any length, and `backslashes` decides what it shows.
const INLINE =
  /(`{1,10})([\s\S]{0,2000}?)\1|\*\*([^*]{1,500})\*\*|__([^_]{1,500})__|\*([^*\s][^*]{0,499})\*|_([^_\s][^_]{0,499})_|\[([^\]]{1,500})\]\(((?:[^()\s]|\([^()\s]{0,200}\)){1,2000})\)|(\\+)/;

/** The marks a backslash keeps as text inside a line. */
const INLINE_MARKS = new Set(["*", "_", "`", "[", "]"]);

/**
 * What a run of backslashes shows before `next`: before a mark every two become one and an odd
 * one left over escapes the mark (`taken` is then 1: the mark is shown as text); otherwise the
 * run as typed.
 */
function backslashes(run: string, next: string | undefined): { shown: string; taken: number } {
  if (next === undefined || !INLINE_MARKS.has(next)) {
    return { shown: run, taken: 0 };
  }
  const half = "\\".repeat(Math.floor(run.length / 2));
  return run.length % 2 === 1 ? { shown: `${half}${next}`, taken: 1 } : { shown: half, taken: 0 };
}

/** A run of backslashes and the mark after it, with every two backslashes made one. */
function halve(_: string, before: string, run: string, mark: string): string {
  return `${before}${"\\".repeat(Math.floor(run.length / 2))}${mark}`;
}

/**
 * A line of a paragraph with the escape of a mark that would start a block taken off: `\#`,
 * `\>`, `\-`, `\+` at its start and `\.` or `\)` after leading digits. In a run of backslashes
 * before such a mark two become one (`\\#` and `\\\#` both show `\#`).
 */
function lineStart(line: string): string {
  return line.replace(/^(\s*)(\\+)([#>+-])/, halve).replace(/^(\s*\d+)(\\+)([.)])/, halve);
}

/** Inline Markdown: code, strong, emphasis, links and escapes; the rest is text. */
export function inline(
  text: string,
  key = "i",
  variables: Variables = NONE,
  links: LinkMode = "follow",
): ReactNode[] {
  const fill = (part: string) => interpolate(part, variables);
  const nodes: ReactNode[] = [];
  let rest = text;
  let n = 0;
  while (rest !== "") {
    const match = INLINE.exec(rest);
    if (match === null) {
      nodes.push(fill(rest));
      break;
    }
    if (match.index > 0) {
      nodes.push(fill(rest.slice(0, match.index)));
    }
    const id = `${key}-${n++}`;
    const [whole, , code, strong1, strong2, em1, em2, label, href, run] = match;
    let taken = 0;
    if (run !== undefined) {
      const after = backslashes(run, rest[match.index + whole.length]);
      nodes.push(after.shown);
      taken = after.taken;
    } else if (code !== undefined) {
      // One space on each side pads a code that starts or ends with a backtick (CommonMark).
      const padded =
        code.length > 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim() !== "";
      nodes.push(<code key={id}>{fill(padded ? code.slice(1, -1) : code)}</code>);
    } else if (strong1 !== undefined || strong2 !== undefined) {
      nodes.push(
        <strong key={id}>{inline(strong1 ?? strong2 ?? "", id, variables, links)}</strong>,
      );
    } else if (em1 !== undefined || em2 !== undefined) {
      nodes.push(<em key={id}>{inline(em1 ?? em2 ?? "", id, variables, links)}</em>);
    } else if (label !== undefined && href !== undefined) {
      const safe = safeHref(href);
      const host = safe === null || links === "follow" ? undefined : externalHost(safe);
      nodes.push(
        host !== undefined ? (
          <span key={id}>
            {inline(label, id, variables, links)}
            <span className="md-link-text__host"> ({host})</span>
          </span>
        ) : safe === null ? (
          fill(label)
        ) : (
          <a key={id} href={safe} rel="noopener noreferrer">
            {inline(label, id, variables, links)}
          </a>
        ),
      );
    }
    rest = rest.slice(match.index + whole.length + taken);
  }
  return nodes;
}

const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

function cellsOf(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

/**
 * Block Markdown to React elements. Variables are filled in after parsing and only into text,
 * so a value can never add a link, emphasis or anything else.
 */
export function markdown(
  source: string,
  variables: Variables = NONE,
  /** How many levels headings move down; panel text sits below the panel's own title. */
  headingShift = 2,
  links: LinkMode = "follow",
): ReactNode[] {
  const text = (part: string, key?: string) => inline(part, key, variables, links);
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let k = 0;
  const key = () => `b${k++}`;
  while (i < lines.length) {
    const line = lines[i] as string;
    if (line.trim() === "") {
      i++;
      continue;
    }
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence !== null) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] as string).trim().startsWith(fence[1] as string)) {
        body.push(lines[i] as string);
        i++;
      }
      i++;
      blocks.push(
        <pre key={key()}>
          <code>{interpolate(body.join("\n"), variables)}</code>
        </pre>,
      );
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading !== null) {
      const level = Math.min(6, (heading[1] as string).length + headingShift);
      const Tag = `h${level}` as "h3";
      blocks.push(<Tag key={key()}>{text(heading[2] as string)}</Tag>);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push(<hr key={key()} />);
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i] as string)) {
        quoted.push((lines[i] as string).replace(/^\s*>\s?/, ""));
        i++;
      }
      blocks.push(
        <blockquote key={key()}>
          {markdown(quoted.join("\n"), variables, headingShift, links)}
        </blockquote>,
      );
      continue;
    }
    const bullet = /^\s*([-*+]|\d+[.)])\s+/;
    if (bullet.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const entries: string[] = [];
      while (i < lines.length && bullet.test(lines[i] as string)) {
        entries.push((lines[i] as string).replace(bullet, ""));
        i++;
      }
      const children = entries.map((entry, n) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: list entries keep their order
        <li key={n}>{text(entry, `l${n}`)}</li>
      ));
      blocks.push(ordered ? <ol key={key()}>{children}</ol> : <ul key={key()}>{children}</ul>);
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1] as string)) {
      const head = cellsOf(line);
      const body: string[][] = [];
      i += 2;
      while (i < lines.length && (lines[i] as string).includes("|")) {
        body.push(cellsOf(lines[i] as string));
        i++;
      }
      blocks.push(
        <div key={key()} className="text-panel__table">
          <table>
            <thead>
              <tr>
                {head.map((cell, n) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: columns keep their order
                  <th key={n} scope="col">
                    {text(cell, `h${n}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {body.map((row, r) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: rows keep their order
                <tr key={r}>
                  {head.map((_, c) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: columns keep their order
                    <td key={c}>{text(row[c] ?? "", `c${r}-${c}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    const paragraph: string[] = [];
    while (
      i < lines.length &&
      (lines[i] as string).trim() !== "" &&
      !/^\s*(#{1,6}\s|```|~~~|>|[-*+]\s|\d+[.)]\s)/.test(lines[i] as string)
    ) {
      paragraph.push(lineStart((lines[i] as string).trim()));
      i++;
    }
    if (paragraph.length === 0) {
      // A line no block takes (such as a lone "|"): shown as text so nothing is lost.
      paragraph.push(lineStart(line.trim()));
      i++;
    }
    blocks.push(<p key={key()}>{text(paragraph.join(" "))}</p>);
  }
  return blocks;
}
