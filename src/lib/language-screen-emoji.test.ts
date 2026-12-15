// Unit tests for the PINNED parts of migration 0041 (the language screen learns emoji): the lists
// and their calibration, and drift between numbers that must be identical in several places of the
// SQL. The matching itself is tested against the real database in
// tests/integration/20-language-screen-emoji.test.ts (the matcher is SQL, so Node can't run it).
// This file reads the SQL as text, like the other drift tests (see CLAUDE.md "Testing").
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (name: string) => readFileSync(new URL(`../../supabase/migrations/${name}`, import.meta.url), "utf8");
const sql = read("0041_language_screen_emoji.sql");
const sql0029 = read("0029_language_screen.sql");

// The emoji ranges, written out once here with a hand-written meaning (Postgres regexes have no
// "any emoji"): U+1F300-1FAFF pictographs, U+2600-27BF symbols and dingbats, U+2B50 star, U+2B55
// circle, U+231A-23FF watch/hourglass/media symbols.
const RANGES = String.raw`\U0001F300-\U0001FAFF\u2600-\u27BF\u2B50\u2B55\u231A-\u23FF`;
// The way one emoji code point is recognised in JavaScript (same ranges as RANGES).
const isEmojiChar = (c: string) => {
  const cp = c.codePointAt(0)!;
  return (cp >= 0x1f300 && cp <= 0x1faff) || (cp >= 0x2600 && cp <= 0x27bf) || cp === 0x2b50 || cp === 0x2b55 || (cp >= 0x231a && cp <= 0x23ff);
};

// The terms of the INSERT: [term, category]. Terms may contain emoji now.
const insertBlock = sql.slice(sql.indexOf("insert into blocked_terms"), sql.indexOf("-- ---------- 5. Admin"));
const terms = [...insertBlock.matchAll(/\('([^']+)', '([a-z]+)'\)/g)].map((m) => ({ term: m[1], category: m[2] }));
const old0029 = [...sql0029.slice(sql0029.indexOf("insert into blocked_terms"), sql0029.indexOf("-- ---------- 3. The matcher")).matchAll(/\('([a-z0-9 ]+)', '([a-z]+)'\)/g)].map((m) => m[1]);
const has = (t: string) => terms.some((x) => x.term === t);
const categoryOf = (t: string) => terms.find((x) => x.term === t)?.category;

describe("migration 0041: the emoji ranges are the same everywhere", () => {
  it("the pattern builder, the normalizer and BOTH halves of the CHECK use exactly the same ranges", () => {
    const occurrences = sql.split(RANGES).length - 1;
    // pattern builder (1) + normalizer's emoji_body (1) + CHECK token alternation (2) + clean_blocked_term (1) = 5
    assert.equal(occurrences, 5, "5 places spell out the emoji ranges, all identical");
    // And no differently spelled range sneaks in: every \U0001F3xx-style range in the file is part of
    // RANGES or the skin-tone modifier range U+1F3FB-1F3FF that is stripped before matching.
    const other = [...sql.matchAll(/\\U0001F[0-9A-F]{3}-\\U0001F[0-9A-F]{3}/g)].map((m) => m[0]).filter((r) => r !== "\\U0001F300-\\U0001FAFF" && r !== "\\U0001F3FB-\\U0001F3FF");
    assert.deepEqual(other, []);
  });

  it("skin tones and variation selectors are stripped by the normalizer AND the term cleaner", () => {
    const strip = String.raw`\u200B-\u200D\uFEFF\u2060\u00AD\uFE0E\uFE0F\U0001F3FB-\U0001F3FF`;
    assert.equal(sql.split(strip).length - 1, 2, "the normalizer and clean_blocked_term strip the same invisibles");
  });

  it("the Cyrillic/Greek translate strings have the same length and no repeated source letter", () => {
    const m = sql.match(/translate\(v, '([^']+)', '([a-z]+)'\)/g)!;
    // The second translate in the normalizer is the lookalike one (the first is the accents).
    const look = [...m[1].matchAll(/'([^']+)', '([a-z]+)'/g)][0];
    const from = [...look[1]];
    const to = [...look[2]];
    assert.equal(from.length, to.length, "a longer FROM list would silently delete characters");
    assert.equal(new Set(from).size, from.length, "no source letter twice");
    assert.equal(from.length, 21);
    // Hand-checked pairs: Cyrillic а->a, о->o, с->c, Greek ο->o.
    const map = new Map(from.map((c, i) => [c, to[i]]));
    assert.equal(map.get("а"), "a");
    assert.equal(map.get("о"), "o");
    assert.equal(map.get("с"), "c");
    assert.equal(map.get("ο"), "o");
    for (const c of from) assert.ok(c.codePointAt(0)! > 0x37f, `${c} is not an ASCII letter`);
  });
});

describe("migration 0041: the new terms", () => {
  it("every term is written the way the table requires (space-separated tokens, each letters/digits or ONE emoji)", () => {
    assert.ok(terms.length >= 85, `found ${terms.length} terms`);
    for (const { term } of terms) {
      assert.ok(term.length <= 60, term);
      for (const token of term.split(" ")) {
        const chars = [...token];
        const ok = /^[a-z0-9]+$/.test(token) || (chars.length === 1 && isEmojiChar(chars[0]));
        assert.ok(ok, `bad token "${token}" in "${term}"`);
      }
      assert.doesNotMatch(term, /[︎️‍]|[\u{1F3FB}-\u{1F3FF}]/u, `"${term}" has a variation selector, joiner or skin tone (the matcher strips those, so it could never match)`);
    }
  });

  it("no duplicates inside the file or against the 103 terms of 0029", () => {
    assert.equal(new Set(terms.map((t) => t.term)).size, terms.length);
    assert.equal(old0029.length, 103);
    for (const { term } of terms) assert.ok(!old0029.includes(term), `${term} is already in 0029`);
  });

  it("CALIBRATION (emoji): the middle finger, aimed knives and guns, explicit pairs and the adults-only sign are blocked", () => {
    assert.equal(categoryOf("🖕"), "profanity");
    for (const t of ["🔪 you", "you 🔪", "🔪 u", "u 🔪", "🔫 you", "you 🔫", "🔫 u", "u 🔫", "🔪 yourself", "🔫 yourself"]) assert.equal(categoryOf(t), "threat", t);
    for (const t of ["🍆 💦", "💦 🍆", "🍆 🍑", "🍑 🍆", "🍑 💦", "💦 🍑", "🍆 👅", "👅 🍆", "👅 💦", "💦 👅", "🍌 💦", "💦 🍌", "🔞"]) assert.equal(categoryOf(t), "sexual", t);
  });

  it("CALIBRATION (emoji): a lone knife, gun, eggplant, peach, banana, splash, tongue, skull, poop or clown is NOT on the list", () => {
    for (const t of ["🔪", "🔫", "🍆", "🍑", "🍌", "💦", "👅", "💀", "💩", "🤡", "❤", "🎉"]) assert.equal(has(t), false, `${t} must stay allowed`);
  });

  it("CALIBRATION (text): the new threats, hate, harassment and misspellings are listed; words with ordinary uses are not", () => {
    for (const [t, c] of [["i know where you live", "threat"], ["you deserve to die", "threat"], ["kill all jews", "hate"], ["send nudes", "sexual"], ["suck my dick", "sexual"], ["fvck", "profanity"], ["niggah", "slur"]] as const) {
      assert.equal(categoryOf(t), c, t);
    }
    // Ordinary words stay allowed: "fagot" (a bundle of sticks, a bassoon), "dick" and "cock" alone,
    // "nudes" alone, "porn", "rape", "cum" alone, "bitch", "shit".
    for (const t of ["fagot", "fagots", "dick", "cock", "nudes", "porn", "rape", "cum", "bitch", "shit", "asshole", "tit", "chink", "coon", "dyke"]) {
      assert.equal(has(t) || old0029.includes(t), false, `${t} must stay allowed`);
    }
  });
});

describe("migration 0041: who can call what", () => {
  it("the term cleaner is closed; the four admin functions are granted to authenticated only (they check staff themselves)", () => {
    assert.match(sql, /revoke execute on function clean_blocked_term\(text\) from public, anon, authenticated;/);
    const fns = "admin_get_blocked_terms(text, int, int), admin_add_blocked_term(text, text),\n  admin_set_blocked_term_enabled(int, boolean), admin_check_text(text)";
    assert.ok(sql.includes(`revoke execute on function\n  ${fns}\nfrom public, anon;`));
    assert.ok(sql.includes(`grant execute on function\n  ${fns}\nto authenticated;`));
  });

  it("every write or check function asserts staff, and the list function filters on is_site_admin()", () => {
    for (const fn of ["admin_add_blocked_term", "admin_set_blocked_term_enabled", "admin_check_text"]) {
      const start = sql.indexOf(`create function ${fn}(`);
      assert.ok(start > 0, fn);
      const body = sql.slice(start, sql.indexOf("\n$$;", start));
      assert.match(body, /assert_site_admin\(\)/, fn);
      assert.match(body, /security definer set search_path = public/, fn);
    }
    const list = sql.slice(sql.indexOf("create function admin_get_blocked_terms("), sql.indexOf("-- Adds a term"));
    assert.match(list, /where is_site_admin\(\)/);
    assert.match(list, /security definer set search_path = public/);
  });

  it("the migration never deletes a term (nothing is hard-deleted by the admin functions either)", () => {
    assert.doesNotMatch(sql, /delete from blocked_terms/i);
    assert.doesNotMatch(sql, /truncate/i);
  });
});
