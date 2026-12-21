// The page shown when a page does not exist, or when the visitor is not allowed to see it (a screening interview
// of another company's job, say: the site answers "not found" rather than "forbidden", so nobody can learn that
// such a page exists). It replaces Next's plain default "404: This page could not be found." screen, which has none
// of the site's look, no navigation back and (with the title below) no useful tab title.
//
// It sits inside the root layout, so the navigation bar, skip link and footer all stay available and the right
// look (worker or corporate) is used. It uses only the shared semantic classes, like every other page.
import Link from "next/link";

// Next adds the 404 status itself. The title is for the tab and for screen readers (WCAG 2.4.2).
export const metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <div className="mx-auto max-w-2xl py-12">
      <h1>Page not found</h1>
      <p>
        We could not find that page. It may have moved, the link may be mistyped, or you may not have access to it.
      </p>
      <p>
        <Link href="/search" className="btn">
          Back to search
        </Link>
      </p>
    </div>
  );
}
