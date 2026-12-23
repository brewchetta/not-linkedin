// The "New members" strip on /search (migration 0065): up to 8 small cards for accounts that joined in the last
// two weeks, each linking to the profile.
//
// A Server Component: it calls `get_new_members()` on the viewer's own session while the page renders, so no
// client-side fetching and no JavaScript. WHO is in the list is decided inside that `security definer` function
// (companies always; people only if they opted in, and only for a company viewer; never yourself or a disabled
// account). The page passes the viewer's account type only to pick the heading wording.
//
// What a card shows is deliberately thin: photo, name, handle, a person/company tag and a company's industry.
// No join date ("joined 3 days ago") and no ordering by join time: together with other readable data an exact
// date could point at one person (see the header of 0065). parseNewMembers() checks every row first.
//
// Renders nothing at all when the list is empty, so a quiet fortnight leaves no empty box behind.
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { MAX_NEW_MEMBERS, newMembersCopy, parseNewMembers } from "@/lib/new-members";
import Avatar from "./Avatar";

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
      {/* COLUMN SIZING (fixed after a review found long names like "Copperline Credit Union" spilling out of the
          card in the corporate look). The first version used a fixed four columns from `lg`, which left the text
          beside the photo only about 125px wide: too narrow for the corporate side's wide, letter-spaced capitals,
          so names broke mid-word or ran past the card edge. Now the grid fits as many columns as there is room
          for, but never one narrower than 20rem (`auto-fill` + `minmax(min(100%,20rem),1fr)`): three across on
          a laptop, two on a tablet, one on a phone. `min(100%, ...)` lets the single phone column shrink to the
          screen width instead of forcing 20rem (the body clips sideways overflow, it never scrolls). Tailwind
          only sees complete class strings, so the value is written out in full. */}
      <ul className="m-0 grid list-none gap-3 p-0 [grid-template-columns:repeat(auto-fill,minmax(min(100%,20rem),1fr))]">
        {members.map((m) => (
          // `min-w-0` on the grid item and on every flex child below: flex and grid items default to
          // `min-width: auto`, which means "never narrower than my longest unbreakable word", and that is what
          // lets a long word push a box wider than its column. With `min-w-0` the boxes keep their column width
          // and the text wraps inside them.
          <li key={m.handle} className="flex min-w-0">
            <Link
              href={`/p/${m.handle}`}
              className="card flex w-full min-w-0 items-center gap-3 p-3 text-fg no-underline hover:text-fg"
            >
              <Avatar url={m.avatarUrl} name={m.displayName} size="md" />
              {/* `flex-1` gives the text all the room beside the photo. */}
              <span className="min-w-0 flex-1">
                {/* Names, handles and industries WRAP, never truncate, so the whole value is always on screen and in
                    the link's accessible name (WCAG 1.4.10: no loss of information). `[overflow-wrap:anywhere]`
                    breaks inside a word only when a single word is wider than the card, the last resort. */}
                <span className="block font-heading text-lg uppercase leading-tight [overflow-wrap:anywhere]">{m.displayName}</span>
                <span className="mt-1 flex min-w-0 flex-wrap items-center gap-2">
                  {/* The tag is a word, never only a colour (the person/company difference is in the text). */}
                  <span className="tag">{m.accountType}</span>
                  <span className="eyebrow min-w-0 text-muted [overflow-wrap:anywhere]">@{m.handle}</span>
                </span>
                {m.industry && <span className="eyebrow mt-1 block text-muted [overflow-wrap:anywhere]">{m.industry}</span>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
