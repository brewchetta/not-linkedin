// Integration tests for migration 0042: the language screen reads EMOJI, closes more gaps (full-width
// and lookalike letters, masked vowels, soft hyphens, emoji inside words) and admins can manage the
// blocked list without a migration. Run with `npm run test:integration -- language-screen-emoji`
// (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. The new admin functions are closed to strangers and refuse non-staff; the helper that cleans a
//      typed term is closed to everyone.
//   2. EMOJI: the middle finger and a knife/gun aimed at someone are blocked, so are the classic
//      explicit emoji pairs; the SAME emoji on their own, and ordinary emoji, are allowed.
//   3. The evasions 0042 claims to read are blocked (emoji inside a word, spaced letters separated by
//      emoji, full-width and math-alphabet letters, Cyrillic lookalikes, soft hyphen, "f*ck", "sh#t"
//      with an allowed word staying allowed) and ordinary text with symbols (R&D, 2*3, a bulleted
//      list) is not touched. The known limits stay limits.
//   4. The screen really protects the board's write path for an emoji threat (blocked, recorded with
//      its category) while a post with ordinary emoji is saved.
//   5. Admins can add, disable and re-enable terms and the matcher follows at once; bad input is
//      refused with the right error; a term typed with capitals, an apostrophe or glued emoji is
//      cleaned; nothing is hard-deleted; the 103 terms of 0029 still match with their stored patterns.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createPerson, shared, type TestUser } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk } from "./helpers/expect.ts";

const threadIds: string[] = [];
const addedTermIds: number[] = [];
after(async () => {
  await cleanupUsers();
  const admin = adminClient();
  if (threadIds.length > 0) {
    await admin.from("board_posts").delete().in("thread_id", threadIds);
    await admin.from("board_aliases").delete().in("thread_id", threadIds);
    await admin.from("board_threads").delete().in("id", threadIds);
  }
  if (addedTermIds.length > 0) await admin.from("blocked_terms").delete().in("id", addedTermIds);
});

// A throw-away staff account (the admin_* functions check `site_admins` inside Postgres).
// ONE staff account for the whole file (see `shared` in helpers/users.ts): every test only uses it to call the
// staff functions, and nothing here counts rows by who made them, so a fresh account per test (15 of them) bought
// nothing but run time.
const makeStaff = shared(async (): Promise<TestUser> => {
  const who = await createPerson();
  assertOk(await adminClient().from("site_admins").insert({ account_id: who.id }), "make staff");
  return who;
});

// What the screen says about a text, through the staff-only `admin_check_text`.
async function check(staff: TestUser, text: string): Promise<{ category: string | null; normalized: string }> {
  const rows = assertOk<{ category: string | null; normalized: string }[]>(await staff.client.rpc("admin_check_text", { p_text: text }), `check ${text}`);
  return rows[0];
}

// A random lower-case word for a throw-away term (letters only, so it is a valid term).
const randomWord = () => `zq${randomBytes(5).toString("hex").replace(/[0-9]/g, "x")}`;

// ---------- 1. Closed doors ----------
describe("who can call the new functions", () => {
  it("strangers can't call any of the four admin functions; the term cleaner is closed to everyone", async () => {
    const anon = anonClient();
    assertNoPrivilege(await anon.rpc("admin_get_blocked_terms", { p_search: null, p_limit: 5, p_offset: 0 }), "anon lists");
    assertNoPrivilege(await anon.rpc("admin_add_blocked_term", { p_term: "x", p_category: "slur" }), "anon adds");
    assertNoPrivilege(await anon.rpc("admin_set_blocked_term_enabled", { p_id: 1, p_enabled: false }), "anon switches");
    assertNoPrivilege(await anon.rpc("admin_check_text", { p_text: "hi" }), "anon checks");
    assertNoPrivilege(await anon.rpc("admin_delete_blocked_term", { p_id: 1 }), "anon deletes");
    const ana = await createPerson();
    assertNoPrivilege(await ana.client.rpc("clean_blocked_term", { p_term: "x" }), "a user calls the cleaner");
  });

  it("a signed-in non-staff account gets nothing back and 42501 on every write or check", async () => {
    const ana = await createPerson();
    const list = assertOk<unknown[]>(await ana.client.rpc("admin_get_blocked_terms", { p_search: null, p_limit: 50, p_offset: 0 }), "list");
    assert.deepEqual(list, [], "the list is empty for a non-admin (the blocked words stay secret)");
    assertDbError(await ana.client.rpc("admin_add_blocked_term", { p_term: randomWord(), p_category: "slur" }), "42501", "add");
    assertDbError(await ana.client.rpc("admin_set_blocked_term_enabled", { p_id: 1, p_enabled: false }), "42501", "switch");
    assertDbError(await ana.client.rpc("admin_check_text", { p_text: "hello" }), "42501", "check");
    const { data: fuck } = await adminClient().from("blocked_terms").select("id").eq("term", "fuck").single();
    assertDbError(await ana.client.rpc("admin_delete_blocked_term", { p_id: fuck?.id }), "42501", "delete");
    const { data: still } = await adminClient().from("blocked_terms").select("id").eq("id", fuck?.id);
    assert.equal(still?.length, 1, "the refused delete removed nothing");
    const { data } = await adminClient().from("blocked_terms").select("enabled").eq("term", "fuck").single();
    assert.equal(data?.enabled, true, "the refused switch changed nothing");
  });
});

// ---------- 2. Emoji ----------
describe("emoji", () => {
  it("blocks the middle finger (any skin tone, repeated, glued to words) and aimed knives and guns", async () => {
    const staff = await makeStaff();
    const cases: [string, string][] = [
      ["🖕", "profanity"], ["🖕🏽", "profanity"], ["bye 🖕🖕🖕", "profanity"], ["nice job🖕", "profanity"],
      ["🔪 you", "threat"], ["you 🔪", "threat"], ["I will 🔪 u", "threat"], ["u🔫", "threat"],
      ["🔫🔫 you", "threat"], ["🔪 yourself", "threat"], ["🔫 yourself", "threat"],
      ["🍆💦", "sexual"], ["💦🍆", "sexual"], ["🍆 🍑", "sexual"], ["🍑💦", "sexual"], ["🍆🍆💦💦", "sexual"],
      ["🍌💦", "sexual"], ["👅💦", "sexual"], ["🔞", "sexual"],
      // A skin tone (or the emoji variation selector) must not sit between the two halves of a pair.
      ["🔪🏽 you", "threat"], ["🍆🏿💦", "sexual"], ["🔫\uFE0F you", "threat"],
    ];
    for (const [text, category] of cases) {
      assert.equal((await check(staff, text)).category, category, `category of: ${text}`);
    }
  });

  it("allows the same emoji on their own and ordinary emoji (a threat needs a target, the sexual meaning needs the pair)", async () => {
    const staff = await makeStaff();
    const fine = [
      "🔪", "🔫", "🍆", "🍑", "🍌", "💦", "👅", "💀", "💩", "🤡",
      "Chopping onions 🔪 for dinner", "Water pistol fight 🔫", "Grilled eggplant 🍆 tonight",
      "Great job team 🎉🎉🎉", "Thanks 🙏 see you at 5 ❤️", "🏳️‍🌈 pride month 🏳️‍🌈",
      "🍆 and then later 💦", // the pair must be adjacent
      "🔪 knife skills for the kitchen course you will love", // "you" is not next to the knife
    ];
    for (const text of fine) {
      assert.equal((await check(staff, text)).category, null, `allowed: ${text}`);
    }
  });

  it("emoji don't hide a word they sit inside, and spaced-out letters separated by emoji are joined", async () => {
    const staff = await makeStaff();
    for (const text of ["fu🔪ck", "f🖕u🖕c🖕k this", "fu😀ck", "ni🎉gger", "f 🔪 u 🔪 c 🔪 k", "f 🍇 u 🍇 c 🍇 k"]) {
      assert.ok((await check(staff, text)).category, `blocked: ${text}`);
    }
    // ... and ordinary words with an emoji inside them don't turn into a blocked word:
    // "as🎉sets" reads "assets" and "cla🎉ss" reads "class" (the whole-word rule still protects them).
    assert.equal((await check(staff, "I love as🎉sets and cla🎉ss")).category, null);
  });
});

// ---------- 3. Other gaps ----------
describe("other evasions", () => {
  it("reads full-width and math-alphabet letters, Cyrillic and Greek lookalikes, and invisible characters", async () => {
    const staff = await makeStaff();
    const cases: [string, string][] = [
      ["ｆｕｃｋ", "profanity"], ["ＦＵＣＫ", "profanity"], ["𝐟𝐮𝐜𝐤", "profanity"], ["ⓕⓤⓒⓚ", "profanity"],
      ["fuсk", "profanity"], // the "с" is Cyrillic
      ["ｋｉｌｌ ｙｏｕｒｓｅｌｆ", "threat"],
      ["fu­ck", "profanity"], // soft hyphen
      ["fu⁠ck", "profanity"], // word joiner
      ["fu​ck", "profanity"], // zero-width space (0029)
      ["nіgger", "slur"], // Cyrillic "і"
    ];
    for (const [text, category] of cases) {
      assert.equal((await check(staff, text)).category, category, `category of: ${text}`);
    }
  });

  it("maps every lookalike letter to its Latin twin (all 21 pairs, hand-written from Unicode)", async () => {
    const staff = await makeStaff();
    // [lookalike, Latin letter]: Cyrillic а е о р с х у і ј ѕ ԁ ӏ and Greek ο α ν ι ρ τ κ ε υ.
    const pairs: [string, string][] = [
      ["\u0430", "a"], ["\u0435", "e"], ["\u043E", "o"], ["\u0440", "p"], ["\u0441", "c"], ["\u0445", "x"], ["\u0443", "y"],
      ["\u0456", "i"], ["\u0458", "j"], ["\u0455", "s"], ["\u0501", "d"], ["\u04CF", "l"],
      ["\u03BF", "o"], ["\u03B1", "a"], ["\u03BD", "v"], ["\u03B9", "i"], ["\u03C1", "p"], ["\u03C4", "t"], ["\u03BA", "k"], ["\u03B5", "e"], ["\u03C5", "u"],
    ];
    assert.equal(pairs.length, 21);
    for (const [look, latin] of pairs) {
      // A lone letter normalizes to itself twice (the text, then the emoji-free copy).
      assert.equal((await check(staff, look)).normalized, `${latin} ${latin}`, `U+${look.codePointAt(0)!.toString(16)} reads as ${latin}`);
    }
  });

  it("reads a single * or # between letters as a masked vowel", async () => {
    const staff = await makeStaff();
    for (const [text, category] of [["f*ck", "profanity"], ["F#CK this", "profanity"], ["p*ssy", "sexual"], ["c*nt", "profanity"], ["n*gger", "slur"]] as const) {
      assert.equal((await check(staff, text)).category, category, `category of: ${text}`);
    }
    // "sh*t" reads as "shit", which stays allowed: the calibration did not change.
    assert.equal((await check(staff, "sh*t happens")).category, null);
  });

  it("leaves ordinary text with symbols alone, and the documented limits stay limits", async () => {
    const staff = await makeStaff();
    const fine = [
      "R&D at AT&T and S&P 500", "2*3*5 = 30 and a#1 hit", "**bold** and *italic* markdown", "* bullet one\n* bullet two",
      "Здравствуйте, это обычный русский текст", "Καλημέρα σε όλους", "ΑΒΓ ABC", "日本語のテキスト 卍",
      "f**k", // two masks in a row: known limit
      "fu ck", // two short pieces: known limit
      "fuhk", // a changed letter: known limit
      "sh*t happens at work", "damn this bullshit",
    ];
    for (const text of fine) {
      assert.equal((await check(staff, text)).category, null, `allowed: ${text}`);
    }
  });

  it("the new text terms: threats, hate, sexual harassment, misspellings and slurs", async () => {
    const staff = await makeStaff();
    const cases: [string, string][] = [
      ["I know where you live", "threat"], ["i will stab you", "threat"], ["Ill shoot you", "threat"],
      ["you deserve to die", "threat"], ["i hope you get cancer", "threat"], ["off yourself", "threat"],
      ["kill all jews", "hate"], ["Hitler was right", "hate"],
      ["send nudes", "sexual"], ["send me nudes", "sexual"], ["suck my dick", "sexual"], ["dick pics", "sexual"], ["cum on my face", "sexual"],
      ["fvck", "profanity"], ["fck you", "profanity"], ["fcuk", "profanity"],
      ["niggah", "slur"], ["sand monkey", "slur"], ["dago", "slur"],
    ];
    for (const [text, category] of cases) {
      assert.equal((await check(staff, text)).category, category, `category of: ${text}`);
    }
    // Still allowed: the words with ordinary uses.
    for (const text of ["Dick Cheney and a rooster's cock-a-doodle-doo", "a fagot of sticks", "I know where the files live", "send the notes", "kill the process"]) {
      assert.equal((await check(staff, text)).category, null, `allowed: ${text}`);
    }
  });

  it("the normalized form the admin sees keeps emoji as separate tokens", async () => {
    const staff = await makeStaff();
    const out = await check(staff, "Hi🖕there");
    // Tokens: hi, the finger, there; then the emoji-free copy "hithere".
    assert.equal(out.normalized, "hi 🖕 there hithere");
  });
});

// ---------- 4. The board's write path ----------
describe("the board's write path", () => {
  it("blocks an emoji threat, records it with its category, and saves a post with ordinary emoji", async () => {
    const owner = await createPerson();
    const ana = await createPerson();
    const thread = assertOk<string>(
      await owner.client.rpc("create_board_thread", { p_category_slug: "collabs", p_title: "Emoji thread", p_body: "Hello everyone.", p_anonymous: false }),
      "start a thread",
    );
    threadIds.push(thread);
    const blocked = await ana.client.rpc("create_board_post", { p_thread_id: thread, p_body: "see you tomorrow 🔪 you", p_anonymous: false });
    assert.equal(blocked.error, null);
    assert.equal(blocked.data, null, "a blocked post returns NULL");
    const fine = await ana.client.rpc("create_board_post", { p_thread_id: thread, p_body: "Great workshop 🎉🔪 skills!", p_anonymous: false });
    assert.equal(fine.error, null);
    assert.equal(typeof fine.data, "string", "ordinary emoji are saved");
    const { data } = await adminClient().from("board_blocked_attempts").select("category, body").eq("account_id", ana.id);
    assert.deepEqual(data, [{ category: "threat", body: "see you tomorrow 🔪 you" }], "only the threat was recorded, with the emoji intact");
  });
});

// ---------- 5. Managing the list ----------
describe("admins manage the blocked list", () => {
  it("adds a term (cleaned), the matcher follows at once, a duplicate is refused, and created_by is recorded", async () => {
    const staff = await makeStaff();
    const word = randomWord();
    // Capitals, an apostrophe and extra spaces are cleaned: "ZQ'x  Y" -> "zqx y".
    const id = assertOk<number>(await staff.client.rpc("admin_add_blocked_term", { p_term: `  ${word.toUpperCase()}'S   Phrase `, p_category: "profanity" }), "add");
    addedTermIds.push(id);
    const { data: row } = await adminClient().from("blocked_terms").select("term, category, enabled, created_by, pattern").eq("id", id).single();
    assert.equal(row?.term, `${word}s phrase`);
    assert.equal(row?.created_by, staff.id);
    assert.equal(row?.enabled, true);
    assert.equal((await check(staff, `well ${word}s phrase here`)).category, "profanity", "the new term matches at once");
    assertDbError(await staff.client.rpc("admin_add_blocked_term", { p_term: `${word}s phrase`, p_category: "profanity" }), "23505", "a repeat of the same term");
  });

  it("adds an emoji term typed glued together (\"🍇🍒\" becomes \"🍇 🍒\") and it blocks the pair, not each emoji alone", async () => {
    const staff = await makeStaff();
    // Pick two emoji nobody else's term uses: grapes and cherries.
    const id = assertOk<number>(await staff.client.rpc("admin_add_blocked_term", { p_term: "🍇🍒🏽", p_category: "sexual" }), "add emoji term");
    addedTermIds.push(id);
    const { data: row } = await adminClient().from("blocked_terms").select("term").eq("id", id).single();
    assert.equal(row?.term, "🍇 🍒", "spaced, skin tone dropped");
    assert.equal((await check(staff, "🍇🍒")).category, "sexual");
    assert.equal((await check(staff, "🍇")).category, null);
    assert.equal((await check(staff, "🍒")).category, null);
  });

  it("refuses bad terms and categories: empty, symbols, 61 characters, unknown category", async () => {
    const staff = await makeStaff();
    const bad: [string | null, string, string][] = [
      ["", "slur", "empty"], [null, "slur", "null"], ["   ", "slur", "blank"], ["hello!", "slur", "a symbol"],
      ["a-b", "slur", "a hyphen"], ["a_b", "threat", "an underscore"],
      ["a".repeat(61), "slur", "61 characters"], [randomWord(), "nonsense", "an unknown category"],
    ];
    for (const [term, category, why] of bad) {
      assertDbError(await staff.client.rpc("admin_add_blocked_term", { p_term: term, p_category: category }), "23514", why);
    }
    assertDbError(await staff.client.rpc("admin_add_blocked_term", { p_term: randomWord(), p_category: null }), "23502", "a missing category (NOT NULL)");
    // Exactly 60 characters is fine (the boundary), and is cleaned up afterwards.
    const sixty = `zq${"a".repeat(58)}`;
    assert.equal(sixty.length, 60);
    addedTermIds.push(assertOk<number>(await staff.client.rpc("admin_add_blocked_term", { p_term: sixty, p_category: "slur" }), "60 characters"));
  });

  it("switching a term off lets the text through, switching it on blocks it again, and an unknown id is P0002", async () => {
    const staff = await makeStaff();
    const word = randomWord();
    const id = assertOk<number>(await staff.client.rpc("admin_add_blocked_term", { p_term: word, p_category: "threat" }), "add");
    addedTermIds.push(id);
    assert.equal((await check(staff, `x ${word} y`)).category, "threat");
    assertOk(await staff.client.rpc("admin_set_blocked_term_enabled", { p_id: id, p_enabled: false }), "off");
    assert.equal((await check(staff, `x ${word} y`)).category, null, "off: allowed");
    assertOk(await staff.client.rpc("admin_set_blocked_term_enabled", { p_id: id, p_enabled: true }), "on");
    assert.equal((await check(staff, `x ${word} y`)).category, "threat", "on again: blocked");
    assertDbError(await staff.client.rpc("admin_set_blocked_term_enabled", { p_id: 2147483000, p_enabled: true }), "P0002", "unknown id");
    // A missing state counts as "off" (visible in the list), never as an error.
    assertOk(await staff.client.rpc("admin_set_blocked_term_enabled", { p_id: id, p_enabled: null }), "null");
    const { data } = await adminClient().from("blocked_terms").select("enabled").eq("id", id).single();
    assert.equal(data?.enabled, false);
  });

  it("deleting a term removes it for good: the screen lets the text through at once, a second delete is P0002, and the same word can be added again", async () => {
    const staff = await makeStaff();
    const word = randomWord();
    const id = assertOk<number>(await staff.client.rpc("admin_add_blocked_term", { p_term: word, p_category: "threat" }), "add");
    assert.equal((await check(staff, `x ${word} y`)).category, "threat", "blocked while it is on the list");
    assertOk(await staff.client.rpc("admin_delete_blocked_term", { p_id: id }), "delete");
    assert.equal((await check(staff, `x ${word} y`)).category, null, "deleted: allowed straight away");
    const { data } = await adminClient().from("blocked_terms").select("id").eq("id", id);
    assert.equal(data?.length, 0, "the row is really gone, not just switched off");
    assertDbError(await staff.client.rpc("admin_delete_blocked_term", { p_id: id }), "P0002", "deleting it again");
    assertDbError(await staff.client.rpc("admin_delete_blocked_term", { p_id: 2147483000 }), "P0002", "an unknown id");
    // Gone for good means the word can be added fresh (no leftover row to collide with).
    addedTermIds.push(assertOk<number>(await staff.client.rpc("admin_add_blocked_term", { p_term: word, p_category: "slur" }), "re-add"));
  });

  it("lists terms: search is a plain 'contains' match, % and _ are ordinary characters, paging is clamped 1-100, order is category then term", async () => {
    const staff = await makeStaff();
    const all = assertOk<{ id: number; term: string; category: string; total_count: number }[]>(
      await staff.client.rpc("admin_get_blocked_terms", { p_search: null, p_limit: 100, p_offset: 0 }), "list");
    assert.equal(all.length, 100, "limit 100 is allowed");
    assert.ok(Number(all[0].total_count) >= 190, `the total counts every term (${all[0].total_count})`);
    assert.equal(all[0].category, "slur", "slurs first");
    const one = assertOk<unknown[]>(await staff.client.rpc("admin_get_blocked_terms", { p_search: null, p_limit: 0, p_offset: 0 }), "limit 0");
    assert.equal(one.length, 1, "a limit of 0 is raised to 1");
    const many = assertOk<unknown[]>(await staff.client.rpc("admin_get_blocked_terms", { p_search: null, p_limit: 1000, p_offset: 0 }), "limit 1000");
    assert.equal(many.length, 100, "a limit of 1000 is cut to 100");
    const finger = assertOk<{ term: string }[]>(await staff.client.rpc("admin_get_blocked_terms", { p_search: "🖕", p_limit: 10, p_offset: 0 }), "search emoji");
    assert.deepEqual(finger.map((r) => r.term), ["🖕"]);
    const sorted = assertOk<{ term: string }[]>(await staff.client.rpc("admin_get_blocked_terms", { p_search: "FUCK", p_limit: 100, p_offset: 0 }), "search is case-insensitive");
    assert.ok(sorted.length >= 10 && sorted.every((r) => r.term.includes("fuck")));
    for (const wild of ["%", "_", "f%k"]) {
      const none = assertOk<unknown[]>(await staff.client.rpc("admin_get_blocked_terms", { p_search: wild, p_limit: 10, p_offset: 0 }), wild);
      assert.deepEqual(none, [], `${wild} is not a wildcard`);
    }
    const pageTwo = assertOk<{ id: number }[]>(await staff.client.rpc("admin_get_blocked_terms", { p_search: null, p_limit: 5, p_offset: 5 }), "page two");
    const pageOne = assertOk<{ id: number }[]>(await staff.client.rpc("admin_get_blocked_terms", { p_search: null, p_limit: 5, p_offset: 0 }), "page one");
    assert.equal(pageTwo.length, 5);
    assert.ok(pageTwo.every((r) => !pageOne.some((p) => p.id === r.id)), "pages do not overlap");
    const negative = assertOk<unknown[]>(await staff.client.rpc("admin_get_blocked_terms", { p_search: null, p_limit: 3, p_offset: -4 }), "negative offset");
    assert.equal(negative.length, 3, "a negative offset counts as 0");
  });

  it("the list still holds the seeded terms, and every stored pattern still equals the one the function computes", async () => {
    const admin = adminClient();
    const { count } = await admin.from("blocked_terms").select("id", { count: "exact", head: true });
    assert.ok((count ?? 0) >= 190, `the list holds ${count} terms`);
    const { data: terms } = await admin.from("blocked_terms").select("term, pattern");
    // One call per term (190+), so they go 25 at a time in parallel rather than one after another: the same check
    // on every term, in a fraction of the time.
    const all = terms ?? [];
    for (let i = 0; i < all.length; i += 25) {
      const group = all.slice(i, i + 25);
      const results = await Promise.all(group.map((t) => admin.rpc("screen_term_pattern", { p_term: t.term })));
      group.forEach((t, j) => {
        const recomputed = assertOk<string>(results[j], `pattern of ${t.term}`);
        assert.equal(recomputed, t.pattern, `stored pattern of "${t.term}" follows the function (0042 must not change the regex of an old term)`);
      });
    }
  });

  it("a term WITHOUT emoji still gets the word-edge regex it had in 0029; an emoji term gets space edges", async () => {
    const admin = adminClient();
    assert.equal(assertOk<string>(await admin.rpc("screen_term_pattern", { p_term: "ass" }), "ass"), "\\ma+s{2,}\\M");
    assert.equal(assertOk<string>(await admin.rpc("screen_term_pattern", { p_term: "fuck" }), "fuck"), "\\mf+u+c+k+\\M");
    assert.equal(assertOk<string>(await admin.rpc("screen_term_pattern", { p_term: "ill kill you" }), "phrase"), "\\mi+l{2,} k+i+l{2,} y+o+u+\\M");
    assert.equal(assertOk<string>(await admin.rpc("screen_term_pattern", { p_term: "🖕" }), "finger"), "(^| )🖕(?: 🖕)*( |$)");
    assert.equal(assertOk<string>(await admin.rpc("screen_term_pattern", { p_term: "you 🔪" }), "mixed"), "(^| )y+o+u+ 🔪(?: 🔪)*( |$)");
  });
});
