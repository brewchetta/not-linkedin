// Tests for src/lib/job-digest-sections.ts: which extra items go into the daily email.
// Expected values are worked out by hand in the comments. Run with `npm test`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DISCUSSED_STORIES_ID,
  MAX_DISCUSSED_STORIES,
  MAX_LISTINGS_PER_COMPANY,
  MAX_LISTING_ITEMS,
  NEW_WINDOW_HOURS,
  PENDING_SECTION_SOURCES,
  WATCHED_LISTINGS_ID,
  WATCHED_HEADLINES_ID,
  MAX_WATCHED_HEADLINES,
  watchedHeadlinesSection,
  type WatchedHeadline,
  discussedStoriesSection,
  watchedListingsSection,
  type WatchedListing,
} from "./job-digest-sections.ts";

const NOW = new Date("2026-12-15T18:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const SITE = "https://site.example";

function listing(n: number, company = "Acme", createdAt = ago(HOUR)): WatchedListing {
  return { jobId: `job-${n}`, title: `Job ${n}`, companyName: company, createdAt };
}

describe("policy numbers (pinned with literals)", () => {
  it("are what the owner agreed", () => {
    assert.equal(NEW_WINDOW_HOURS, 24);
    assert.equal(MAX_LISTINGS_PER_COMPANY, 3);
    assert.equal(MAX_LISTING_ITEMS, 8);
    assert.equal(MAX_DISCUSSED_STORIES, 3);
    assert.equal(MAX_WATCHED_HEADLINES, 5);
  });
});

describe("watchedListingsSection", () => {
  it("returns null when there is nothing new (or no input)", () => {
    assert.equal(watchedListingsSection([], NOW, SITE), null);
    assert.equal(watchedListingsSection([listing(1, "Acme", ago(25 * HOUR))], NOW, SITE), null);
  });

  it("window: exactly 24 hours old counts, one millisecond older does not, 'now' counts, the future does not", () => {
    const s = watchedListingsSection(
      [
        listing(1, "A", ago(24 * HOUR)), // exactly on the edge: in
        listing(2, "B", ago(24 * HOUR + 1)), // one ms too old: out
        listing(3, "C", ago(0)), // exactly now: in
        listing(4, "D", ago(-1)), // one ms in the future: out
      ],
      NOW,
      SITE,
    );
    assert.ok(s);
    assert.deepEqual(s.items.map((i) => i.title), ["Job 3", "Job 1"]); // newest first
    assert.equal(s.moreNote, null, "listings outside the window are not 'more'");
  });

  it("ignores listings with an unreadable date", () => {
    assert.equal(watchedListingsSection([listing(1, "A", "not a date")], NOW, SITE), null);
  });

  it("sorts newest first and keeps input order for equal times", () => {
    const t = ago(2 * HOUR);
    const s = watchedListingsSection([listing(1, "A", ago(3 * HOUR)), listing(2, "B", t), listing(3, "C", t), listing(4, "D", ago(HOUR))], NOW, SITE);
    assert.ok(s);
    assert.deepEqual(s.items.map((i) => i.title), ["Job 4", "Job 2", "Job 3", "Job 1"]);
  });

  it("per company: 3 shown, a 4th is cut and counted (both sides of the cap)", () => {
    const three = watchedListingsSection([1, 2, 3].map((n) => listing(n)), NOW, SITE);
    assert.ok(three);
    assert.equal(three.items.length, 3);
    assert.equal(three.moreNote, null);
    const four = watchedListingsSection([1, 2, 3, 4].map((n) => listing(n)), NOW, SITE);
    assert.ok(four);
    assert.equal(four.items.length, 3);
    assert.equal(four.moreNote, "+1 more new listing", "singular");
  });

  it("total: 8 shown, a 9th is cut (3 companies x 3 = 9 candidates -> 8 shown, 1 more)", () => {
    const nine = ["A", "B", "C"].flatMap((c, ci) => [1, 2, 3].map((n) => listing(ci * 10 + n, c)));
    const s = watchedListingsSection(nine, NOW, SITE);
    assert.ok(s);
    assert.equal(s.items.length, 8);
    assert.equal(s.moreNote, "+1 more new listing");
    const eight = watchedListingsSection(nine.slice(0, 8), NOW, SITE);
    assert.ok(eight);
    assert.equal(eight.moreNote, null);
  });

  it("the more-note adds up both caps (5 at one company: 3 shown, 2 cut; plural)", () => {
    const s = watchedListingsSection([1, 2, 3, 4, 5].map((n) => listing(n)), NOW, SITE);
    assert.ok(s);
    assert.equal(s.moreNote, "+2 more new listings");
  });

  it("a company at its cap does not block other companies", () => {
    const s = watchedListingsSection([1, 2, 3, 4].map((n) => listing(n, "A")).concat([listing(9, "B")]), NOW, SITE);
    assert.ok(s);
    assert.deepEqual(s.items.map((i) => i.meta), ["A", "A", "A", "B"]);
  });

  it("builds item links on our own site, or null without a usable https site address", () => {
    const s = watchedListingsSection([listing(1)], NOW, SITE);
    assert.ok(s);
    assert.equal(s.id, WATCHED_LISTINGS_ID);
    assert.equal(s.items[0].url, "https://site.example/jobs/job-1");
    assert.equal(s.items[0].meta, "Acme");
    for (const bad of [undefined, null, "", "http://site.example", "javascript:x"]) {
      assert.equal(watchedListingsSection([listing(1)], NOW, bad)?.items[0].url, null, `site ${String(bad)}`);
    }
  });

  it("does not change its input", () => {
    const input = [listing(1, "A", ago(3 * HOUR)), listing(2, "A", ago(HOUR))];
    const copy = structuredClone(input);
    watchedListingsSection(input, NOW, SITE);
    assert.deepEqual(input, copy);
  });
});

describe("watchedHeadlinesSection", () => {
  const hl = (n: number, company: string, at = ago(HOUR)): WatchedHeadline => ({ storyId: `s-${n}`, title: `Headline ${n}`, companyName: company, firstSeenAt: at });

  it("null when nothing is fresh; window edges are inclusive at 24h and now, exclusive beyond", () => {
    assert.equal(watchedHeadlinesSection([], NOW, SITE), null);
    assert.equal(watchedHeadlinesSection([hl(1, "A", "junk")], NOW, SITE), null);
    const s = watchedHeadlinesSection([hl(1, "A", ago(24 * HOUR)), hl(2, "B", ago(24 * HOUR + 1)), hl(3, "C", ago(0)), hl(4, "D", ago(-1))], NOW, SITE);
    assert.ok(s);
    assert.deepEqual(s.items.map((i) => i.title), ["Headline 3", "Headline 1"]);
  });

  it("keeps one headline per company (its newest), newest first, ties in input order", () => {
    const t = ago(2 * HOUR);
    const s = watchedHeadlinesSection([hl(1, "A", ago(5 * HOUR)), hl(2, "A", ago(3 * HOUR)), hl(3, "B", t), hl(4, "C", t)], NOW, SITE);
    assert.ok(s);
    assert.equal(s.id, WATCHED_HEADLINES_ID);
    // A's newest is 3h old (Headline 2); B and C tie at 2h and keep input order and come first.
    assert.deepEqual(s.items.map((i) => i.title), ["Headline 3", "Headline 4", "Headline 2"]);
    assert.deepEqual(s.items.map((i) => i.meta), ["B", "C", "A"]);
  });

  it("shows a story shared by two companies once", () => {
    const s = watchedHeadlinesSection([hl(1, "A"), { ...hl(1, "B") }], NOW, SITE);
    assert.ok(s);
    assert.equal(s.items.length, 1);
  });

  it("caps at 5 companies and counts the rest (6 candidates -> 1 more; 5 -> no note)", () => {
    const six = ["A", "B", "C", "D", "E", "F"].map((c, i) => hl(i, c, ago((i + 1) * HOUR)));
    const s = watchedHeadlinesSection(six, NOW, SITE);
    assert.ok(s);
    assert.equal(s.items.length, 5);
    assert.equal(s.moreNote, "+1 more headline");
    assert.equal(watchedHeadlinesSection(six.slice(0, 5), NOW, SITE)?.moreNote, null);
    assert.equal(watchedHeadlinesSection(six.slice(0, 5).concat([hl(9, "G", ago(9 * HOUR)), hl(10, "H", ago(10 * HOUR))]), NOW, SITE)?.moreNote, "+2 more headlines");
  });

  it("links to the board's story page on our site, or null without a usable https site", () => {
    assert.equal(watchedHeadlinesSection([hl(1, "A")], NOW, SITE)?.items[0].url, "https://site.example/happy-hour/story/s-1");
    assert.equal(watchedHeadlinesSection([hl(1, "A")], NOW, "http://site.example")?.items[0].url, null);
  });
});

describe("discussedStoriesSection", () => {
  const story = (n: number, postCount: number, title = `Story ${n}`) => ({ storyId: `s-${n}`, title, postCount });

  it("returns null with no stories, or only stories with no posts", () => {
    assert.equal(discussedStoriesSection([], SITE), null);
    assert.equal(discussedStoriesSection([story(1, 0)], SITE), null);
  });

  it("ranks by posts, highest first; keeps 3 (a 4th is cut) and drops zero and non-whole counts", () => {
    const s = discussedStoriesSection([story(1, 2), story(2, 9), story(3, 5), story(4, 1), story(5, 0), story(6, 2.5)], SITE);
    assert.ok(s);
    assert.equal(s.id, DISCUSSED_STORIES_ID);
    assert.deepEqual(s.items.map((i) => i.title), ["Story 2", "Story 3", "Story 1"]);
    // Exactly 3 stories: all kept.
    assert.equal(discussedStoriesSection([story(1, 2), story(2, 3), story(3, 4)], SITE)?.items.length, 3);
  });

  it("breaks ties by title, whatever order the database returned them in", () => {
    const s = discussedStoriesSection([story(1, 4, "Beta"), story(2, 4, "Alpha"), story(3, 4, "Gamma")], SITE);
    assert.ok(s);
    assert.deepEqual(s.items.map((i) => i.title), ["Alpha", "Beta", "Gamma"]);
  });

  it("says '1 new comment' or 'N new comments' and links to the board's story page", () => {
    const s = discussedStoriesSection([story(1, 1), story(2, 3)], SITE);
    assert.ok(s);
    assert.deepEqual(s.items.map((i) => i.meta), ["3 new comments", "1 new comment"]);
    assert.equal(s.items[0].url, "https://site.example/happy-hour/story/s-2");
    assert.equal(discussedStoriesSection([story(1, 1)], undefined)?.items[0].url, null);
    assert.equal(s.moreNote, null);
  });
});

describe("PENDING_SECTION_SOURCES", () => {
  it("lists each waiting section once, with a reason, and none that is already built", () => {
    const ids = PENDING_SECTION_SOURCES.map((p) => p.id);
    assert.deepEqual(ids, ["calendar_reminders", "signup_confirmations", "signup_event_reminders", "volunteer_shift_reminders"]);
    assert.equal(new Set(ids).size, ids.length);
    for (const p of PENDING_SECTION_SOURCES) assert.ok(p.waitsFor.length > 10);
    assert.ok(!ids.includes(WATCHED_LISTINGS_ID) && !ids.includes(DISCUSSED_STORIES_ID));
  });
});
