// Draws a job description written in our small markdown subset (see src/lib/rich-text.ts).
//
// HOW IT STAYS SAFE: the text is parsed into a tree of known pieces (heading, paragraph, list,
// callout, divider; bold, italic, highlight, link). This file draws each piece with a fixed React
// element. There is no `dangerouslySetInnerHTML` and no HTML is ever read from the text, and React
// escapes every string, so nothing a company types can become a tag, a script or an attribute. The
// only attribute that comes from the text is a link's `href`, and the parser has already refused
// everything except https links (`safeLinkUrl`).
//
// It has no state and no browser-only code, so the SAME component draws the finished posting on the
// server (/jobs/[id]) and the live preview inside the editor (a Client Component).
//
// STYLING uses only the shared tokens and classes (never a side name), so it looks right in the
// worker and the corporate look: headings and lists get the base styles from globals.css,
// the highlight is the shared `.highlight` marker, and the callout is `.callout`.
import type { ReactNode } from "react";
//
// `options` picks the flavor: job postings and collab projects use the default ("full"); profile texts
// pass PROFILE_PARSE from src/lib/profile-text.ts ("basic": no headings, callouts, dividers or
// highlights, and at most 5 links). It is a plain object, so a Server Component can pass it too.
import { parseBlocks, type Block, type Inline, type ParseOptions } from "@/lib/rich-text";

function renderInline(nodes: Inline[]): ReactNode[] {
  return nodes.map((node, i) => {
    switch (node.t) {
      case "text":
        return node.text;
      case "strong":
        return <strong key={i}>{renderInline(node.children)}</strong>;
      case "em":
        return <em key={i}>{renderInline(node.children)}</em>;
      case "mark":
        // `.highlight` is the shared marker-swipe class (a tinted block behind a few key words). The
        // semibold weight keeps the emphasis visible where the tint is faint (the corporate look),
        // so the highlight never relies on colour alone.
        return (
          <mark key={i} className="highlight font-semibold">
            {renderInline(node.children)}
          </mark>
        );
      case "link":
        // New tab, and no referrer or search-engine credit for a link a company chose to write.
        // The visually hidden words tell a screen-reader user what the link will do.
        return (
          <a key={i} href={node.href} target="_blank" rel="noopener noreferrer nofollow ugc">
            {node.label}
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        );
    }
  });
}

// Lines of one paragraph or callout. A single line break inside a paragraph is kept as a break, so
// older postings written as plain text (one line per row) look the same as before.
function renderLines(lines: Inline[][]): ReactNode[] {
  return lines.flatMap((line, i) => (i === 0 ? [renderInline(line)] : [<br key={`br${i}`} />, renderInline(line)]));
}

function renderBlock(block: Block, i: number): ReactNode {
  switch (block.t) {
    case "heading": {
      // The page's own title is the h1, so description headings start at h2.
      const Tag = block.level === 2 ? "h2" : "h3";
      return <Tag key={i}>{renderInline(block.children)}</Tag>;
    }
    case "paragraph":
      return <p key={i}>{renderLines(block.lines)}</p>;
    case "list": {
      // No class on purpose: plain lists get the shared list styles (bullets or numbers) from globals.css.
      const Tag = block.ordered ? "ol" : "ul";
      return (
        <Tag key={i}>
          {block.items.map((item, j) => (
            <li key={j}>{renderInline(item)}</li>
          ))}
        </Tag>
      );
    }
    case "callout":
      return (
        <div key={i} className="callout">
          {block.lines.map((line, j) => (
            <p key={j}>{renderInline(line)}</p>
          ))}
        </div>
      );
    case "rule":
      return <hr key={i} className="my-8 border-0 border-t-2 border-line" />;
  }
}

export default function RichText({ markdown, className, options }: { markdown: string; className?: string; options?: ParseOptions }) {
  const { blocks } = parseBlocks(markdown, options);
  return <div className={className}>{blocks.map(renderBlock)}</div>;
}
