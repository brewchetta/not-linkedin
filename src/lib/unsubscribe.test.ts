// Tests for src/lib/unsubscribe.ts: the signed unsubscribe link. Run with `npm test`.
// Promises pinned here: a token only works for the exact person + topic it was made for, every
// bad input is refused, links are https only, and the SQL topic list matches the code.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { existsSync } from "node:fs";
import {
  UNSUBSCRIBE_PAGE_PATH,
  UNSUBSCRIBE_POST_PATH,
  EMAIL_TOPICS,
  MAX_POSTAL_ADDRESS_LENGTH,
  MIN_UNSUBSCRIBE_SECRET_LENGTH,
  buildUnsubscribeLinks,
  cleanPostalAddress,
  isEmailTopic,
  parseUnsubscribeParams,
  signUnsubscribeToken,
  unsubscribeHeaders,
  verifyUnsubscribeToken,
} from "./unsubscribe.ts";

const SECRET = "0123456789abcdef-secret";
const ID = "5eed0000-0000-4000-9000-000000000001";
const OTHER_ID = "5eed0000-0000-4000-9000-000000000002";
const sql = readFileSync(new URL("../../supabase/migrations/0035_email_preferences.sql", import.meta.url), "utf8");
// Migration 0056 widened the topic CHECK (one more word); the latest list is the one that counts.
const sql0056 = readFileSync(new URL("../../supabase/migrations/0056_collab_calendar.sql", import.meta.url), "utf8");

describe("policy numbers and topics (pinned)", () => {
  it("are what we agreed", () => {
    assert.equal(MIN_UNSUBSCRIBE_SECRET_LENGTH, 16);
    assert.equal(MAX_POSTAL_ADDRESS_LENGTH, 300);
    assert.deepEqual([...EMAIL_TOPICS], ["daily_digest", "event_reminders", "signup_confirmations", "collab_reminders"]);
  });
  it("isEmailTopic accepts only the exact words", () => {
    assert.ok(isEmailTopic("daily_digest"));
    for (const bad of ["Daily_Digest", "daily_digest ", "constructor", "", null, undefined, 5]) assert.equal(isEmailTopic(bad), false, String(bad));
  });
});

describe("signUnsubscribeToken / verifyUnsubscribeToken", () => {
  it("makes a 64-hex token that verifies for the same secret, person and topic", () => {
    const t = signUnsubscribeToken(SECRET, ID, "daily_digest");
    assert.ok(t && /^[0-9a-f]{64}$/.test(t));
    assert.ok(verifyUnsubscribeToken(SECRET, ID, "daily_digest", t));
  });
  it("is stable, and capitals in the id don't make a different token", () => {
    assert.equal(signUnsubscribeToken(SECRET, ID, "daily_digest"), signUnsubscribeToken(SECRET, ID.toUpperCase(), "daily_digest"));
  });
  it("does not verify for another person, another topic, another secret, or an edited token", () => {
    const t = signUnsubscribeToken(SECRET, ID, "daily_digest")!;
    assert.equal(verifyUnsubscribeToken(SECRET, OTHER_ID, "daily_digest", t), false, "other person");
    assert.equal(verifyUnsubscribeToken(SECRET, ID, "event_reminders", t), false, "other topic");
    assert.equal(verifyUnsubscribeToken(SECRET + "x", ID, "daily_digest", t), false, "other secret");
    assert.equal(verifyUnsubscribeToken(SECRET, ID, "daily_digest", t.slice(0, -1) + (t.endsWith("0") ? "1" : "0")), false, "last char changed");
    assert.equal(verifyUnsubscribeToken(SECRET, ID, "daily_digest", t.slice(1)), false, "shorter");
    assert.equal(verifyUnsubscribeToken(SECRET, ID, "daily_digest", t.toUpperCase()), false, "case matters");
  });
  it("different people and topics get different tokens", () => {
    const a = signUnsubscribeToken(SECRET, ID, "daily_digest");
    assert.notEqual(a, signUnsubscribeToken(SECRET, OTHER_ID, "daily_digest"));
    assert.notEqual(a, signUnsubscribeToken(SECRET, ID, "event_reminders"));
  });
  it("refuses unusable inputs: short or missing secret (15 no, 16 yes), bad id, bad topic, missing token", () => {
    assert.equal(signUnsubscribeToken("x".repeat(15), ID, "daily_digest"), null);
    assert.ok(signUnsubscribeToken("x".repeat(16), ID, "daily_digest"));
    assert.equal(signUnsubscribeToken(undefined, ID, "daily_digest"), null);
    assert.equal(signUnsubscribeToken(SECRET, "not-a-uuid", "daily_digest"), null);
    assert.equal(signUnsubscribeToken(SECRET, ID, "everything"), null);
    for (const tok of [null, undefined, ""]) assert.equal(verifyUnsubscribeToken(SECRET, ID, "daily_digest", tok), false);
    assert.equal(verifyUnsubscribeToken(undefined, ID, "daily_digest", "abc"), false);
  });
});

describe("buildUnsubscribeLinks", () => {
  it("builds a page link and a one-click POST link on the site, both carrying person, topic and token", () => {
    const l = buildUnsubscribeLinks("https://site.example/", SECRET, ID, "daily_digest");
    assert.ok(l);
    const token = signUnsubscribeToken(SECRET, ID, "daily_digest")!;
    assert.equal(l.page, `https://site.example/unsubscribe?u=${ID}&k=daily_digest&t=${token}`);
    assert.equal(l.oneClick, `https://site.example/api/unsubscribe?u=${ID}&k=daily_digest&t=${token}`);
  });
  it("returns null without https, a usable site, or a usable secret", () => {
    for (const site of [undefined, null, "", "not a url", "http://site.example", "javascript:x"]) {
      assert.equal(buildUnsubscribeLinks(site, SECRET, ID, "daily_digest"), null, String(site));
    }
    assert.equal(buildUnsubscribeLinks("https://site.example", "short", ID, "daily_digest"), null);
    assert.equal(buildUnsubscribeLinks("https://site.example", SECRET, "bad", "daily_digest"), null);
  });
});

describe("unsubscribeHeaders", () => {
  it("is the RFC 8058 pair: the address in angle brackets and the one-click marker", () => {
    assert.deepEqual(unsubscribeHeaders("https://x.test/api/unsubscribe?u=1"), {
      "List-Unsubscribe": "<https://x.test/api/unsubscribe?u=1>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });
});

describe("parseUnsubscribeParams", () => {
  const q = (s: string) => new URL(`https://x.test/?${s}`).searchParams;
  it("accepts a complete, well-formed query and lower-cases the id", () => {
    assert.deepEqual(parseUnsubscribeParams(q(`u=${ID.toUpperCase()}&k=daily_digest&t=abc`)), { personId: ID, topic: "daily_digest", token: "abc" });
  });
  it("rejects each missing or malformed part, and a token over 128 characters", () => {
    for (const bad of [`k=daily_digest&t=abc`, `u=${ID}&t=abc`, `u=${ID}&k=daily_digest`, `u=nope&k=daily_digest&t=abc`, `u=${ID}&k=other&t=abc`, `u=${ID}&k=daily_digest&t=${"a".repeat(129)}`]) {
      assert.equal(parseUnsubscribeParams(q(bad)), null, bad);
    }
    assert.ok(parseUnsubscribeParams(q(`u=${ID}&k=daily_digest&t=${"a".repeat(128)}`)), "128 is allowed");
  });
});

describe("cleanPostalAddress", () => {
  it("collapses whitespace to one line, and allows exactly 300 characters", () => {
    assert.equal(cleanPostalAddress(" Acme\n 1 Main St \t Denver "), "Acme 1 Main St Denver");
    assert.ok(cleanPostalAddress("a".repeat(300)));
    assert.equal(cleanPostalAddress("a".repeat(301)), null);
  });
  it("is null for missing or blank", () => {
    for (const v of [undefined, null, "", "  \n "]) assert.equal(cleanPostalAddress(v), null);
  });
});

describe("drift against migration 0035", () => {
  it("the SQL topic list (as widened by 0056) equals EMAIL_TOPICS", () => {
    const original = /topic in \(([^)]*)\)/.exec(sql);
    assert.ok(original, "0035 CHECK not found");
    const latest = /check \(topic in \(([^)]*)\)\)/.exec(sql0056);
    assert.ok(latest, "0056 CHECK not found");
    const words = (m: RegExpExecArray) => [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
    assert.deepEqual(words(latest), [...EMAIL_TOPICS]);
    // 0056 only ADDED a word: the original three are still there, in order.
    assert.deepEqual(words(original), [...EMAIL_TOPICS].slice(0, 3));
  });
  it("the table is closed to users, and the owner functions are for signed-in users only", () => {
    assert.ok(sql.includes("alter table email_preferences enable row level security;"));
    assert.ok(sql.includes("revoke all on email_preferences from anon, authenticated;"));
    assert.ok(sql.includes("revoke execute on function set_my_email_preference(text, boolean) from public, anon;"));
    assert.ok(sql.includes("grant execute on function set_my_email_preference(text, boolean) to authenticated;"));
    assert.equal((sql.match(/set search_path = public/g) ?? []).length, 2, "both functions pin the search path");
    assert.ok(sql.includes("auth.uid()"));
  });
});

describe("drift: the pages and routes exist and the proxy never redirects them", () => {
  it("page, POST route and proxy list agree", () => {
    const proxy = readFileSync(new URL("../lib/supabase/proxy.ts", import.meta.url), "utf8");
    const open = /const ALWAYS_OPEN_PATHS = \[([^\]]*)\]/.exec(proxy);
    assert.ok(open, "ALWAYS_OPEN_PATHS not found");
    for (const path of [UNSUBSCRIBE_PAGE_PATH, UNSUBSCRIBE_POST_PATH]) assert.ok(open[1].includes(`"${path}"`), path);
    assert.ok(proxy.includes("if (ALWAYS_OPEN_PATHS.includes(path)) return response;"));
    assert.ok(existsSync(new URL("../app/unsubscribe/page.tsx", import.meta.url)));
    const route = readFileSync(new URL("../app/api/unsubscribe/route.ts", import.meta.url), "utf8");
    assert.ok(route.includes("export async function POST") && !route.includes("export async function GET"), "POST only: a GET must never change anything");
  });
});
