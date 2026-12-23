// The "Show me in New members" switch on /profile/edit (people only; migration 0065).
//
// It is its OWN small Server Component with its own <form>, so the edit page only needs one line to include it,
// and it reads the current value itself through the owner-only RPC `get_my_spotlight()`: the column has no user
// privileges, so a plain `select` on `people` could not read it.
//
// LOOK: the same build as the edit page's other sections (the Dec 23 2026 restyle, see the top of
// src/app/profile/edit/page.tsx): a `.card` section on a `.card-lift` wrapper, a centred heading, the switch in
// the page's capped middle column (checkbox, bold label, hint indented under it and tied to the box with
// `aria-describedby`), and a centred Save button. The class strings are copied from that page rather than
// imported, because they are local constants there; keep the two in step if the page's spacing changes.
//
// Off unless the person turns it on: being shown as "new" says when you joined, so it must be your choice.
import { createClient } from "@/lib/supabase/server";
import { saveSpotlightSetting } from "../new-members-actions";
import { NEW_MEMBER_WINDOW_DAYS } from "@/lib/new-members";

export default async function SpotlightSetting() {
  const supabase = await createClient();
  // null for a company or a visitor (no `people` row), and on an error; shown as "off" either way.
  const { data: on } = await supabase.rpc("get_my_spotlight");

  return (
    <div className="card-lift">
      <section id="spotlight" aria-labelledby="spotlight-heading" className="card grid grid-cols-1 gap-6 px-5 py-7 sm:gap-8 sm:px-8 sm:py-10">
        <h2 id="spotlight-heading" className="m-0 text-center text-2xl sm:text-3xl">
          New members
        </h2>
        <form action={saveSpotlightSetting} className="m-0 grid grid-cols-1 gap-6 sm:gap-7">
          <div className="mx-auto grid w-full max-w-2xl grid-cols-1 gap-2">
            <label className="flex items-start gap-3">
              <input
                type="checkbox"
                name="spotlight_opt_in"
                defaultChecked={on === true}
                aria-describedby="spotlight-hint"
                className="mt-1 shrink-0"
              />
              <span className="font-bold">
                Show me in &ldquo;New members&rdquo; for my first {NEW_MEMBER_WINDOW_DAYS / 7} weeks
              </span>
            </label>
            <small id="spotlight-hint" className="block pl-8">
              Off unless you turn it on. Companies then see your name, photo and handle in a &ldquo;New members&rdquo; strip on
              their search page until {NEW_MEMBER_WINDOW_DAYS} days after you joined. Other people never see you there, and
              your join date is never shown.
            </small>
          </div>
          {/* Centred like every other section's buttons; the centring is on this wrapper, never on the `.btn`. */}
          <div className="flex flex-wrap justify-center gap-3">
            <button type="submit" className="btn">
              Save
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
