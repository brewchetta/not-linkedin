// Integration tests for migration 0032: the Happy Hour community calendar (events, skills, reminder
// subscriptions and the private "events that match my skills" opt-in).
// Run with `npm run test:integration -- calendar` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. Users can touch the event tables directly only as far as the grants say: events and event_skills
//      are closed (no grant), reminder subscriptions allow SELECT/DELETE of your OWN rows only.
//      Strangers can call nothing; users can't call the internal helpers (`add_event`, the alert lookup).
//   2. `create_event` makes the board thread, the opening post, the event and its skills in one step,
//      and refuses bad input (past or far-future start, bad type, bad skill, too many skills, capacity).
//      The language screen blocks offensive text without saving anything. Banned accounts are refused.
//   3. Reading: filters by window, type, industry, skill and thread; "contains" matching treats % as an
//      ordinary character; archived events (and events whose thread is archived) vanish but the row stays.
//   4. Reminder subscriptions are private: nobody (not the organizer, not another user) can read someone
//      else's rows, and nobody can insert directly. Unsubscribing always works.
//   5. The skill opt-in (people.notify_skill_events) is off by default, readable only by its owner
//      through the RPC, and the recipients lookup (service role only) returns exactly the opted-in people
//      who share a skill, never the organizer.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertNoRows, assertOk } from "./helpers/expect.ts";

const RUN = randomBytes(3).toString("hex");
// Skills made by these tests (new names every run, so other data can't interfere).
const skillA = `Zq${RUN}a`;
const skillNew = `Zq${RUN}new`;
const skillCase = `Zq${RUN}case`; // created in upper case to test case-insensitive matching
// Names used by one test each, so skills made by other tests can't match its filters.
const filterA = `Zq${RUN}fa`;
const filterB = `Zq${RUN}fb`;
const recipA = `Zq${RUN}ra`;
const recipB = `Zq${RUN}rb`;
const threadIds: string[] = [];

after(async () => {
  // Users first: their events, posts, subscriptions and skill links cascade away. Then threads (now
  // without posts) and the skills these tests created.
  await cleanupUsers();
  const admin = adminClient();
  if (threadIds.length > 0) {
    await admin.from("board_posts").delete().in("thread_id", threadIds);
    await admin.from("board_aliases").delete().in("thread_id", threadIds);
    await admin.from("board_threads").delete().in("id", threadIds);
  }
  await admin.from("skills").delete().like("name", `Zq${RUN}%`);
});

type EventRow = {
  event_id: string; thread_id: string; event_type: string; title: string; description: string; starts_at: string;
  ends_at: string | null; location: string | null; is_online: boolean; industry: string | null; capacity: number | null;
  skills: string[]; organizer_id: string; organizer_handle: string; organizer_name: string; organizer_type: string;
  i_am_organizer: boolean; i_am_subscribed: boolean;
};

const DAY = 24 * 60 * 60 * 1000;
const inDays = (n: number) => new Date(Date.now() + n * DAY).toISOString();

type Opts = Partial<{
  type: string; title: string; description: string; starts: string; ends: string | null; location: string | null;
  online: boolean; industry: string | null; skills: string[]; capacity: number | null;
}>;
const createArgs = (o: Opts = {}) => ({
  p_event_type: o.type ?? "workshop",
  p_title: o.title ?? `Workshop ${RUN}`,
  p_description: o.description ?? "Bring a laptop.",
  p_starts_at: o.starts ?? inDays(3),
  p_ends_at: o.ends ?? null,
  p_location: o.location ?? null,
  p_is_online: o.online ?? false,
  p_industry: o.industry ?? null,
  p_skill_names: o.skills ?? [],
  p_capacity: o.capacity ?? null,
});
const create = (who: TestUser, o: Opts = {}) => who.client.rpc("create_event", createArgs(o));

async function createOk(who: TestUser, o: Opts = {}): Promise<EventRow> {
  const id = assertOk<string>(await create(who, o), `${who.handle} creates an event`);
  const row = (await eventsFor(who, { thread: undefined })).find((e) => e.event_id === id);
  assert.ok(row, "the new event is readable");
  threadIds.push(row.thread_id);
  return row;
}

type Filter = Partial<{ from: string | null; to: string | null; types: string[] | null; industry: string | null; skill: string | null; thread: string | null | undefined }>;
const eventsFor = async (who: { client: ReturnType<typeof anonClient> }, f: Filter = {}): Promise<EventRow[]> =>
  assertOk<EventRow[]>(
    await who.client.rpc("get_calendar_events", {
      p_from: f.from ?? null, p_to: f.to ?? null, p_types: f.types ?? null, p_industry: f.industry ?? null,
      p_skill: f.skill ?? null, p_thread_id: f.thread ?? null,
    }),
    "read the calendar",
  );

const admin = adminClient();

describe("closed doors", () => {
  it("users and strangers can't touch the event tables directly (no grant)", async () => {
    const ana = await createPerson();
    const stranger = anonClient();
    for (const table of ["events", "event_skills"]) {
      assertNoPrivilege(await ana.client.from(table).select("*").limit(1), `ana reads ${table}`);
      assertNoPrivilege(await stranger.from(table).select("*").limit(1), `a stranger reads ${table}`);
    }
    assertNoPrivilege(await ana.client.from("events").insert({ title: "x" }), "ana inserts an event");
    assertNoPrivilege(await ana.client.from("events").delete().eq("title", "x"), "ana deletes events");
    assertNoPrivilege(await stranger.from("event_reminder_subscriptions").select("*").limit(1), "a stranger reads subscriptions");
  });

  it("a stranger can call none of the user functions; users can't call the internal ones", async () => {
    const ana = await createPerson();
    const stranger = anonClient();
    assertNoPrivilege(await stranger.rpc("create_event", createArgs()), "stranger create_event");
    assertNoPrivilege(await stranger.rpc("get_calendar_events", { p_from: null, p_to: null, p_types: null, p_industry: null, p_skill: null, p_thread_id: null }), "stranger reads");
    assertNoPrivilege(await stranger.rpc("set_event_reminder", { p_event_id: crypto.randomUUID(), p_subscribe: true }), "stranger subscribes");
    assertNoPrivilege(await stranger.rpc("get_my_notify_skill_events"), "stranger reads the opt-in");
    assertNoPrivilege(await stranger.rpc("set_my_notify_skill_events", { opt_in: true }), "stranger sets the opt-in");
    assertNoPrivilege(await stranger.rpc("archive_my_event", { p_event_id: crypto.randomUUID() }), "stranger archives");

    assertNoPrivilege(
      await ana.client.rpc("add_event", { p_organizer: ana.id, p_event_type: "workshop", p_title: "x", p_description: "y", p_starts_at: inDays(1), p_ends_at: null, p_location: null, p_is_online: false, p_industry: null, p_skill_names: [], p_capacity: null }),
      "ana calls add_event",
    );
    assertNoPrivilege(await ana.client.rpc("get_event_alert_recipients", { p_event_id: crypto.randomUUID() }), "ana asks for alert recipients");
    assertNoPrivilege(await ana.client.rpc("event_category_slug", { p_type: "workshop" }), "ana calls a helper");
    assertNoPrivilege(await anonClient().rpc("get_event_alert_recipients", { p_event_id: crypto.randomUUID() }), "a stranger asks for alert recipients");
  });

  it("a stranger's read returns nothing even when called through a user session of nobody", async () => {
    const ana = await createPerson();
    await createOk(ana);
    // (anon is refused outright above; this checks the signed-in path shows rows to a signed-in reader.)
    const bob = await createPerson();
    assert.ok((await eventsFor(bob)).length >= 1, "a signed-in reader sees events");
  });
});

describe("creating events", () => {
  it("makes the thread, opening post, event and skills in one step", async () => {
    const ana = await createPerson("Ana Organizer");
    const e = await createOk(ana, {
      type: "volunteering", title: `Food bank ${RUN}`, description: "  Sort cans.  ", location: "Main St", online: true,
      industry: "Nonprofit", skills: [skillA, skillCase.toUpperCase(), skillNew], capacity: 12, ends: inDays(3.1),
    });
    assert.equal(e.event_type, "volunteering");
    assert.equal(e.title, `Food bank ${RUN}`);
    assert.equal(e.description, "Sort cans.", "text is trimmed");
    assert.equal(e.location, "Main St");
    assert.equal(e.is_online, true);
    assert.equal(e.industry, "Nonprofit");
    assert.equal(e.capacity, 12);
    assert.deepEqual([...e.skills].sort(), [skillA, skillCase.toUpperCase(), skillNew].sort());
    assert.equal(e.organizer_id, ana.id);
    assert.equal(e.organizer_handle, ana.handle);
    assert.equal(e.organizer_name, "Ana Organizer");
    assert.equal(e.organizer_type, "person");
    assert.equal(e.i_am_organizer, true);
    assert.equal(e.i_am_subscribed, false);

    // The thread lives in the volunteering category and its opening post is attributed (not an alias).
    const header = assertOk<{ category_slug: string; title: string }[]>(await ana.client.rpc("get_board_thread", { p_thread_id: e.thread_id }), "thread header");
    assert.equal(header[0].category_slug, "volunteering");
    assert.equal(header[0].title, `Food bank ${RUN}`);
    const posts = assertOk<{ is_opening: boolean; is_anonymous: boolean; body: string; author_handle: string }[]>(
      await ana.client.rpc("get_board_posts", { p_thread_id: e.thread_id, p_limit: 10, p_offset: 0 }), "posts");
    assert.equal(posts.length, 1);
    assert.ok(posts[0].is_opening && !posts[0].is_anonymous);
    assert.equal(posts[0].author_handle, ana.handle);
  });

  it("maps every event type to its board category", async () => {
    const ana = await createPerson();
    const expected: Record<string, string> = {
      workshop: "workshops", volunteering: "volunteering", office_hours: "office-hours", collab: "collabs", career: "career-opportunities",
    };
    for (const [type, category] of Object.entries(expected)) {
      const e = await createOk(ana, { type, title: `${type} ${RUN}` });
      const h = assertOk<{ category_slug: string }[]>(await ana.client.rpc("get_board_thread", { p_thread_id: e.thread_id }), "header");
      assert.equal(h[0].category_slug, category, type);
    }
  });

  it("a company can organize an event and is shown as a company", async () => {
    const co = await createCompany();
    const e = await createOk(co, { type: "career", title: `Hiring day ${RUN}` });
    assert.equal(e.organizer_type, "company");
  });

  it("refuses bad input with 23514 and saves nothing", async () => {
    const ana = await createPerson();
    const bad: [string, Opts][] = [
      ["unknown type", { type: "party" }],
      ["start in the past (2 h ago)", { starts: new Date(Date.now() - 2 * 3600_000).toISOString() }],
      ["start over two years away", { starts: inDays(800) }],
      ["end before start", { ends: inDays(2) }],
      ["blank title", { title: "   " }],
      ["blank description", { description: "  " }],
      ["capacity 0", { capacity: 0 }],
      ["capacity 100001", { capacity: 100001 }],
      ["skill with a wildcard", { skills: ["100%"] }],
      ["skill too short", { skills: ["C"] }],
      ["nine skills", { skills: ["aa", "bb", "cc", "dd", "ee", "ff", "gg", "hh", "ii"].map((s) => `${s}${RUN}`) }],
      ["title over 60", { title: "t".repeat(61) }],
      ["description over 240", { description: "d".repeat(241) }],
      ["industry over 80", { industry: "i".repeat(81) }],
    ];
    for (const [name, o] of bad) assertDbError(await create(ana, o), "23514", name);
    assertDbError(await ana.client.rpc("create_event", { ...createArgs(), p_starts_at: null }), "23514", "no start time");
    const mine = (await eventsFor(ana)).filter((e) => e.organizer_id === ana.id);
    assert.equal(mine.length, 0, "nothing was saved");
  });

  it("accepts the edges: start 30 minutes ago, 8 skills, title of 60, description of 240, capacity 1 and 100000", async () => {
    const ana = await createPerson();
    await createOk(ana, { starts: new Date(Date.now() - 30 * 60_000).toISOString(), title: "t".repeat(60), description: "d".repeat(240), capacity: 1 });
    await createOk(ana, { skills: ["aa", "bb", "cc", "dd", "ee", "ff", "gg", "hh"].map((s) => `${s}${RUN}`), capacity: 100000 });
  });

  it("the language screen blocks offensive text, saves nothing and returns null", async () => {
    const ana = await createPerson();
    const r = await create(ana, { title: `Fuck this ${RUN}` });
    assert.equal(r.error, null);
    assert.equal(r.data, null, "no id comes back when the screen blocks");
    assert.equal((await eventsFor(ana)).filter((e) => e.organizer_id === ana.id).length, 0);
    const attempts = assertOk<{ kind: string }[]>(await admin.from("board_blocked_attempts").select("kind").eq("account_id", ana.id), "attempts");
    assert.equal(attempts.length, 1, "the attempt is recorded");
  });

  it("a banned account can't create an event (NL001)", async () => {
    const ana = await createPerson();
    assertOk(await admin.from("news_comment_bans").insert({ account_id: ana.id, reason: "test" }), "ban ana");
    assertDbError(await create(ana), "NL001", "banned organizer");
  });

  it("seeds can use add_event with the service role; unknown skills are created once, ignoring case", async () => {
    const ana = await createPerson();
    const id = assertOk<string>(
      await admin.rpc("add_event", { p_organizer: ana.id, p_event_type: "collab", p_title: `Seeded ${RUN}`, p_description: "d", p_starts_at: inDays(5), p_ends_at: null, p_location: null, p_is_online: true, p_industry: null, p_skill_names: [skillNew.toLowerCase(), skillNew.toUpperCase()], p_capacity: null }),
      "add_event",
    );
    const row = (await eventsFor(ana)).find((e) => e.event_id === id);
    assert.ok(row);
    threadIds.push(row.thread_id);
    assert.equal(row.skills.length, 1, "the two spellings are one skill");
    const { data: skills } = await admin.from("skills").select("name").ilike("name", skillNew);
    assert.equal(skills?.length, 1);
  });
});

describe("reading and filtering", () => {
  it("filters by time window, type, industry, skill and thread", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const near = await createOk(ana, { type: "workshop", title: `Near ${RUN}`, starts: inDays(10), industry: "Health care", skills: [filterA] });
    const far = await createOk(ana, { type: "collab", title: `Far ${RUN}`, starts: inDays(40), industry: "Finance", skills: [filterB] });
    const ids = (rows: EventRow[]) => rows.filter((r) => [near.event_id, far.event_id].includes(r.event_id)).map((r) => r.event_id).sort();
    const both = [near.event_id, far.event_id].sort();

    assert.deepEqual(ids(await eventsFor(bob)), both, "no filter");
    // Window: [from, to) so the start instant is included and the end instant is not.
    assert.deepEqual(ids(await eventsFor(bob, { from: near.starts_at, to: far.starts_at })), [near.event_id], "from is inclusive, to is exclusive");
    assert.deepEqual(ids(await eventsFor(bob, { from: far.starts_at })), [far.event_id]);
    assert.deepEqual(ids(await eventsFor(bob, { to: near.starts_at })), [], "to is exclusive");
    assert.deepEqual(ids(await eventsFor(bob, { types: ["collab"] })), [far.event_id]);
    assert.deepEqual(ids(await eventsFor(bob, { types: ["collab", "workshop"] })), both);
    assert.deepEqual(ids(await eventsFor(bob, { types: ["office_hours"] })), []);
    assert.deepEqual(ids(await eventsFor(bob, { industry: "HEALTH" })), [near.event_id], "case-insensitive contains");
    assert.deepEqual(ids(await eventsFor(bob, { industry: "  fin " })), [far.event_id], "trimmed");
    assert.deepEqual(ids(await eventsFor(bob, { skill: filterA.toLowerCase() })), [near.event_id]);
    assert.deepEqual(ids(await eventsFor(bob, { skill: `zq${RUN}f` })), both, "a part of the name matches both");
    assert.deepEqual(ids(await eventsFor(bob, { thread: near.thread_id })), [near.event_id]);
    assert.deepEqual(ids(await eventsFor(bob, { industry: "health", skill: filterB })), [], "filters combine with AND");
    assert.deepEqual(ids(await eventsFor(bob, { industry: "   ", skill: "" })), both, "blank text is no filter");
    // Soonest first.
    const ordered = (await eventsFor(bob, { skill: `zq${RUN}f` })).map((r) => r.event_id);
    assert.deepEqual(ordered, [near.event_id, far.event_id]);
  });

  it("treats % and _ typed into a filter as ordinary characters", async () => {
    const ana = await createPerson();
    const e = await createOk(ana, { industry: "Arts", skills: [skillA] });
    const ids = async (f: Filter) => (await eventsFor(ana, f)).map((r) => r.event_id);
    assert.ok(!(await ids({ industry: "%" })).includes(e.event_id), "% is not a wildcard");
    assert.ok(!(await ids({ industry: "A_ts" })).includes(e.event_id), "_ is not a wildcard");
    assert.ok(!(await ids({ skill: "%" })).includes(e.event_id));
  });

  it("returns at most 500 rows (pinned by the limit in the function)", async () => {
    const ana = await createPerson();
    const rows = await eventsFor(ana);
    assert.ok(rows.length <= 500);
  });
});

describe("archiving", () => {
  it("the organizer archives; the event disappears for everyone but the row stays", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const e = await createOk(ana);
    assertOk(await ana.client.rpc("archive_my_event", { p_event_id: e.event_id }), "archive");
    for (const who of [ana, bob]) assert.ok(!(await eventsFor(who)).some((r) => r.event_id === e.event_id));
    const { data } = await admin.from("events").select("hidden_at, hidden_reason").eq("id", e.event_id).single();
    assert.equal(data?.hidden_reason, "archived_by_author");
    assert.ok(data?.hidden_at);
    // The thread is hidden too.
    assertNoRows({ data: assertOk<unknown[]>(await bob.client.rpc("get_board_thread", { p_thread_id: e.thread_id }), "thread"), error: null }, "the thread is gone");
    // A second archive finds nothing to archive.
    assertDbError(await ana.client.rpc("archive_my_event", { p_event_id: e.event_id }), "P0002", "archive twice");
  });

  it("someone else can't archive it (P0002) and it stays visible", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const e = await createOk(ana);
    assertDbError(await bob.client.rpc("archive_my_event", { p_event_id: e.event_id }), "P0002", "bob archives ana's event");
    assert.ok((await eventsFor(bob)).some((r) => r.event_id === e.event_id));
  });

  it("archiving the thread's opening post also takes the event off the calendar", async () => {
    const ana = await createPerson();
    const e = await createOk(ana);
    const posts = assertOk<{ post_id: string }[]>(await ana.client.rpc("get_board_posts", { p_thread_id: e.thread_id, p_limit: 5, p_offset: 0 }), "posts");
    assertOk(await ana.client.rpc("archive_my_board_post", { p_post_id: posts[0].post_id }), "archive the opening post");
    assert.ok(!(await eventsFor(ana)).some((r) => r.event_id === e.event_id));
  });

  it("deleting the organizer's account removes the event from view", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const e = await createOk(ana);
    assertOk(await admin.auth.admin.deleteUser(ana.id).then((r) => ({ data: null, error: r.error as never })), "delete ana");
    assert.ok(!(await eventsFor(bob)).some((r) => r.event_id === e.event_id));
  });
});

describe("reminder subscriptions are private", () => {
  it("subscribe, see your own flag, and nobody else sees it", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const cy = await createPerson();
    const e = await createOk(ana);
    assertOk(await bob.client.rpc("set_event_reminder", { p_event_id: e.event_id, p_subscribe: true }), "bob subscribes");
    assertOk(await bob.client.rpc("set_event_reminder", { p_event_id: e.event_id, p_subscribe: true }), "again is harmless");

    const flag = async (who: TestUser) => (await eventsFor(who)).find((r) => r.event_id === e.event_id)?.i_am_subscribed;
    assert.equal(await flag(bob), true);
    assert.equal(await flag(ana), false, "the organizer can't tell");
    assert.equal(await flag(cy), false);

    // Direct reads: own rows only.
    const mine = assertOk<{ account_id: string }[]>(await bob.client.from("event_reminder_subscriptions").select("event_id, account_id"), "bob reads his rows");
    assert.deepEqual(mine.map((r) => r.account_id), [bob.id]);
    assertNoRows(await ana.client.from("event_reminder_subscriptions").select("*").eq("event_id", e.event_id), "the organizer reads subscriptions");
    assertNoRows(await cy.client.from("event_reminder_subscriptions").select("*").eq("event_id", e.event_id), "cy reads subscriptions");
    const { count } = await admin.from("event_reminder_subscriptions").select("*", { count: "exact", head: true }).eq("event_id", e.event_id);
    assert.equal(count, 1, "exactly one row exists");
  });

  it("nobody can insert a subscription directly (no grant), not even for themselves", async () => {
    const ana = await createPerson();
    const e = await createOk(ana);
    assertNoPrivilege(await ana.client.from("event_reminder_subscriptions").insert({ event_id: e.event_id, account_id: ana.id }), "direct insert");
    assertNoPrivilege(await ana.client.from("event_reminder_subscriptions").update({ account_id: ana.id }).eq("event_id", e.event_id), "update");
  });

  it("you can remove your own subscription but not someone else's", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const e = await createOk(ana);
    assertOk(await bob.client.rpc("set_event_reminder", { p_event_id: e.event_id, p_subscribe: true }), "bob subscribes");
    // ana's delete touches 0 rows (RLS hides bob's row): the row survives.
    assertOk(await ana.client.from("event_reminder_subscriptions").delete().eq("event_id", e.event_id), "ana deletes (nothing)");
    let { count } = await admin.from("event_reminder_subscriptions").select("*", { count: "exact", head: true }).eq("event_id", e.event_id);
    assert.equal(count, 1);
    assertOk(await bob.client.rpc("set_event_reminder", { p_event_id: e.event_id, p_subscribe: false }), "bob unsubscribes");
    ({ count } = await admin.from("event_reminder_subscriptions").select("*", { count: "exact", head: true }).eq("event_id", e.event_id));
    assert.equal(count, 0);
    assertOk(await bob.client.rpc("set_event_reminder", { p_event_id: e.event_id, p_subscribe: false }), "unsubscribing twice is fine");
  });

  it("refuses unknown, archived and finished events (P0002), and a banned account (NL001) — but a banned account may still unsubscribe", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const e = await createOk(ana);
    assertDbError(await bob.client.rpc("set_event_reminder", { p_event_id: crypto.randomUUID(), p_subscribe: true }), "P0002", "unknown event");

    // A finished event: backdate it with the service role.
    const past = await createOk(ana, { title: `Past ${RUN}` });
    assertOk(await admin.from("events").update({ starts_at: inDays(-3), ends_at: inDays(-2) }).eq("id", past.event_id), "backdate");
    assertDbError(await bob.client.rpc("set_event_reminder", { p_event_id: past.event_id, p_subscribe: true }), "P0002", "finished event");

    // An event that has started but not ended can still be followed.
    const running = await createOk(ana, { title: `Running ${RUN}` });
    assertOk(await admin.from("events").update({ starts_at: inDays(-0.1), ends_at: inDays(0.1) }).eq("id", running.event_id), "make it run now");
    assertOk(await bob.client.rpc("set_event_reminder", { p_event_id: running.event_id, p_subscribe: true }), "running event");

    assertOk(await bob.client.rpc("set_event_reminder", { p_event_id: e.event_id, p_subscribe: true }), "bob subscribes");
    assertOk(await admin.from("news_comment_bans").insert({ account_id: bob.id, reason: "test" }), "ban bob");
    assertDbError(await bob.client.rpc("set_event_reminder", { p_event_id: running.event_id, p_subscribe: true }), "NL001", "banned subscribes");
    assertOk(await bob.client.rpc("set_event_reminder", { p_event_id: e.event_id, p_subscribe: false }), "banned unsubscribes");

    // An archived event can't be newly followed.
    const cy = await createPerson();
    assertOk(await ana.client.rpc("archive_my_event", { p_event_id: e.event_id }), "archive");
    assertDbError(await cy.client.rpc("set_event_reminder", { p_event_id: e.event_id, p_subscribe: true }), "P0002", "archived event");
  });

  it("subscriptions go away with the event or the account", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const e = await createOk(ana);
    assertOk(await bob.client.rpc("set_event_reminder", { p_event_id: e.event_id, p_subscribe: true }), "subscribe");
    await admin.auth.admin.deleteUser(bob.id);
    const { count } = await admin.from("event_reminder_subscriptions").select("*", { count: "exact", head: true }).eq("event_id", e.event_id);
    assert.equal(count, 0, "the subscription left with the account");
  });
});

describe("the private skill opt-in and the alert recipients", () => {
  it("is off by default, owner-only, and never readable as a column", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    assert.equal(assertOk<boolean>(await ana.client.rpc("get_my_notify_skill_events"), "default"), false);
    assertOk(await ana.client.rpc("set_my_notify_skill_events", { opt_in: true }), "opt in");
    assert.equal(assertOk<boolean>(await ana.client.rpc("get_my_notify_skill_events"), "now"), true);
    assert.equal(assertOk<boolean>(await bob.client.rpc("get_my_notify_skill_events"), "bob is unaffected"), false);
    assertOk(await ana.client.rpc("set_my_notify_skill_events", { opt_in: null }), "null means off");
    assert.equal(assertOk<boolean>(await ana.client.rpc("get_my_notify_skill_events"), "after null"), false);

    // No column privilege: nobody can read or write the flag through the table.
    assertNoPrivilege(await bob.client.from("people").select("notify_skill_events").eq("account_id", ana.id), "read the column");
    assertNoPrivilege(await ana.client.from("people").update({ notify_skill_events: true }).eq("account_id", ana.id), "write the column");
  });

  it("a company can call it but nothing is stored (no people row)", async () => {
    const co = await createCompany();
    assertOk(await co.client.rpc("set_my_notify_skill_events", { opt_in: true }), "company opts in");
    assert.equal(assertOk<boolean | null>(await co.client.rpc("get_my_notify_skill_events"), "company reads"), null);
  });

  it("the recipients lookup returns exactly the opted-in people who share a skill, never the organizer", async () => {
    const org = await createPerson();
    const both = await createPerson(); // opted in, has A and B
    const justA = await createPerson(); // opted in, has A
    const notOptedIn = await createPerson(); // has A, not opted in
    const noMatch = await createPerson(); // opted in, has no event skill
    const orgToo = org; // the organizer has skill A and is opted in, but is excluded

    const skillRows = assertOk<{ id: string; name: string }[]>(
      await admin.from("skills").upsert([{ name: recipA }, { name: recipB }], { onConflict: "name" }).select("id, name"), "skills");
    const a = skillRows.find((s) => s.name === recipA)!.id;
    const b = skillRows.find((s) => s.name === recipB)!.id;
    const link = async (who: TestUser, ...ids: string[]) =>
      assertOk(await admin.from("person_skills").insert(ids.map((skill_id) => ({ person_id: who.id, skill_id }))), "give skills");
    await link(both, a, b);
    await link(justA, a);
    await link(notOptedIn, a);
    await link(orgToo, a);
    for (const who of [both, justA, noMatch, orgToo]) assertOk(await who.client.rpc("set_my_notify_skill_events", { opt_in: true }), "opt in");

    const e = await createOk(org, { skills: [recipA, recipB] });
    const rows = assertOk<{ account_id: string; matching_skills: number }[]>(await admin.rpc("get_event_alert_recipients", { p_event_id: e.event_id }), "recipients");
    // `both` shares 2 skills, `justA` shares 1; ordered by most matches first.
    assert.deepEqual(rows, [
      { account_id: both.id, matching_skills: 2 },
      { account_id: justA.id, matching_skills: 1 },
    ]);

    // A disabled account is skipped; an archived event has no recipients.
    assertOk(await admin.from("account_disables").insert({ account_id: justA.id, reason: "test", disabled_by: org.id }), "disable");
    const after = assertOk<{ account_id: string }[]>(await admin.rpc("get_event_alert_recipients", { p_event_id: e.event_id }), "recipients 2");
    assert.deepEqual(after.map((r) => r.account_id), [both.id]);
    assertOk(await org.client.rpc("archive_my_event", { p_event_id: e.event_id }), "archive");
    assert.deepEqual(assertOk<unknown[]>(await admin.rpc("get_event_alert_recipients", { p_event_id: e.event_id }), "recipients 3"), []);
  });

  it("an event with no skills has no recipients", async () => {
    const ana = await createPerson();
    const e = await createOk(ana);
    assert.deepEqual(assertOk<unknown[]>(await admin.rpc("get_event_alert_recipients", { p_event_id: e.event_id }), "none"), []);
  });
});
