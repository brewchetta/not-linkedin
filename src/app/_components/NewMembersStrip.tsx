// The "New members" strip on /search (migrations 0065 and 0066): up to 8 accounts that joined in the last two
// weeks, each shown as its NAME, linking to the profile.
//
// A Server Component: it calls `get_new_members()` on the viewer's own session while the page renders, so no
// client-side fetching and no JavaScript. WHO is in the list is decided inside that `security definer` function
// (companies always; people only if they opted in, and only for a company viewer; never yourself or a disabled
// account). The page passes the viewer's account type only to pick the heading wording.
//
// NAMES ONLY (owner, Dec 23 2026): the first version drew a card per member with a photo, @handle, a
// person/company tag and a company's industry. It is now a plain list of names, and the function (0066) returns
// only the handle (for the link) and the name, so it hands out no more than the page shows. Never a join date
// ("joined 3 days ago") and never ordered by join time: together with other readable data an exact date could
// point at one person (see the header of 0065). parseNewMembers() checks every row first.
//
// Renders nothing at all when the list is empty, so a quiet fortnight leaves no empty box behind.
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { MAX_NEW_MEMBERS, newMembersCopy, parseNewMembers } from "@/lib/new-members";

export default async function NewMembersStrip({ viewerType }: { viewerType: unknown }) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_new_members", { p_limit: MAX_NEW_MEMBERS });
  // A failure (for example the function isn't deployed yet) just hides the strip: it is a nice extra, and the
  // search page below it must keep working.
  const members = error ? [] : parseNewMembers(data);
  if (members.length === 0) return null;

  const { heading, blurb } = newMembersCopy(viewerType);
  return (
    // A labelled region, so screen-reader users can jump to it or skip past it to the search results.
    <section aria-labelledby="new-members-heading" className="mb-8 sm:mb-12">
      <h2 id="new-members-heading" className="mb-1">{heading}</h2>
      <p className="mb-4 text-fg-soft">{blurb}</p>
      {/* One `.card` panel holding the list, so the strip reads as one block above the search results.
          COLUMNS (owner, Dec 23 2026): one column on phones, exactly two from tablet width (`md`, 768px) up,
          never three. `grid-cols-1` matters on phones too: a grid's default `auto` column grows to fit the
          longest unbreakable name and would push past the screen edge (the body clips sideways overflow, it
          never scrolls; see CLAUDE.md). `gap-x-8` keeps the two columns clearly apart. */}
      <div className="card px-5 py-3 sm:px-6">
        <ul className="m-0 grid list-none grid-cols-1 gap-x-8 p-0 md:grid-cols-2">
          {members.map((m) => (
            // `min-w-0` lets the item shrink to its column (grid items default to "never narrower than my
            // longest word"), so a long name wraps inside it. The rule under each row (`border-b`, the theme's
            // `border-line` token) separates the names like lines in a list.
            <li key={m.handle} className="min-w-0 border-b border-line last:border-b-0 md:[&:nth-last-child(2):nth-child(odd)]:border-b-0">
              {/* The whole name is the link. It keeps the site's link styling (colour plus underline, so a link is
                  never told apart by colour alone) and the global keyboard focus ring (`:focus-visible` in
                  globals.css). `flex min-h-11 items-center py-2` makes every row a target at least 44px tall,
                  well above WCAG 2.5.8's 24px, even for a one-line name. `[overflow-wrap:anywhere]` breaks inside a
                  word only when one word is wider than the column, the last resort; names are never truncated,
                  so the whole name is always on screen and is the link's accessible name. */}
              <Link
                href={`/p/${m.handle}`}
                className="flex min-h-11 items-center py-2 font-heading text-lg leading-snug [overflow-wrap:anywhere]"
              >
                {m.displayName}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
