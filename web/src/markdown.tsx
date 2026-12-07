// What agents wrote (a brief, a proposal, a question), drawn from the Markdown blocks the Worker read it into
// (worker/src/models/markdown.ts). Every string is a React text child, so it
// is escaped; links carry only addresses the Worker's check accepted.
import type { MdBlock, MdInline } from "../../worker/src/models/markdown-blocks.ts";

/** Inline Markdown as text and elements: a heading's or a line's words. */
export function Inlines({ nodes }: { nodes: readonly MdInline[] }) {
  return nodes.map((node, i) => {
    switch (node.kind) {
      case "text":
        return node.text;
      case "strong":
        return (
          <strong key={i}>
            <Inlines nodes={node.children} />
          </strong>
        );
      case "em":
        return (
          <em key={i}>
            <Inlines nodes={node.children} />
          </em>
        );
      case "del":
        return (
          <del key={i}>
            <Inlines nodes={node.children} />
          </del>
        );
      case "code":
        return <code key={i}>{node.text}</code>;
      case "break":
        return <br key={i} />;
      case "link":
        return (
          <a key={i} href={node.href} rel="noreferrer noopener">
            <Inlines nodes={node.children} />
          </a>
        );
      default: {
        const _exhaustive: never = node;
        return _exhaustive;
      }
    }
  });
}

function Blocks({ blocks, inList }: { blocks: readonly MdBlock[]; inList: boolean }) {
  // A list item that is one paragraph reads as a line, not a paragraph.
  const only = blocks[0];
  if (inList && blocks.length === 1 && only?.kind === "paragraph") return <Inlines nodes={only.children} />;
  return blocks.map((block, i) => <Block key={i} block={block} />);
}

function Block({ block }: { block: MdBlock }) {
  switch (block.kind) {
    case "heading":
      // The card's title is the h3; the body's headings sit under it.
      return block.level === "major" ? (
        <h4>
          <Inlines nodes={block.children} />
        </h4>
      ) : (
        <h5>
          <Inlines nodes={block.children} />
        </h5>
      );
    case "paragraph":
      return (
        <p>
          <Inlines nodes={block.children} />
        </p>
      );
    case "list": {
      const items = block.items.map((item, i) => (
        <li key={i} className={item.checked === null ? undefined : "task"}>
          {item.checked === null ? null : (
            <>
              <span aria-hidden="true">{item.checked ? "☑ " : "☐ "}</span>
              <span className="visually-hidden">{item.checked ? "Done: " : "To do: "}</span>
            </>
          )}
          <Blocks blocks={item.blocks} inList />
        </li>
      ));
      return block.ordered ? <ol start={block.start === 1 ? undefined : block.start}>{items}</ol> : <ul>{items}</ul>;
    }
    case "code":
      return (
        <pre>
          <code>{block.text}</code>
        </pre>
      );
    case "quote":
      return (
        <blockquote>
          <Blocks blocks={block.blocks} inList={false} />
        </blockquote>
      );
    case "rule":
      return <hr />;
    case "table":
      return (
        <div className="md-table">
          <table>
            <thead>
              <tr>
                {block.header.map((cell, i) => (
                  <th key={i}>
                    <Inlines nodes={cell} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j}>
                      <Inlines nodes={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    default: {
      const _exhaustive: never = block;
      return _exhaustive;
    }
  }
}

/** Markdown blocks as a column of text; nothing when there are none. */
export function Markdown({ blocks, className }: { blocks: readonly MdBlock[]; className?: string }) {
  if (!blocks.length) return null;
  return (
    <div className={className ? `md ${className}` : "md"}>
      <Blocks blocks={blocks} inList={false} />
    </div>
  );
}
