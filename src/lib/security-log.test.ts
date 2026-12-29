// Tests for src/lib/security-log.ts: fingerprints, the privacy filters on what an event may
// contain, and the small helpers used by call sites. Run with `npm test`.
//
// Most of these tests are about what must NOT end up in the log. That's the point: a security
// log that leaks emails, IPs, passwords or who wrote which review would itself be a breach.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_DETAIL_KEYS,
  MAX_DETAIL_STRING,
  MAX_SUBJECT_LENGTH,
  SECURITY_EVENT_TYPES,
  buildEventRecord,
  currentEnvironment,
  AUTH_BUDGET_FAMILIES,
  describeBudgetKey,
  formatLogLine,
  hashIdentifier,
  pathOnly,
  sanitizeDetails,
  type SecurityEventType,
} from "./security-log.ts";
import { SHARED_BUDGETS, perAccountBudget } from "./api-limits.ts";
import { contactBudgets, emailKey, otpSendBudgets, otpVerifyBudgets, signInBudgets, signUpBudgets } from "./login-limits.ts";

const SECRET = "test-secret";
const USER = "5eed0000-0000-4000-9000-000000000001";
const NOW = new Date("2026-12-07T12:00:00Z");
const production = { environment: "production" as const, secret: SECRET, now: NOW };

describe("hashIdentifier", () => {
  it("is an HMAC-SHA256 of the lower-cased, trimmed value, cut to 32 hex characters", () => {
    // Reference values computed independently with Node's crypto (HMAC-SHA256, key "test-secret").
    assert.equal(hashIdentifier("ana@example.com", SECRET), "37793c34fcf781813a1db62b9a30caca");
    assert.equal(hashIdentifier("203.0.113.9", SECRET), "798b71bf003687cf7f3108a1d7c4a71b");
  });

  it("is stable, ignores case and surrounding spaces, and doesn't contain the input", () => {
    const a = hashIdentifier("Ana@Example.com ", SECRET);
    assert.equal(a, hashIdentifier("ana@example.com", SECRET));
    assert.ok(!a!.includes("ana"));
  });

  it("gives different people different fingerprints", () => {
    assert.notEqual(hashIdentifier("ana@example.com", SECRET), hashIdentifier("bob@example.com", SECRET));
  });

  it("depends on the secret (so the log alone can't be reversed by guessing emails or IPs)", () => {
    assert.notEqual(hashIdentifier("1.2.3.4", "one"), hashIdentifier("1.2.3.4", "two"));
  });

  it("gives no fingerprint without a value or without a secret", () => {
    for (const value of ["", "   ", null, undefined]) assert.equal(hashIdentifier(value, SECRET), null, JSON.stringify(value));
    for (const secret of ["", null, undefined]) assert.equal(hashIdentifier("a@b.c", secret), null, JSON.stringify(secret));
  });
});

describe("sanitizeDetails: which values are kept", () => {
  it("keeps text, numbers, true/false and null, and drops objects and lists", () => {
    const out = sanitizeDetails({ status: 429, code: "PGRST202", ok: false, nothing: null, nested: { a: 1 }, list: [1, 2], fn: () => 1 });
    assert.deepEqual(out, { status: 429, code: "PGRST202", ok: false, nothing: null });
  });

  it("turns a number that isn't finite into null", () => {
    assert.deepEqual(sanitizeDetails({ a: Number.NaN, b: Number.POSITIVE_INFINITY, c: 0 }), { a: null, b: null, c: 0 });
  });

  it("cuts text to MAX_DETAIL_STRING characters, and leaves text of exactly that length alone", () => {
    assert.equal(MAX_DETAIL_STRING, 200);
    assert.equal((sanitizeDetails({ s: "x".repeat(200) }).s as string).length, 200);
    assert.equal((sanitizeDetails({ s: "x".repeat(201) }).s as string).length, 200);
    assert.equal((sanitizeDetails({ s: "x".repeat(5000) }).s as string).length, 200);
  });

  it("keeps at most MAX_DETAIL_KEYS keys: exactly that many survive, and the first ones win", () => {
    assert.equal(MAX_DETAIL_KEYS, 12);
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, i]));
    assert.deepEqual(Object.keys(sanitizeDetails(many)), Array.from({ length: 12 }, (_, i) => `k${i}`));
    const exactly = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i}`, i]));
    assert.equal(Object.keys(sanitizeDetails(exactly)).length, 12);
  });

  it("dropped keys don't use up the key allowance", () => {
    const details: Record<string, unknown> = { password: "x", token: "y", email: "z", ip: "w", secret: "v" };
    for (let i = 0; i < 12; i++) details[`k${i}`] = i;
    assert.equal(Object.keys(sanitizeDetails(details)).length, 12);
  });

  it("returns an empty object for missing or non-object details", () => {
    for (const details of [null, undefined, "text", 42] as unknown[]) {
      assert.deepEqual(sanitizeDetails(details as Record<string, unknown>), {}, String(details));
    }
  });
});

describe("sanitizeDetails: which keys are dropped", () => {
  // The words that must never appear as a key (see FORBIDDEN_KEY_WORDS in security-log.ts).
  const forbiddenWords = [
    "password", "passwd", "token", "secret", "cookie", "authorization", "apikey", "key",
    "email", "ip", "otp", "seeking", "matches", "reviewer", "review", "company",
  ];
  const capitalised = (w: string) => w[0].toUpperCase() + w.slice(1);

  it("drops each forbidden word however it is spelled: plain, capitals, snake_case, camelCase", () => {
    for (const word of forbiddenWords) {
      const spellings = [word, word.toUpperCase(), capitalised(word), `user_${word}`, `user${capitalised(word)}`, `${word}_value`, `${word}Value`];
      for (const key of spellings) {
        assert.deepEqual(sanitizeDetails({ [key]: "private" }), {}, `"${key}" must be dropped`);
      }
    }
  });

  it("drops the private fields named in the privacy rules", () => {
    const out = sanitizeDetails({
      is_job_seeking: true,
      open_to_matches: true,
      reviewer_id: USER,
      company_id: USER,
      accessToken: "t",
      API_KEY: "k",
      status: 403,
    });
    assert.deepEqual(out, { status: 403 });
  });

  it("drops a key that is spelled out letter by letter with separators (p_a_s_s_w_o_r_d)", () => {
    assert.deepEqual(sanitizeDetails({ p_a_s_s_w_o_r_d: "x", k_e_y: "y" }), {});
  });

  it("keeps the ordinary keys the app really logs (the filter must not be overbroad)", () => {
    const keys = ["status", "code", "reason", "limit", "paused", "bytes", "declaredType", "turns", "decision", "count", "changed"];
    const out = sanitizeDetails(Object.fromEntries(keys.map((k) => [k, 1])));
    assert.deepEqual(Object.keys(out), keys);
  });

  it("keeps the keys the site chatbot logs: how many rounds it took and which tools ran (names only)", () => {
    // Separate from the list above because the filter keeps at most 12 keys in total.
    assert.deepEqual(sanitizeDetails({ rounds: 2, tools: "search_companies,get_company", history: 12 }), {
      rounds: 2,
      tools: "search_companies,get_company",
      history: 12,
    });
  });

  it("matches whole words only, so 'monkey' and 'ipad' are fine", () => {
    assert.deepEqual(Object.keys(sanitizeDetails({ monkey: 1, ipad: 2, reviewed: 3 })), ["monkey", "ipad", "reviewed"]);
  });

  it("drops keys that aren't plain identifiers (this is checked BEFORE the word filter, so 'api-key' goes this way)", () => {
    const longKey = "a".repeat(41);
    const stillOk = "a".repeat(40);
    const out = sanitizeDetails({ "api-key": 1, "has space": 1, "1starts": 1, "": 1, "ünï": 1, [longKey]: 1, [stillOk]: 1, fine: 1 });
    assert.deepEqual(Object.keys(out), [stillOk, "fine"]);
  });
});

describe("buildEventRecord", () => {
  it("hashes email and IP and never stores them raw", () => {
    const rec = buildEventRecord(
      { type: "auth.signin_failed", email: "ana@example.com", ip: "203.0.113.9", details: { code: "invalid_credentials" } },
      production,
    );
    assert.equal(rec.email_hash, "37793c34fcf781813a1db62b9a30caca");
    assert.equal(rec.ip_hash, "798b71bf003687cf7f3108a1d7c4a71b");
    assert.deepEqual(rec.details, { code: "invalid_credentials" });
    const line = formatLogLine(rec);
    assert.ok(!line.includes("ana@example.com"), "the email must not be in the log line");
    assert.ok(!line.includes("203.0.113.9"), "the IP must not be in the log line");
  });

  it("stores no fingerprints at all when there is no secret (production without SECURITY_LOG_SECRET)", () => {
    const rec = buildEventRecord({ type: "auth.signin_failed", email: "ana@example.com", ip: "203.0.113.9" }, { ...production, secret: null });
    assert.equal(rec.email_hash, null);
    assert.equal(rec.ip_hash, null);
  });

  it("fills in the type, the environment, the time and the default severity", () => {
    const rec = buildEventRecord({ type: "auth.signin_failed" }, production);
    assert.equal(rec.event_type, "auth.signin_failed");
    assert.equal(rec.severity, "warn");
    assert.equal(rec.environment, "production");
    assert.equal(rec.created_at, "2026-12-07T12:00:00.000Z");
  });

  it("lets the caller override the severity for one event", () => {
    assert.equal(buildEventRecord({ type: "external.failed", severity: "error" }, production).severity, "error");
  });

  it("review events record only WHO acted: never the company, the subject or any details", () => {
    for (const type of ["review.created", "review.updated", "review.deleted"] as const) {
      const rec = buildEventRecord({ type, actorId: USER, subject: "/p/nvidia", details: { status: 1, headline: "Great" } }, production);
      assert.equal(rec.actor_id, USER, type);
      assert.equal(rec.subject, null, type);
      assert.deepEqual(rec.details, {}, type);
    }
  });

  it("comment events are logged with the actor (admins may know who is behind an alias) and only the details given", () => {
    const rec = buildEventRecord({ type: "comment.created", actorId: USER, details: { anonymous: true } }, production);
    assert.equal(rec.actor_id, USER);
    assert.equal(rec.severity, "info");
    assert.deepEqual(rec.details, { anonymous: true });
    for (const type of ["comment.created", "comment.deleted", "comment.reported"] as const) {
      assert.equal(SECURITY_EVENT_TYPES[type], "info", type);
    }
  });

  it("perk events are info and keep only the actor (never which perk)", () => {
    for (const type of ["perk.added", "perk.removed"] as const) {
      assert.equal(SECURITY_EVENT_TYPES[type], "info", type);
    }
    const rec = buildEventRecord({ type: "perk.added", actorId: USER }, production);
    assert.equal(rec.actor_id, USER);
    assert.equal(rec.severity, "info");
    assert.deepEqual(rec.details, {});
  });

  it("pitch deck events are info and keep only the actor and a count or category (never a brief or any slide text)", () => {
    for (const type of ["pitch.generated", "pitch.blocked", "pitch.regenerated"] as const) assert.equal(SECURITY_EVENT_TYPES[type], "info", type);
    const made = buildEventRecord({ type: "pitch.generated", actorId: USER, details: { slides: 6 } }, production);
    assert.equal(made.actor_id, USER);
    assert.deepEqual(made.details, { slides: 6 });
    const blocked = buildEventRecord({ type: "pitch.blocked", actorId: USER, details: { category: "markup" } }, production);
    assert.deepEqual(blocked.details, { category: "markup" });
    const again = buildEventRecord({ type: "pitch.regenerated", actorId: USER }, production);
    assert.equal(again.actor_id, USER);
    assert.deepEqual(again.details, {});
  });

  it("social calendar events are info and keep only the actor and counts or a category (never the brief, report or any post)", () => {
    for (const type of ["social_calendar.generated", "social_calendar.blocked"] as const) assert.equal(SECURITY_EVENT_TYPES[type], "info", type);
    const made = buildEventRecord({ type: "social_calendar.generated", actorId: USER, details: { posts: 52, trends: 5 } }, production);
    assert.equal(made.actor_id, USER);
    assert.deepEqual(made.details, { posts: 52, trends: 5 });
    const blocked = buildEventRecord({ type: "social_calendar.blocked", actorId: USER, details: { category: "markup" } }, production);
    assert.deepEqual(blocked.details, { category: "markup" });
  });

  it("the Figma import event is info and keeps only the actor and counts (a token-named detail is dropped)", () => {
    assert.equal(SECURITY_EVENT_TYPES["design_tools.figma_imported"], "info");
    const made = buildEventRecord(
      { type: "design_tools.figma_imported", actorId: USER, details: { tokens: 12, skipped: 2, calls: 2, token: "figd_should-never-be-kept" } },
      production,
    );
    assert.equal(made.actor_id, USER);
    assert.deepEqual(made.details, { tokens: 12, skipped: 2, calls: 2 });
  });

  it("the New members opt-in (0065) is info and keeps only the actor and the on / off value", () => {
    assert.equal(SECURITY_EVENT_TYPES["spotlight.setting"], "info");
    const rec = buildEventRecord({ type: "spotlight.setting", actorId: USER, details: { on: true } }, production);
    assert.equal(rec.actor_id, USER);
    assert.deepEqual(rec.details, { on: true });
  });

  it("ad generator and saved-kit events are info and keep only the actor and a count or category (never a brief, copy or kit text)", () => {
    for (const type of ["ad.generated", "ad.blocked", "brand_kit.saved", "brand_kit.deleted", "workboard.created"] as const) {
      assert.equal(SECURITY_EVENT_TYPES[type], "info", type);
    }
    const saved = buildEventRecord({ type: "brand_kit.saved", actorId: USER }, production);
    assert.equal(saved.actor_id, USER);
    assert.deepEqual(saved.details, {});
    const made = buildEventRecord({ type: "ad.generated", actorId: USER, details: { variants: 3 } }, production);
    assert.deepEqual(made.details, { variants: 3 });
    const blocked = buildEventRecord({ type: "ad.blocked", actorId: USER, details: { category: "profanity" } }, production);
    assert.deepEqual(blocked.details, { category: "profanity" });
  });

  it("board events are info, keep the actor and only the details given (never a title, text or alias)", () => {
    for (const type of ["board.thread_created", "board.post_created", "board.post_archived"] as const) {
      assert.equal(SECURITY_EVENT_TYPES[type], "info", type);
    }
    const rec = buildEventRecord({ type: "board.post_created", actorId: USER, details: { anonymous: true, category: "collabs" } }, production);
    assert.equal(rec.actor_id, USER);
    assert.deepEqual(rec.details, { anonymous: true, category: "collabs" });
  });

  it("signup events are info and keep the actor only (never the event or who else signed up)", () => {
    for (const type of ["signup.created", "signup.cancelled", "signup.closed_changed"] as const) {
      assert.equal(SECURITY_EVENT_TYPES[type], "info", type);
    }
    const rec = buildEventRecord({ type: "signup.created", actorId: USER, details: { kind: "workshop" } }, production);
    assert.equal(rec.actor_id, USER);
    assert.deepEqual(rec.details, { kind: "workshop" });
  });

  it("calendar events are info and keep the actor and only the details given", () => {
    for (const type of ["calendar.event_created", "calendar.event_archived"] as const) {
      assert.equal(SECURITY_EVENT_TYPES[type], "info", type);
    }
    const rec = buildEventRecord({ type: "calendar.event_created", actorId: USER, details: { type: "workshop" } }, production);
    assert.equal(rec.actor_id, USER);
    assert.deepEqual(rec.details, { type: "workshop" });
  });

  it("report and admin events are info and keep only the details given (never text, notes or ids)", () => {
    for (const type of ["board.post_reported", "admin.reports_resolved", "admin.account_disabled", "admin.account_enabled", "moderation.email_sent", "board.post_blocked", "admin.language_flag_resolved", "board.chat_sent", "board.chat_reported", "admin.chat_reports_resolved", "admin.blocked_term_added", "admin.blocked_term_switched", "admin.blocked_term_deleted", "contact.received", "admin.contact_updated"] as const) {
      assert.equal(SECURITY_EVENT_TYPES[type], "info", type);
    }
    const rec = buildEventRecord({ type: "admin.reports_resolved", actorId: USER, details: { action: "hide_post" } }, production);
    assert.equal(rec.actor_id, USER);
    assert.deepEqual(rec.details, { action: "hide_post" });
  });

  it("contact-form events: received is info, rate-limited is a warning, and the fingerprints replace the raw email and IP", () => {
    assert.equal(SECURITY_EVENT_TYPES["contact.received"], "info");
    assert.equal(SECURITY_EVENT_TYPES["contact.rate_limited"], "warn");
    assert.equal(SECURITY_EVENT_TYPES["admin.contact_updated"], "info");
    // A signed-out visitor: no actor. The email and IP are fingerprinted, never stored raw.
    const rec = buildEventRecord({ type: "contact.received", email: "Ada@Example.com", ip: "203.0.113.9", details: { topic: "feedback" } }, production);
    assert.equal(rec.actor_id, null);
    assert.deepEqual(rec.details, { topic: "feedback" });
    const text = JSON.stringify(rec);
    assert.ok(!text.includes("ada@example.com") && !text.includes("203.0.113.9"), "the raw email or IP leaked");
    // Even if a caller passes the message by mistake, a key that looks private is dropped (email, name-like keys are not special, message text must never be passed: see contact-actions.ts).
    const bad = buildEventRecord({ type: "contact.received", details: { topic: "question", email: "x@y.com" } }, production);
    assert.deepEqual(bad.details, { topic: "question" });
  });

  it("bug report events: security_flagged and rate_limited warn, details keep only the words given", () => {
    assert.equal(SECURITY_EVENT_TYPES["bug_report.created"], "info");
    assert.equal(SECURITY_EVENT_TYPES["bug_report.security_flagged"], "warn");
    assert.equal(SECURITY_EVENT_TYPES["bug_report.rate_limited"], "warn");
    assert.equal(SECURITY_EVENT_TYPES["admin.bug_report_updated"], "info");
    const rec = buildEventRecord({ type: "bug_report.created", actorId: USER, details: { severity: "blocked", security: false } }, production);
    assert.equal(rec.actor_id, USER);
    assert.deepEqual(rec.details, { severity: "blocked", security: false });
  });

  it("chat events: the rate-limit one is a warning, details keep only the room word and the anonymous flag", () => {
    assert.equal(SECURITY_EVENT_TYPES["board.chat_rate_limited"], "warn");
    const rec = buildEventRecord({ type: "board.chat_sent", actorId: USER, details: { anonymous: true, category: "venting" } }, production);
    assert.deepEqual(rec.details, { anonymous: true, category: "venting" });
  });

  it("barter events are all info level (the database writes them) and keep only the small facts given", () => {
    for (const t of ["barter.opted_in", "barter.opted_out", "barter.searched", "barter.swiped", "barter.matched", "barter.message_sent"] as const) {
      assert.equal(SECURITY_EVENT_TYPES[t], "info", t);
    }
    const rec = buildEventRecord({ type: "barter.searched", actorId: USER, details: { count: 4, radius: 25 } }, production);
    assert.deepEqual(rec.details, { count: 4, radius: 25 });
  });

  it("the name-check event is info level, has no subject, and keeps only the counts it is given", () => {
    assert.equal(SECURITY_EVENT_TYPES["namecheck.run"], "info");
    const rec = buildEventRecord({ type: "namecheck.run", actorId: USER, details: { incomplete: 1, findings: 2 } }, production);
    assert.equal(rec.actor_id, USER);
    assert.equal(rec.subject, null);
    assert.deepEqual(rec.details, { incomplete: 1, findings: 2 });
  });

  it("board budgets belong to an account, so a refusal is logged with the actor", () => {
    for (const family of ["board-thread", "board-post", "board-report", "admin-action", "watch-change", "watch-note", "signup-change", "signup-organizer", "event-create", "event-reminder", "perk-change", "creative-generate", "ad-generate", "pitch-generate", "pitch-regenerate", "name-check", "social-calendar", "figma-import", "brand-kit-write", "bug-report", "workboard-write"]) {
      assert.equal(describeBudgetKey(`${family}:${USER}`).accountId, USER, family);
    }
  });

  it("other events do keep their subject and details", () => {
    const rec = buildEventRecord({ type: "access.denied", actorId: USER, subject: "/jobs/1", details: { status: 403 } }, production);
    assert.equal(rec.subject, "/jobs/1");
    assert.deepEqual(rec.details, { status: 403 });
  });

  it("drops an actor id that isn't a uuid, and lower-cases one that is", () => {
    assert.equal(buildEventRecord({ type: "access.denied", actorId: "not-a-uuid" }, production).actor_id, null);
    assert.equal(buildEventRecord({ type: "access.denied", actorId: USER.toUpperCase() }, production).actor_id, USER);
    assert.equal(buildEventRecord({ type: "access.denied", actorId: null }, production).actor_id, null);
  });

  it("cuts a long subject to MAX_SUBJECT_LENGTH (the limit the database CHECK enforces)", () => {
    assert.equal(MAX_SUBJECT_LENGTH, 200);
    assert.equal(buildEventRecord({ type: "access.denied", subject: "s".repeat(200) }, production).subject!.length, 200);
    assert.equal(buildEventRecord({ type: "access.denied", subject: "s".repeat(300) }, production).subject!.length, 200);
  });
});

describe("buildEventRecord: sign-in code events", () => {
  it("records only the email's fingerprint, never the address (so 'N failures for one email' can be counted)", () => {
    const rec = buildEventRecord({ type: "auth.otp_failed", email: "ana@example.com", ip: "203.0.113.9", details: { step: "verify" } }, production);
    assert.equal(rec.email_hash, "37793c34fcf781813a1db62b9a30caca"); // the same fingerprint as for a failed password sign-in
    assert.deepEqual(rec.details, { step: "verify" });
    assert.ok(!formatLogLine(rec).includes("ana@example.com"), "the email must not be in the log line");
  });

  it("a code or one-time password in the details is dropped, whatever the key is called", () => {
    const rec = buildEventRecord(
      { type: "auth.otp_failed", details: { otp: "123456", otp_code: "123456", otpToken: "1", OTP: "1", step: "verify", code: "otp_expired" } },
      production,
    );
    // `code` alone stays: it is the error CODE Supabase returns (e.g. "otp_expired"), which the other auth events log too.
    assert.deepEqual(rec.details, { step: "verify", code: "otp_expired" });
  });
});

describe("the event types", () => {
  it("each has the area.what shape the database CHECK expects", () => {
    for (const type of Object.keys(SECURITY_EVENT_TYPES)) assert.match(type, /^[a-z_]+\.[a-z_]+$/, type);
  });

  it("have default severities: only these raise alerts (warn and error), everything else is for reconstruction", () => {
    const bySeverity = (severity: string) =>
      (Object.keys(SECURITY_EVENT_TYPES) as SecurityEventType[]).filter((t) => SECURITY_EVENT_TYPES[t] === severity).sort();
    assert.deepEqual(bySeverity("warn"), [
      "access.denied",
      "auth.otp_failed",
      "auth.otp_rate_limited",
      "auth.signin_failed",
      "auth.signin_rate_limited",
      "auth.signup_rate_limited",
      "billing.fee_rejected",
      "board.chat_rate_limited",
      "budget.shared_exhausted",
      "bug_report.rate_limited",
      "bug_report.security_flagged",
      "contact.rate_limited",
      "external.failed",
      "upload.rejected",
    ]);
    assert.deepEqual(bySeverity("error"), ["app.error"]);
    // The site chatbot's events are for reconstruction only (info): they carry counts and tool names.
    assert.equal(SECURITY_EVENT_TYPES["chat.message"], "info");
    assert.equal(SECURITY_EVENT_TYPES["chat.cleared"], "info");
    // 14 warn types (the list above) + 1 error type are not info.
    assert.equal(bySeverity("info").length, Object.keys(SECURITY_EVENT_TYPES).length - 15);
  });
});

describe("formatLogLine", () => {
  it("is ONE line of JSON starting with msg 'security_event', even when a detail contains line breaks", () => {
    const rec = buildEventRecord({ type: "app.error", details: { message: "first line\nsecond line" } }, production);
    const line = formatLogLine(rec);
    assert.ok(!line.includes("\n"), "a log line must not contain a raw line break");
    const parsed = JSON.parse(line);
    assert.equal(parsed.msg, "security_event");
    assert.equal(parsed.event_type, "app.error");
    assert.equal(parsed.details.message, "first line\nsecond line");
  });
});

describe("currentEnvironment", () => {
  it("uses the override first, then NODE_ENV, and otherwise development", () => {
    assert.equal(currentEnvironment("production"), "production");
    assert.equal(currentEnvironment("production", "test"), "test");
    assert.equal(currentEnvironment("test"), "test");
    assert.equal(currentEnvironment(undefined), "development");
    assert.equal(currentEnvironment("staging"), "development");
  });

  it("is case-insensitive, and an empty override falls through to NODE_ENV", () => {
    assert.equal(currentEnvironment("PRODUCTION"), "production");
    assert.equal(currentEnvironment("production", ""), "production");
  });
});

describe("describeBudgetKey", () => {
  it("a shared budget has just a family, and no account", () => {
    assert.deepEqual(describeBudgetKey("fec-requests"), { family: "fec-requests", shared: true, accountId: null });
  });

  it("knows every real shared budget as shared and every real per-account budget as the account's (so a new budget can't be forgotten)", () => {
    for (const spec of Object.values(SHARED_BUDGETS)) {
      assert.deepEqual(describeBudgetKey(spec.key), { family: spec.key, shared: true, accountId: null }, spec.key);
    }
    for (const [name, make] of Object.entries(perAccountBudget)) {
      const described = describeBudgetKey(make(USER).key);
      assert.equal(described.shared, false, name);
      assert.equal(described.accountId, USER, `${name}: the log should be able to say whose budget ran out`);
    }
  });

  it("an account id that isn't a uuid is not reported", () => {
    assert.equal(describeBudgetKey("unsplash:not-a-uuid").accountId, null);
  });

  it("sign-in and sign-up keys contain an IP and an email fingerprint: only the family survives", () => {
    const ip = "203.0.113.9";
    const specs = [...signInBudgets("ana@example.com", ip), ...signUpBudgets("ana@example.com", ip)];
    for (const spec of specs) {
      const described = JSON.stringify(describeBudgetKey(spec.key));
      assert.ok(!described.includes(ip), `${spec.key}: the IP leaked`);
      assert.ok(!described.includes(emailKey("ana@example.com")), `${spec.key}: the email fingerprint leaked`);
      assert.deepEqual(JSON.parse(described).accountId, null);
    }
    assert.deepEqual(describeBudgetKey("signin:ip-email:abc123:203.0.113.9"), { family: "signin", shared: false, accountId: null });
  });
});

describe("describeBudgetKey: contact form budgets", () => {
  it("contact-send keys hold an email fingerprint and an IP: only the family survives, and it is an 'auth' family the action logs itself", () => {
    const ip = "203.0.113.9";
    const specs = contactBudgets("ana@example.com", ip);
    assert.equal(specs.length, 2); // per email + per IP
    for (const spec of specs) {
      const described = JSON.stringify(describeBudgetKey(spec.key));
      assert.ok(!described.includes(ip), `${spec.key}: the IP leaked`);
      assert.ok(!described.includes(emailKey("ana@example.com")), `${spec.key}: the email fingerprint leaked`);
      assert.equal(describeBudgetKey(spec.key).family, "contact-send");
    }
  });

  it("the whole-app contact budget is NOT an auth family: its refusal is logged centrally as budget.shared_exhausted", () => {
    const described = describeBudgetKey(SHARED_BUDGETS.contactMessages.key);
    assert.equal(described.shared, true);
    assert.equal(AUTH_BUDGET_FAMILIES.has(described.family), false);
  });
});

describe("describeBudgetKey: sign-in code budgets", () => {
  it("otp keys contain an email fingerprint and an IP: only the family survives, and they are 'auth' families the actions log themselves", () => {
    const ip = "203.0.113.9";
    const specs = [...otpSendBudgets("ana@example.com", ip), ...otpVerifyBudgets("ana@example.com", ip)];
    assert.equal(specs.length, 4); // 2 send + 2 verify
    for (const spec of specs) {
      const described = JSON.stringify(describeBudgetKey(spec.key));
      assert.ok(!described.includes(ip), `${spec.key}: the IP leaked`);
      assert.ok(!described.includes(emailKey("ana@example.com")), `${spec.key}: the email fingerprint leaked`);
      assert.ok(AUTH_BUDGET_FAMILIES.has(describeBudgetKey(spec.key).family), `${spec.key} should be an AUTH_BUDGET_FAMILY`);
    }
  });

  it("AUTH_BUDGET_FAMILIES lists exactly the families whose refusals actions.ts logs itself", () => {
    assert.deepEqual([...AUTH_BUDGET_FAMILIES].sort(), ["contact-send", "otp-send", "otp-verify", "signin", "signup"]);
    // The budgets nobody else logs must NOT be skipped, or their refusals would vanish from the log.
    for (const spec of Object.values(SHARED_BUDGETS)) assert.ok(!AUTH_BUDGET_FAMILIES.has(spec.key), spec.key);
    for (const make of Object.values(perAccountBudget)) assert.ok(!AUTH_BUDGET_FAMILIES.has(describeBudgetKey(make(USER).key).family));
  });
});

describe("pathOnly", () => {
  it("drops the query string and fragment", () => {
    assert.equal(pathOnly("https://x.test/login?error=Account%20locked#top"), "/login");
    assert.equal(pathOnly("/p/nvidia?tab=1"), "/p/nvidia");
  });

  it("missing, empty or malformed URLs give null instead of throwing (it runs inside the error logger)", () => {
    for (const url of [null, undefined, "", "http://[bad-ipv6", "http://"]) assert.equal(pathOnly(url), null, String(url));
  });

  it("keeps only the path, cut to the 200-character limit the database enforces", () => {
    assert.equal(pathOnly("#just-a-fragment"), "/"); // nothing but a fragment is the root path
    const long = pathOnly(`/${"a".repeat(500)}?token=secret`)!;
    assert.equal(long.length, 200);
    assert.ok(!long.includes("token"));
  });
});
