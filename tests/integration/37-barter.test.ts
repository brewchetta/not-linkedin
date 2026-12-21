// Integration tests for migration 0051: Barter / Trade (opt-in, coarse location, skills I look for,
// search by radius, swipe, matches).
// Run with `npm run test:integration -- barter` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. The barter tables and the internal helpers are closed to users; strangers (anon) can call nothing.
//      The opt-in column is unreadable even by its owner (only the owner RPC shows it).
//   2. Only PEOPLE who are OPTED IN can search, swipe, add wants or read matches. A company, or a
//      person who has not switched it on, gets nothing, and the refusal is logged as `access.denied`.
//   3. Location is rounded to the 0.05 degree grid inside the database, and search results carry a
//      distance BAND only: no coordinates, no exact distance.
//   4. Search honours the radius (snapped to the allowed choices), ranks by skill overlap, hides the
//      caller, people who are not opted in and people already swiped on.
//   5. A swipe is private: a one-sided "yes" reveals nothing to either side; a mutual "yes" creates a
//      match that lists which of each person's skills would help the other.
//   6. Opting out hides you from search and from other people's match lists and deletes your location.
//   7. The database writes `barter.*` events with no location in them.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser } from "./helpers/users.ts";
import { assertNoPrivilege, assertOk } from "./helpers/expect.ts";

const RUN = randomBytes(3).toString("hex");
// A spot in Alaska, far from any seed data, so only these tests' people are ever "nearby".
// 0.05 degrees of latitude is about 3.45 miles, so these rows sit in the bands noted.
const BASE_LAT = 64.85;
const LNG = -147.7;
const at = (steps: number) => Number((BASE_LAT + steps * 0.05).toFixed(2));
const POS = { here: at(0), band2: at(2), band3: at(5), band4: at(10) }; // 0, 6.9, 17.3, 34.5 miles

const skillPhoto = `Zq${RUN}photo`;
const skillEdit = `Zq${RUN}edit`;
const skillWeld = `Zq${RUN}weld`;
const skillCopy = `Zq${RUN}copy`;

after(async () => {
  await cleanupUsers();
  await adminClient().from("skills").delete().like("name", `Zq${RUN}%`);
});

type Hit = { handle: string; display_name: string; avatar_url: string | null; headline: string | null; offers: string[]; band: number };

async function join(who: TestUser, lat: number, lng = LNG) {
  return assertOk<boolean>(await who.client.rpc("set_my_barter", { opt_in: true, p_lat: lat, p_lng: lng }), `${who.handle} joins`);
}
async function give(who: TestUser, ...names: string[]) {
  const admin = adminClient();
  for (const name of names) {
    await admin.from("skills").upsert({ name }, { onConflict: "name" });
    const { data } = await admin.from("skills").select("id").eq("name", name).single();
    await admin.from("person_skills").upsert({ person_id: who.id, skill_id: data!.id });
  }
}
const search = async (who: TestUser, radius: number, skills: string[] = []) =>
  assertOk<Hit[]>(await who.client.rpc("barter_search", { radius_mi: radius, skill_names: skills, max_rows: 30, skip_rows: 0 }), `${who.handle} searches`);
const swipe = async (who: TestUser, target: TestUser, choice: string) =>
  assertOk<boolean>(await who.client.rpc("barter_swipe", { target_handle: target.handle, p_choice: choice }), `${who.handle} swipes ${choice}`);
const matchesOf = async (who: TestUser) =>
  assertOk<{ handle: string; they_offer: string[]; you_offer: string[] }[]>(await who.client.rpc("get_my_barter_matches"), `${who.handle} matches`);
const deniedCount = async (who: TestUser, subject: string) => {
  const { count } = await adminClient()
    .from("security_events").select("id", { count: "exact", head: true })
    .eq("actor_id", who.id).eq("event_type", "access.denied").eq("subject", subject);
  return count ?? 0;
};

describe("closed to everyone but the owner functions", () => {
  it("users cannot read or write the barter tables, or read the opt-in column", async () => {
    const ana = await createPerson();
    for (const table of ["barter_profiles", "barter_wants", "barter_swipes", "barter_matches"]) {
      assertNoPrivilege(await ana.client.from(table).select("*").limit(1), `ana reads ${table}`);
    }
    assertNoPrivilege(await ana.client.from("barter_profiles").insert({ account_id: ana.id, lat: 1, lng: 1 }), "ana writes a location");
    assertNoPrivilege(await ana.client.from("barter_swipes").insert({ swiper_id: ana.id, target_id: ana.id, choice: "yes" }), "ana writes a swipe");
    assertNoPrivilege(await ana.client.from("people").select("barter_opt_in").eq("account_id", ana.id), "ana reads the opt-in column");
    assertNoPrivilege(await ana.client.from("people").update({ barter_opt_in: true }).eq("account_id", ana.id), "ana sets the opt-in column");
  });

  it("internal helpers are not callable, and strangers (anon) can call none of the public functions", async () => {
    const ana = await createPerson();
    assertNoPrivilege(await ana.client.rpc("barter_log", { p_type: "barter.searched", p_severity: "info", p_subject: "x", p_details: {} }), "barter_log");
    assertNoPrivilege(await ana.client.rpc("barter_caller_ok", { p_fn: "x", p_need_opt_in: false }), "barter_caller_ok");
    assertNoPrivilege(await ana.client.rpc("barter_miles", { lat1: 0, lng1: 0, lat2: 1, lng2: 1 }), "barter_miles");
    const anon = anonClient();
    const calls: [string, Record<string, unknown>][] = [
      ["get_my_barter", {}],
      ["get_my_barter_center", {}],
      ["set_my_barter", { opt_in: true, p_lat: 1, p_lng: 1 }],
      ["get_my_barter_wants", {}],
      ["add_my_barter_want", { p_name: "x" }],
      ["remove_my_barter_want", { p_skill_id: "00000000-0000-0000-0000-000000000000" }],
      ["barter_search", { radius_mi: 25, skill_names: [] }],
      ["barter_swipe", { target_handle: "x", p_choice: "yes" }],
      ["reset_my_barter_passes", {}],
      ["get_my_barter_matches", {}],
    ];
    for (const [fn, args] of calls) assertNoPrivilege(await anon.rpc(fn, args), `anon calls ${fn}`);
  });
});

describe("who may take part", () => {
  it("a company cannot join, search, swipe or read matches, and each refusal is logged", async () => {
    const acme = await createCompany();
    const ana = await createPerson();
    await join(ana, POS.here);
    assert.equal(assertOk<boolean>(await acme.client.rpc("set_my_barter", { opt_in: true, p_lat: POS.here, p_lng: LNG }), "company joins"), false);
    assert.deepEqual(await search(acme, 25), []);
    assert.equal(await swipe(acme, ana, "yes"), false);
    assert.deepEqual(await matchesOf(acme), []);
    assert.equal(assertOk(await acme.client.rpc("add_my_barter_want", { p_name: "x" }), "company adds a want"), "denied");
    assert.ok((await deniedCount(acme, "set_my_barter")) >= 1);
    assert.ok((await deniedCount(acme, "barter_search")) >= 1);
  });

  it("a person who has not switched it on gets nothing, and the refusal is logged", async () => {
    const ben = await createPerson();
    assert.deepEqual(await search(ben, 25), []);
    assert.equal(assertOk(await ben.client.rpc("add_my_barter_want", { p_name: "x" }), "ben adds a want"), "denied");
    assert.equal(await swipe(ben, ben, "yes"), false);
    assert.deepEqual(await matchesOf(ben), []);
    assert.ok((await deniedCount(ben, "barter_search")) >= 1);
    const mine = assertOk<{ opted_in: boolean; has_location: boolean }[]>(await ben.client.rpc("get_my_barter"), "get_my_barter");
    assert.deepEqual(mine, [{ opted_in: false, has_location: false }]);
  });

  it("switching on needs a usable location, and out-of-range coordinates are refused", async () => {
    const cy = await createPerson();
    assert.equal(assertOk(await cy.client.rpc("set_my_barter", { opt_in: true, p_lat: null, p_lng: null }), "no location"), false);
    assert.equal(assertOk(await cy.client.rpc("set_my_barter", { opt_in: true, p_lat: 100, p_lng: 0 }), "lat 100"), false);
    assert.equal(assertOk(await cy.client.rpc("set_my_barter", { opt_in: true, p_lat: 0, p_lng: 181 }), "lng 181"), false);
    const mine = assertOk<{ opted_in: boolean }[]>(await cy.client.rpc("get_my_barter"), "still off");
    assert.equal(mine[0].opted_in, false);
  });
});

describe("location privacy", () => {
  it("rounds the stored point to the 0.05 degree grid, whatever is sent", async () => {
    const dee = await createPerson();
    await join(dee, 64.8512, -147.7234);
    const { data } = await adminClient().from("barter_profiles").select("lat, lng").eq("account_id", dee.id).single();
    // Compared with a tiny tolerance, not rounded first: rounding here would hide a missing grid step.
    assert.ok(Math.abs(Number(data!.lat) - 64.85) < 1e-6, `lat ${data!.lat}`);
    assert.ok(Math.abs(Number(data!.lng) - -147.7) < 1e-6, `lng ${data!.lng}`);
  });

  it("the map centre is the caller's own rounded point, only while opted in, and nobody else's", async () => {
    const mia = await createPerson();
    const ned = await createPerson();
    const centre = async (who: TestUser) => assertOk<{ lat: number; lng: number }[]>(await who.client.rpc("get_my_barter_center"), "centre");
    assert.deepEqual(await centre(mia), [], "not opted in: nothing");
    await join(mia, 64.8512, -147.7234);
    await join(ned, POS.band3);
    const [mine] = await centre(mia);
    assert.ok(Math.abs(mine.lat - 64.85) < 1e-6 && Math.abs(mine.lng - -147.7) < 1e-6, "the grid point, not what was typed");
    const [his] = await centre(ned);
    assert.ok(Math.abs(his.lat - POS.band3) < 1e-6, "each person only ever gets their own");
    await mia.client.rpc("set_my_barter", { opt_in: false, p_lat: null, p_lng: null });
    assert.deepEqual(await centre(mia), [], "opted out: gone");
  });

  it("search results carry a band and never a coordinate or an exact distance", async () => {
    const me = await createPerson();
    const them = await createPerson();
    await join(me, POS.here);
    await join(them, POS.band2);
    const rows = await search(me, 25);
    const row = rows.find((r) => r.handle === them.handle)!;
    assert.ok(row, "the neighbour is listed");
    assert.deepEqual(Object.keys(row).sort(), ["avatar_url", "band", "display_name", "handle", "headline", "offers"]);
  });
});

describe("search by radius", () => {
  it("puts people in bands, snaps the radius to the allowed choices, and excludes self, others not opted in and far people", async () => {
    const me = await createPerson();
    const near = await createPerson();
    const mid = await createPerson();
    const far = await createPerson();
    const off = await createPerson(); // never joins
    await join(me, POS.here);
    await join(near, POS.here);
    await join(mid, POS.band3);
    await join(far, POS.band4);
    void off;

    const r25 = await search(me, 25);
    const by = Object.fromEntries(r25.map((r) => [r.handle, r.band]));
    assert.equal(by[near.handle], 1);
    assert.equal(by[mid.handle], 3);
    assert.equal(far.handle in by, false, "34 miles is outside 25");
    assert.equal(me.handle in by, false, "never the caller");
    assert.equal(off.handle in by, false, "not opted in");

    // 30 snaps down to 25, 49 to 25 (so far stays out), 50 includes the 25-50 band.
    assert.equal((await search(me, 30)).some((r) => r.handle === far.handle), false);
    assert.equal((await search(me, 49)).some((r) => r.handle === far.handle), false);
    const r50 = await search(me, 50);
    assert.equal(r50.find((r) => r.handle === far.handle)?.band, 4);
    // 3 snaps up to the smallest choice, 5: only the same-cell neighbour.
    const r5 = await search(me, 3);
    assert.ok(r5.some((r) => r.handle === near.handle));
    assert.equal(r5.some((r) => r.handle === mid.handle), false);
  });

  it("ranks by skill overlap, shows only the matching skills, and uses my wants when no skills are given", async () => {
    const me = await createPerson();
    const both = await createPerson();
    const one = await createPerson();
    const none = await createPerson();
    for (const [p, pos] of [[me, POS.here], [both, POS.here], [one, POS.band2], [none, POS.here]] as const) await join(p, pos);
    await give(both, skillPhoto, skillEdit, skillWeld);
    await give(one, skillPhoto);
    await give(none, skillWeld);

    const rows = await search(me, 25, [skillPhoto, skillEdit.toUpperCase()]);
    const handles = rows.map((r) => r.handle);
    assert.ok(handles.indexOf(both.handle) < handles.indexOf(one.handle), "two matches rank above one");
    assert.equal(handles.includes(none.handle), false, "no overlap, not listed when skills are given");
    assert.deepEqual(rows.find((r) => r.handle === both.handle)!.offers.sort(), [skillEdit, skillPhoto].sort(), "welding is not shown");

    // With no skills given, the caller's own wants are used.
    assert.equal(assertOk(await me.client.rpc("add_my_barter_want", { p_name: skillWeld }), "want welding"), "ok");
    const viaWants = (await search(me, 25)).map((r) => r.handle);
    assert.ok(viaWants.includes(none.handle) && viaWants.includes(both.handle));
    assert.equal(viaWants.includes(one.handle), false);
  });
});

describe("skills I am looking for", () => {
  it("reuses an existing skill ignoring case, rejects bad names, caps the list at 10, and removes", async () => {
    const eve = await createPerson();
    await join(eve, POS.here);
    await give(eve, skillCopy);
    assert.equal(assertOk(await eve.client.rpc("add_my_barter_want", { p_name: skillCopy.toUpperCase() }), "case-insensitive"), "ok");
    const wants = assertOk<{ skill_id: string; name: string }[]>(await eve.client.rpc("get_my_barter_wants"), "wants");
    assert.deepEqual(wants.map((w) => w.name), [skillCopy], "the existing spelling is reused, no duplicate skill");
    assert.equal(assertOk(await eve.client.rpc("add_my_barter_want", { p_name: "x".repeat(41) }), "41 chars"), "invalid");
    assert.equal(assertOk(await eve.client.rpc("add_my_barter_want", { p_name: "   " }), "blank"), "invalid");
    assert.equal(assertOk(await eve.client.rpc("add_my_barter_want", { p_name: "bad\u0007name" }), "control char"), "invalid");
    for (let i = 1; i < 10; i++) assert.equal(assertOk(await eve.client.rpc("add_my_barter_want", { p_name: `Zq${RUN}w${i}` }), `want ${i}`), "ok");
    assert.equal(assertOk(await eve.client.rpc("add_my_barter_want", { p_name: `Zq${RUN}w11` }), "the 11th"), "limit");
    await eve.client.rpc("remove_my_barter_want", { p_skill_id: wants[0].skill_id });
    const after = assertOk<unknown[]>(await eve.client.rpc("get_my_barter_wants"), "wants after remove");
    assert.equal(after.length, 9);
    assert.equal(assertOk(await eve.client.rpc("add_my_barter_want", { p_name: `Zq${RUN}w11` }), "room again"), "ok");
  });
});

describe("swipe and match", () => {
  it("a one-sided yes reveals nothing; a mutual yes matches and lists the helpful skills both ways", async () => {
    const amy = await createPerson();
    const raj = await createPerson();
    await join(amy, POS.here);
    await join(raj, POS.band2);
    const sPhoto = `Zq${RUN}mp`;
    const sCode = `Zq${RUN}mc`;
    await give(amy, sCode); // Amy offers coding
    await give(raj, sPhoto); // Raj offers photography
    assert.equal(assertOk(await amy.client.rpc("add_my_barter_want", { p_name: sPhoto }), "amy wants photo"), "ok");
    assert.equal(assertOk(await raj.client.rpc("add_my_barter_want", { p_name: sCode }), "raj wants code"), "ok");

    assert.equal(await swipe(amy, raj, "yes"), false, "Raj had not said yes yet");
    assert.deepEqual(await matchesOf(amy), []);
    assert.deepEqual(await matchesOf(raj), []);
    assert.equal((await search(amy, 25)).some((r) => r.handle === raj.handle), false, "already swiped, so not offered again");

    assert.equal(await swipe(raj, amy, "yes"), true, "now it is mutual");
    for (const [who, other, they, you] of [[amy, raj, sPhoto, sCode], [raj, amy, sCode, sPhoto]] as const) {
      const ms = await matchesOf(who);
      assert.equal(ms.length, 1);
      assert.equal(ms[0].handle, other.handle);
      assert.deepEqual(ms[0].they_offer, [they]);
      assert.deepEqual(ms[0].you_offer, [you]);
    }
    // Swiping again changes nothing and still answers true for the mutual pair.
    assert.equal(await swipe(raj, amy, "yes"), true);
    assert.equal((await matchesOf(raj)).length, 1);
  });

  it("a pass never matches, hides the person until passes are reset, and bad targets or choices answer false", async () => {
    const gus = await createPerson();
    const hal = await createPerson();
    const off = await createPerson();
    await join(gus, POS.here);
    await join(hal, POS.here);
    assert.equal(await swipe(hal, gus, "yes"), false);
    assert.equal(await swipe(gus, hal, "pass"), false, "a pass is not a yes");
    assert.deepEqual((await matchesOf(gus)).map((m) => m.handle), []);
    assert.equal((await search(gus, 25)).some((r) => r.handle === hal.handle), false);
    assertOk(await gus.client.rpc("reset_my_barter_passes"), "reset passes");
    assert.equal((await search(gus, 25)).some((r) => r.handle === hal.handle), true, "back after the reset");

    // The other direction: THEY passed on me, then I say yes. Only a yes from them can make a match.
    const nat = await createPerson();
    const ola = await createPerson();
    await join(nat, POS.here);
    await join(ola, POS.here);
    assert.equal(await swipe(nat, ola, "pass"), false);
    assert.equal(await swipe(ola, nat, "yes"), false, "their pass is not a yes");
    assert.deepEqual(await matchesOf(ola), []);
    assert.deepEqual(await matchesOf(nat), []);

    assert.equal(await swipe(gus, off, "yes"), false, "someone not opted in");
    assert.equal(await swipe(gus, gus, "yes"), false, "yourself");
    assert.equal(assertOk(await gus.client.rpc("barter_swipe", { target_handle: "no-such-handle", p_choice: "yes" }), "unknown"), false);
    assert.equal(assertOk(await gus.client.rpc("barter_swipe", { target_handle: hal.handle, p_choice: "maybe" }), "bad choice"), false);
  });
});

describe("opting out", () => {
  it("hides you from search and from others' match lists, and deletes your location", async () => {
    const ivy = await createPerson();
    const jon = await createPerson();
    await join(ivy, POS.here);
    await join(jon, POS.here);
    await swipe(ivy, jon, "yes");
    assert.equal(await swipe(jon, ivy, "yes"), true);
    assert.equal((await matchesOf(ivy)).length, 1);

    assert.equal(assertOk(await jon.client.rpc("set_my_barter", { opt_in: false, p_lat: null, p_lng: null }), "jon leaves"), true);
    assert.deepEqual(await matchesOf(ivy), [], "a left person's match is hidden");
    assert.equal((await search(ivy, 25)).some((r) => r.handle === jon.handle), false);
    const { data } = await adminClient().from("barter_profiles").select("account_id").eq("account_id", jon.id);
    assert.equal(data?.length, 0, "the stored location is gone");
    assert.equal(assertOk(await jon.client.rpc("set_my_barter", { opt_in: true, p_lat: null, p_lng: null }), "rejoin with no location"), false);
    assert.equal(await join(jon, POS.here), true);
    assert.equal((await matchesOf(ivy)).length, 1, "the old match is back once they rejoin");
  });
});

describe("the security log", () => {
  it("records barter events for the actor, with no location in the details", async () => {
    const kim = await createPerson();
    const lee = await createPerson();
    await join(kim, POS.here);
    await join(lee, POS.here);
    await search(kim, 25);
    await swipe(kim, lee, "yes");
    await swipe(lee, kim, "yes");
    const { data } = await adminClient().from("security_events").select("event_type, details, subject").eq("actor_id", kim.id);
    const types = new Set((data ?? []).map((e) => e.event_type));
    for (const t of ["barter.opted_in", "barter.searched", "barter.swiped"]) assert.ok(types.has(t), t);
    const leeEvents = await adminClient().from("security_events").select("event_type").eq("actor_id", lee.id);
    assert.ok((leeEvents.data ?? []).some((e) => e.event_type === "barter.matched"));
    for (const e of data ?? []) {
      const text = JSON.stringify(e.details);
      assert.doesNotMatch(text, /lat|lng|64\./, `no location in ${e.event_type}`);
    }
  });
});
