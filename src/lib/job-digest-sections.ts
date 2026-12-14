// The EXTRA SECTIONS of the daily email, below the job matches. Pure TypeScript (no `server-only`,
// no `@/` imports) so `npm test` can test every choice made here.
//
// THE IDEA: ONE SMALL SHAPE, MANY SECTIONS
// A section is just `{ id, heading, items, moreNote }` (`DigestSection`). The email builder
// (job-digest-email.ts) knows how to draw ANY section in that shape, and the run
// (job-digest-run.ts) has a list of "section sources" that each fetch some data and call one of
// the pure functions below to turn it into a section. So adding a new section later means:
//   1. write a pure `xxxSection(data, ...)` function here (with tests),
//   2. add a source to the list in job-digest-run.ts that loads the data for ONE person,
// and nothing in the email builder changes.
//
// WHAT EXISTS TODAY (data already in the database)
//   - "watched_listings": new job listings posted in the last 24 hours by companies the person
//     watches (the private watchlist, migration 0031).
//   - "discussed_stories": the news stories people talked about most on the Happy Hour board
//     in the last 24 hours (board threads that hang off a story, migration 0027).
//
// WHAT IS WAITING FOR OTHER FEATURES (see PENDING_SECTION_SOURCES at the bottom)
// Event reminders and sign-up confirmations. Nothing is faked: those sources exist in the run as
// documented stubs that return nothing until the tables exist.
//
// PRIVACY: a section is only ever built from public data (listings, story titles, counts) plus the
// person's OWN private rows (their watchlist), and it goes only to that person's inbox.
import { safeHttpsUrl } from "./job-digest-email.ts";

// ---------- The shape every section has ----------

export type DigestSectionItem = {
  title: string; // plain text from outside, the email builder escapes it
  meta: string; // small grey line under the title ("Acme / 2 new comments"), may be empty
  url: string | null; // https link or null; the email builder re-checks it
};

export type DigestSection = {
  id: string; // stable machine name, e.g. "watched_listings"
  heading: string;
  items: DigestSectionItem[];
  moreNote: string | null; // "+3 more new listings" when a cap cut the list, else null
};

// ---------- Policy numbers (pinned once in the tests) ----------

// "New" means posted within this many hours before the run. It matches the daily schedule, so
// each listing shows up in about one email. (A missed day would drop that day's listings: a
// per-person "last sent" time would fix that, see CLAUDE.md "Not built yet".)
export const NEW_WINDOW_HOURS = 24;
// At most this many listings per company, and this many in total, so one busy company or a long
// watchlist can't turn the email into a wall of text.
export const MAX_LISTINGS_PER_COMPANY = 3;
export const MAX_LISTING_ITEMS = 8;
// Number of stories in the "most discussed" section.
export const MAX_DISCUSSED_STORIES = 3;

// Headlines about watched companies: at most this many, one per company.
export const MAX_WATCHED_HEADLINES = 5;

export const WATCHED_LISTINGS_ID = "watched_listings";
export const WATCHED_HEADLINES_ID = "watched_headlines";
export const DISCUSSED_STORIES_ID = "discussed_stories";

// A link to a page on OUR site: the site address must be a usable https URL, else no link.
function siteLink(site: string | null | undefined, path: string): string | null {
  const base = safeHttpsUrl(site);
  return base ? new URL(path, base).href : null;
}

// ---------- Section 1: new listings at companies the person watches ----------

export type WatchedListing = {
  jobId: string; // job_listings.id (the link is /jobs/<id>)
  title: string;
  companyName: string;
  createdAt: string; // ISO timestamp from the database
};

// Chooses what to show. `now` is a parameter so tests can use a fixed time.
//   - a listing counts when `now - 24h <= createdAt <= now` (exactly 24 hours old still counts;
//     one millisecond older, or dated in the future, does not),
//   - newest first, ties keep the input order,
//   - at most 3 per company, then at most 8 in all,
//   - `moreNote` says how many new listings were left out by those caps.
// Returns null when nothing is new, so the email has no empty section.
export function watchedListingsSection(
  listings: readonly WatchedListing[],
  now: Date,
  site: string | null | undefined,
): DigestSection | null {
  const latest = now.getTime();
  const earliest = latest - NEW_WINDOW_HOURS * 60 * 60 * 1000;
  const fresh = listings
    .map((l) => ({ l, at: Date.parse(l.createdAt) }))
    .filter(({ at }) => Number.isFinite(at) && at >= earliest && at <= latest)
    // Array.prototype.sort is stable, so equal times keep their input order.
    .sort((a, b) => b.at - a.at);

  const perCompany = new Map<string, number>();
  const shown: WatchedListing[] = [];
  for (const { l } of fresh) {
    const used = perCompany.get(l.companyName) ?? 0;
    if (used >= MAX_LISTINGS_PER_COMPANY) continue;
    if (shown.length >= MAX_LISTING_ITEMS) continue;
    perCompany.set(l.companyName, used + 1);
    shown.push(l);
  }
  if (shown.length === 0) return null;

  const hidden = fresh.length - shown.length;
  return {
    id: WATCHED_LISTINGS_ID,
    heading: "New at companies you watch",
    items: shown.map((l) => ({
      title: l.title,
      meta: l.companyName,
      url: siteLink(site, `/jobs/${l.jobId}`),
    })),
    moreNote: hidden > 0 ? `+${hidden} more new ${hidden === 1 ? "listing" : "listings"}` : null,
  };
}

// ---------- Section 2: the most discussed stories on the Happy Hour board ----------

export type DiscussedStory = {
  storyId: string; // news_stories.id (the board's doorway is /happy-hour/story/<id>)
  title: string;
  postCount: number; // visible posts made in the window
};

// The top 3 stories by number of new posts (a story with none is left out), ties broken by title
// so the order never depends on how the database returned the rows.
export function discussedStoriesSection(
  stories: readonly DiscussedStory[],
  site: string | null | undefined,
): DigestSection | null {
  const ranked = stories
    .filter((s) => Number.isInteger(s.postCount) && s.postCount >= 1)
    .sort((a, b) => b.postCount - a.postCount || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0))
    .slice(0, MAX_DISCUSSED_STORIES);
  if (ranked.length === 0) return null;
  return {
    id: DISCUSSED_STORIES_ID,
    heading: "Most discussed on Happy Hour",
    items: ranked.map((s) => ({
      title: s.title,
      meta: `${s.postCount} new ${s.postCount === 1 ? "comment" : "comments"}`,
      url: siteLink(site, `/happy-hour/story/${s.storyId}`),
    })),
    moreNote: null,
  };
}

// ---------- Section 3: fresh headlines about companies the person watches ----------

export type WatchedHeadline = {
  storyId: string; // news_stories.id (link: the board's /happy-hour/story/<id> doorway)
  title: string;
  companyName: string;
  firstSeenAt: string; // when we first saw the headline (ISO), not CNBC's publish time
};

// One headline per company (its newest), only headlines first seen within the last 24 hours
// (same inclusive window as the listings), newest first with ties in input order, at most 5, and
// "+N more" for the companies left out by the cap. A story shared by two watched companies
// (stories belong to a ticker) appears once. Null when nothing is fresh.
export function watchedHeadlinesSection(
  headlines: readonly WatchedHeadline[],
  now: Date,
  site: string | null | undefined,
): DigestSection | null {
  const latest = now.getTime();
  const earliest = latest - NEW_WINDOW_HOURS * 60 * 60 * 1000;
  const fresh = headlines
    .map((h) => ({ h, at: Date.parse(h.firstSeenAt) }))
    .filter(({ at }) => Number.isFinite(at) && at >= earliest && at <= latest)
    .sort((a, b) => b.at - a.at);

  const seenCompanies = new Set<string>();
  const seenStories = new Set<string>();
  const picked: WatchedHeadline[] = [];
  for (const { h } of fresh) {
    if (seenCompanies.has(h.companyName) || seenStories.has(h.storyId)) continue;
    seenCompanies.add(h.companyName);
    seenStories.add(h.storyId);
    picked.push(h);
  }
  if (picked.length === 0) return null;

  const shown = picked.slice(0, MAX_WATCHED_HEADLINES);
  const hidden = picked.length - shown.length;
  return {
    id: WATCHED_HEADLINES_ID,
    heading: "In the news at companies you watch",
    items: shown.map((h) => ({ title: h.title, meta: h.companyName, url: siteLink(site, `/happy-hour/story/${h.storyId}`) })),
    moreNote: hidden > 0 ? `+${hidden} more ${hidden === 1 ? "headline" : "headlines"}` : null,
  };
}

// ---------- Sections that wait for other features ----------

// Documentation as data: each entry is a section the owner wants in the email but whose data does
// not exist yet. The run has a stub source for each (job-digest-run.ts) that returns nothing.
// When the feature lands: add a pure `xxxSection` function above, make the stub load real data,
// delete the entry here. A test makes sure every pending id is unique and not already built.
export const PENDING_SECTION_SOURCES: readonly { id: string; waitsFor: string }[] = [
  {
    id: "calendar_reminders",
    waitsFor: "the community calendar (session 'calendar'): only events the person opted in to, never everyone's",
  },
  {
    id: "signup_confirmations",
    waitsFor: "workshop and volunteer sign-up (session 'signup'): the person's own sign-ups for the coming days",
  },
  {
    id: "signup_event_reminders",
    waitsFor: "workshop sign-up (session 'signup'): a reminder before an event the person signed up for",
  },
  {
    id: "volunteer_shift_reminders",
    waitsFor: "volunteer sign-up (session 'signup'): reminders for the person's own upcoming shifts",
  },
];
