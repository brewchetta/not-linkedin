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
      {/* `grid-cols-[minmax(0,1fr)]` pins the phone column to the screen width (a long name wraps instead of
          pushing the page sideways, see the search results below); two columns from `sm`, four from `lg`. */}
      <ul className="m-0 grid list-none grid-cols-[minmax(0,1fr)] gap-3 p-0 sm:grid-cols-2 lg:grid-cols-4">
        {members.map((m) => (
          <li key={m.handle} className="flex">
            <Link
              href={`/p/${m.handle}`}
              className="card flex w-full min-w-0 items-center gap-3 p-3 text-fg no-underline hover:text-fg"
            >
              <Avatar url={m.avatarUrl} name={m.displayName} size="md" />
              <span className="min-w-0">
                {/* Names and handles wrap rather than being cut off (WCAG 1.4.10: no loss of information). */}
                <span className="block break-words font-heading text-lg uppercase leading-tight">{m.displayName}</span>
                <span className="mt-1 flex flex-wrap items-center gap-2">
                  {/* The tag is a word, never only a colour (the person/company difference is in the text). */}
                  <span className="tag">{m.accountType}</span>
                  <span className="eyebrow min-w-0 text-muted [overflow-wrap:anywhere]">@{m.handle}</span>
                </span>
                {m.industry && <span className="eyebrow mt-1 block break-words text-muted">{m.industry}</span>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
