import { RELEASES } from "virtual:kalzit-release-notes";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { fetchOwnFile } from "../../../api/client";
import { Button } from "../../../components/Button";
import type { Block, Inline } from "../../../handbook/markdown";
import { HandbookLink, type HandbookSlug } from "../../../help/handbook";
import { type MessageKey, useI18n } from "../../../i18n/i18n";
import { readHandbookHref } from "./link";
import type { ReleaseNotes as Notes, ReleaseSectionKind } from "./parse";
import "../settings.css";

/**
 * The release notes on the About page: this version open, the earlier ones below, each closed
 * until it is opened. The notes are part of the bundle (./plugin.ts), so they show without the
 * internet; each version's notes are a file of their own, fetched when they are first shown.
 * The notes are written in English and shown as written; the frame around them is translated.
 *
 * The notes are drawn by the small renderer below, not by the handbook's `Blocks`
 * (src/handbook/Article.tsx): that one resolves links through src/handbook/content.ts, which
 * holds the handbook's whole page index (about 14.5 kB gzip), and it brings handbook.css (3.4 kB
 * gzip), the copy button with clipboard and toasts, and the organization hooks of its app links.
 * The notes need none of it: the build already made every link a handbook link or text, and they
 * have no section anchors, callouts, pictures or code headers.
 */

type Release = (typeof RELEASES)[number];

/** A version's notes, a file of the bundle. */
export async function loadReleaseNotes(release: Release): Promise<Notes> {
  const file = await fetchOwnFile(release.url);
  if (file === null) throw new Error(`release notes ${release.version}: not in the bundle`);
  return JSON.parse(await file.text()) as Notes;
}

const SECTION_TITLE: Record<ReleaseSectionKind, MessageKey> = {
  improved: "handbook.releaseNotes.improved",
  fixed: "handbook.releaseNotes.fixed",
};

export default function ReleaseNotes() {
  const { language, t } = useI18n();
  const id = useId();
  const [current, ...earlier] = RELEASES;
  return (
    <div className="about-notes">
      {language === "en" ? null : (
        <p className="about-text">{t("handbook.releaseNotes.english")}</p>
      )}
      {current === undefined ? null : (
        <section className="about-notes__current" aria-labelledby={id}>
          <h4 id={id} className="about-card__subtitle">
            {t("handbook.releaseNotes.current", { version: current.version })}
          </h4>
          <NotesBody release={current} />
        </section>
      )}
      {earlier.length === 0 ? null : (
        <section className="about-notes__earlier" aria-labelledby={`${id}-earlier`}>
          <h4 id={`${id}-earlier`} className="about-card__subtitle">
            {t("handbook.releaseNotes.earlier")}
          </h4>
          <ul className="about-notes__list">
            {earlier.map((release) => (
              <li key={release.version}>
                <EarlierVersion release={release} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** An earlier version: closed, its notes fetched the first time it is opened. */
function EarlierVersion({ release }: { release: Release }) {
  const { t } = useI18n();
  const [opened, setOpened] = useState(false);
  return (
    <details
      className="about-notes__version"
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true);
      }}
    >
      <summary>{t("handbook.releaseNotes.version", { version: release.version })}</summary>
      {opened ? <NotesBody release={release} /> : null}
    </details>
  );
}

function NotesBody({ release }: { release: Release }) {
  const { t } = useI18n();
  const notes = useQuery({
    queryKey: ["release-notes", release.version],
    queryFn: () => loadReleaseNotes(release),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  if (notes.isError) {
    return (
      <div className="about-notes__failed">
        <p className="about-text" role="alert">
          {t("handbook.releaseNotes.failed", { version: release.version })}
        </p>
        <Button size="small" onClick={() => void notes.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }
  if (notes.data === undefined) {
    return (
      <p className="about-text" role="status">
        {t("handbook.releaseNotes.loading")}
      </p>
    );
  }
  const { lead, sections } = notes.data;
  return (
    <div className="about-notes__body" lang="en">
      <Blocks blocks={lead} />
      {sections.map((section) => (
        <div key={section.kind} className="about-notes__section">
          <h5 className="about-notes__heading">{t(SECTION_TITLE[section.kind])}</h5>
          <Blocks blocks={section.blocks} />
        </div>
      ))}
    </div>
  );
}

function Blocks({ blocks }: { blocks: readonly Block[] }) {
  return blocks.map((block, index) => {
    const key = `${block.type}-${index}`;
    switch (block.type) {
      case "heading":
        return (
          <p key={key} className="about-notes__subheading">
            <InlineNodes nodes={block.content} />
          </p>
        );
      case "paragraph":
        return (
          <p key={key}>
            <InlineNodes nodes={block.content} />
          </p>
        );
      case "list": {
        const items = block.items.map((item, n) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: list items keep their order
          <li key={n}>
            <Item blocks={item} />
          </li>
        ));
        return block.ordered ? (
          <ol key={key} start={block.start === 1 ? undefined : block.start}>
            {items}
          </ol>
        ) : (
          <ul key={key}>{items}</ul>
        );
      }
      case "quote":
        return (
          <blockquote key={key}>
            <Blocks blocks={block.children} />
          </blockquote>
        );
      case "code":
        return (
          <pre key={key}>
            <code>{block.text}</code>
          </pre>
        );
      case "table":
        // Release notes have no tables; one would read as its rows, one line each.
        return block.rows.map((row, r) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows keep their order
          <p key={`${key}-${r}`}>
            {row.map((cell, c) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: cells keep their order
              <span key={c}>
                {c === 0 ? null : " | "}
                <InlineNodes nodes={cell} />
              </span>
            ))}
          </p>
        ));
      default:
        return null;
    }
  });
}

/** A list item: its text alone when it is one paragraph, else its blocks. */
function Item({ blocks }: { blocks: readonly Block[] }) {
  const [first] = blocks;
  if (blocks.length === 1 && first?.type === "paragraph") {
    return <InlineNodes nodes={first.content} />;
  }
  return <Blocks blocks={blocks} />;
}

function InlineNodes({ nodes }: { nodes: readonly Inline[] }) {
  return nodes.map((node, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: inline parts keep their order
    <InlineNode key={index} node={node} />
  ));
}

function InlineNode({ node }: { node: Inline }) {
  switch (node.type) {
    case "text":
      return node.text;
    case "code":
      return <code>{node.text}</code>;
    case "strong":
      return (
        <strong>
          <InlineNodes nodes={node.children} />
        </strong>
      );
    case "em":
      return (
        <em>
          <InlineNodes nodes={node.children} />
        </em>
      );
    case "link": {
      const label = <InlineNodes nodes={node.children} />;
      // The build keeps only links into the handbook; anything else reads as its text.
      const target = readHandbookHref(node.href);
      if (target === null) return label;
      return (
        <HandbookLink target={{ page: target.page as HandbookSlug, section: target.section }}>
          {label}
        </HandbookLink>
      );
    }
    case "image":
      return node.alt;
  }
}
