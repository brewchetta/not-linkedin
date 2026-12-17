// Tests for src/lib/login-limits.ts: reading the visitor's IP, fingerprinting emails, and the
// sign-in / sign-up budgets. Run with `npm test`.
//
// The "attack" tests at the bottom play real guessing patterns against the in-memory counter, using
// `takeAll` from api-limits.ts: the very same loop the server runs (api-budget.ts passes the
// database counter to it), not a copy written for the test, so they can't drift apart.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { clientIp, contactBudgets, emailKey, otpSendBudgets, otpVerifyBudgets, signInBudgets, signUpBudgets } from "./login-limits.ts";
import { normalizeOtpEmail } from "./otp.ts";
import { MemoryBudget, takeAll, type BudgetSpec } from "./api-limits.ts";

describe("clientIp", () => {
  it("takes the first address of X-Forwarded-For", () => {
    assert.equal(clientIp("203.0.113.7", null), "203.0.113.7");
    assert.equal(clientIp("203.0.113.7, 10.0.0.1, 10.0.0.2", null), "203.0.113.7");
    assert.equal(clientIp("  203.0.113.7  ", null), "203.0.113.7");
  });

  it("falls back to X-Real-IP when X-Forwarded-For is missing or empty", () => {
    assert.equal(clientIp(null, "198.51.100.4"), "198.51.100.4");
    assert.equal(clientIp("", "198.51.100.4"), "198.51.100.4");
    assert.equal(clientIp(", 203.0.113.9", "198.51.100.4"), "198.51.100.4"); // first entry empty
  });

  it("prefers X-Forwarded-For over X-Real-IP when both are valid", () => {
    assert.equal(clientIp("203.0.113.7", "198.51.100.4"), "203.0.113.7");
  });

  it("understands IPv6 (and lower-cases it, so one address has one key)", () => {
    assert.equal(clientIp("2001:DB8::1", null), "2001:db8::1");
    assert.equal(clientIp("::ffff:192.0.2.1", null), "::ffff:192.0.2.1");
    assert.equal(clientIp("::1", null), "::1"); // what a local dev server reports
  });

  it("accepts the edges of IPv4 (0 and 255) and rejects 256", () => {
    assert.equal(clientIp("0.0.0.0", null), "0.0.0.0");
    assert.equal(clientIp("255.255.255.255", null), "255.255.255.255");
    assert.equal(clientIp("256.1.1.1", null), null);
  });

  it("ignores anything that isn't an IP address (it goes into a database key)", () => {
    const bad: [value: string | null, why: string][] = [
      [null, "nothing at all"],
      ["", "empty"],
      ["not-an-ip", "words"],
      ["999.1.1.1", "an octet over 255"],
      ["1.2.3", "only three octets"],
      ["1.2.3.4.5", "five octets"],
      ["1.2.3.4; drop table api_budgets", "SQL after an address"],
      ["a".repeat(200), "far too long"],
      ["abc", "hex-looking, but no colons: not IPv6"],
      ["1:2", "only one colon"],
    ];
    for (const [value, why] of bad) assert.equal(clientIp(value, null), null, why);
    assert.equal(clientIp("", ""), null);
  });

  it("when the first X-Forwarded-For entry is garbage, it does not quietly use a later entry", () => {
    // Only the first entry (the visitor's, behind a trusted proxy) is ever considered.
    assert.equal(clientIp("garbage, 203.0.113.7", null), null);
  });
});

describe("emailKey", () => {
  it("ignores case and surrounding spaces", () => {
    assert.equal(emailKey("Ada@Example.com"), emailKey("  ada@example.com "));
  });

  it("gives different people different keys", () => {
    assert.notEqual(emailKey("ada@example.com"), emailKey("grace@example.com"));
  });

  it("is a 32-character hex fingerprint that doesn't contain the email", () => {
    const key = emailKey("ada@example.com");
    assert.match(key, /^[0-9a-f]{32}$/);
    assert.ok(!key.includes("example"));
  });

  it("stays short for a huge input", () => {
    assert.equal(emailKey("x".repeat(100_000)).length, 32);
  });
});

describe("signInBudgets", () => {
  it("has three limits: per account+IP (8 per 15 min), per account (20 per hour), per IP (40 per 15 min)", () => {
    const specs = signInBudgets("ada@example.com", "203.0.113.7");
    const who = emailKey("ada@example.com");
    assert.deepEqual(specs, [
      { key: `signin:ip-email:${who}:203.0.113.7`, limit: 8, windowSeconds: 900 },
      { key: `signin:email:${who}`, limit: 20, windowSeconds: 3600 },
      { key: "signin:ip:203.0.113.7", limit: 40, windowSeconds: 900 },
    ]);
  });

  it("never puts the email in a key (only its fingerprint), and keeps the IP so one IP can't block another", () => {
    const specs = signInBudgets("ada@example.com", "203.0.113.7");
    assert.ok(specs.every((s) => !s.key.includes("ada@")));
    assert.ok(specs.some((s) => s.key.includes("203.0.113.7")));
  });

  it("without a known IP only the per-account limit applies (it deliberately doesn't depend on the IP)", () => {
    const specs = signInBudgets("ada@example.com", null);
    assert.equal(specs.length, 1);
    assert.ok(specs[0].key.startsWith("signin:email:"));
  });

  it("with no email typed only the IP limit applies, and with neither there is nothing to count", () => {
    assert.deepEqual(signInBudgets("   ", "203.0.113.7").map((s) => s.key), ["signin:ip:203.0.113.7"]);
    assert.deepEqual(signInBudgets("", null), []);
  });

  it("differently written emails share one budget, so capitals can't dodge the limit", () => {
    const a = signInBudgets("Ada@Example.com", null)[0].key;
    const b = signInBudgets("ada@example.com ", null)[0].key;
    assert.equal(a, b);
  });
});

describe("signUpBudgets", () => {
  it("has two limits: per email (3 per hour) and per IP (10 per hour)", () => {
    const who = emailKey("ada@example.com");
    assert.deepEqual(signUpBudgets("ada@example.com", "203.0.113.7"), [
      { key: `signup:email:${who}`, limit: 3, windowSeconds: 3600 },
      { key: "signup:ip:203.0.113.7", limit: 10, windowSeconds: 3600 },
    ]);
  });

  it("without an IP, or without an email, only the other limit applies", () => {
    assert.deepEqual(signUpBudgets("ada@example.com", null).map((s) => s.key.split(":")[1]), ["email"]);
    assert.deepEqual(signUpBudgets("", "203.0.113.7").map((s) => s.key.split(":")[1]), ["ip"]);
    assert.deepEqual(signUpBudgets("", null), []);
  });
});

describe("otpSendBudgets", () => {
  it("has two limits: per email (5 per hour) and per IP (10 per hour)", () => {
    const who = emailKey("ada@example.com");
    assert.deepEqual(otpSendBudgets("ada@example.com", "203.0.113.7"), [
      { key: `otp-send:email:${who}`, limit: 5, windowSeconds: 3600 },
      { key: "otp-send:ip:203.0.113.7", limit: 10, windowSeconds: 3600 },
    ]);
  });

  it("without a known IP the per-email limit still applies (it must not depend on a header anyone can fake)", () => {
    assert.deepEqual(otpSendBudgets("ada@example.com", null).map((s) => s.key.split(":")[1]), ["email"]);
  });

  it("never puts the email in a key, only its fingerprint", () => {
    for (const spec of otpSendBudgets("ada@example.com", "203.0.113.7")) assert.ok(!spec.key.includes("ada"), spec.key);
  });
});

describe("otpVerifyBudgets", () => {
  it("has two limits: per email (10 per 15 minutes) and per IP (40 per 15 minutes)", () => {
    const who = emailKey("ada@example.com");
    assert.deepEqual(otpVerifyBudgets("ada@example.com", "203.0.113.7"), [
      { key: `otp-verify:email:${who}`, limit: 10, windowSeconds: 900 },
      { key: "otp-verify:ip:203.0.113.7", limit: 40, windowSeconds: 900 },
    ]);
  });

  it("without a known IP the per-email limit still applies", () => {
    assert.deepEqual(otpVerifyBudgets("ada@example.com", null).map((s) => s.key.split(":")[1]), ["email"]);
  });

  it("sending, checking and password sign-in use separate counters (one can't block or refill another)", () => {
    const keys = [
      ...otpSendBudgets("ada@example.com", "1.2.3.4"),
      ...otpVerifyBudgets("ada@example.com", "1.2.3.4"),
      ...signInBudgets("ada@example.com", "1.2.3.4"),
    ].map((s) => s.key);
    assert.equal(new Set(keys).size, 7); // 2 + 2 + 3
  });
});

describe("sign-in code attacks against the real counter", () => {
  const attempt = (budget: MemoryBudget, specs: BudgetSpec[], now: number) => takeAll(specs, (spec) => budget.take(spec, 1, now));

  it("guessing one email's code is stopped after 10 tries, even from a new IP each time", async () => {
    // 8 digits = 100,000,000 codes; 10 guesses in 15 minutes is a 10 / 100,000,000 = 0.00001% chance per window.
    const b = new MemoryBudget();
    let allowed = 0;
    for (let i = 0; i < 40; i++) if (await attempt(b, otpVerifyBudgets("ada@example.com", `203.0.113.${i}`), i * 1000)) allowed++;
    assert.equal(allowed, 10); // the per-email limit
  });

  it("trying many emails from one IP is stopped at 40 by the per-IP limit", async () => {
    const b = new MemoryBudget();
    let allowed = 0;
    for (let i = 0; i < 100; i++) if (await attempt(b, otpVerifyBudgets(`u${i}@example.com`, "203.0.113.7"), i * 1000)) allowed++;
    assert.equal(allowed, 40);
  });

  it("asking for emails is stopped at 5 per address per hour, so one victim's inbox can't be flooded", async () => {
    const b = new MemoryBudget();
    let allowed = 0;
    for (let i = 0; i < 30; i++) if (await attempt(b, otpSendBudgets("ada@example.com", `203.0.113.${i}`), i * 1000)) allowed++;
    assert.equal(allowed, 5);
  });

  it("one IP asking for emails to many addresses is stopped at 10 per hour", async () => {
    const b = new MemoryBudget();
    let allowed = 0;
    for (let i = 0; i < 30; i++) if (await attempt(b, otpSendBudgets(`u${i}@example.com`, "203.0.113.7"), i * 1000)) allowed++;
    assert.equal(allowed, 10);
  });

  it("differently typed spellings of one address share one budget (after normalizeOtpEmail)", async () => {
    const b = new MemoryBudget();
    const spellings = ["ada@example.com", "ADA@example.com", "  Ada@Example.com ", "ada@EXAMPLE.COM", "aDa@example.com", "ADA@EXAMPLE.COM"];
    let allowed = 0;
    for (const [i, spelling] of spellings.entries()) {
      const email = normalizeOtpEmail(spelling);
      assert.ok(email, spelling);
      if (await attempt(b, otpSendBudgets(email, `203.0.113.${i}`), i * 1000)) allowed++;
    }
    assert.equal(allowed, 5); // the 6th spelling is refused: same address
  });
});

describe("guessing attacks against the real counter", () => {
  // One sign-in attempt: it may go ahead only if EVERY budget has room (see takeAll).
  const attempt = (budget: MemoryBudget, specs: BudgetSpec[], now: number) => takeAll(specs, (spec) => budget.take(spec, 1, now));

  it("one visitor guessing one account is stopped after 8 tries", async () => {
    const b = new MemoryBudget();
    const specs = signInBudgets("ada@example.com", "203.0.113.7");
    let allowed = 0;
    for (let i = 0; i < 30; i++) if (await attempt(b, specs, i * 1000)) allowed++;
    assert.equal(allowed, 8); // the per account+IP limit
  });

  it("guessing one account from many IPs is still stopped, at 20, by the per-account limit", async () => {
    const b = new MemoryBudget();
    let allowed = 0;
    // 100 attempts, each from a different IP (an attacker with many addresses or a faked header).
    for (let i = 0; i < 100; i++) {
      if (await attempt(b, signInBudgets("ada@example.com", `203.0.113.${i}`), i * 1000)) allowed++;
    }
    assert.equal(allowed, 20); // the per-account limit, no matter how many IPs
  });

  it("trying many accounts from one IP is stopped, at 40, by the per-IP limit", async () => {
    const b = new MemoryBudget();
    let allowed = 0;
    for (let i = 0; i < 100; i++) {
      if (await attempt(b, signInBudgets(`user${i}@example.com`, "203.0.113.7"), i * 1000)) allowed++;
    }
    assert.equal(allowed, 40);
  });

  it("a real person is not affected by someone else's guessing", async () => {
    const b = new MemoryBudget();
    const attacker = signInBudgets("ada@example.com", "203.0.113.7");
    for (let i = 0; i < 30; i++) await attempt(b, attacker, i * 1000);
    assert.equal(await attempt(b, signInBudgets("grace@example.com", "198.51.100.4"), 31_000), true);
  });

  it("the per-visitor limit resets after its 15 minutes (the hourly per-account budget still has room)", async () => {
    const b = new MemoryBudget();
    const attacker = signInBudgets("ada@example.com", "203.0.113.7");
    for (let i = 0; i < 30; i++) await attempt(b, attacker, i * 1000);
    assert.equal(await attempt(b, attacker, 14 * 60 * 1000), false, "still locked 14 minutes in");
    assert.equal(await attempt(b, attacker, 16 * 60 * 1000), true, "allowed again after 15 minutes");
  });

  it("patient guessing, one try a minute for an hour, is capped at 20 by the per-account budget", async () => {
    // The 8-per-15-minutes limit alone would allow 8 + 8 + 8 + 8 = 32 tries in an hour. The per-account
    // budget (20 an hour) cuts that to 20: 8 in the first window, 8 in the second, only 4 in the third.
    const b = new MemoryBudget();
    const specs = signInBudgets("ada@example.com", "203.0.113.7");
    let allowed = 0;
    for (let minute = 0; minute < 60; minute++) if (await attempt(b, specs, minute * 60_000)) allowed++;
    assert.equal(allowed, 20);
  });

  it("sign-up is limited harder than sign-in: 3 per email per hour, 10 per IP per hour", async () => {
    const b = new MemoryBudget();
    let sameEmail = 0;
    for (let i = 0; i < 10; i++) if (await attempt(b, signUpBudgets("ada@example.com", `203.0.113.${i}`), i * 1000)) sameEmail++;
    assert.equal(sameEmail, 3);

    const b2 = new MemoryBudget();
    let sameIp = 0;
    for (let i = 0; i < 30; i++) if (await attempt(b2, signUpBudgets(`u${i}@example.com`, "203.0.113.7"), i * 1000)) sameIp++;
    assert.equal(sameIp, 10);
  });
});

describe("contactBudgets", () => {
  it("has two limits: per email (3 per hour) and per IP (5 per hour)", () => {
    const who = emailKey("ada@example.com");
    assert.deepEqual(contactBudgets("ada@example.com", "203.0.113.7"), [
      { key: `contact-send:email:${who}`, limit: 3, windowSeconds: 3600 },
      { key: "contact-send:ip:203.0.113.7", limit: 5, windowSeconds: 3600 },
    ]);
  });

  it("without a known IP the per-email limit still applies (it must not depend on a header anyone can fake)", () => {
    assert.deepEqual(contactBudgets("ada@example.com", null).map((s) => s.key.split(":")[1]), ["email"]);
  });

  it("never puts the email in a key, only its fingerprint, and capitals don't make a new budget", () => {
    for (const spec of contactBudgets("ada@example.com", "203.0.113.7")) assert.ok(!spec.key.includes("ada"), spec.key);
    assert.equal(contactBudgets("ADA@Example.com ", null)[0].key, contactBudgets("ada@example.com", null)[0].key);
  });

  it("has its own counters: sending a message can't use up (or refill) sign-in code sends", () => {
    const contact = contactBudgets("ada@example.com", "1.2.3.4").map((s) => s.key);
    const others = [...otpSendBudgets("ada@example.com", "1.2.3.4"), ...signUpBudgets("ada@example.com", "1.2.3.4")].map((s) => s.key);
    for (const key of contact) assert.ok(!others.includes(key), key);
  });
});

describe("contact form attacks against the real counter", () => {
  const attempt = (budget: MemoryBudget, specs: BudgetSpec[], now: number) => takeAll(specs, (spec) => budget.take(spec, 1, now));

  it("one email may send 3 messages an hour, even from a new IP each time, and the 4th is refused", async () => {
    const b = new MemoryBudget();
    const results: boolean[] = [];
    for (let i = 0; i < 5; i++) results.push(await attempt(b, contactBudgets("ada@example.com", `203.0.113.${i}`), i * 1000));
    // 3 allowed, then refused.
    assert.deepEqual(results, [true, true, true, false, false]);
  });

  it("one IP may send 5 messages an hour with different emails, and the 6th is refused", async () => {
    const b = new MemoryBudget();
    const results: boolean[] = [];
    for (let i = 0; i < 7; i++) results.push(await attempt(b, contactBudgets(`person${i}@example.com`, "203.0.113.7"), i * 1000));
    assert.deepEqual(results, [true, true, true, true, true, false, false]);
  });

  it("the allowance comes back after the one-hour window", async () => {
    const b = new MemoryBudget();
    for (let i = 0; i < 3; i++) await attempt(b, contactBudgets("ada@example.com", null), 0);
    assert.equal(await attempt(b, contactBudgets("ada@example.com", null), 3_599_000), false); // 59 min 59 s: still full
    assert.equal(await attempt(b, contactBudgets("ada@example.com", null), 3_601_000), true); // an hour and a second later: fresh window
  });
});
