// The "Resources / Brand kit" trail above a page's heading, and the "← Back to ..." link.
//
// WHY a component: these used to be a plain <p> with links and "/" characters. A screen reader read it as one
// run-on sentence with no landmark, nothing said which entry is the current page, and the links were only
// about 18px tall, too small a target for a thumb (WCAG 1.3.1, 2.4.8, 2.5.8). Now:
//   - <nav aria-label="Breadcrumb"> makes it a named landmark people can jump to, and the <ol> says "list, 2 items";
//   - the "/" separators are `aria-hidden` (decoration, not content);
//   - the last entry is plain text with `aria-current="page"`;
//   - every link is at least 44px tall (`min-h-11`), the comfortable touch size.
import Link from "next/link";

export type Crumb = { label: string; href?: string };

/** `items`: the trail from the top; the last one (no `href`) is the page you are on. */
export function Breadcrumb({ items, className = "m-0" }: { items: Crumb[]; className?: string }) {
  return (
    <nav aria-label="Breadcrumb" className={className}>
      <ol className="m-0 flex list-none flex-wrap items-center gap-x-2 p-0">
        {items.map((item, i) => (
          <li key={i} className="m-0 flex items-center gap-x-2 p-0">
            {i > 0 && <span aria-hidden="true">/</span>}
            {item.href ? (
              <Link href={item.href} className="inline-flex min-h-11 items-center">
                {item.label}
              </Link>
            ) : (
              <span aria-current="page">{item.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** A single "← Back to ..." link. The arrow is decoration, so screen readers skip it ("leftwards arrow"). */
export function BackLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="inline-flex min-h-11 items-center gap-1">
      <span aria-hidden="true">←</span>
      <span>{children}</span>
    </Link>
  );
}
