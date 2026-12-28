// Tests for src/lib/job-pay.ts: reading the pay fields of the "Post job" form, showing pay, and a drift test tying
// the limits to the CHECKs in migration 0067.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MAX_PAY, PAY_ERRORS, formatPay, parsePay, payFromRow } from "./job-pay.ts";

describe("policy numbers", () => {
  it("caps pay at $1,000 an hour and $10,000,000 a year", () => {
    assert.deepEqual(MAX_PAY, { hour: 1000, year: 10_000_000 });
  });

  it("matches the CHECKs in migration 0067", () => {
    const sql = readFileSync(new URL("../../supabase/migrations/0067_company_social_links.sql", import.meta.url), "utf8");
    assert.ok(sql.includes("pay_period in ('hour', 'year')"), "the period list changed");
    assert.ok(sql.includes("case pay_period when 'hour' then 1000 else 10000000 end"), "the pay limits changed");
    assert.ok(sql.includes("add constraint job_listings_pay_required check (pay_min is not null) not valid"), "pay is no longer required");
    assert.ok(sql.includes("pay_min numeric(12, 2)") && sql.includes("pay_max numeric(12, 2)"), "the amount type changed");
  });
});

describe("parsePay: accepted", () => {
  it("reads a single hourly amount", () => {
    assert.deepEqual(parsePay("25", "", "hour"), { ok: true, value: { min: 25, max: null, period: "hour" } });
  });

  it("reads a yearly range written with $ and commas, and cents", () => {
    assert.deepEqual(parsePay(" $62,500 ", "75,000.50", "year"), { ok: true, value: { min: 62500, max: 75000.5, period: "year" } });
  });

  it("stores a maximum equal to the minimum as no maximum", () => {
    assert.deepEqual(parsePay("30", "30", "hour"), { ok: true, value: { min: 30, max: null, period: "hour" } });
  });

  it("accepts exactly the limit and refuses one cent more", () => {
    assert.equal(parsePay("1000", "", "hour").ok, true);
    assert.deepEqual(parsePay("1000.01", "", "hour"), { ok: false, error: "pay_too_high" });
    assert.equal(parsePay("9,000,000", "10,000,000", "year").ok, true);
    assert.deepEqual(parsePay("9,000,000", "10,000,000.01", "year"), { ok: false, error: "pay_too_high" });
  });
});

describe("parsePay: refused, with the reason", () => {
  it("needs a minimum and a period", () => {
    assert.deepEqual(parsePay("", "30", "hour"), { ok: false, error: "pay_missing" });
    assert.deepEqual(parsePay("25", "", ""), { ok: false, error: "pay_missing" });
    assert.deepEqual(parsePay("25", "", "week"), { ok: false, error: "pay_missing" });
    assert.deepEqual(parsePay(null, null, null), { ok: false, error: "pay_missing" });
  });

  it("refuses things that aren't dollar amounts above zero", () => {
    for (const bad of ["0", "-5", "abc", "1e3", "25.123", "$", "25 dollars", "1,0,0,0,0,0,0,0,0,0"]) {
      assert.deepEqual(parsePay(bad, "", "hour"), { ok: false, error: "pay_invalid" }, bad);
    }
    assert.deepEqual(parsePay("25", "lots", "hour"), { ok: false, error: "pay_invalid" });
  });

  it("refuses a maximum below the minimum", () => {
    assert.deepEqual(parsePay("30", "29.99", "hour"), { ok: false, error: "pay_range" });
  });

  it("catches a yearly salary typed as hourly", () => {
    assert.deepEqual(parsePay("60000", "", "hour"), { ok: false, error: "pay_too_high" });
  });

  it("has a message for every error", () => {
    assert.deepEqual(Object.keys(PAY_ERRORS).sort(), ["pay_invalid", "pay_missing", "pay_range", "pay_too_high"]);
    assert.equal(
      PAY_ERRORS.pay_too_high,
      "That pay looks too high. The limit is $1,000 an hour or $10,000,000 a year. Did you pick the right period?",
    );
  });
});

describe("payFromRow", () => {
  it("reads the database's numeric strings", () => {
    assert.deepEqual(payFromRow({ pay_min: "25.00", pay_max: "30.00", pay_period: "hour" }), { min: 25, max: 30, period: "hour" });
    assert.deepEqual(payFromRow({ pay_min: 60000, pay_max: null, pay_period: "year" }), { min: 60000, max: null, period: "year" });
  });

  it("is null for a posting without pay or a row that makes no sense", () => {
    assert.equal(payFromRow({ pay_min: null, pay_max: null, pay_period: null }), null);
    assert.equal(payFromRow({}), null);
    assert.equal(payFromRow({ pay_min: "25", pay_period: "week" }), null);
    assert.equal(payFromRow({ pay_min: "0", pay_period: "hour" }), null);
  });

  it("drops a maximum that isn't above the minimum", () => {
    assert.deepEqual(payFromRow({ pay_min: "30", pay_max: "30", pay_period: "hour" }), { min: 30, max: null, period: "hour" });
  });
});

describe("formatPay", () => {
  it("writes pay in words a screen reader reads well", () => {
    assert.equal(formatPay({ min: 25, max: null, period: "hour" }), "$25 an hour");
    assert.equal(formatPay({ min: 25, max: 30.5, period: "hour" }), "$25–$30.50 an hour");
    assert.equal(formatPay({ min: 62500, max: 75000, period: "year" }), "$62,500–$75,000 a year");
  });
});
