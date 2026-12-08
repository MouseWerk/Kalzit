import type { ReactNode } from "react";
import type { Block, Inline } from "../handbook/markdown";
import { parseBlocks } from "../handbook/markdown";
import { safeHref } from "../panels/text/markdown";

/**
 * A guide page for the help route, drawn from the handbook's Markdown tree
 * (src/handbook/markdown.ts) as React elements, never as an HTML string. The tree keeps what a
 * list item holds after its first line (indented paragraphs, commands, nested lists and code), so
 * the steps of a page stay in their list. Links are kept only for web, mail and same-site
 * addresses; pictures are left out, their files are not shipped.
 */
export function GuideBlocks({ source }: { source: string }): ReactNode {
  return <Blocks blocks={parseBlocks(source)} />;
}

function InlineNodes({ nodes }: { nodes: readonly Inline[] }): ReactNode {
  // biome-ignore lint/suspicious/noArrayIndexKey: inline parts keep their order
  return nodes.map((node, index) => <InlineNode key={index} node={node} />);
}

function InlineNode({ node }: { node: Inline }): ReactNode {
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
      const href = safeHref(node.href);
      return href === null ? (
        <InlineNodes nodes={node.children} />
      ) : (
        <a href={href} rel="noopener noreferrer">
          <InlineNodes nodes={node.children} />
        </a>
      );
    }
    case "image":
      return null;
  }
}

/** A list item: its text alone when it is one paragraph, else its blocks. */
function Item({ blocks }: { blocks: readonly Block[] }): ReactNode {
  const [first] = blocks;
  if (blocks.length === 1 && first?.type === "paragraph") {
    return <InlineNodes nodes={first.content} />;
  }
  return <Blocks blocks={blocks} />;
}

function Blocks({ blocks }: { blocks: readonly Block[] }): ReactNode {
  return blocks.map((block, index) => {
    const key = `${block.type}-${index}`;
    switch (block.type) {
      case "heading": {
        const Tag = `h${Math.min(6, block.level)}` as "h2";
        return (
          <Tag key={key} id={block.id}>
            <InlineNodes nodes={block.content} />
          </Tag>
        );
      }
      case "paragraph":
        return (
          <p key={key}>
            <InlineNodes nodes={block.content} />
          </p>
        );
      case "code":
        return (
          <pre key={key}>
            <code>{block.text}</code>
          </pre>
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
      case "table":
        return (
          <table key={key}>
            <thead>
              <tr>
                {block.head.map((cell, n) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: columns keep their order
                  <th key={n} scope="col">
                    <InlineNodes nodes={cell} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: rows keep their order
                <tr key={r}>
                  {block.head.map((_, c) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: columns keep their order
                    <td key={c}>
                      <InlineNodes nodes={row[c] ?? []} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        );
      case "rule":
        return <hr key={key} />;
    }
    // Pictures: their files are not shipped.
    return null;
  });
}
