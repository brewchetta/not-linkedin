// Tests for src/lib/api-limits.ts: the budget numbers, the in-memory fallback counter, the helper
// that takes several budgets at once, the cache that forgets, and the "is this a missing-function
// error?" check. Run with `npm test`.
//
// A "budget" is a counter with a time window ("at most N uses per hour"). Every clock-dependent
// function takes `now` as a parameter, so these tests control time directly and never wait.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MemoryBudget,
  SHARED_BUDGETS,
  TtlCache,
  isMissingFunctionError,
  oauthRegisterBudgets,
  oauthTokenBudgets,
  perAccountBudget,
  wikipediaPerMinute,
  takeAll,
  type BudgetSpec,
} from "./api-limits.ts";
import { WIKI_MAX_REQUESTS } from "./wikipedia.ts";

const SPEC: BudgetSpec = { key: "test", limit: 3, windowSeconds: 60 };
const MINUTE_MS = 60_000;

describe("MemoryBudget", () => {
  it("allows its limit and then says no", () => {
    const b = new MemoryBudget();
    assert.equal(b.take(SPEC, 1, 0), true);
    assert.equal(b.take(SPEC, 1, 1000), true);
    assert.equal(b.take(SPEC, 1, 2000), true);
    assert.equal(b.take(SPEC, 1, 3000), false); // the 4th use in the same window
  });

  it("starts over when its window ends (exactly at the end, not a millisecond before)", () => {
    const b = new MemoryBudget();
    for (let i = 0; i < 3; i++) assert.equal(b.take(SPEC, 1, 0), true);
    assert.equal(b.take(SPEC, 1, 59_999), false); // still inside the 60 s window
    assert.equal(b.take(SPEC, 1, 60_000), true); // a new window
  });

  it("a refused use does not extend the window", () => {
    const b = new MemoryBudget();
    for (let i = 0; i < 3; i++) b.take(SPEC, 1, 0);
    for (let t = 1000; t < 60_000; t += 1000) assert.equal(b.take(SPEC, 1, t), false); // keep knocking
    assert.equal(b.take(SPEC, 1, 60_000), true); // the window still ended 60 s after it STARTED
  });

  it("a cost counts for more than one use", () => {
    const b = new MemoryBudget();
    assert.equal(b.take(SPEC, 2, 0), true);
    assert.equal(b.take(SPEC, 2, 0), false); // 2 + 2 > 3
    assert.equal(b.take(SPEC, 1, 0), true); // exactly the last unit
    assert.equal(b.take(SPEC, 1, 0), false); // now it is really used up
  });

  it("a cost that can never fit, or is zero or negative, is always refused", () => {
    const b = new MemoryBudget();
    assert.equal(b.take(SPEC, 4, 0), false); // bigger than the whole limit
    assert.equal(b.take(SPEC, 0, 0), false);
    assert.equal(b.take(SPEC, -1, 0), false);
    assert.equal(b.take(SPEC, 3, 0), true); // and none of those used anything up
  });

  it("different keys have separate budgets", () => {
    const b = new MemoryBudget();
    const a = perAccountBudget.jobSearch("user-a");
    const other = perAccountBudget.jobSearch("user-b");
    for (let i = 0; i < a.limit; i++) assert.equal(b.take(a, 1, 0), true, `use ${i + 1}`);
    assert.equal(b.take(a, 1, 0), false); // user A is used up...
    assert.equal(b.take(other, 1, 0), true); // ...user B is not affected
  });

  it("holds at most 2,000 keys (pinned, so the tests below can use the constant without trusting it)", () => {
    assert.equal(MemoryBudget.MAX_ENTRIES, 2000);
  });

  it("remembers every key up to its cap (MAX_ENTRIES)", () => {
    const b = new MemoryBudget();
    const spec = (i: number): BudgetSpec => ({ key: `k${i}`, limit: 1, windowSeconds: 3600 });
    for (let i = 0; i < MemoryBudget.MAX_ENTRIES; i++) b.take(spec(i), 1, i);
    // Exactly at the cap nothing has been forgotten: the oldest key is still used up.
    assert.equal(b.take(spec(0), 1, MemoryBudget.MAX_ENTRIES), false);
  });

  it("one key past the cap forgets the OLDEST key and keeps the newest", () => {
    const b = new MemoryBudget();
    const spec = (i: number): BudgetSpec => ({ key: `k${i}`, limit: 1, windowSeconds: 3600 });
    for (let i = 0; i <= MemoryBudget.MAX_ENTRIES; i++) b.take(spec(i), 1, i); // MAX_ENTRIES + 1 keys
    const now = MemoryBudget.MAX_ENTRIES + 1;
    assert.equal(b.take(spec(MemoryBudget.MAX_ENTRIES), 1, now), false, "the newest key is still remembered (used up)");
    assert.equal(b.take(spec(1), 1, now), false, "the second-oldest is still remembered");
    // Checked last on purpose: using a forgotten key adds it back, which would push out another one.
    assert.equal(b.take(spec(0), 1, now), true, "the oldest key was forgotten, so it is allowed again");
  });

  // KNOWN WEAKNESS, recorded as a `todo` test (it runs and is reported, but doesn't fail `npm test`).
  // When the map is full, `prune` decides which entries are "expired" using the window of the call
  // that triggered the pruning, not each entry's own window. So a short-window call (a 15-minute
  // sign-in budget) can wipe a counter whose own window is an hour and still running, resetting it
  // early. Only the in-memory fallback is affected (no service key, or migration 0014 missing), and
  // only once the map holds more than MAX_ENTRIES keys. A fix is to store each entry's window.
  it(
    "pruning never forgets a counter whose own window is still running",
    { todo: "prune() uses the triggering call's window for every entry, so mixed windows reset early" },
    () => {
      const b = new MemoryBudget();
      const hourly: BudgetSpec = { key: "hourly", limit: 1, windowSeconds: 3600 };
      b.take(hourly, 1, 0); // used up at t = 0, so it must stay used up until t = 1 hour
      for (let i = 0; i < MemoryBudget.MAX_ENTRIES - 1; i++) b.take({ key: `filler${i}`, limit: 1, windowSeconds: 3600 }, 1, 1);
      // At t = 20 minutes a 15-minute budget is used: the map is now over its cap, so it prunes.
      b.take({ key: "quarter-hour", limit: 1, windowSeconds: 900 }, 1, 20 * MINUTE_MS);
      assert.equal(b.take(hourly, 1, 20 * MINUTE_MS), false, "the hourly budget must still be used up 20 minutes in");
    },
  );
});

describe("takeAll (taking several budgets for one action)", () => {
  // A fake counter that records every budget it is asked about and says yes or no by key.
  const recorder = (answers: Record<string, boolean>) => {
    const asked: string[] = [];
    return { asked, take: (spec: BudgetSpec) => (asked.push(spec.key), answers[spec.key] ?? true) };
  };
  const specs = ["a", "b", "c"].map((key): BudgetSpec => ({ key, limit: 1, windowSeconds: 60 }));

  it("succeeds only when every budget has room, asking them in order", async () => {
    const r = recorder({});
    assert.equal(await takeAll(specs, r.take), true);
    assert.deepEqual(r.asked, ["a", "b", "c"]);
  });

  it("stops at the first refusal: later budgets are not charged", async () => {
    const r = recorder({ b: false });
    assert.equal(await takeAll(specs, r.take), false);
    assert.deepEqual(r.asked, ["a", "b"]); // "c" was never asked
  });

  it("budgets before the refusal HAVE been charged (a refused attempt still counts against them)", async () => {
    const memory = new MemoryBudget();
    const tight: BudgetSpec = { key: "tight", limit: 1, windowSeconds: 60 };
    const roomy: BudgetSpec = { key: "roomy", limit: 10, windowSeconds: 60 };
    await takeAll([roomy, tight], (s) => memory.take(s, 1, 0)); // uses 1 of each
    assert.equal(await takeAll([roomy, tight], (s) => memory.take(s, 1, 0)), false); // tight refuses...
    // ...but roomy was already charged for that refused attempt: 2 used, so 8 more fit, not 9.
    let more = 0;
    while (memory.take(roomy, 1, 0)) more++;
    assert.equal(more, 8);
  });

  it("an empty list of budgets is allowed (nothing to count)", async () => {
    assert.equal(await takeAll([], () => false), true);
  });

  it("works with a counter that answers asynchronously, like the database one", async () => {
    assert.equal(await takeAll(specs, async () => true), true);
    assert.equal(await takeAll(specs, async (s) => s.key !== "c"), false);
  });
});

describe("the budget settings (policy numbers, pinned so changing one is a deliberate decision)", () => {
  it("shared budgets: calls per hour for the whole app, each below the outside service's own limit", () => {
    const shared = Object.values(SHARED_BUDGETS).map((s) => [s.key, s.limit, s.windowSeconds]);
    assert.deepEqual(shared, [
      ["cnbc-scrapes", 60, 3600],
      ["anthropic-calls", 60, 3600],
      ["screening-calls", 300, 3600],
      ["chat-calls", 600, 3600],
      ["fec-requests", 800, 3600],
      ["unsplash-requests", 40, 3600],
      ["jobyap-requests", 600, 3600],
      ["emails-sent", 100, 3600],
      ["embedding-requests", 300, 3600],
      ["resume-import-calls", 60, 3600],
      ["wikipedia-requests", 700, 3600],
      ["stripe-requests", 300, 3600], // the company signup fee (Stripe sandbox): creating and reading Checkout Sessions
      ["review-synthesis-calls", 20, 3600],
      ["creative-calls", 60, 3600],
      ["ad-generate-calls", 60, 3600],
      ["pitch-generate-calls", 60, 3600],
      ["pitch-regenerate-calls", 200, 3600],
      ["name-check-calls", 30, 3600],
      ["social-calendar-calls", 40, 3600],
      ["figma-import-calls", 100, 3600],
      ["rdap-requests", 120, 3600],
      ["contact-messages", 60, 3600],
      ["mapbox-directions", 120, 3600],
    ]);
  });

  it("stay under the real limits we know of (FEC allows 1,000 an hour, Unsplash's demo tier 50)", () => {
    assert.ok(SHARED_BUDGETS.fecRequests.limit < 1000, `FEC: ${SHARED_BUDGETS.fecRequests.limit}`);
    assert.ok(SHARED_BUDGETS.unsplashRequests.limit < 50, `Unsplash: ${SHARED_BUDGETS.unsplashRequests.limit}`);
    // Mapbox Directions is free up to 100,000 requests a month: the hourly cap over a 31-day month must stay inside it.
    assert.ok(SHARED_BUDGETS.mapboxDirections.limit * 24 * 31 < 100_000, `Mapbox: ${SHARED_BUDGETS.mapboxDirections.limit}`);
  });

  it("per-account budgets: how much ONE person or company may use", () => {
    const own = (make: (id: string) => BudgetSpec) => {
      const { limit, windowSeconds } = make("x");
      return [limit, windowSeconds];
    };
    assert.deepEqual(own(perAccountBudget.unsplash), [20, 3600]); // photo searches per hour
    assert.deepEqual(own(perAccountBudget.jobSearch), [30, 3600]); // job searches per hour
    assert.deepEqual(own(perAccountBudget.screening), [40, 3600]); // interview messages per hour
    assert.deepEqual(own(perAccountBudget.chat), [30, 3600]); // chatbot messages per hour
    assert.deepEqual(own(perAccountBudget.companySettings), [5, 86_400]); // ticker/industry changes per DAY
    assert.deepEqual(own(perAccountBudget.signupCheckout), [10, 86_400]); // "Pay $5 with Stripe" presses per DAY (each makes a Checkout Session)
    assert.deepEqual(own(perAccountBudget.newsComment), [20, 3600]); // news comments posted per hour
    assert.deepEqual(own(perAccountBudget.newsCommentLike), [120, 3600]); // comment likes per hour
    assert.deepEqual(own(perAccountBudget.newsCommentReport), [10, 3600]); // comment reports per hour
    assert.deepEqual(own(perAccountBudget.resumeUpload), [10, 3600]); // resume uploads per hour
    assert.deepEqual(own(perAccountBudget.boardThread), [6, 3600]); // Happy Hour threads started per hour
    assert.deepEqual(own(perAccountBudget.boardPost), [30, 3600]); // Happy Hour posts (replies) per hour
    assert.deepEqual(own(perAccountBudget.boardReport), [10, 3600]); // reports on board posts per hour
    assert.deepEqual(own(perAccountBudget.eventCreate), [6, 3600]); // calendar events created per hour
    assert.deepEqual(own(perAccountBudget.eventReminder), [60, 3600]); // reminder on/off switches per hour
    assert.deepEqual(own(perAccountBudget.adminAction), [120, 3600]); // admin panel actions per hour, per admin
    assert.deepEqual(own(perAccountBudget.watchChange), [60, 3600]); // watch / stop watching per hour
    assert.deepEqual(own(perAccountBudget.watchNote), [60, 3600]); // watchlist notes saved per hour
    assert.deepEqual(own(perAccountBudget.perkChange), [30, 3600]); // company perks added or removed per hour
    assert.deepEqual(own(perAccountBudget.barterSearch), [60, 3600]); // Barter / Trade searches per hour
    assert.deepEqual(own(perAccountBudget.barterSwipe), [200, 3600]); // Barter / Trade swipes per hour
    assert.deepEqual(own(perAccountBudget.barterProfile), [30, 3600]); // Barter / Trade opt-in, location, wants changes per hour
    assert.deepEqual(own(perAccountBudget.barterMessage), [300, 3600]); // Barter / Trade chat messages per hour (the database also enforces 300/hour)
    assert.deepEqual(own(perAccountBudget.collabWrite), [20, 3600]); // collab starts, edits, answers, leaves per hour
    assert.deepEqual(own(perAccountBudget.collabScout), [60, 3600]); // collab scout searches per hour
    assert.deepEqual(own(perAccountBudget.collabInvite), [40, 3600]); // collab invites sent per hour
    assert.deepEqual(own(perAccountBudget.collabEvent), [60, 3600]); // collab calendar changes per hour
    assert.deepEqual(own(perAccountBudget.sameDayPost), [20, 3600]); // same-day jobs posted or closed per hour
    assert.deepEqual(own(perAccountBudget.sameDayScout), [120, 3600]); // same-day candidate searches per hour
    assert.deepEqual(own(perAccountBudget.sameDayBid), [120, 3600]); // same-day bids, raises, withdrawals per hour
    assert.deepEqual(own(perAccountBudget.sameDayRespond), [60, 3600]); // same-day answers and settings per hour
    assert.deepEqual(own(perAccountBudget.sameDayTravel), [20, 3600]); // same-day travel estimates (Mapbox calls) per hour
    assert.deepEqual(own(perAccountBudget.bugReport), [5, 3600]); // bug reports filed per hour (the database also enforces 5/hour and 15/day)
    assert.deepEqual(own(perAccountBudget.signupChange), [60, 3600]); // event signups and cancellations per hour
    assert.deepEqual(own(perAccountBudget.signupOrganizer), [30, 3600]); // organizer open/close signups per hour
    assert.deepEqual(own(perAccountBudget.resumeImport), [5, 3600]); // resume imports (a Claude call each) per hour
    assert.deepEqual(own(perAccountBudget.creativeGenerate), [10, 3600]); // brand kits generated (a Claude call each) per hour
    assert.deepEqual(own(perAccountBudget.adGenerate), [10, 3600]); // social ad sets written (a Claude call each) per hour
    assert.deepEqual(own(perAccountBudget.pitchGenerate), [10, 3600]); // pitch decks written (a Claude call each) per hour
    assert.deepEqual(own(perAccountBudget.pitchRegenerate), [30, 3600]); // single pitch slides written again (a Claude call each) per hour
    assert.deepEqual(own(perAccountBudget.socialCalendarGenerate), [5, 3600]); // 90-day social calendars (a Claude call with a report's text each) per hour
    assert.deepEqual(own(perAccountBudget.figmaImport), [20, 3600]); // Figma imports (2-3 Figma calls on the company's own token) per hour
    assert.deepEqual(own(perAccountBudget.nameCheck), [5, 3600]); // "Check this name" presses (a Claude call with web search each) per hour
    assert.deepEqual(own(perAccountBudget.brandKitWrite), [30, 3600]); // saved brand kits added or deleted per hour (the database also caps an account at 3)
    assert.deepEqual(own(perAccountBudget.workboardWrite), [600, 3600]); // writes to your own board per hour (drags are many small writes)
  });

  it("the email cap for sign-in codes is 100 an hour, a cap on our Resend quota", () => {
    assert.equal(SHARED_BUDGETS.emailsSent.limit, 100);
    assert.equal(SHARED_BUDGETS.emailsSent.windowSeconds, 3600);
  });

  it("the Stripe cap (signup fee, sandbox only) is 300 requests an hour", () => {
    assert.equal(SHARED_BUDGETS.stripeRequests.limit, 300);
    assert.equal(SHARED_BUDGETS.stripeRequests.windowSeconds, 3600);
  });

  it("the Voyage embedding cap is 300 requests an hour", () => {
    assert.equal(SHARED_BUDGETS.embeddingRequests.key, "embedding-requests");
    assert.equal(SHARED_BUDGETS.embeddingRequests.limit, 300);
    assert.equal(SHARED_BUDGETS.embeddingRequests.windowSeconds, 3600);
  });

  it("the Wikipedia cap is 700 requests an hour: 100 companies at 7 requests each, far under Wikimedia's ~12,000 an hour", () => {
    assert.equal(SHARED_BUDGETS.wikipediaRequests.key, "wikipedia-requests");
    assert.equal(SHARED_BUDGETS.wikipediaRequests.limit, 700);
    assert.equal(SHARED_BUDGETS.wikipediaRequests.windowSeconds, 3600);
    // One company's fetch is charged WIKI_MAX_REQUESTS at once, so it must fit in the budget many times.
    assert.ok(SHARED_BUDGETS.wikipediaRequests.limit >= WIKI_MAX_REQUESTS * 50);
  });

  it("the review-summary cap is 20 Claude calls an hour with its own counter", () => {
    assert.equal(SHARED_BUDGETS.reviewSynthesisCalls.key, "review-synthesis-calls");
    assert.equal(SHARED_BUDGETS.reviewSynthesisCalls.limit, 20);
    assert.equal(SHARED_BUDGETS.reviewSynthesisCalls.windowSeconds, 3600);
  });

  it("the Wikipedia per-minute budget stays under Wikimedia's 10 (no contact) and 200 (with contact) a minute", () => {
    assert.deepEqual(wikipediaPerMinute(false), { key: "wikipedia-minute", limit: 7, windowSeconds: 60 });
    assert.deepEqual(wikipediaPerMinute(true), { key: "wikipedia-minute", limit: 140, windowSeconds: 60 });
    // Without a contact one company's full fetch (7 requests) must still fit, or nothing would ever load.
    assert.ok(wikipediaPerMinute(false).limit >= WIKI_MAX_REQUESTS && wikipediaPerMinute(false).limit < 10);
  });

  it("a per-account limit is lower than the shared one it draws from (one account can't use up everyone's share)", () => {
    assert.ok(perAccountBudget.unsplash("x").limit < SHARED_BUDGETS.unsplashRequests.limit);
    assert.ok(perAccountBudget.screening("x").limit < SHARED_BUDGETS.screeningCalls.limit);
    // A chat message can make up to 5 Claude calls (MAX_TOOL_ROUNDS + 1), so compare calls: 30 x 5 = 150 < 600.
    assert.ok(perAccountBudget.chat("x").limit * 5 < SHARED_BUDGETS.chatCalls.limit);
    // One person's imports can't use up the whole shared import allowance.
    assert.ok(perAccountBudget.resumeImport("x").limit < SHARED_BUDGETS.resumeImportCalls.limit);
    assert.ok(perAccountBudget.creativeGenerate("x").limit < SHARED_BUDGETS.creativeCalls.limit);
    assert.ok(perAccountBudget.adGenerate("x").limit < SHARED_BUDGETS.adGenerateCalls.limit);
    assert.ok(perAccountBudget.pitchGenerate("x").limit < SHARED_BUDGETS.pitchGenerateCalls.limit);
    assert.ok(perAccountBudget.pitchRegenerate("x").limit < SHARED_BUDGETS.pitchRegenerateCalls.limit);
    assert.ok(perAccountBudget.nameCheck("x").limit < SHARED_BUDGETS.nameCheckCalls.limit);
    assert.ok(perAccountBudget.socialCalendarGenerate("x").limit < SHARED_BUDGETS.socialCalendarCalls.limit);
    assert.ok(perAccountBudget.figmaImport("x").limit < SHARED_BUDGETS.figmaImportCalls.limit);
    // Each check costs 2 RDAP look-ups, so the shared check cap alone can never use up the RDAP allowance.
    assert.ok(SHARED_BUDGETS.nameCheckCalls.limit * 2 <= SHARED_BUDGETS.rdapRequests.limit);
  });

  it("per-account budgets are keyed by account, so accounts can't share or reset each other's", () => {
    for (const make of Object.values(perAccountBudget)) {
      assert.notEqual(make("a").key, make("b").key);
      assert.ok(make("user-123").key.includes("user-123"));
    }
  });

  it("no two budgets share a key (a shared counter would silently split one allowance in two)", () => {
    const keys = [...Object.values(SHARED_BUDGETS).map((s) => s.key), ...Object.values(perAccountBudget).map((make) => make("same-id").key)];
    assert.equal(new Set(keys).size, keys.length);
  });

  it("screening has its own counter, separate from the headline-scoring Claude budget", () => {
    assert.notEqual(SHARED_BUDGETS.screeningCalls.key, SHARED_BUDGETS.anthropicCalls.key);
  });

  it("the chatbot has its own counter, separate from the other two Claude budgets", () => {
    assert.notEqual(SHARED_BUDGETS.chatCalls.key, SHARED_BUDGETS.screeningCalls.key);
    assert.notEqual(SHARED_BUDGETS.chatCalls.key, SHARED_BUDGETS.anthropicCalls.key);
  });
});

describe("isMissingFunctionError", () => {
  it("only a missing function counts as 'migration not applied'", () => {
    assert.equal(isMissingFunctionError({ code: "PGRST202" }), true);
    assert.equal(isMissingFunctionError({ code: "42883" }), true);
  });

  it("anything else (a timeout, a permission error...) is NOT 'missing', so we fail closed", () => {
    for (const code of ["57014", "42501", "PGRST301", "", "42883 "]) {
      assert.equal(isMissingFunctionError({ code }), false, JSON.stringify(code));
    }
    assert.equal(isMissingFunctionError({}), false);
    assert.equal(isMissingFunctionError(null), false);
    assert.equal(isMissingFunctionError(undefined), false);
  });
});

describe("TtlCache", () => {
  it("remembers a value until exactly its time is up", () => {
    const c = new TtlCache<string>(1000, 10);
    c.set("a", "A", 0);
    assert.equal(c.get("a", 0), "A");
    assert.equal(c.get("a", 999), "A");
    assert.equal(c.get("a", 1000), undefined); // expired at exactly ttl
  });

  it("returns undefined for a key it never saw", () => {
    assert.equal(new TtlCache<string>(1000, 10).get("nope", 0), undefined);
  });

  it("reading a value does not extend its life", () => {
    const c = new TtlCache<string>(1000, 10);
    c.set("a", "A", 0);
    assert.equal(c.get("a", 900), "A");
    assert.equal(c.get("a", 1000), undefined);
  });

  it("setting a key again replaces the value and restarts its clock", () => {
    const c = new TtlCache<string>(1000, 10);
    c.set("a", "old", 0);
    c.set("a", "new", 800);
    assert.equal(c.get("a", 1500), "new"); // the first set would have expired at 1000
    assert.equal(c.get("a", 1800), undefined);
  });

  it("holds at most maxEntries and drops the OLDEST when full", () => {
    const c = new TtlCache<string>(1000, 2);
    c.set("x", "X", 0);
    c.set("y", "Y", 0);
    c.set("z", "Z", 0); // over the cap of 2: the oldest ("x") is dropped
    assert.equal(c.get("x", 1), undefined);
    assert.equal(c.get("y", 1), "Y");
    assert.equal(c.get("z", 1), "Z");
  });

  it("exactly at the cap nothing is dropped", () => {
    const c = new TtlCache<string>(1000, 2);
    c.set("x", "X", 0);
    c.set("y", "Y", 0);
    assert.equal(c.get("x", 1), "X");
    assert.equal(c.get("y", 1), "Y");
  });

  it("setting an existing key makes it the NEWEST, so it is not the next one dropped", () => {
    const c = new TtlCache<string>(1000, 2);
    c.set("x", "X", 0);
    c.set("y", "Y", 0);
    c.set("x", "X2", 1); // x is now the newest
    c.set("z", "Z", 2); // over the cap: y (now the oldest) goes, not x
    assert.equal(c.get("y", 3), undefined);
    assert.equal(c.get("x", 3), "X2");
    assert.equal(c.get("z", 3), "Z");
  });
});

describe("OAuth budgets for the board's MCP server (migration 0063)", () => {
  it("registration: 200 an hour for the whole site, plus 20 an hour per IP when the IP is known", () => {
    assert.deepEqual(oauthRegisterBudgets("203.0.113.9"), [
      { key: "oauth-register", limit: 200, windowSeconds: 3600 },
      { key: "oauth-register:ip:203.0.113.9", limit: 20, windowSeconds: 3600 },
    ]);
    assert.deepEqual(oauthRegisterBudgets(null), [{ key: "oauth-register", limit: 200, windowSeconds: 3600 }]);
  });

  it("the token endpoint: 300 an hour per IP, nothing when the IP is unknown", () => {
    assert.deepEqual(oauthTokenBudgets("2001:db8::1"), [{ key: "oauth-token:ip:2001:db8::1", limit: 300, windowSeconds: 3600 }]);
    assert.deepEqual(oauthTokenBudgets(null), []);
  });

  it("the board's MCP and token budgets keep their numbers (0061)", () => {
    assert.deepEqual(perAccountBudget.workboardMcp("a"), { key: "workboard-mcp:a", limit: 900, windowSeconds: 3600 });
    assert.deepEqual(perAccountBudget.workboardToken("a"), { key: "workboard-token:a", limit: 20, windowSeconds: 3600 });
  });
});
