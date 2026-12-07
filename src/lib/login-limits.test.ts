// Tests for src/lib/login-limits.ts: reading the visitor's IP, fingerprinting emails, and
// the sign-in / sign-up budgets. Run with `npm test`.
import test from "node:test";
import assert from "node:assert/strict";
import { clientIp, emailKey, signInBudgets, signUpBudgets } from "./login-limits.ts";
import { MemoryBudget, type BudgetSpec } from "./api-limits.ts";

test("clientIp takes the first address of X-Forwarded-For", () => {
  assert.equal(clientIp("203.0.113.7", null), "203.0.113.7");
  assert.equal(clientIp("203.0.113.7, 10.0.0.1, 10.0.0.2", null), "203.0.113.7");
  assert.equal(clientIp("  203.0.113.7  ", null), "203.0.113.7");
});

test("clientIp falls back to X-Real-IP and understands IPv6", () => {
  assert.equal(clientIp(null, "198.51.100.4"), "198.51.100.4");
  assert.equal(clientIp("", "198.51.100.4"), "198.51.100.4");
  assert.equal(clientIp("2001:DB8::1", null), "2001:db8::1");
  assert.equal(clientIp("::ffff:192.0.2.1", null), "::ffff:192.0.2.1");
});

test("clientIp ignores anything that isn't an IP address (it goes into a database key)", () => {
  assert.equal(clientIp(null, null), null);
  assert.equal(clientIp("", ""), null);
  assert.equal(clientIp("not-an-ip", null), null);
  assert.equal(clientIp("999.1.1.1", null), null);
  assert.equal(clientIp("1.2.3", null), null);
  assert.equal(clientIp("1.2.3.4; drop table api_budgets", null), null);
  assert.equal(clientIp("a".repeat(200), null), null);
  assert.equal(clientIp("abc", null), null); // hex-looking, but no colons: not IPv6
});

test("emailKey ignores case and surrounding spaces, and never contains the email", () => {
  assert.equal(emailKey("Ada@Example.com"), emailKey("  ada@example.com "));
  assert.notEqual(emailKey("ada@example.com"), emailKey("grace@example.com"));
  const key = emailKey("ada@example.com");
  assert.match(key, /^[0-9a-f]{32}$/);
  assert.ok(!key.includes("ada"));
  // A huge input still gives a short key.
  assert.equal(emailKey("x".repeat(100_000)).length, 32);
});

test("sign-in has a limit per account+IP, per account, and per IP", () => {
  const specs = signInBudgets("ada@example.com", "203.0.113.7");
  assert.equal(specs.length, 3);
  assert.equal(new Set(specs.map((s) => s.key)).size, 3);
  // The email never appears in a key; the IP does (so one IP can't block another).
  assert.ok(specs.every((s) => !s.key.includes("ada@")));
  assert.ok(specs.some((s) => s.key.includes("203.0.113.7")));
});

test("without a known IP only the per-account limit applies", () => {
  const specs = signInBudgets("ada@example.com", null);
  assert.equal(specs.length, 1);
  assert.ok(specs[0].key.startsWith("signin:email:"));
  assert.deepEqual(signUpBudgets("ada@example.com", null).map((s) => s.key.split(":")[1]), ["email"]);
});

test("no email typed: only IP limits, and with no IP either there is nothing to count", () => {
  assert.equal(signInBudgets("   ", "203.0.113.7").length, 1);
  assert.equal(signInBudgets("", null).length, 0);
});

test("differently written emails share one budget, so capitals can't dodge the limit", () => {
  const a = signInBudgets("Ada@Example.com", null)[0].key;
  const b = signInBudgets("ada@example.com ", null)[0].key;
  assert.equal(a, b);
});

// Plays out the attacks against the real counter (the in-memory version, which follows the
// same rules as the database one).
function attempt(budget: MemoryBudget, specs: BudgetSpec[], now: number): boolean {
  for (const spec of specs) if (!budget.take(spec, 1, now)) return false;
  return true;
}

test("one visitor guessing one account is stopped after a few tries", () => {
  const b = new MemoryBudget();
  const specs = signInBudgets("ada@example.com", "203.0.113.7");
  let allowed = 0;
  for (let i = 0; i < 30; i++) if (attempt(b, specs, i * 1000)) allowed++;
  assert.equal(allowed, 8); // the per account+IP limit
});

test("guessing one account from many IPs is still stopped by the per-account limit", () => {
  const b = new MemoryBudget();
  let allowed = 0;
  // 100 attempts, each from a different IP (an attacker with many addresses or a faked header).
  for (let i = 0; i < 100; i++) {
    if (attempt(b, signInBudgets("ada@example.com", `203.0.113.${i}`), i * 1000)) allowed++;
  }
  assert.equal(allowed, 20); // the per-account limit, no matter how many IPs
});

test("trying many accounts from one IP is stopped by the per-IP limit", () => {
  const b = new MemoryBudget();
  let allowed = 0;
  for (let i = 0; i < 100; i++) {
    if (attempt(b, signInBudgets(`user${i}@example.com`, "203.0.113.7"), i * 1000)) allowed++;
  }
  assert.equal(allowed, 40);
});

test("a real person is not affected by someone else's guessing, and limits reset", () => {
  const b = new MemoryBudget();
  const attacker = signInBudgets("ada@example.com", "203.0.113.7");
  for (let i = 0; i < 30; i++) attempt(b, attacker, i * 1000);
  // Another visitor, another account: unaffected.
  assert.equal(attempt(b, signInBudgets("grace@example.com", "198.51.100.4"), 31_000), true);
  // After the 15-minute window the first visitor may try again (the hourly per-account
  // budget still has room: only 8 of its 20 were used).
  assert.equal(attempt(b, attacker, 16 * 60 * 1000), true);
});

test("sign-up is limited harder than sign-in", () => {
  const b = new MemoryBudget();
  let sameEmail = 0;
  for (let i = 0; i < 10; i++) if (attempt(b, signUpBudgets("ada@example.com", `203.0.113.${i}`), i * 1000)) sameEmail++;
  assert.equal(sameEmail, 3); // per email: 3 an hour

  const b2 = new MemoryBudget();
  let sameIp = 0;
  for (let i = 0; i < 30; i++) if (attempt(b2, signUpBudgets(`u${i}@example.com`, "203.0.113.7"), i * 1000)) sameIp++;
  assert.equal(sameIp, 10); // per IP: 10 an hour
});
