// Tests for src/lib/security-log.ts: fingerprints, the privacy filters on what an event may
// contain, and the small helpers used by call sites. Run with `npm test`.
//
// Most of these tests are about what must NOT end up in the log. That's the point: a security
// log that leaks emails, IPs, passwords or who wrote which review would itself be a breach.
import test from "node:test";
import assert from "node:assert/strict";
import {
  SECURITY_EVENT_TYPES,
  buildEventRecord,
  currentEnvironment,
  describeBudgetKey,
  formatLogLine,
  hashIdentifier,
  pathOnly,
  sanitizeDetails,
} from "./security-log.ts";

const SECRET = "test-secret";
const USER = "5eed0000-0000-4000-9000-000000000001";
const NOW = new Date("2026-12-07T12:00:00Z");

test("fingerprints are stable, ignore case/spaces, and don't contain the input", () => {
  const a = hashIdentifier("Ana@Example.com ", SECRET);
  const b = hashIdentifier("ana@example.com", SECRET);
  assert.equal(a, b);
  assert.match(a!, /^[0-9a-f]{32}$/);
  assert.ok(!a!.includes("ana"));
  assert.notEqual(a, hashIdentifier("bob@example.com", SECRET));
});

test("fingerprints depend on the secret (so the log alone can't be reversed by guessing)", () => {
  assert.notEqual(hashIdentifier("1.2.3.4", "one"), hashIdentifier("1.2.3.4", "two"));
});

test("no fingerprint without a value or without a secret", () => {
  assert.equal(hashIdentifier("", SECRET), null);
  assert.equal(hashIdentifier(null, SECRET), null);
  assert.equal(hashIdentifier("a@b.c", ""), null);
  assert.equal(hashIdentifier("a@b.c", undefined), null);
});

test("details keep only short plain values", () => {
  const out = sanitizeDetails({
    status: 429,
    code: "PGRST202",
    ok: false,
    nothing: null,
    long: "x".repeat(500),
    nested: { a: 1 },
    list: [1, 2],
    notANumber: Number.NaN,
  });
  assert.deepEqual(Object.keys(out).sort(), ["code", "long", "notANumber", "nothing", "ok", "status"]);
  assert.equal((out.long as string).length, 200);
  assert.equal(out.notANumber, null);
});

test("details drop secret and private keys, however they are spelled", () => {
  const out = sanitizeDetails({
    password: "hunter2",
    userPassword: "hunter2",
    access_token: "t",
    apiKey: "k",
    "api-key": "k",
    email: "a@b.c",
    ip: "1.2.3.4",
    is_job_seeking: true,
    open_to_matches: true,
    reviewer_id: USER,
    company_id: USER,
    status: 403,
  });
  assert.deepEqual(out, { status: 403 });
});

test("details stop after a dozen keys", () => {
  const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, i]));
  // "k0".."k29" are fine names but only the first 12 are kept.
  assert.equal(Object.keys(sanitizeDetails(many)).length, 12);
});

test("an event record hashes email and IP and never stores them raw", () => {
  const rec = buildEventRecord(
    { type: "auth.signin_failed", email: "ana@example.com", ip: "203.0.113.9", details: { code: "invalid_credentials" } },
    { environment: "production", secret: SECRET, now: NOW },
  );
  assert.equal(rec.event_type, "auth.signin_failed");
  assert.equal(rec.severity, "warn"); // the default for this type
  assert.equal(rec.environment, "production");
  assert.equal(rec.created_at, "2026-12-07T12:00:00.000Z");
  assert.equal(rec.email_hash, hashIdentifier("ana@example.com", SECRET));
  assert.equal(rec.ip_hash, hashIdentifier("203.0.113.9", SECRET));
  const line = formatLogLine(rec);
  assert.ok(!line.includes("ana@example.com"));
  assert.ok(!line.includes("203.0.113.9"));
  assert.equal(JSON.parse(line).msg, "security_event");
});

test("review events never record which company or review", () => {
  const rec = buildEventRecord(
    { type: "review.created", actorId: USER, subject: "/p/nvidia", details: { status: 1, headline: "Great" } },
    { environment: "development", secret: SECRET, now: NOW },
  );
  assert.equal(rec.actor_id, USER);
  assert.equal(rec.subject, null);
  assert.deepEqual(rec.details, {});
});

test("an actor id that isn't a uuid is dropped, a long subject is cut", () => {
  const rec = buildEventRecord(
    { type: "access.denied", actorId: "not-a-uuid", subject: "s".repeat(300) },
    { environment: "development", secret: SECRET, now: NOW },
  );
  assert.equal(rec.actor_id, null);
  assert.equal(rec.subject!.length, 200);
});

test("severity can be overridden per event", () => {
  const rec = buildEventRecord(
    { type: "external.failed", severity: "error" },
    { environment: "development", secret: SECRET, now: NOW },
  );
  assert.equal(rec.severity, "error");
});

test("every event type has the area.what shape the database CHECK expects", () => {
  for (const type of Object.keys(SECURITY_EVENT_TYPES)) {
    assert.match(type, /^[a-z_]+\.[a-z_]+$/, type);
  }
});

test("environment comes from the override, then NODE_ENV, else development", () => {
  assert.equal(currentEnvironment("production"), "production");
  assert.equal(currentEnvironment("production", "test"), "test");
  assert.equal(currentEnvironment(undefined), "development");
  assert.equal(currentEnvironment("staging"), "development");
});

test("budget keys are described without their private parts", () => {
  assert.deepEqual(describeBudgetKey("fec-requests"), { family: "fec-requests", shared: true, accountId: null });
  assert.deepEqual(describeBudgetKey(`company-settings:${USER}`), {
    family: "company-settings",
    shared: false,
    accountId: USER,
  });
  // The screening assistant's per-person budget is attributed to the account too.
  assert.equal(describeBudgetKey(`screening:${USER}`).accountId, USER);
  // Sign-in keys contain an IP address and an email fingerprint: only the family survives.
  const signin = describeBudgetKey("signin:ip-email:abc123:203.0.113.9");
  assert.deepEqual(signin, { family: "signin", shared: false, accountId: null });
});

test("pathOnly drops the query string and fragment", () => {
  assert.equal(pathOnly("https://x.test/login?error=Account%20locked#top"), "/login");
  assert.equal(pathOnly("/p/nvidia?tab=1"), "/p/nvidia");
  assert.equal(pathOnly(null), null);
});

test("pathOnly: missing, empty or malformed URLs give null instead of throwing", () => {
  // It runs inside the error logger; a crash there would hide the original error.
  assert.equal(pathOnly(undefined), null);
  assert.equal(pathOnly(""), null);
  assert.equal(pathOnly("http://[bad-ipv6"), null); // new URL() throws on this
  assert.equal(pathOnly("http://"), null);
});

test("pathOnly: keeps only the path, cut to the 200-character limit the database enforces", () => {
  assert.equal(pathOnly("#just-a-fragment"), "/"); // nothing but a fragment is the root path
  const long = pathOnly(`/${"a".repeat(500)}?token=secret`)!;
  assert.equal(long.length, 200);
  assert.ok(!long.includes("token"));
});
