// Integration tests for migration 0058: same-day jobs (a company posts a short job at a fixed hourly
// rate, bids on available workers with the skills, and the worker accepts or declines).
// Run with `npm run test:integration -- same-day` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. The same-day tables and internal helpers are closed to users; strangers (anon) can call nothing.
//   2. Companies post and bid; people set availability and answer. The wrong side is refused.
//   3. Only the OWNING company reads, scouts and bids on its job; another company gets nothing / 'denied'.
//   4. Scouting lists only AVAILABLE people with a matching skill; an unavailable, skill-less or missing
//      person all answer 'unknown' to a bid, so the form can't reveal who opted in.
//   5. The bid floor is the job's rate or the worker's minimum, whichever is higher (both sides tested);
//      a raise must go up; a declined worker can't be asked again.
//   6. Bids are open but anonymous: a scouting company sees the top bid as a number, never whose.
//   7. Expiry is computed when read: past `expires_at` nothing can be bid or accepted, and waiting bids
//      read as 'expired' (backdated, never slept).
//   8. A job closes to new answers once its slots are filled; overlapping shifts can't both be accepted.
//   9. The language screen blocks offensive text and saves nothing; log rows carry no text.
//  10. Remote jobs reach every available worker with the skills. On-site jobs reach only workers whose
//      saved location is inside the radius (others answer 'unknown'), show a distance BAND, and no
//      function ever returns a point. Stored points are rounded to the grid whatever the caller sends.
//  11. Travel estimates are off by default; `same_day_travel_points` gives a worker their OWN rounded point
//      only for their own pending or accepted on-site bid, while opted in and with a saved location.
//
// Places used below (ZIP centroids from src/lib/zip-data.ts):
//   Charleston WV 25301 (38.35, -81.63), Saint Albans WV 25177 (38.37, -81.85): about 11 miles apart
//   on the grid, band 3 (10-25 mi). Beckley WV 25801 (37.84, -81.27): about 41 miles from 25301, band 4.
import { after, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk } from "./helpers/expect.ts";

const RUN = randomBytes(3).toString("hex");
// Skill names unique to this run AND to each test (beforeEach), so neither other data nor available
// workers left over from another test can ever match this test's jobs.
let n = 0;
let sLift = "";
let sCook = "";
let sNone = "";
beforeEach(() => {
  n += 1;
  sLift = `Zs${RUN}lift${n}`;
  sCook = `Zs${RUN}cook${n}`;
  sNone = `Zs${RUN}none${n}`;
});
const Z = "00000000-0000-0000-0000-000000000000";
const HOUR = 3_600_000;

after(async () => {
  // Users first: jobs, bids, skills links and settings cascade away. Then the skills these tests made.
  await cleanupUsers();
  await adminClient().from("skills").delete().ilike("name", `zs${RUN}%`);
});

type Candidate = {
  handle: string; skills: string[]; band: number | null; min_rate_cents: number; top_bid_cents: number | null;
  my_bid_id: string | null; my_bid_cents: number | null; my_bid_state: string | null;
};
type InboxBid = {
  bid_id: string; company_name: string; rate_cents: number; state: string; clashes: boolean;
  work_mode: string; site_zip: string | null; band: number | null;
};
type Point = { lat: number; lng: number };
const CHARLESTON: Point = { lat: 38.35, lng: -81.63 };
const ST_ALBANS: Point = { lat: 38.37, lng: -81.85 };
const BECKLEY: Point = { lat: 37.84, lng: -81.27 };

async function give(who: TestUser, ...names: string[]) {
  const admin = adminClient();
  for (const name of names) {
    await admin.from("skills").upsert({ name }, { onConflict: "name" });
    const { data } = await admin.from("skills").select("id").eq("name", name).single();
    await admin.from("person_skills").upsert({ person_id: who.id, skill_id: data!.id });
  }
}
const settings = (who: TestUser, on: boolean, minRate: number | null, at: Point | null = null, clear = false) =>
  who.client.rpc("set_my_same_day_settings", {
    p_available: on, p_min_rate_cents: minRate, p_lat: at?.lat ?? null, p_lng: at?.lng ?? null, p_clear_location: clear,
  });
async function available(who: TestUser, minRate: number | null, on = true, at: Point | null = null) {
  assert.equal(assertOk<string>(await settings(who, on, minRate, at), `${who.handle} settings`), "ok");
}
// A worker with skills, available at this minimum rate, optionally with a saved location.
async function worker(minRate = 2000, skills?: string[], at: Point | null = null): Promise<TestUser> {
  const w = await createPerson();
  await give(w, ...(skills ?? [sLift]));
  await available(w, minRate, true, at);
  return w;
}
// An on-site job's place: the ZIP is only shown, the point is what distances are measured from.
type Site = { zip: string; at: Point; radius: number };
const AT_CHARLESTON = (radius: number): Site => ({ zip: "25301", at: CHARLESTON, radius });
type JobOpts = { rate?: number; slots?: number; startH?: number; hours?: number; skills?: string[]; title?: string; site?: Site };
const postArgs = (o: JobOpts = {}) => {
  const start = Date.now() + (o.startH ?? 2) * HOUR;
  return {
    p_title: o.title ?? `Warehouse help ${RUN}`,
    p_description: "Unload a truck and shelve the boxes, gloves provided.",
    p_rate_cents: o.rate ?? 2500,
    p_slots: o.slots ?? 2,
    p_starts_at: new Date(start).toISOString(),
    p_ends_at: new Date(start + (o.hours ?? 4) * HOUR).toISOString(),
    p_expires_minutes: 60,
    p_skill_names: o.skills ?? [sLift],
    // Remote unless a site is given.
    p_work_mode: o.site ? "onsite" : "remote",
    p_site_zip: o.site?.zip ?? null,
    p_lat: o.site?.at.lat ?? null,
    p_lng: o.site?.at.lng ?? null,
    p_radius_mi: o.site?.radius ?? null,
  };
};
async function post(company: TestUser, o: JobOpts = {}): Promise<string> {
  const id = assertOk<string>(await company.client.rpc("create_same_day_job", postArgs(o)), `${company.handle} posts`);
  assert.equal(typeof id, "string");
  return id;
}
const bid = async (company: TestUser, job: string, handle: string, rate: number) =>
  assertOk<string>(await company.client.rpc("place_same_day_bid", { p_job_id: job, p_handle: handle, p_rate_cents: rate }), `${company.handle} bids`);
const scout = async (company: TestUser, job: string) =>
  assertOk<Candidate[]>(await company.client.rpc("same_day_candidates", { p_job_id: job, p_limit: 30, p_offset: 0 }), `${company.handle} scouts`);
const inbox = async (who: TestUser) => assertOk<InboxBid[]>(await who.client.rpc("get_my_same_day_bids"), `${who.handle} inbox`);
const answer = async (who: TestUser, bidId: string, accept: boolean) =>
  assertOk<string>(await who.client.rpc("respond_same_day_bid", { p_bid_id: bidId, p_accept: accept }), `${who.handle} answers`);
const jobState = async (company: TestUser, job: string) =>
  assertOk<{ state: string; filled: number }[]>(await company.client.rpc("get_same_day_job", { p_job_id: job }), "job")[0];
const eventCount = async (who: TestUser, type: string) => {
  const { count } = await adminClient().from("security_events").select("id", { count: "exact", head: true }).eq("actor_id", who.id).eq("event_type", type);
  return count ?? 0;
};

describe("closed to everyone but the public functions", () => {
  it("users cannot read or write the same-day tables", async () => {
    const ana = await createPerson();
    const acme = await createCompany();
    for (const table of ["same_day_workers", "same_day_jobs", "same_day_job_skills", "same_day_bids"]) {
      assertNoPrivilege(await ana.client.from(table).select("*").limit(1), `ana reads ${table}`);
      assertNoPrivilege(await acme.client.from(table).select("*").limit(1), `acme reads ${table}`);
    }
    assertNoPrivilege(await ana.client.from("same_day_workers").insert({ person_id: ana.id, available: true, min_rate_cents: 1000 }), "ana writes settings directly");
    assertNoPrivilege(await acme.client.from("same_day_bids").update({ status: "accepted" }).eq("job_id", Z), "acme forces a bid");
  });

  it("internal helpers are not callable, and anon can call none of the public functions", async () => {
    const ana = await createPerson();
    assertNoPrivilege(await ana.client.rpc("same_day_log", { p_type: "same_day.posted", p_severity: "info", p_subject: "x", p_details: {} }), "same_day_log");
    assertNoPrivilege(await ana.client.rpc("same_day_caller", { p_fn: "x", p_kind: "person" }), "same_day_caller");
    assertNoPrivilege(await ana.client.rpc("same_day_filled", { p_job: Z }), "same_day_filled");
    assertNoPrivilege(await ana.client.rpc("same_day_overlaps", { p_worker: Z, p_start: new Date().toISOString(), p_end: new Date().toISOString(), p_except: Z }), "same_day_overlaps");
    const anon = anonClient();
    const calls: [string, Record<string, unknown>][] = [
      ["get_my_same_day_settings", {}],
      ["set_my_same_day_settings", { p_available: true, p_min_rate_cents: 2000, p_lat: null, p_lng: null, p_clear_location: false }],
      ["create_same_day_job", postArgs()],
      ["close_same_day_job", { p_job_id: Z }],
      ["get_my_same_day_jobs", {}],
      ["get_same_day_job", { p_job_id: Z }],
      ["get_same_day_job_workers", { p_job_id: Z }],
      ["same_day_candidates", { p_job_id: Z, p_limit: 30, p_offset: 0 }],
      ["place_same_day_bid", { p_job_id: Z, p_handle: "x", p_rate_cents: 2000 }],
      ["withdraw_same_day_bid", { p_bid_id: Z }],
      ["get_my_same_day_bids", {}],
      ["respond_same_day_bid", { p_bid_id: Z, p_accept: true }],
      ["set_my_same_day_travel", { p_on: true }],
      ["same_day_travel_points", { p_bid_id: Z }],
    ];
    for (const [fn, args] of calls) assertNoPrivilege(await anon.rpc(fn, args), `anon ${fn}`);
  });
});

describe("each side does only its own part", () => {
  it("a person can't post or bid; a company can't set availability or answer", async () => {
    const ana = await createPerson();
    const acme = await createCompany();
    // (The database's access.denied row rolls back with the raised error; the Server Action logs it.)
    assertDbError(await ana.client.rpc("create_same_day_job", postArgs()), "42501", "a person posts");
    assert.equal(assertOk<string>(await settings(acme, true, 2000), "company settings"), "denied");
    assert.equal(assertOk<unknown[]>(await acme.client.rpc("get_my_same_day_settings"), "company reads settings").length, 0);
    const job = await post(acme);
    assert.equal(await bid(ana, job, "nobody", 3000), "denied");
    assert.equal(await answer(acme, Z, true), "denied");
  });

  it("availability needs a rate in bounds; turning it off keeps the rate", async () => {
    const ana = await createPerson();
    const set = async (on: boolean, rate: number | null) => assertOk<string>(await settings(ana, on, rate), "settings");
    assert.equal(await set(true, null), "invalid");
    assert.equal(await set(true, 724), "invalid");
    assert.equal(await set(true, 725), "ok");
    assert.equal(await set(true, 50000), "ok");
    assert.equal(await set(true, 50001), "invalid");
    assert.equal(await set(false, 1800), "ok");
    assert.deepEqual(assertOk(await ana.client.rpc("get_my_same_day_settings"), "read"), [{ available: false, min_rate_cents: 1800, has_location: false, travel_opt_in: false }]);
  });

  it("posting checks the same-day window and its fields", async () => {
    const acme = await createCompany();
    const bad: [string, Partial<ReturnType<typeof postArgs>>][] = [
      ["start in the past", { p_starts_at: new Date(Date.now() - 60_000).toISOString(), p_ends_at: new Date(Date.now() + HOUR).toISOString() }],
      ["start beyond 24 h", { p_starts_at: new Date(Date.now() + 25 * HOUR).toISOString(), p_ends_at: new Date(Date.now() + 27 * HOUR).toISOString() }],
      ["shift over 16 h", { p_ends_at: new Date(Date.now() + 2 * HOUR + 16 * HOUR + 60_000).toISOString() }],
      ["rate below the floor", { p_rate_cents: 724 }],
      ["no slots", { p_slots: 0 }],
      ["too many slots", { p_slots: 21 }],
      ["timer too short", { p_expires_minutes: 14 }],
      ["no skills", { p_skill_names: [] }],
      // Where the work is: exactly remote (with no place at all) or on site (with every part of one).
      ["no work mode", { p_work_mode: null as unknown as string }],
      ["unknown work mode", { p_work_mode: "hybrid" }],
      ["remote with a ZIP", { p_site_zip: "25301" }],
      ["remote with a radius", { p_radius_mi: 10 }],
      ["on site without a ZIP", { ...postArgs({ site: AT_CHARLESTON(10) }), p_site_zip: null }],
      ["on site with a bad ZIP", { ...postArgs({ site: AT_CHARLESTON(10) }), p_site_zip: "2530" }],
      ["on site without a point", { ...postArgs({ site: AT_CHARLESTON(10) }), p_lat: null }],
      ["on site with a point off the globe", { ...postArgs({ site: AT_CHARLESTON(10) }), p_lat: 91 }],
      ["on site with a radius not offered", { ...postArgs({ site: AT_CHARLESTON(10) }), p_radius_mi: 7 }],
      ["on site with no radius", { ...postArgs({ site: AT_CHARLESTON(10) }), p_radius_mi: null }],
    ];
    for (const [what, over] of bad) assertDbError(await acme.client.rpc("create_same_day_job", { ...postArgs(), ...over }), "23514", what);
    // The offer never outlasts the start: a 12-hour timer on a job starting in 1 hour closes at the start.
    const id = assertOk<string>(await acme.client.rpc("create_same_day_job", { ...postArgs({ startH: 1 }), p_expires_minutes: 720 }), "post");
    const { data } = await adminClient().from("same_day_jobs").select("starts_at, expires_at").eq("id", id).single();
    assert.equal(Date.parse(data!.expires_at), Date.parse(data!.starts_at));
  });

  it("the language screen blocks a job and saves nothing", async () => {
    const acme = await createCompany();
    assert.equal(assertOk(await acme.client.rpc("create_same_day_job", postArgs({ title: `Fuck this ${RUN}` })), "blocked"), null);
    assert.equal(assertOk<unknown[]>(await acme.client.rpc("get_my_same_day_jobs"), "jobs").length, 0);
    const attempts = assertOk<{ kind: string }[]>(await adminClient().from("board_blocked_attempts").select("kind").eq("account_id", acme.id), "attempts");
    assert.deepEqual(attempts.map((a) => a.kind), ["same_day"]);
  });
});

describe("only the owning company sees, scouts and bids on its job", () => {
  it("another company gets nothing and 'denied'", async () => {
    const acme = await createCompany();
    const rival = await createCompany();
    const ben = await worker();
    const job = await post(acme);
    assert.equal(assertOk<unknown[]>(await rival.client.rpc("get_same_day_job", { p_job_id: job }), "rival reads").length, 0);
    assert.equal((await scout(rival, job)).length, 0);
    assert.equal(await bid(rival, job, ben.handle, 3000), "denied");
    assert.equal(assertOk<boolean>(await rival.client.rpc("close_same_day_job", { p_job_id: job }), "rival closes"), false);
    assert.equal((await jobState(acme, job)).state, "open");
  });
});

describe("scouting and the 'unknown' answer", () => {
  it("lists only available workers with a matching skill, and answers 'unknown' alike for the rest", async () => {
    const acme = await createCompany();
    const ben = await worker(2000, [sLift, sCook]);
    const off = await worker(2000);
    await available(off, 2000, false);
    const noSkill = await worker(2000, [sNone]);
    const job = await post(acme, { skills: [sLift, sCook] });

    const found = await scout(acme, job);
    assert.deepEqual(found.map((c) => c.handle), [ben.handle]);
    assert.deepEqual(found[0].skills, [sCook, sLift].sort());
    assert.equal(found[0].min_rate_cents, 2000);
    // Nothing that identifies a row beyond the public handle.
    assert.ok(!("id" in found[0]) && !("person_id" in found[0]));

    for (const handle of [off.handle, noSkill.handle, `nobody-${RUN}`]) assert.equal(await bid(acme, job, handle, 3000), "unknown", handle);
    assert.equal(await eventCount(acme, "same_day.scouted"), 1);
  });
});

describe("the bid floor, raises and declines", () => {
  it("the floor is the job's rate when it is higher (both sides)", async () => {
    const acme = await createCompany();
    const ben = await worker(2000);
    const job = await post(acme, { rate: 2500 });
    assert.equal(await bid(acme, job, ben.handle, 2499), "too_low");
    assert.equal(await bid(acme, job, ben.handle, 2500), "ok");
  });

  it("the floor is the worker's minimum when it is higher (both sides)", async () => {
    const acme = await createCompany();
    const ben = await worker(3000);
    const job = await post(acme, { rate: 2500 });
    assert.equal(await bid(acme, job, ben.handle, 2999), "too_low");
    assert.equal(await bid(acme, job, ben.handle, 3000), "ok");
  });

  it("a raise must go up; a withdrawn bid can be placed again; a decline is final", async () => {
    const acme = await createCompany();
    const ben = await worker(2000);
    const job = await post(acme);
    assert.equal(await bid(acme, job, ben.handle, 2600), "ok");
    assert.equal(await bid(acme, job, ben.handle, 2600), "not_higher");
    assert.equal(await bid(acme, job, ben.handle, 2601), "raised");
    const [mine] = await scout(acme, job);
    assert.equal(mine.my_bid_cents, 2601);
    assert.equal(mine.my_bid_state, "pending");

    assert.equal(assertOk<boolean>(await acme.client.rpc("withdraw_same_day_bid", { p_bid_id: mine.my_bid_id }), "withdraw"), true);
    assert.equal((await inbox(ben)).length, 0);
    assert.equal(await bid(acme, job, ben.handle, 2500), "ok");

    const [row] = await inbox(ben);
    assert.equal(row.rate_cents, 2500);
    assert.equal(await answer(ben, row.bid_id, false), "declined");
    assert.equal(await bid(acme, job, ben.handle, 4000), "declined");
    assert.equal(await answer(ben, row.bid_id, true), "gone");
  });
});

describe("open, anonymous bids", () => {
  it("a scouting company sees the top bid as a bare number", async () => {
    const acme = await createCompany();
    const rival = await createCompany();
    const ben = await worker(2000);
    const jobA = await post(acme);
    const jobB = await post(rival);
    assert.equal(await bid(rival, jobB, ben.handle, 4200), "ok");
    const [c] = await scout(acme, jobA);
    assert.equal(c.top_bid_cents, 4200);
    assert.equal(c.my_bid_cents, null);
    // No field names a company.
    assert.deepEqual(Object.keys(c).sort(), ["avatar_url", "band", "display_name", "handle", "headline", "min_rate_cents", "my_bid_cents", "my_bid_id", "my_bid_state", "skills", "top_bid_cents"]);
    // The worker, though, sees who bid.
    const names = (await inbox(ben)).map((b) => b.company_name);
    assert.equal(names.length, 1);
  });
});

describe("expiry is computed when read", () => {
  it("past expires_at nothing can be bid or accepted, and waiting bids read as expired", async () => {
    const acme = await createCompany();
    const ben = await worker(2000);
    const cy = await worker(2000);
    const job = await post(acme);
    assert.equal(await bid(acme, job, ben.handle, 3000), "ok");
    // Backdate the timer (never sleep).
    assertOk(await adminClient().from("same_day_jobs").update({ expires_at: new Date(Date.now() - 60_000).toISOString() }).eq("id", job), "backdate");

    assert.equal((await jobState(acme, job)).state, "expired");
    assert.equal(await bid(acme, job, cy.handle, 3000), "expired");
    assert.equal((await scout(acme, job)).length, 0);
    const [row] = await inbox(ben);
    assert.equal(row.state, "expired");
    assert.equal(await answer(ben, row.bid_id, true), "expired");
    // Declining still tidies the inbox.
    assert.equal(await answer(ben, row.bid_id, false), "declined");
  });
});

describe("slots and overlapping shifts", () => {
  it("the job stops taking answers once its slots are filled", async () => {
    const acme = await createCompany();
    const ben = await worker(2000);
    const cy = await worker(2000);
    const job = await post(acme, { slots: 1 });
    assert.equal(await bid(acme, job, ben.handle, 3000), "ok");
    assert.equal(await bid(acme, job, cy.handle, 3000), "ok");
    const benBid = (await inbox(ben))[0];
    const cyBid = (await inbox(cy))[0];
    assert.equal(await answer(ben, benBid.bid_id, true), "accepted");
    const after = await jobState(acme, job);
    assert.equal(after.state, "full");
    assert.equal(after.filled, 1);
    assert.equal(await answer(cy, cyBid.bid_id, true), "full");
    assert.equal((await inbox(cy))[0].state, "full");
    const workers = assertOk<{ handle: string; rate_cents: number }[]>(await acme.client.rpc("get_same_day_job_workers", { p_job_id: job }), "workers");
    assert.deepEqual(workers.map((w) => [w.handle, w.rate_cents]), [[ben.handle, 3000]]);
    assert.equal(await eventCount(ben, "same_day.bid_accepted"), 1);
  });

  it("an overlapping shift can't be accepted or bid on, but a back-to-back one can", async () => {
    const acme = await createCompany();
    const rival = await createCompany();
    const ben = await worker(2000);
    const first = await post(acme, { startH: 2, hours: 4 }); // 2h-6h from now
    const overlapping = await post(rival, { startH: 4, hours: 4 }); // 4h-8h
    const backToBack = await post(rival, { startH: 6, hours: 2, title: `Evening shift ${RUN}` }); // 6h-8h
    assert.equal(await bid(rival, overlapping, ben.handle, 3000), "ok");
    assert.equal(await bid(acme, first, ben.handle, 3000), "ok");

    // Accept acme's bid (for `first`); acme's scout row gives its id.
    const [acmeRow] = await scout(acme, first);
    assert.equal(await answer(ben, acmeRow.my_bid_id!, true), "accepted");

    const rivalRow = (await inbox(ben)).find((b) => b.bid_id !== acmeRow.my_bid_id)!;
    assert.equal(rivalRow.clashes, true);
    assert.equal(await answer(ben, rivalRow.bid_id, true), "overlap");
    // Booked workers drop out of scouting for overlapping jobs, and a bid (or raise) there is refused.
    assert.equal((await scout(rival, overlapping)).length, 0);
    assert.equal(await bid(rival, overlapping, ben.handle, 3500), "overlap");
    // A shift that starts exactly when the booked one ends does not overlap (half-open ranges).
    assert.equal((await scout(rival, backToBack)).length, 1);
    assert.equal(await bid(rival, backToBack, ben.handle, 3000), "ok");
    const b2b = (await inbox(ben)).find((b) => b.state === "pending" && !b.clashes)!;
    assert.equal(await answer(ben, b2b.bid_id, true), "accepted");
  });
});

describe("remote and on-site jobs", () => {
  // Floating-point grid values (0.05 * 767 is 38.35000000000001): compare to the cent of a degree.
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

  it("a remote job reaches available workers with or without a location, and shows no distance", async () => {
    const acme = await createCompany();
    const home = await worker(2000, undefined, BECKLEY);
    const nowhere = await worker(2000);
    const job = await post(acme);
    const found = await scout(acme, job);
    assert.deepEqual(found.map((c) => c.handle).sort(), [home.handle, nowhere.handle].sort());
    for (const c of found) assert.equal(c.band, null, c.handle);
    assert.equal(await bid(acme, job, nowhere.handle, 3000), "ok");
    const [row] = await inbox(nowhere);
    assert.deepEqual([row.work_mode, row.site_zip, row.band], ["remote", null, null]);
  });

  it("an on-site job reaches only workers inside its radius, as a band; others answer 'unknown'", async () => {
    const acme = await createCompany();
    const close = await worker(2000, undefined, ST_ALBANS); // ~11 mi
    const far = await worker(2000, undefined, BECKLEY); // ~41 mi
    const nowhere = await worker(2000); // no saved location
    const job = await post(acme, { site: AT_CHARLESTON(25) });

    const found = await scout(acme, job);
    assert.deepEqual(found.map((c) => [c.handle, c.band]), [[close.handle, 3]]);
    // Outside the radius and no location at all answer exactly like a person who doesn't exist.
    for (const handle of [far.handle, nowhere.handle, `nobody-${RUN}`]) assert.equal(await bid(acme, job, handle, 3000), "unknown", handle);

    assert.equal(await bid(acme, job, close.handle, 3000), "ok");
    const [row] = await inbox(close);
    assert.deepEqual([row.work_mode, row.site_zip, row.band], ["onsite", "25301", 3]);
  });

  it("a wider radius reaches further, and the band says how far", async () => {
    const acme = await createCompany();
    const close = await worker(2000, undefined, ST_ALBANS);
    const far = await worker(2000, undefined, BECKLEY);
    const job = await post(acme, { site: AT_CHARLESTON(50) });
    const found = await scout(acme, job);
    // Same skills, so nearest band first.
    assert.deepEqual(found.map((c) => [c.handle, c.band]), [[close.handle, 3], [far.handle, 4]]);
    assert.equal(await bid(acme, job, far.handle, 3000), "ok");
  });

  it("the company's own reads say where the job is", async () => {
    const acme = await createCompany();
    const job = await post(acme, { site: AT_CHARLESTON(10) });
    const [detail] = assertOk<{ work_mode: string; site_zip: string; radius_mi: number }[]>(await acme.client.rpc("get_same_day_job", { p_job_id: job }), "detail");
    assert.deepEqual([detail.work_mode, detail.site_zip, detail.radius_mi], ["onsite", "25301", 10]);
    const [listed] = assertOk<{ work_mode: string; radius_mi: number }[]>(await acme.client.rpc("get_my_same_day_jobs"), "list");
    assert.deepEqual([listed.work_mode, listed.radius_mi], ["onsite", 10]);
  });

  it("stored points are rounded to the grid, whatever was sent", async () => {
    const acme = await createCompany();
    const ana = await worker(2000, undefined, { lat: 38.3712, lng: -81.8488 });
    const { data: w } = await adminClient().from("same_day_workers").select("lat, lng").eq("person_id", ana.id).single();
    assert.ok(near(w!.lat, 38.35) && near(w!.lng, -81.85), JSON.stringify(w));
    const job = await post(acme, { site: { zip: "25301", at: { lat: 38.3499, lng: -81.6312 }, radius: 10 } });
    const { data: j } = await adminClient().from("same_day_jobs").select("lat, lng").eq("id", job).single();
    assert.ok(near(j!.lat, 38.35) && near(j!.lng, -81.65), JSON.stringify(j));
  });

  it("the worker's location: kept when not sent, removed on request, never returned", async () => {
    const ana = await createPerson();
    const read = async () => assertOk<Record<string, unknown>[]>(await ana.client.rpc("get_my_same_day_settings"), "read")[0];
    assert.equal(assertOk<string>(await settings(ana, true, 2000, CHARLESTON), "save"), "ok");
    assert.deepEqual(await read(), { available: true, min_rate_cents: 2000, has_location: true, travel_opt_in: false });
    // A save without a point keeps the saved one.
    assert.equal(assertOk<string>(await settings(ana, true, 2100), "keep"), "ok");
    assert.equal((await read()).has_location, true);
    // Removing wins even over a point sent in the same call.
    assert.equal(assertOk<string>(await settings(ana, true, 2100, BECKLEY, true), "clear"), "ok");
    assert.equal((await read()).has_location, false);
    const { data } = await adminClient().from("same_day_workers").select("lat, lng").eq("person_id", ana.id).single();
    assert.deepEqual(data, { lat: null, lng: null });
    // Half a point, or one off the globe, is refused.
    const half = await ana.client.rpc("set_my_same_day_settings", { p_available: true, p_min_rate_cents: 2000, p_lat: 38.35, p_lng: null, p_clear_location: false });
    assert.equal(assertOk<string>(half, "half"), "invalid");
    assert.equal(assertOk<string>(await settings(ana, true, 2000, { lat: 95, lng: 0 }), "off the globe"), "invalid");
  });
});

describe("travel time estimates: what the database hands out", () => {
  type Points = { from_lat: number; from_lng: number; site_zip: string; starts_at: string };
  const points = async (who: TestUser, bidId: string) =>
    assertOk<Points[]>(await who.client.rpc("same_day_travel_points", { p_bid_id: bidId }), `${who.handle} travel points`);
  const travelOn = async (who: TestUser, on = true) =>
    assert.equal(assertOk<string>(await who.client.rpc("set_my_same_day_travel", { p_on: on }), "travel setting"), "ok");
  // A worker near Saint Albans with a pending bid on an on-site Charleston job.
  async function setUp() {
    const acme = await createCompany();
    const ben = await worker(2000, undefined, ST_ALBANS);
    const job = await post(acme, { site: AT_CHARLESTON(25) });
    assert.equal(await bid(acme, job, ben.handle, 3000), "ok");
    const [row] = await inbox(ben);
    return { acme, ben, job, bidId: row.bid_id };
  }

  it("is off by default and gives nothing until the worker opts in", async () => {
    const { ben, bidId } = await setUp();
    assert.equal((await points(ben, bidId)).length, 0);
    await travelOn(ben);
    const [p] = await points(ben, bidId);
    // Their OWN point as stored (already on the grid), the job's ZIP and the shift's start.
    assert.ok(Math.abs(p.from_lat - 38.35) < 1e-9 && Math.abs(p.from_lng - -81.85) < 1e-9, JSON.stringify(p));
    assert.equal(p.site_zip, "25301");
    assert.equal(typeof p.starts_at, "string");
    // Switching it off stops it again.
    await travelOn(ben, false);
    assert.equal((await points(ben, bidId)).length, 0);
  });

  it("never for someone else's bid, a company, or a stranger", async () => {
    const { acme, ben, bidId } = await setUp();
    // The bid's OWN worker is opted in and does get their point, so a refusal below can only come
    // from "this isn't your bid", not from the owner being opted out.
    await travelOn(ben);
    assert.equal((await points(ben, bidId)).length, 1);
    const eve = await worker(2000, undefined, BECKLEY);
    await travelOn(eve);
    assert.equal((await points(eve, bidId)).length, 0);
    assert.equal((await points(acme, bidId)).length, 0);
    assert.equal(assertOk<string>(await acme.client.rpc("set_my_same_day_travel", { p_on: true }), "company"), "denied");
  });

  it("nothing without a saved location, for a remote job, or once the bid is declined", async () => {
    const { ben, bidId } = await setUp();
    await travelOn(ben);
    // Remove the location: nothing.
    assert.equal(assertOk<string>(await settings(ben, true, 2000, null, true), "clear"), "ok");
    assert.equal((await points(ben, bidId)).length, 0);
    // Back again, then decline the bid: nothing.
    await available(ben, 2000, true, ST_ALBANS);
    assert.equal((await points(ben, bidId)).length, 1);
    assert.equal(await answer(ben, bidId, false), "declined");
    assert.equal((await points(ben, bidId)).length, 0);
    // A remote job has no trip.
    const remoteCo = await createCompany();
    const remoteJob = await post(remoteCo);
    assert.equal(await bid(remoteCo, remoteJob, ben.handle, 3000), "ok");
    const remoteBid = (await inbox(ben)).find((b) => b.work_mode === "remote")!;
    assert.equal((await points(ben, remoteBid.bid_id)).length, 0);
  });

  it("an accepted on-site job still gets estimates (the worker may want to check the trip)", async () => {
    const { ben, bidId } = await setUp();
    await travelOn(ben);
    assert.equal(await answer(ben, bidId, true), "accepted");
    assert.equal((await points(ben, bidId)).length, 1);
  });
});

describe("logging", () => {
  it("writes same_day.* events with no text in them", async () => {
    const acme = await createCompany();
    const ben = await worker(2000);
    const job = await post(acme);
    assert.equal(await bid(acme, job, ben.handle, 3100), "ok");
    const { data } = await adminClient().from("security_events").select("event_type, details").in("actor_id", [acme.id, ben.id]).like("event_type", "same_day.%");
    const types = (data ?? []).map((e) => e.event_type).sort();
    assert.deepEqual(types, ["same_day.bid_placed", "same_day.posted", "same_day.settings"]);
    const text = JSON.stringify(data);
    for (const secret of [RUN, ben.handle, "3100", "Warehouse"]) assert.ok(!text.includes(secret), secret);
  });
});
