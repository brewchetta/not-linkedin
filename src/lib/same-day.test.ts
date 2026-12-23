// Tests for same-day.ts (same-day jobs, migration 0058), including drift tests that read the
// migration so the limits here can't slip away from the database's own, and that the privacy rules
// (RLS on, no grants, closed helpers, exact account-type checks, the language screen, no company id
// handed to another company) stay in the SQL.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  CANDIDATE_PAGE_SIZE,
  EXPIRY_CHOICES,
  MAX_CANDIDATE_ROWS,
  MAX_DESCRIPTION,
  MAX_EXPIRY_MINUTES,
  MAX_PENDING_BIDS,
  MAX_RATE_CENTS,
  MAX_SHIFT_HOURS,
  MAX_SKILLS,
  MAX_SLOTS,
  MAX_TITLE,
  MIN_DESCRIPTION,
  MIN_EXPIRY_MINUTES,
  MIN_RATE_CENTS,
  MIN_SLOTS,
  MIN_TITLE,
  SAME_DAY_ERRORS,
  SAME_DAY_HOME,
  SAME_DAY_NOTICES,
  START_WITHIN_HOURS,
  bidFloorCents,
  bidResult,
  expiryLabel,
  formatHours,
  formatMoney,
  formatRate,
  parseDollars,
  parseHandle,
  parseRate,
  parseSameDayId,
  parseSameDayJobForm,
  parseSettingsForm,
  respondResult,
  sameDayError,
  sameDayErrorFromDb,
  sameDayHref,
  sameDayJobHref,
  sameDayNotice,
  shiftHours,
  stateLabel,
  timeLeft,
  totalPayCents,
  WORK_MODES,
  distanceLabel,
  placeLabel,
  sitePoint,
} from "./same-day.ts";
import { BANDS, GRID_DEGREES, RADIUS_OPTIONS } from "./geo.ts";

const sql = readFileSync(new URL("../../supabase/migrations/0058_same_day_jobs.sql", import.meta.url), "utf8");
// The SQL without its "--" comments, for checks that must only look at real statements.
const code = sql.replace(/--[^\n]*/g, "");

const form = (fields: Record<string, string>) => (name: string) => fields[name] ?? null;
const ID = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";

// A fixed clock: Tue Dec 22 2026, 10:00 AM Eastern (15:00 UTC; Eastern is UTC-5 in December).
const NOW = Date.parse("2026-12-22T15:00:00Z");
const goodJob = {
  title: "Event setup crew",
  description: "Set up chairs and tables for an evening event.",
  rate: "25",
  slots: "3",
  starts_at: "2026-12-22T14:00", // 2 PM Eastern
  ends_at: "2026-12-22T18:30",
  expires_minutes: "60",
  skills: "Event setup, Lifting",
  work_mode: "remote",
};
// The same job, on site at Charleston WV (ZIP 25301, centroid 38.35, -81.63 in zip-data.ts).
const onsite = { work_mode: "onsite", site_zip: "25301", radius_mi: "25" };
const job = (over: Record<string, string> = {}) => parseSameDayJobForm(form({ ...goodJob, ...over }), NOW);

describe("limits match migration 0058", () => {
  it("are pinned as literals", () => {
    assert.equal(MIN_RATE_CENTS, 725);
    assert.equal(MAX_RATE_CENTS, 50000);
    assert.equal(MIN_TITLE, 3);
    assert.equal(MAX_TITLE, 120);
    assert.equal(MIN_DESCRIPTION, 20);
    assert.equal(MAX_DESCRIPTION, 2000);
    assert.equal(MIN_SLOTS, 1);
    assert.equal(MAX_SLOTS, 20);
    assert.equal(MAX_SKILLS, 8);
    assert.equal(MAX_SHIFT_HOURS, 16);
    assert.equal(START_WITHIN_HOURS, 24);
    assert.equal(MIN_EXPIRY_MINUTES, 15);
    assert.equal(MAX_EXPIRY_MINUTES, 720);
    assert.equal(MAX_PENDING_BIDS, 100);
    assert.equal(MAX_CANDIDATE_ROWS, 50);
    assert.equal(CANDIDATE_PAGE_SIZE, 30);
    assert.deepEqual([...EXPIRY_CHOICES], [15, 30, 60, 120, 240, 480, 720]);
  });

  it("equal the numbers in the SQL", () => {
    assert.match(code, /min_rate_cents between 725 and 50000/);
    assert.match(code, /rate_cents between 725 and 50000/);
    assert.match(code, /p_rate_cents not between 725 and 50000/);
    assert.match(code, /char_length\(title\) between 3 and 120/);
    assert.match(code, /char_length\(description\) between 20 and 2000/);
    assert.match(code, /char_length\(v_title\) not between 3 and 120 or char_length\(v_description\) not between 20 and 2000/);
    assert.match(code, /slots between 1 and 20/);
    assert.match(code, /ends_at <= starts_at \+ interval '16 hours'/);
    assert.match(code, /p_ends_at > p_starts_at \+ interval '16 hours'/);
    assert.match(code, /p_starts_at > now\(\) \+ interval '24 hours'/);
    assert.match(code, /p_expires_minutes not between 15 and 720/);
    assert.match(code, /status = 'pending'\) >= 100 then/);
    assert.match(code, /least\(greatest\(coalesce\(p_limit, 30\), 1\), 50\)/);
    // The expiry choices all fall inside what the database accepts.
    for (const m of EXPIRY_CHOICES) assert.ok(m >= 15 && m <= 720, String(m));
  });

  it("the offer never stays open past the start", () => {
    assert.match(code, /check \(expires_at <= starts_at\)/);
    assert.match(code, /least\(now\(\) \+ make_interval\(mins => p_expires_minutes\), p_starts_at\)/);
  });

  it("the bid floor is the job's rate or the worker's minimum, whichever is higher", () => {
    assert.match(code, /p_rate_cents < greatest\(v_job\.rate_cents, v_min\)/);
  });
});

describe("where the work is, in migration 0058", () => {
  it("only remote or on site, and on site needs every part of the place", () => {
    assert.deepEqual([...WORK_MODES], ["remote", "onsite"]);
    assert.match(code, /work_mode text not null check \(work_mode in \('remote', 'onsite'\)\)/);
    assert.match(code, /when 'remote' then site_zip is null and lat is null and lng is null and radius_mi is null/);
    assert.match(code, /else site_zip is not null and lat is not null and lng is not null and radius_mi is not null/);
  });

  it("uses Barter's radius choices and bands (geo.ts)", () => {
    assert.deepEqual([...RADIUS_OPTIONS], [5, 10, 25, 50, 100]);
    assert.match(code, /radius_mi int check \(radius_mi in \(5, 10, 25, 50, 100\)\)/);
    assert.match(code, /p_radius_mi not in \(5, 10, 25, 50, 100\)/);
    // The same band edges as BANDS in geo.ts.
    assert.deepEqual(BANDS.map((b) => b.max), [5, 10, 25, 50, Infinity]);
    assert.match(code, /when m < 5 then 1 when m < 10 then 2 when m < 25 then 3 when m < 50 then 4 else 5/);
    assert.match(code, /where d\.m <= p_job\.radius_mi/);
  });

  it("rounds every stored point to the grid in SQL, whatever the caller sends", () => {
    assert.equal(GRID_DEGREES, 0.05);
    assert.equal(code.match(/g constant double precision := 0\.05;/g)?.length, 2);
    assert.match(code, /v_lat := round\(p_lat \/ g\) \* g;/);
    assert.match(code, /round\(p_lat \/ g\) \* g, round\(p_lng \/ g\) \* g, p_radius_mi\)/);
  });

  it("never returns a point: only whether one is saved, and distance bands", () => {
    for (const m of code.matchAll(/returns table \(([^)]*)\)/g)) assert.doesNotMatch(m[1], /\blat\b|\blng\b|miles/, m[1]);
    assert.match(code, /coalesce\(w\.lat is not null, false\)/);
  });

  it("the one exception: same_day_travel_points gives a worker their OWN point, for their own on-site bid, while opted in", () => {
    const withPoint = [...code.matchAll(/create function (\w+)\([^)]*\)\s*returns table \(([^)]*)\)/g)].filter((m) => /_lat\b|_lng\b/.test(m[2]));
    assert.deepEqual(withPoint.map((m) => m[1]), ["same_day_travel_points"]);
    const body = code.slice(code.indexOf("create function same_day_travel_points(")).split("$$;")[0];
    assert.match(body, /same_day_caller\('same_day_travel_points', 'person'\)/);
    assert.match(body, /b\.worker_id = auth\.uid\(\)/);
    assert.match(body, /w\.travel_opt_in and w\.lat is not null/);
    assert.match(body, /j\.work_mode = 'onsite'/);
    assert.match(body, /b\.status in \('pending', 'accepted'\)/);
    // Travel estimates are off by default.
    assert.match(code, /travel_opt_in boolean not null default false/);
  });

  it("an out-of-range worker can't be listed or bid on", () => {
    const scout = code.slice(code.indexOf("create function same_day_candidates(")).split("$$;")[0];
    assert.match(scout, /where h\.r is not null/);
    const bid = code.slice(code.indexOf("create function place_same_day_bid(")).split("$$;")[0];
    assert.match(bid, /and same_day_reach\(v_job, a\.id\) is not null;/);
  });
});

describe("privacy rules stay in migration 0058", () => {
  const tables = ["same_day_workers", "same_day_jobs", "same_day_job_skills", "same_day_bids"];
  const helpers = ["same_day_log", "same_day_caller", "same_day_filled", "same_day_job_state", "same_day_bid_state", "same_day_overlaps", "same_day_skill_names", "same_day_reach"];

  it("every new table has RLS on and no grants for users", () => {
    for (const t of tables) assert.match(code, new RegExp(`alter table ${t} enable row level security`), t);
    assert.match(code, /revoke all on same_day_workers, same_day_jobs, same_day_job_skills, same_day_bids from anon, authenticated/);
    assert.doesNotMatch(code, /grant (select|insert|update|delete|all)/i);
  });

  it("a separate opt-in: never the job-seeking or matching flags", () => {
    assert.doesNotMatch(code, /is_job_seeking|open_to_matches/);
  });

  it("internal helpers are closed to every API role", () => {
    for (const fn of helpers) {
      assert.match(code, new RegExp(`revoke execute on function ${fn}\\([^)]*\\) from public, anon, authenticated`), fn);
      assert.doesNotMatch(code, new RegExp(`grant execute on function ${fn}\\(`), fn);
    }
  });

  it("every public function is closed to anon and opened to signed-in users only", () => {
    const all = [...code.matchAll(/^create function (\w+)\(/gm)].map((m) => m[1]);
    const publicFns = all.filter((n) => !helpers.includes(n));
    assert.equal(all.length, 22);
    assert.equal(publicFns.length, 14);
    for (const fn of publicFns) {
      assert.match(code, new RegExp(`revoke execute on function ${fn}\\([^)]*\\) from public, anon;`), fn);
      assert.match(code, new RegExp(`grant execute on function ${fn}\\([^)]*\\) to authenticated;`), fn);
    }
  });

  it("every writer checks the caller's exact account type inside Postgres", () => {
    const writers: [string, string][] = [
      ["set_my_same_day_settings", "person"],
      ["create_same_day_job", "company"],
      ["close_same_day_job", "company"],
      ["same_day_candidates", "company"],
      ["place_same_day_bid", "company"],
      ["withdraw_same_day_bid", "company"],
      ["respond_same_day_bid", "person"],
      ["set_my_same_day_travel", "person"],
      ["same_day_travel_points", "person"],
    ];
    for (const [fn, kind] of writers) assert.match(code, new RegExp(`same_day_caller\\('${fn}', '${kind}'\\)`), fn);
    // An exact match on the type, so a third account type someday is refused, not let in.
    assert.match(code, /a\.account_type::text = p_kind/);
  });

  it("company reads are scoped to the owning company", () => {
    for (const fn of ["get_my_same_day_jobs", "get_same_day_job", "get_same_day_job_workers"]) {
      const body = code.slice(code.indexOf(`create function ${fn}(`)).split("$$;")[0];
      assert.match(body, /company_id = auth\.uid\(\)/, fn);
    }
  });

  it("no function hands out a company id or another company's identity with a bid", () => {
    // Bid readers return the top bid as a number only.
    const candidates = code.slice(code.indexOf("create function same_day_candidates(")).split("$$;")[0];
    assert.match(candidates, /select max\(ob\.rate_cents\)/);
    assert.doesNotMatch(candidates, /company_id\s*,|oj\.company_id|ob\.id/);
    for (const m of code.matchAll(/returns table \(([^)]*)\)/g)) assert.doesNotMatch(m[1], /company_id|worker_id|person_id/);
  });

  it("member-visible text goes through the language screen", () => {
    assert.match(code, /v_blocked := screen_text\(v_text\)/);
    assert.match(code, /record_blocked_attempt\(auth\.uid\(\), 'same_day'/);
    assert.match(code, /'collab', 'same_day'\)\)/);
  });

  it("log rows carry no text", () => {
    for (const m of code.matchAll(/same_day_log\('[^']+', '[^']+', '[^']+',\s*([^;]+);/g)) {
      assert.doesNotMatch(m[1], /title|description|handle|rate|skill_names|v_text/, m[1]);
    }
  });
});

describe("error and notice codes", () => {
  it("look up only real codes", () => {
    assert.equal(sameDayError("too_low"), SAME_DAY_ERRORS.too_low);
    assert.equal(sameDayError("constructor"), null);
    assert.equal(sameDayError("__proto__"), null);
    assert.equal(sameDayError(7), null);
    assert.equal(sameDayNotice("raised"), SAME_DAY_NOTICES.raised);
    assert.equal(sameDayNotice("toString"), null);
    assert.equal(sameDayNotice(undefined), null);
  });

  it("map database codes", () => {
    assert.equal(sameDayErrorFromDb("42501"), "not_allowed");
    assert.equal(sameDayErrorFromDb("23514"), "start");
    assert.equal(sameDayErrorFromDb("P0002"), "gone");
    assert.equal(sameDayErrorFromDb("22P02"), "gone");
    assert.equal(sameDayErrorFromDb("XX000"), "failed");
    assert.equal(sameDayErrorFromDb(undefined), "failed");
  });

  it("map every bid answer", () => {
    assert.deepEqual(bidResult("ok"), { notice: "bid" });
    assert.deepEqual(bidResult("raised"), { notice: "raised" });
    for (const c of ["closed", "full", "expired", "unknown", "hired", "declined", "overlap", "too_low", "not_higher", "limit"]) {
      assert.deepEqual(bidResult(c), { error: c }, c);
    }
    assert.deepEqual(bidResult("invalid"), { error: "rate" });
    assert.deepEqual(bidResult("denied"), { error: "not_allowed" });
    assert.deepEqual(bidResult(null), { error: "failed" });
  });

  it("map every answer to a bid", () => {
    assert.deepEqual(respondResult("accepted"), { notice: "accepted" });
    assert.deepEqual(respondResult("declined"), { notice: "declined" });
    for (const c of ["closed", "full", "expired", "overlap", "gone"]) assert.deepEqual(respondResult(c), { error: c }, c);
    assert.deepEqual(respondResult("denied"), { error: "not_allowed" });
    assert.deepEqual(respondResult("ok"), { error: "failed" });
  });

  // Each code a function can return (read from its body) maps to something other than "failed".
  const answersOf = (fn: string) => {
    const body = code.slice(code.indexOf(`create function ${fn}(`)).split("$$;")[0];
    return new Set([...body.matchAll(/return '(\w+)';/g)].map((m) => m[1]));
  };
  it("every answer place_same_day_bid can give is mapped", () => {
    const answers = answersOf("place_same_day_bid");
    assert.ok(answers.size >= 10);
    for (const a of answers) assert.notDeepEqual(bidResult(a), { error: "failed" }, a);
  });
  it("every answer respond_same_day_bid can give is mapped", () => {
    const answers = answersOf("respond_same_day_bid");
    assert.ok(answers.size >= 5);
    for (const a of answers) assert.notDeepEqual(respondResult(a), { error: "failed" }, a);
  });
});

describe("money", () => {
  it("reads dollars as whole cents", () => {
    assert.equal(parseDollars("25"), 2500);
    assert.equal(parseDollars("25.5"), 2550);
    assert.equal(parseDollars("25.05"), 2505);
    assert.equal(parseDollars("$ 18.75"), 1875);
    assert.equal(parseDollars(" 1,200 "), 120000);
    assert.equal(parseDollars("0"), 0);
  });

  it("refuses anything that isn't a plain amount", () => {
    for (const bad of ["", "-5", "25.505", "twenty", "1,20", "25.", "1e3", "$$5"]) assert.equal(parseDollars(bad), null, bad);
    assert.equal(parseDollars(25), null);
  });

  it("keeps rates inside the bounds (both sides)", () => {
    assert.equal(parseRate("7.25"), 725);
    assert.equal(parseRate("7.24"), null);
    assert.equal(parseRate("500"), 50000);
    assert.equal(parseRate("500.01"), null);
  });

  it("formats amounts", () => {
    assert.equal(formatMoney(2500), "$25");
    assert.equal(formatMoney(2505), "$25.05");
    assert.equal(formatMoney(123456), "$1,234.56");
    assert.equal(formatRate(1875), "$18.75/hr");
  });

  it("the bid floor is the higher of the two rates", () => {
    assert.equal(bidFloorCents(2000, 2500), 2500);
    assert.equal(bidFloorCents(3000, 2500), 3000);
    assert.equal(bidFloorCents(3000, null), 3000);
  });
});

describe("shifts and the timer", () => {
  it("measures a shift and its total pay", () => {
    assert.equal(shiftHours("2026-12-22T19:00:00Z", "2026-12-22T23:30:00Z"), 4.5);
    assert.equal(shiftHours("2026-12-22T19:00:00Z", "2026-12-22T19:00:00Z"), 0);
    assert.equal(shiftHours("nope", "2026-12-22T19:00:00Z"), 0);
    // $18.75 x 4.5 h = $84.375, rounded to $84.38.
    assert.equal(totalPayCents(1875, "2026-12-22T19:00:00Z", "2026-12-22T23:30:00Z"), 8438);
  });

  it("says hours in words", () => {
    assert.equal(formatHours(4), "4 hr");
    assert.equal(formatHours(4.5), "4.5 hr");
    assert.equal(formatHours(0.75), "45 min");
  });

  it("counts down in words and says when the offer closed", () => {
    const exp = "2026-12-22T17:05:00Z"; // 2 h 5 min after NOW
    assert.deepEqual(timeLeft(exp, NOW), { closed: false, text: "Closes in 2 hr 5 min" });
    assert.deepEqual(timeLeft("2026-12-22T17:00:00Z", NOW), { closed: false, text: "Closes in 2 hr" });
    assert.deepEqual(timeLeft("2026-12-22T15:40:00Z", NOW), { closed: false, text: "Closes in 40 min" });
    // 59.5 s left rounds UP to 60 s, which is one minute.
    assert.deepEqual(timeLeft("2026-12-22T15:00:59.500Z", NOW), { closed: false, text: "Closes in 1 min" });
    assert.deepEqual(timeLeft("2026-12-22T15:00:40Z", NOW), { closed: false, text: "Closes in 40 sec" });
    assert.deepEqual(timeLeft("2026-12-22T15:00:00.001Z", NOW), { closed: false, text: "Closes in 1 sec" });
    assert.deepEqual(timeLeft("2026-12-22T15:00:00Z", NOW), { closed: true, text: "Offer closed" });
    assert.deepEqual(timeLeft("garbage", NOW), { closed: true, text: "Offer closed" });
  });

  it("labels the expiry choices", () => {
    assert.equal(expiryLabel(15), "15 minutes");
    assert.equal(expiryLabel(60), "1 hour");
    assert.equal(expiryLabel(720), "12 hours");
  });

  it("says where the work is in words", () => {
    assert.equal(placeLabel({ work_mode: "remote", site_zip: null, radius_mi: null }), "Remote");
    assert.equal(placeLabel({ work_mode: "onsite", site_zip: "25301", radius_mi: 10 }), "On site, ZIP 25301 (workers within 10 mi)");
    assert.equal(placeLabel({ work_mode: "onsite", site_zip: null, radius_mi: null }), "On site");
  });

  it("puts an on-site job on the map at its ZIP's centre, and a remote one nowhere", () => {
    assert.deepEqual(sitePoint({ work_mode: "onsite", site_zip: "25301" }), { lat: 38.35, lng: -81.63 });
    assert.equal(sitePoint({ work_mode: "remote", site_zip: null }), null);
    // A remote row can't be placed even if a ZIP somehow came with it.
    assert.equal(sitePoint({ work_mode: "remote", site_zip: "25301" }), null);
    // A ZIP missing from the table: no map, rather than a dot in the wrong place.
    assert.equal(sitePoint({ work_mode: "onsite", site_zip: "00000" }), null);
    assert.equal(sitePoint({ work_mode: "onsite", site_zip: null }), null);
  });

  it("shows a distance only as a band, and nothing for remote", () => {
    assert.equal(distanceLabel(1), "Under 5 mi");
    assert.equal(distanceLabel(3), "10 to 25 mi");
    assert.equal(distanceLabel(5), "50 mi and over");
    assert.equal(distanceLabel(null), null);
    assert.equal(distanceLabel(0), null);
  });

  it("labels states in words", () => {
    assert.equal(stateLabel("pending"), "Waiting for an answer");
    assert.equal(stateLabel("full"), "Filled");
    assert.equal(stateLabel("closed"), "Closed by the company");
    assert.equal(stateLabel("constructor"), "Unknown");
  });
});

describe("the posting form", () => {
  it("accepts a good job and converts Eastern time to UTC", () => {
    const r = job();
    assert.ok(r.ok);
    assert.deepEqual(r.value, {
      title: "Event setup crew",
      description: "Set up chairs and tables for an evening event.",
      rateCents: 2500,
      slots: 3,
      startsAt: "2026-12-22T19:00:00.000Z",
      endsAt: "2026-12-22T23:30:00.000Z",
      expiresMinutes: 60,
      skills: ["Event setup", "Lifting"],
      workMode: "remote",
      site: null,
    });
  });

  it("a remote job ignores any ZIP or radius left in the form", () => {
    const r = job({ site_zip: "25301", radius_mi: "10" });
    assert.ok(r.ok);
    assert.equal(r.value.site, null);
  });

  it("an on-site job turns its ZIP into a point and keeps the chosen radius", () => {
    const r = job(onsite);
    assert.ok(r.ok);
    assert.equal(r.value.workMode, "onsite");
    assert.deepEqual(r.value.site, { zip: "25301", lat: 38.35, lng: -81.63, radiusMi: 25 });
    // ZIP+4 is read as its five digits.
    const plus4 = job({ ...onsite, site_zip: "25301-1234" });
    assert.ok(plus4.ok);
    assert.equal(plus4.value.site?.zip, "25301");
  });

  it("must say remote or on site, exactly", () => {
    for (const m of ["", "Remote", "hybrid", "on-site"]) assert.deepEqual(job({ work_mode: m }), { ok: false, error: "work_mode" }, m);
  });

  it("an on-site job needs a ZIP we know", () => {
    for (const z of ["", "2530", "abcde", "00000"]) assert.deepEqual(job({ ...onsite, site_zip: z }), { ok: false, error: "site_zip" }, z);
  });

  it("an on-site job takes only the five radii, never a snapped one", () => {
    for (const r of ["5", "10", "25", "50", "100"]) assert.ok(job({ ...onsite, radius_mi: r }).ok, r);
    for (const r of ["", "0", "7", "26", "101", "ten"]) assert.deepEqual(job({ ...onsite, radius_mi: r }), { ok: false, error: "radius" }, r);
  });

  it("checks the title length (both sides)", () => {
    assert.ok(job({ title: "abc" }).ok);
    assert.deepEqual(job({ title: "ab" }), { ok: false, error: "title" });
    assert.ok(job({ title: "a".repeat(120) }).ok);
    assert.deepEqual(job({ title: "a".repeat(121) }), { ok: false, error: "title" });
  });

  it("checks the description length (both sides)", () => {
    assert.ok(job({ description: "a".repeat(20) }).ok);
    assert.deepEqual(job({ description: "a".repeat(19) }), { ok: false, error: "description" });
    assert.ok(job({ description: "a".repeat(2000) }).ok);
    assert.deepEqual(job({ description: "a".repeat(2001) }), { ok: false, error: "description" });
  });

  it("checks the rate and headcount", () => {
    assert.deepEqual(job({ rate: "7" }), { ok: false, error: "rate" });
    assert.ok(job({ slots: "1" }).ok);
    assert.ok(job({ slots: "20" }).ok);
    for (const s of ["0", "21", "2.5", "", "abc", "-1"]) assert.deepEqual(job({ slots: s }), { ok: false, error: "slots" }, s);
  });

  it("the start must be after now and within 24 hours (both sides)", () => {
    assert.deepEqual(job({ starts_at: "2026-12-22T10:00", ends_at: "2026-12-22T12:00" }), { ok: false, error: "start" });
    assert.ok(job({ starts_at: "2026-12-22T10:01", ends_at: "2026-12-22T12:00" }).ok);
    assert.ok(job({ starts_at: "2026-12-23T10:00", ends_at: "2026-12-23T12:00" }).ok);
    assert.deepEqual(job({ starts_at: "2026-12-23T10:01", ends_at: "2026-12-23T12:00" }), { ok: false, error: "start" });
    assert.deepEqual(job({ starts_at: "today 2pm" }), { ok: false, error: "start" });
  });

  it("the shift ends after it starts and lasts at most 16 hours (both sides)", () => {
    assert.deepEqual(job({ ends_at: "2026-12-22T14:00" }), { ok: false, error: "end" });
    assert.ok(job({ ends_at: "2026-12-22T14:01" }).ok);
    assert.ok(job({ ends_at: "2026-12-23T06:00" }).ok);
    assert.deepEqual(job({ ends_at: "2026-12-23T06:01" }), { ok: false, error: "end" });
    assert.deepEqual(job({ ends_at: "" }), { ok: false, error: "end" });
  });

  it("takes only the offered timer choices", () => {
    assert.ok(job({ expires_minutes: "15" }).ok);
    assert.ok(job({ expires_minutes: "720" }).ok);
    for (const m of ["14", "45", "721", "", "abc"]) assert.deepEqual(job({ expires_minutes: m }), { ok: false, error: "expiry" }, m);
  });

  it("needs 1 to 8 valid skills", () => {
    assert.deepEqual(job({ skills: "" }), { ok: false, error: "no_skills" });
    assert.deepEqual(job({ skills: "50%" }), { ok: false, error: "bad_skill" });
    assert.ok(job({ skills: "a1,b2,c3,d4,e5,f6,g7,h8" }).ok);
    assert.deepEqual(job({ skills: "a1,b2,c3,d4,e5,f6,g7,h8,i9" }), { ok: false, error: "too_many_skills" });
    assert.deepEqual(parseSameDayJobForm(form({ ...goodJob, skills: "" }), NOW), { ok: false, error: "no_skills" });
  });
});

describe("the worker's settings form", () => {
  // What a form with no ZIP and no "remove" box gives for the location part.
  const keep = { point: null, clearLocation: false };

  it("needs a rate while available", () => {
    assert.deepEqual(parseSettingsForm(form({ available: "on" })), { ok: false, error: "min_rate" });
    assert.deepEqual(parseSettingsForm(form({ available: "on", min_rate: "20" })), { ok: true, value: { available: true, minRateCents: 2000, ...keep } });
  });

  it("may leave the rate blank while not available, but never a bad one", () => {
    assert.deepEqual(parseSettingsForm(form({})), { ok: true, value: { available: false, minRateCents: null, ...keep } });
    assert.deepEqual(parseSettingsForm(form({ min_rate: "15" })), { ok: true, value: { available: false, minRateCents: 1500, ...keep } });
    assert.deepEqual(parseSettingsForm(form({ available: "on", min_rate: "7" })), { ok: false, error: "rate" });
    // Only the checkbox's own "on" counts as available.
    assert.deepEqual(parseSettingsForm(form({ available: "yes", min_rate: "15" })), { ok: true, value: { available: false, minRateCents: 1500, ...keep } });
  });

  it("turns a typed ZIP into a point, and refuses one we don't know", () => {
    assert.deepEqual(parseSettingsForm(form({ available: "on", min_rate: "20", zip: " 90210 " })), {
      ok: true,
      value: { available: true, minRateCents: 2000, point: { lat: 34.1, lng: -118.41 }, clearLocation: false },
    });
    for (const z of ["00000", "9021", "abcde"]) assert.deepEqual(parseSettingsForm(form({ min_rate: "20", zip: z })), { ok: false, error: "zip" }, z);
  });

  it("removing the location wins over a ZIP typed in the same save", () => {
    assert.deepEqual(parseSettingsForm(form({ min_rate: "20", zip: "90210", clear_location: "on" })), {
      ok: true,
      value: { available: false, minRateCents: 2000, point: null, clearLocation: true },
    });
    // Even a bad ZIP doesn't matter when the location is being removed.
    assert.ok(parseSettingsForm(form({ zip: "nope", clear_location: "on" })).ok);
  });
});

describe("ids, handles and links", () => {
  it("reads handles and ids", () => {
    assert.equal(parseHandle("ana-b"), "ana-b");
    assert.equal(parseHandle("Ana"), null);
    assert.equal(parseHandle("a"), null);
    assert.equal(parseHandle(5), null);
    assert.equal(parseSameDayId(ID.toUpperCase()), ID);
    assert.equal(parseSameDayId("nope"), null);
  });

  it("builds links with fixed codes only", () => {
    assert.equal(SAME_DAY_HOME, "/same-day");
    assert.equal(sameDayHref(), "/same-day");
    assert.equal(sameDayHref({ notice: "accepted" }), "/same-day?notice=accepted");
    assert.equal(sameDayJobHref(ID, { error: "too_low", hash: "candidates" }), `/same-day/${ID}?error=too_low#candidates`);
    assert.equal(sameDayJobHref(ID, { notice: "bid" }), `/same-day/${ID}?notice=bid`);
    assert.equal(sameDayJobHref(ID, { scout: true, notice: "raised", hash: "candidates" }), `/same-day/${ID}?scout=1&notice=raised#candidates`);
  });
});
