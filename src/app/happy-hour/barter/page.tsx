// Barter / Trade dashboard (Happy Hour, migration 0051): switch it on, say which skills you are
// looking for, search for opted-in people within a radius, then swipe or browse to say yes or pass.
// A mutual yes shows each other's profile and which of your skills would help the other person.
//
// Server Component. Everything private goes through `security definer` database functions that
// check the caller (people only, opted in), so this page only draws what they return. The search
// is submit-only (a normal GET form, not LiveSearch): it takes a budget, and a budgeted search
// must not fire on every keystroke.
import Link from "next/link";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget } from "@/lib/api-limits";
import { COMMON_SKILLS } from "@/lib/common-skills";
import {
  BARTER_HOME,
  CARDS_PER_SEARCH,
  MAX_SKILL_LENGTH,
  MAX_WANTS,
  barterError,
  barterHref,
  barterNotice,
  joinSkills,
  matchSummary,
  parseSkillList,
  parseView,
  type BarterMatch,
  type BarterPerson,
} from "@/lib/barter";
import { RADIUS_OPTIONS, bandLabel, parseRadius } from "@/lib/geo";
import BarterChat from "../../_components/BarterChat";
import BarterCallButton from "../../_components/BarterCallButton";
import BarterCallInbox from "../../_components/BarterCallInbox";
import Avatar from "../../_components/Avatar";
import { Breadcrumb } from "../../_components/Breadcrumb";
import BarterMap from "../../_components/BarterMap";
import HappyHourColumns from "../../_components/HappyHourColumns";
import SwipeDeck from "../../_components/SwipeDeck";
import {
  addBarterWant,
  removeBarterWant,
  resetBarterPasses,
  saveBarterSettings,
  swipeFromList,
} from "../../barter-actions";
import { boardTime, firstParam, getViewer } from "../shared";

// Page title for the browser tab and screen readers (WCAG 2.4.2); the root layout adds " | NotLinkedIn".
export const metadata = { title: "Barter / Trade" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function BarterPage({ searchParams }: Props) {
  const sp = await searchParams;
  const { supabase, user, isCompany } = await getViewer();
  const radius = parseRadius(sp.radius);
  const searchSkills = parseSkillList(sp.skills);
  const view = parseView(sp.view);
  const error = barterError(firstParam(sp.error));
  const notice = barterNotice(firstParam(sp.notice));

  // Companies can't take part (people only): say so and stop. The database refuses them too.
  const header = (
    <div className="mb-8">
      {/* The trail every other Happy Hour page uses (a named landmark with 44px links, see Breadcrumb.tsx). */}
      <Breadcrumb className="relative z-10 m-0" items={[{ label: "Happy Hour", href: "/happy-hour" }, { label: "Barter / Trade" }]} />
      <h1 className="mt-4">Barter / Trade</h1>
      <p className="max-w-2xl">
        Find people near you who have a skill you want, and see if they&apos;d like to swap. You trade what you do for what they do, no money.
        Switch it on, list what you&apos;re looking for, then browse or swipe.
      </p>
      {error && <p role="alert" className="alert max-w-2xl">{error}</p>}
      {notice && <p role="status" className="alert max-w-2xl">{notice}</p>}
    </div>
  );

  if (isCompany) {
    return (
      <HappyHourColumns header={header}>
        <p className="card p-5">Barter / Trade is for people. Companies can read the Barter / Swap threads, but can&apos;t be searched or swipe.</p>
      </HappyHourColumns>
    );
  }

  // The caller's own settings (an owner-only function, like get_my_open_to_matches).
  const { data: mineRows } = await supabase.rpc("get_my_barter");
  const mine = (Array.isArray(mineRows) ? mineRows[0] : mineRows) as { opted_in: boolean; has_location: boolean } | undefined;
  const optedIn = !!mine?.opted_in;

  // What is carried through every form so a button press keeps the search (re-parsed in the actions).
  const keep = (
    <>
      <input type="hidden" name="radius" value={radius} />
      <input type="hidden" name="skills" value={searchSkills.join(",")} />
      <input type="hidden" name="view" value={view} />
    </>
  );

  const settings = (
    // Centred text and a taller card (owner, Dec 2026): more padding and a minimum height, with the content
    // centred in it (`justify-center`) so a short card does not look top-heavy.
    <section className="card mb-8 flex min-h-96 flex-col justify-center p-8 text-center" aria-labelledby="bt-settings">
      <h2 id="bt-settings" className="mt-0 text-2xl">{optedIn ? "You're on Barter / Trade" : "Join Barter / Trade"}</h2>
      <p className="mx-auto max-w-5xl">
        {optedIn
          ? "People near you can find you and swipe on you. They see your name, photo, headline and skills, and a rough distance. Never your exact location."
          : "It's off until you switch it on. When it's on, other members who are on it can find you by skill and a rough distance, and see your name, photo, headline and skills. Your location is rounded to about 5 km and is never shown. Switching off deletes it."}
      </p>
      <form action={saveBarterSettings} className="mx-auto flex w-full max-w-5xl flex-col items-center gap-5">
        {keep}
        <label className="flex items-center justify-center gap-3">
          <input type="checkbox" name="barter_opt_in" defaultChecked={optedIn} className="h-5 w-5" />
          <span>Let people near me find me for skill trades</span>
        </label>
        <div className="w-full">
          {/* The ZIP field stays a sensible width; the explanation under it uses the card's full width. */}
          <div className="mx-auto w-full max-w-md">
          <label htmlFor="bt-zip" className="block">Your ZIP code (US only)</label>
          <input
            id="bt-zip"
            name="zip"
            inputMode="numeric"
            autoComplete="postal-code"
            maxLength={10}
            placeholder={mine?.has_location ? "Saved. Type a new ZIP to change it" : "25301"}
            className="w-full text-center"
          />
          </div>
          <p className="mx-auto mb-0 mt-3 text-sm text-muted">We turn it into a rough area on our own server. It isn&apos;t sent to any outside service. The map on this page is the one exception: your browser asks OpenStreetMap for map pictures, so they can see your IP and the rough area. You can switch the map off there.</p>
        </div>
        <div>
          <button type="submit" className="btn">Save</button>
        </div>
      </form>
    </section>
  );

  if (!optedIn) {
    return <HappyHourColumns header={header}>{settings}</HappyHourColumns>;
  }

  // ---------- opted in: wants, search, matches ----------
  const [{ data: wantRows }, { data: matchRows }, { data: centerRows }] = await Promise.all([
    supabase.rpc("get_my_barter_wants"),
    supabase.rpc("get_my_barter_matches"),
    // The caller's OWN rounded point (owner-only function), used only to centre the optional map.
    supabase.rpc("get_my_barter_center"),
  ]);
  const centerRow = (Array.isArray(centerRows) ? centerRows[0] : centerRows) as { lat: number; lng: number } | undefined;
  const center = centerRow ? { lat: Number(centerRow.lat), lng: Number(centerRow.lng) } : null;
  const wants = (wantRows ?? []) as { skill_id: string; name: string }[];
  const matches = (matchRows ?? []) as BarterMatch[];
  // Calls (migration 0054, a localhost test): drawn only while an admin has switched them on. A missing
  // function (an older database) or any error counts as OFF, so the page never offers a call that can't work.
  const { data: callsOnRaw, error: callsOnError } = await supabase.rpc("barter_calls_enabled");
  const callsOn = !callsOnError && callsOnRaw === true;
  // Handle -> name, so the ring listener can say who is calling with the name shown on the card.
  const matchNames = Object.fromEntries(matches.map((m) => [m.handle, m.display_name]));

  // The search: budget first (fail closed, shown as the usual "too many requests" notice).
  let people: BarterPerson[] = [];
  let searchError: string | null = null;
  if (!(await takeBudget(perAccountBudget.barterSearch(user.id)))) {
    searchError = barterError("rate_limited");
  } else {
    const { data, error: rpcError } = await supabase.rpc("barter_search", {
      radius_mi: radius,
      skill_names: searchSkills,
      max_rows: CARDS_PER_SEARCH,
      skip_rows: 0,
    });
    if (rpcError) searchError = barterError("failed");
    else people = (data ?? []) as BarterPerson[];
  }

  const usingWants = searchSkills.length === 0;
  const lookingFor = usingWants ? wants.map((w) => w.name) : searchSkills;

  // Layout (owner, Dec 2026): only the settings card sits in the two-column frame (on the left, beside the
  // "Your upcoming events" panel on the right). Everything else is drawn UNDER
  // that row at 100% of the page width, so the map and the card grids have all the room.
  const rest = (
    <>
      <section className="card mb-8 p-5" aria-labelledby="bt-wants">
        <h2 id="bt-wants" className="mt-0 text-2xl">Skills I&apos;m looking for</h2>
        {wants.length === 0 ? (
          <p>Add up to {MAX_WANTS} skills. Searches use this list unless you type other skills below.</p>
        ) : (
          <ul className="m-0 mb-4 grid max-w-xl list-none gap-2 p-0">
            {wants.map((w) => (
              <li key={w.skill_id} className="flex items-center justify-between gap-3 border-b border-line pb-2">
                <span className="min-w-0 break-words">{w.name}</span>
                <form action={removeBarterWant} className="m-0">
                  {keep}
                  <input type="hidden" name="skill_id" value={w.skill_id} />
                  <button type="submit" className="btn btn-secondary" aria-label={`Remove ${w.name}`}>Remove</button>
                </form>
              </li>
            ))}
          </ul>
        )}
        <form action={addBarterWant} className="flex max-w-xl flex-wrap items-end gap-3">
          {keep}
          <div className="min-w-0 flex-1">
            <label htmlFor="bt-want" className="block">Add a skill</label>
            <input id="bt-want" name="name" list="bt-skills" maxLength={MAX_SKILL_LENGTH} autoComplete="off" required className="w-full" />
            <datalist id="bt-skills">
              {COMMON_SKILLS.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </div>
          <button type="submit" className="btn">Add</button>
        </form>
      </section>

      <section className="mb-8" aria-labelledby="bt-find">
        <h2 id="bt-find" className="text-2xl">People near you</h2>
        {/* A plain GET form: the search lives in the address, so it can be bookmarked and the back button works. */}
        <form method="get" action={BARTER_HOME} className="card mb-6 flex flex-wrap items-end gap-3 p-5">
          <input type="hidden" name="view" value={view} />
          <div>
            <label htmlFor="bt-radius" className="block">Within</label>
            <select id="bt-radius" name="radius" defaultValue={String(radius)}>
              {RADIUS_OPTIONS.map((r) => (
                <option key={r} value={r}>{r} miles</option>
              ))}
            </select>
          </div>
          <div className="min-w-0 flex-1 basis-56">
            <label htmlFor="bt-skills-q" className="block">Skills (comma separated)</label>
            <input
              id="bt-skills-q"
              name="skills"
              defaultValue={searchSkills.join(", ")}
              placeholder={wants.length ? "Leave blank to use my list" : "Photography, editing"}
              className="w-full"
            />
          </div>
          <button type="submit" className="btn">Search</button>
        </form>

        {searchError && <p role="alert" className="alert">{searchError}</p>}

        {!searchError && (
          <>
            <p className="text-sm text-muted">
              {lookingFor.length > 0 ? <>Looking for {joinSkills(lookingFor)}. </> : <>No skills chosen, so this shows everyone nearby. </>}
              {people.length === 1 ? "1 person" : `${people.length} people`} within {radius} miles.
            </p>
            {/* The map: full width and centred, above the names (owner, Dec 2026). */}
            <BarterMap people={people} radius={radius} center={center} />
            <div className="mb-6">
              <div>
                <p className="mb-4 flex gap-2" role="group" aria-label="How to look at the results">
                  <Link
                    href={barterHref({ radius, skills: searchSkills, view: "list" })}
                    className={view === "list" ? "btn" : "btn btn-secondary"}
                    aria-current={view === "list" ? "page" : undefined}
                  >
                    List
                  </Link>
                  <Link
                    href={barterHref({ radius, skills: searchSkills, view: "swipe" })}
                    className={view === "swipe" ? "btn" : "btn btn-secondary"}
                    aria-current={view === "swipe" ? "page" : undefined}
                  >
                    Swipe
                  </Link>
                </p>

                {view === "swipe" ? (
                  <SwipeDeck people={people} />
                ) : people.length === 0 ? (
                  <p className="card p-5">
                    Nobody to show within {radius} miles. Try a bigger radius or different skills.
                  </p>
                ) : (
                  // 1 column on phones, 2 on tablets (md, 768px), 3 on desktop (lg, 1024px). Each card is centred
                  // text with the avatar stacked above the name (owner, Dec 2026).
                  <ul className="m-0 grid list-none grid-cols-1 gap-6 p-0 md:grid-cols-2 lg:grid-cols-3">
                    {people.map((p) => (
                      <li key={p.handle} className="card min-h-48 p-6 text-center">
                        <div className="flex flex-col items-center gap-3">
                          <Avatar url={p.avatar_url} name={p.display_name} size="md" />
                          <div className="min-w-0">
                            <h3 className="m-0 break-words text-xl">
                              <Link href={`/p/${p.handle}`}>{p.display_name}</Link>
                            </h3>
                            {p.headline && <p className="m-0 break-words text-sm text-muted">{p.headline}</p>}
                          </div>
                        </div>
                        <p className="mb-0 mt-5 text-sm">
                          {bandLabel(p.band)} away{p.offers.length > 0 && <> · offers {joinSkills(p.offers)}</>}
                        </p>
                        <form action={swipeFromList} className="mt-5 flex flex-wrap justify-center gap-3 pb-3">
                          {keep}
                          <input type="hidden" name="handle" value={p.handle} />
                          <button type="submit" name="choice" value="pass" className="btn btn-secondary">Pass</button>
                          <button type="submit" name="choice" value="yes" className="btn">Yes</button>
                        </form>
                      </li>
                    ))}
                  </ul>
                )}

                <form action={resetBarterPasses} className="mt-4">
                  {keep}
                  <button type="submit" className="btn btn-secondary">Show people I passed on again</button>
                </form>
              </div>
            </div>
          </>
        )}
      </section>

      {/* No outer box: each match is a card of its own, in the same 1 / 2 / 3 column grid as the people above. */}
      <section id="matches" aria-labelledby="bt-matches">
        <h2 id="bt-matches" className="mt-0 text-2xl">Your matches</h2>
        {/* Rings when a match calls (only while calls are switched on). Mounted once for the whole page. */}
        {callsOn && <BarterCallInbox names={matchNames} />}
        {matches.length === 0 ? (
          <p className="card mb-0 p-5">No matches yet. A match appears when you and someone else both say yes.</p>
        ) : (
          <ul className="m-0 grid list-none grid-cols-1 gap-6 p-0 md:grid-cols-2 lg:grid-cols-3">
            {matches.map((m) => (
              <li key={m.handle} className="card min-h-48 p-6 text-center">
                <div className="flex flex-col items-center gap-3">
                  <Avatar url={m.avatar_url} name={m.display_name} size="md" />
                  <div className="min-w-0">
                    <h3 className="m-0 break-words text-xl">
                      <Link href={`/p/${m.handle}`}>{m.display_name}</Link>
                    </h3>
                    {m.headline && <p className="m-0 break-words text-sm text-muted">{m.headline}</p>}
                  </div>
                </div>
                <p className="mb-0 mt-5">{matchSummary(m)}</p>
                <p className="mb-0 mt-3 text-sm text-muted">Matched {boardTime(m.matched_at)}</p>
                {/* Opens the chat drawer (migration 0052); nothing is loaded until it is opened. The Call button
                    (migration 0054) appears beside it only while calls are switched on. */}
                <div className="mt-5 flex flex-wrap justify-center gap-4 pb-3">
                  <BarterChat handle={m.handle} name={m.display_name} avatarUrl={m.avatar_url} />
                  {callsOn && <BarterCallButton handle={m.handle} name={m.display_name} />}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );

  return (
    <HappyHourColumns header={header} below={rest}>
      {settings}
    </HappyHourColumns>
  );
}
