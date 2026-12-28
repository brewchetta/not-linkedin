// Integration tests for migration 0060: things you do elsewhere add cards to "My board".
// Run with `npm run test:integration -- workboard-auto` (needs the local Supabase stack, see CLAUDE.md "Testing").
// NEVER run against the hosted project: dev and production share one hosted database.
//
// THE PROMISES TESTED HERE
//   1. Each action adds ONE card, at the top of the owner's first column, with the title, description,
//      priority, due date and source the proposal promised; doing it again adds a note, never a second card;
//      undoing it adds a note and keeps the card.
//   2. Users act with their OWN session through the real RPCs (sign up, archive, collabs, same-day, watch).
//      Rows the SERVER writes with the admin client in the app (screening sessions, shortlist flags) and the
//      Barter match row are written here the same way, as fixtures: the trigger runs whichever way a row arrives.
//   3. Nothing is added without a board, with the switch off, or past the 300-card cap, and the action itself
//      always still works.
//   4. Privacy: a card goes only to the account that did the thing (things done TO you add nothing); the links
//      function answers for the caller's own cards only; signed-out visitors can call neither public function.
//   5. Deleting an account (the organizer's, the attendee's) never breaks, and attendees hear the event went.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser } from "./helpers/users.ts";
import { assertNoPrivilege, assertOk } from "./helpers/expect.ts";

const RUN = Date.now().toString(36);
const DAY = 86_400_000;
const HOUR = 3_600_000;
const threadIds: string[] = [];

after(async () => {
  // Users first (boards, events, projects, jobs cascade away), then the threads and skills the tests made.
  await cleanupUsers();
  const admin = adminClient();
  if (threadIds.length) {
    await admin.from("board_posts").delete().in("thread_id", threadIds);
    await admin.from("board_threads").delete().in("id", threadIds);
  }
  await admin.from("skills").delete().ilike("name", `zw${RUN}%`);
});

type Card = {
  id: string; column_id: string; title: string; description: string; priority: string; due_date: string | null;
  position: number; source_kind: string | null; source_id: string | null;
};
const CARD_FIELDS = "id, column_id, title, description, priority, due_date, position, source_kind, source_id";

// The service role reads the truth, whatever RLS would show a user.
const cardsOf = async (owner: TestUser): Promise<Card[]> =>
  assertOk<Card[]>(await adminClient().from("workboard_cards").select(CARD_FIELDS).eq("owner_id", owner.id).order("position"), "read cards");
const cardFor = async (owner: TestUser, kind: string, source: string): Promise<Card | undefined> =>
  (await cardsOf(owner)).find((c) => c.source_kind === kind && c.source_id === source);
const notesOf = async (cardId: string): Promise<string[]> =>
  assertOk<{ body: string }[]>(await adminClient().from("workboard_notes").select("body").eq("card_id", cardId).order("created_at"), "read notes").map((n) => n.body);
const firstColumn = async (owner: TestUser): Promise<string> =>
  assertOk<{ id: string }[]>(await adminClient().from("workboard_columns").select("id").eq("owner_id", owner.id).order("position").limit(1), "first column")[0].id;
const linksOf = async (who: TestUser): Promise<Map<string, string | null>> =>
  new Map(assertOk<{ card_id: string; path: string | null }[]>(await who.client.rpc("get_my_workboard_links"), "links").map((l) => [l.card_id, l.path]));

async function withBoard(user: TestUser): Promise<TestUser> {
  assert.equal(assertOk<boolean>(await user.client.rpc("setup_workboard"), "setup"), true);
  return user;
}

// The site's calendar day (America/New_York) of a moment, as the due date the trigger should write.
const nyDay = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(ms));

// ---------- Events ----------
async function hostEvent(organizer: TestUser, title: string, startsAt: number, capacity: number | null = 10): Promise<{ id: string; thread: string }> {
  const id = assertOk<string>(
    await organizer.client.rpc("create_event", {
      p_event_type: "workshop", p_title: title, p_description: "A made-up event for a test.",
      p_starts_at: new Date(startsAt).toISOString(), p_ends_at: new Date(startsAt + 2 * HOUR).toISOString(),
      p_location: "Room 4", p_is_online: false, p_industry: null, p_skill_names: [], p_capacity: capacity,
    }),
    "create event",
  );
  const [row] = assertOk<{ thread_id: string }[]>(await adminClient().from("events").select("thread_id").eq("id", id), "thread");
  threadIds.push(row.thread_id);
  return { id, thread: row.thread_id };
}
const signUp = (who: TestUser, eventId: string) => who.client.rpc("signup_for_event", { p_event_id: eventId });
const cancel = (who: TestUser, eventId: string) => who.client.rpc("cancel_my_signup", { p_event_id: eventId });

describe("events", () => {
  it("signing up adds a card at the top of the first column; cancelling and re-joining add notes, not cards", async () => {
    const host = await createCompany();
    const ana = await withBoard(await createPerson());
    // A hand-made card already there: the new card goes ABOVE it.
    const column = await firstColumn(ana);
    assertOk(await ana.client.rpc("add_workboard_card", { p_column: column, p_title: "Mine", p_description: "", p_priority: "low", p_due: null, p_link: null }), "own card");

    const start = Date.now() + 5 * DAY;
    const ev = await hostEvent(host, `Resume clinic ${RUN}`, start);
    assertOk(await signUp(ana, ev.id), "sign up");

    const cards = await cardsOf(ana);
    assert.deepEqual(cards.map((c) => [c.title, c.position, c.column_id]), [[`Attend: Resume clinic ${RUN}`, 0, column], ["Mine", 1, column]]);
    const card = cards[0];
    assert.deepEqual([card.source_kind, card.source_id, card.priority, card.due_date], ["event_attend", ev.id, "medium", nyDay(start)]);
    const lines = card.description.split("\n");
    assert.equal(lines[0], "Workshop");
    assert.match(lines[1], /^When: [A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M ET to \d{1,2}:\d{2} [AP]M ET$/);
    assert.equal(lines[2], "Where: Room 4");

    // The link goes to the event's thread.
    assert.equal((await linksOf(ana)).get(card.id), `/happy-hour/t/${ev.thread}`);

    assertOk(await cancel(ana, ev.id), "cancel");
    assertOk(await signUp(ana, ev.id), "sign up again");
    assert.equal((await cardsOf(ana)).filter((c) => c.source_kind === "event_attend").length, 1, "still one card");
    assert.deepEqual(await notesOf(card.id), ["You cancelled your sign-up.", "You signed up again."]);
  });

  it("hosting adds a high-priority card; closing sign-ups and archiving add notes for the host AND every attendee", async () => {
    const host = await withBoard(await createCompany());
    const ana = await withBoard(await createPerson());
    const ben = await withBoard(await createPerson());
    const start = Date.now() + 3 * DAY;
    const ev = await hostEvent(host, `Portfolio night ${RUN}`, start, null);

    const hosted = await cardFor(host, "event_host", ev.id);
    assert.ok(hosted, "host card");
    assert.deepEqual([hosted.title, hosted.priority, hosted.due_date], [`Host: Portfolio night ${RUN}`, "high", nyDay(start)]);
    assert.match(hosted.description, /\nNo limit on sign-ups$/);

    for (const who of [ana, ben]) assertOk(await signUp(who, ev.id), "sign up");
    assertOk(await host.client.rpc("set_event_signups_closed", { p_event_id: ev.id, p_closed: true }), "close");
    assertOk(await host.client.rpc("archive_my_event", { p_event_id: ev.id }), "archive");

    assert.deepEqual(await notesOf(hosted.id), ["You closed sign-ups.", "You archived this event."]);
    for (const who of [ana, ben]) {
      const card = await cardFor(who, "event_attend", ev.id);
      assert.deepEqual(await notesOf(card!.id), ["The host archived this event."], who.handle);
      // A hidden event has no link any more.
      assert.equal((await linksOf(who)).get(card!.id), null);
    }
  });

  it("deleting the organizer's account tells attendees, and deleting an attendee breaks nothing", async () => {
    const host = await createCompany();
    const ana = await withBoard(await createPerson());
    const gone = await withBoard(await createPerson());
    const ev = await hostEvent(host, `Short-lived ${RUN}`, Date.now() + 2 * DAY);
    assertOk(await signUp(ana, ev.id), "sign up");
    assertOk(await signUp(gone, ev.id), "sign up");

    assertOk(await adminClient().auth.admin.deleteUser(gone.id), "delete an attendee");
    assert.equal((await cardsOf(gone)).length, 0, "their board went with them");
    assertOk(await adminClient().auth.admin.deleteUser(host.id), "delete the organizer");
    const card = await cardFor(ana, "event_attend", ev.id);
    assert.deepEqual(await notesOf(card!.id), ["This event was deleted."]);
    assert.equal((await linksOf(ana)).get(card!.id), null);
  });
});

describe("when nothing is added", () => {
  it("no board, the switch off, or a full board: no card, and the sign-up itself still works", async () => {
    const host = await createCompany();
    const noBoard = await createPerson();
    const off = await withBoard(await createPerson());
    const full = await withBoard(await createPerson());
    assert.equal(assertOk<boolean>(await off.client.rpc("set_workboard_auto_add", { p_on: false }), "switch off"), true);
    // 300 cards (the 0059 cap), written as fixtures.
    const column = await firstColumn(full);
    const rows = Array.from({ length: 300 }, (_, i) => ({ owner_id: full.id, column_id: column, title: `Card ${i}`, position: i }));
    assertOk(await adminClient().from("workboard_cards").insert(rows), "fill the board");

    const ev = await hostEvent(host, `Quiet one ${RUN}`, Date.now() + 4 * DAY);
    for (const who of [noBoard, off, full]) {
      assertOk(await signUp(who, ev.id), `${who.handle} signs up`);
      const signed = assertOk<unknown[]>(await adminClient().from("event_signups").select("event_id").eq("event_id", ev.id).eq("account_id", who.id), "signup row");
      assert.equal(signed.length, 1, "the sign-up was saved");
      assert.equal(await cardFor(who, "event_attend", ev.id), undefined, `${who.handle} got no card`);
    }
    assert.equal((await cardsOf(full)).length, 300);

    // Switched back on, the next action adds a card again.
    assert.equal(assertOk<boolean>(await off.client.rpc("set_workboard_auto_add", { p_on: true }), "switch on"), true);
    const ev2 = await hostEvent(host, `Loud one ${RUN}`, Date.now() + 4 * DAY);
    assertOk(await signUp(off, ev2.id), "sign up");
    assert.ok(await cardFor(off, "event_attend", ev2.id));
    // Without a board there is nothing to switch.
    assert.equal(assertOk<boolean>(await noBoard.client.rpc("set_workboard_auto_add", { p_on: false }), "no board"), false);
  });
});

// ---------- Collabs ----------
const DESCRIPTION = "We are making a short comic zine about bike repair, with a launch party in spring.";

describe("collabs", () => {
  it("starting and joining add cards; meetings reach every member; leaving and closing add notes", async () => {
    const owner = await withBoard(await createPerson());
    const ben = await withBoard(await createPerson());
    const skill = `Zw${RUN}inking`;
    const id = assertOk<string>(
      await owner.client.rpc("create_collab", { p_title: `Bike zine ${RUN}`, p_description: DESCRIPTION, p_skill_names: [skill] }),
      "start",
    );
    threadIds.push(assertOk<{ thread_id: string }[]>(await owner.client.rpc("get_collab", { p_project_id: id }), "read")[0].thread_id);

    const mine = await cardFor(owner, "collab", id);
    assert.ok(mine, "owner card");
    // The skills are stored after the owner joins; the card still lists them (the trigger waits for the commit).
    assert.deepEqual([mine.title, mine.description, mine.priority, mine.due_date], [
      `Collab: Bike zine ${RUN}`, `You started this collab.\nSkills wanted: ${skill}`, "medium", null,
    ]);
    assert.equal((await linksOf(owner)).get(mine.id), `/happy-hour/collab/${id}`);

    // An invite is done TO ben: nothing on his board until he accepts.
    assert.equal(assertOk(await owner.client.rpc("send_collab_invite", { p_project_id: id, p_handle: ben.handle, p_note: null }), "invite"), "ok");
    assert.equal((await cardsOf(ben)).length, 0, "an invite adds nothing");
    const invite = assertOk<{ invite_id: string; project_id: string }[]>(await ben.client.rpc("get_my_collab_invites"), "inbox").find((i) => i.project_id === id)!;
    assert.equal(assertOk(await ben.client.rpc("respond_collab_invite", { p_invite_id: invite.invite_id, p_accept: true }), "accept"), "ok");
    const bens = await cardFor(ben, "collab", id);
    assert.equal(bens?.description.split("\n")[0], "You joined this collab.");

    const start = Date.now() + 2 * DAY;
    const meeting = assertOk<string>(
      await owner.client.rpc("add_collab_event", {
        p_project_id: id, p_title: "Layout review", p_starts_at: new Date(start).toISOString(), p_ends_at: null,
        p_location: null, p_details: null,
      }),
      "add meeting",
    );
    for (const who of [owner, ben]) {
      const card = await cardFor(who, "collab_meeting", meeting);
      assert.deepEqual([card?.title, card?.due_date], [`Layout review (Bike zine ${RUN})`, nyDay(start)], who.handle);
      assert.match(card!.description, /\nWhere: Not given$/);
    }
    assertOk(await owner.client.rpc("update_collab_event", {
      p_event_id: meeting, p_title: "Layout review", p_starts_at: new Date(start + HOUR).toISOString(), p_ends_at: null,
      p_location: "Library", p_details: null,
    }), "move meeting");
    const bensMeeting = await cardFor(ben, "collab_meeting", meeting);
    assert.match((await notesOf(bensMeeting!.id))[0], /^This meeting changed: Layout review\nWhen: .*\nWhere: Library$/);

    assert.equal(assertOk(await ben.client.rpc("leave_collab", { p_project_id: id }), "leave"), true);
    assert.deepEqual(await notesOf(bens!.id), ["You left this collab."]);
    assertOk(await owner.client.rpc("set_collab_status", { p_project_id: id, p_status: "closed" }), "close");
    assert.deepEqual(await notesOf(mine.id), ["This collab was closed."]);
    assertOk(await owner.client.rpc("delete_collab_event", { p_event_id: meeting }), "delete meeting");
    assert.deepEqual((await notesOf(bensMeeting!.id)).at(-1), "This meeting was deleted.");
  });
});

// ---------- Watchlist, screening, shortlist ----------
describe("watching, applying and the shortlist", () => {
  it("watching a company adds a low-priority research card; unwatching adds a note", async () => {
    const acme = await createCompany(`Acme ${RUN}`);
    const ana = await withBoard(await createPerson());
    assertOk(await adminClient().from("job_listings").insert([
      { company_id: acme.id, title: "Welder", description: "A job.", pay_min: 25, pay_period: "hour" },
      { company_id: acme.id, title: "Painter", description: "A job.", pay_min: 25, pay_period: "hour" },
    ]), "two listings");
    const name = assertOk<{ name: string }[]>(await adminClient().from("companies").select("name").eq("account_id", acme.id), "name")[0].name;

    assertOk(await ana.client.from("watchlist_entries").insert({ account_id: ana.id, company_id: acme.id }), "watch");
    const card = await cardFor(ana, "watch", acme.id);
    assert.deepEqual([card?.title, card?.priority, card?.description], [
      `Research ${name}`, "low", "Read its reviews\nCheck its score\nLook at its open jobs (2 listed now)",
    ]);
    assert.equal((await linksOf(ana)).get(card!.id), `/p/${acme.handle}`);

    assertOk(await ana.client.from("watchlist_entries").delete().eq("company_id", acme.id), "unwatch");
    assert.deepEqual(await notesOf(card!.id), ["You stopped watching this company."]);
  });

  it("a screening interview adds an application card; finishing and withdrawing add notes; flags reach the company", async () => {
    const acme = await withBoard(await createCompany());
    const ana = await withBoard(await createPerson());
    const job = assertOk<{ id: string }[]>(
      await adminClient().from("job_listings").insert({ company_id: acme.id, title: "Night baker", description: "A job.", pay_min: 25, pay_period: "hour" }).select("id"),
      "listing",
    )[0].id;
    const companyName = assertOk<{ name: string }[]>(await adminClient().from("companies").select("name").eq("account_id", acme.id), "name")[0].name;

    // The server writes these rows with the admin client in the app; the fixtures do the same.
    const session = assertOk<{ id: string }[]>(
      await adminClient().from("screening_sessions").insert({ job_id: job, company_id: acme.id, candidate_id: ana.id, consented_at: new Date().toISOString() }).select("id"),
      "session",
    )[0].id;
    const card = await cardFor(ana, "application", job);
    assert.deepEqual([card?.title, card?.priority], [`Applied: Night baker at ${companyName}`, "high"]);
    assert.match(card!.description, /^You started the screening interview on [A-Z][a-z]{2} \d{1,2}, \d{4}\.$/);
    assert.equal((await linksOf(ana)).get(card!.id), `/jobs/${job}`);

    assertOk(await adminClient().from("screening_sessions").update({ status: "completed", completed_at: new Date().toISOString() }).eq("id", session), "finish");
    assertOk(await adminClient().from("shortlist_entries").insert({ company_id: acme.id, candidate_id: ana.id, job_id: job, session_id: session, reasoning: "Strong fit." }), "flag");

    // The company's card counts candidates and never names one.
    const review = await cardFor(acme, "shortlist", job);
    assert.deepEqual([review?.title, review?.priority], ["Review shortlist: Night baker", "high"]);
    assert.deepEqual(await notesOf(review!.id), ["A new candidate was flagged. 1 is waiting."]);
    assert.equal((await linksOf(acme)).get(review!.id), "/shortlist");
    // Being flagged is done TO ana: her card hears nothing about it.
    assert.deepEqual(await notesOf(card!.id), ["You finished the screening interview."]);

    // The candidate withdraws with their own session (RLS allows deleting their own interview).
    assertOk(await ana.client.from("screening_sessions").delete().eq("id", session), "withdraw");
    assert.deepEqual(await notesOf(card!.id), ["You finished the screening interview.", "You withdrew your screening interview."]);
  });
});

// ---------- Same-day jobs ----------
describe("same-day jobs", () => {
  it("posting adds the company's card; a worker accepting adds the worker's card and a count for the company", async () => {
    const acme = await withBoard(await createCompany());
    const ana = await withBoard(await createPerson());
    const skill = `Zw${RUN}lift`;
    const admin = adminClient();
    await admin.from("skills").upsert({ name: skill }, { onConflict: "name" });
    const { data: s } = await admin.from("skills").select("id").eq("name", skill).single();
    await admin.from("person_skills").upsert({ person_id: ana.id, skill_id: s!.id });
    assert.equal(assertOk<string>(await ana.client.rpc("set_my_same_day_settings", {
      p_available: true, p_min_rate_cents: 2000, p_lat: null, p_lng: null, p_clear_location: false,
    }), "available"), "ok");

    const start = Date.now() + 2 * HOUR;
    const job = assertOk<string>(await acme.client.rpc("create_same_day_job", {
      p_title: `Warehouse help ${RUN}`, p_description: "Unload a truck and shelve the boxes, gloves provided.",
      p_rate_cents: 2500, p_slots: 2, p_starts_at: new Date(start).toISOString(), p_ends_at: new Date(start + 4 * HOUR).toISOString(),
      p_expires_minutes: 60, p_skill_names: [skill], p_work_mode: "remote", p_site_zip: null, p_lat: null, p_lng: null, p_radius_mi: null,
    }), "post");
    const fill = await cardFor(acme, "same_day_job", job);
    assert.deepEqual([fill?.title, fill?.priority, fill?.due_date], [`Fill: Warehouse help ${RUN} (2 slots)`, "high", nyDay(start)]);
    assert.match(fill!.description, /\nPay: \$25\.00\/hr\nWhere: Remote$/);
    assert.equal((await linksOf(acme)).get(fill!.id), `/same-day/${job}`);

    // A bid is done TO ana: nothing on her board until she accepts.
    assert.equal(assertOk<string>(await acme.client.rpc("place_same_day_bid", { p_job_id: job, p_handle: ana.handle, p_rate_cents: 3000 }), "bid"), "ok");
    assert.equal((await cardsOf(ana)).length, 0, "a bid adds nothing");
    const bid = assertOk<{ bid_id: string }[]>(await ana.client.rpc("get_my_same_day_bids"), "inbox")[0].bid_id;
    assert.equal(assertOk<string>(await ana.client.rpc("respond_same_day_bid", { p_bid_id: bid, p_accept: true }), "accept"), "accepted");

    const shift = await cardFor(ana, "same_day_shift", job);
    assert.equal(shift?.title.startsWith(`Shift: Warehouse help ${RUN} at `), true);
    assert.match(shift!.description, /\nPay: \$30\.00\/hr\n/);
    assert.equal((await linksOf(ana)).get(shift!.id), "/same-day");
    assert.deepEqual(await notesOf(fill!.id), ["A worker accepted. 1 of 2 slots filled."]);

    assertOk(await acme.client.rpc("close_same_day_job", { p_job_id: job }), "close");
    assert.deepEqual((await notesOf(fill!.id)).at(-1), "You closed this job.");
  });
});

// ---------- Barter ----------
describe("barter", () => {
  it("a match adds a card to both people's boards, naming the other and the skills each could teach", async () => {
    const ana = await withBoard(await createPerson(`Ana ${RUN}`));
    const ben = await withBoard(await createPerson(`Ben ${RUN}`));
    const admin = adminClient();
    const [knit, bake] = [`Zw${RUN}knit`, `Zw${RUN}bake`];
    for (const name of [knit, bake]) await admin.from("skills").upsert({ name }, { onConflict: "name" });
    const ids = Object.fromEntries(
      assertOk<{ id: string; name: string }[]>(await admin.from("skills").select("id, name").in("name", [knit, bake]), "skills").map((r) => [r.name, r.id]),
    );
    // Ana knits and wants baking; Ben bakes and wants knitting.
    await admin.from("person_skills").insert([{ person_id: ana.id, skill_id: ids[knit] }, { person_id: ben.id, skill_id: ids[bake] }]);
    await admin.from("barter_wants").insert([{ person_id: ana.id, skill_id: ids[bake] }, { person_id: ben.id, skill_id: ids[knit] }]);
    const [lo, hi] = ana.id < ben.id ? [ana.id, ben.id] : [ben.id, ana.id];
    assertOk(await admin.from("barter_matches").insert({ a_id: lo, b_id: hi }), "match");

    const anas = await cardFor(ana, "barter", ben.id);
    const bens = await cardFor(ben, "barter", ana.id);
    assert.deepEqual([anas?.title, anas?.description], [`Barter with Ben ${RUN}`, `They can teach you: ${bake}\nYou can teach them: ${knit}`]);
    assert.deepEqual([bens?.title, bens?.description], [`Barter with Ana ${RUN}`, `They can teach you: ${knit}\nYou can teach them: ${bake}`]);
    assert.equal((await linksOf(ana)).get(anas!.id), "/happy-hour/barter");
  });
});

// ---------- Privacy and the public functions ----------
describe("privacy", () => {
  it("links answer for your own cards only; signed-out visitors can call neither function", async () => {
    const acme = await createCompany();
    const ana = await withBoard(await createPerson());
    const eve = await withBoard(await createPerson());
    assertOk(await ana.client.from("watchlist_entries").insert({ account_id: ana.id, company_id: acme.id }), "watch");
    assert.equal((await linksOf(ana)).size, 1);
    assert.equal((await linksOf(eve)).size, 0, "a stranger sees none of ana's links");

    const anon = anonClient();
    assertNoPrivilege(await anon.rpc("get_my_workboard_links"), "anon links");
    assertNoPrivilege(await anon.rpc("set_workboard_auto_add", { p_on: false }), "anon switch");
    // The internal helpers can't be called by a signed-in user either.
    assertNoPrivilege(await ana.client.rpc("workboard_auto_card", {
      p_owner: eve.id, p_kind: "watch", p_source: acme.id, p_title: "Spam", p_description: "", p_priority: "high", p_due: null,
    }), "auto card");
    assertNoPrivilege(await ana.client.rpc("workboard_auto_note", { p_owner: eve.id, p_kind: "watch", p_source: acme.id, p_body: "Spam" }), "auto note");
  });

  it("editing an automatic card keeps its source; the owner still can't write source columns directly", async () => {
    const acme = await createCompany();
    const ana = await withBoard(await createPerson());
    assertOk(await ana.client.from("watchlist_entries").insert({ account_id: ana.id, company_id: acme.id }), "watch");
    const card = (await cardFor(ana, "watch", acme.id))!;
    assert.equal(assertOk<boolean>(await ana.client.rpc("update_workboard_card", {
      p_id: card.id, p_title: "My own words", p_description: "", p_priority: "high", p_due: null, p_link: null,
    }), "edit"), true);
    const after = (await cardsOf(ana)).find((c) => c.id === card.id)!;
    assert.deepEqual([after.title, after.source_kind, after.source_id], ["My own words", "watch", acme.id]);
    assertNoPrivilege(await ana.client.from("workboard_cards").update({ source_kind: "barter" }).eq("id", card.id), "direct update");
  });
});
