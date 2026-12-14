// Tests for "what should I charge?". Expected numbers are worked out by hand in comments.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PRICING, pricePoint, requiredPrice, validatePricing, type PricingSettings } from "./estimator-pricing.ts";
import { assertClose } from "./test-helpers.ts";

const s = (p: Partial<PricingSettings>): PricingSettings => ({ ...DEFAULT_PRICING, ...p });

describe("requiredPrice", () => {
  it("break even without fees: the payers split the cost", () => {
    // 1000 users, 10% pay = 100 payers; cost $500 -> $5 each
    const r = requiredPrice(500, 1000, s({ share: 10, margin: 0, fees: false }));
    assert.equal(r.feasible, true);
    assert.equal(r.payers, 100);
    assertClose(r.pricePerPayer, 5);
    assertClose(r.pricePerUser, 0.5, "500 / 1000 users");
    assertClose(r.revenue, 500);
    assertClose(r.profit, 0);
    assert.equal(r.fees, 0);
    assert.equal(r.operatingCost, 500);
  });

  it("a 50% margin doubles the revenue", () => {
    const r = requiredPrice(500, 1000, s({ share: 10, margin: 50, fees: false }));
    // revenue = 500 / (1 - 0.5) = 1000
    assertClose(r.revenue, 1000);
    assertClose(r.pricePerPayer, 10);
    assertClose(r.profit, 500);
  });

  it("includes payment fees and a margin", () => {
    // 100 payers; revenue = (1000 + 0.30 x 100) / (1 - 0.20 - 0.029) = 1030 / 0.771
    const r = requiredPrice(1000, 1000, s({ share: 10, margin: 20, fees: true, feePercent: 2.9, feeFixed: 0.3 }));
    assertClose(r.revenue, 1030 / 0.771);
    assertClose(r.pricePerPayer, 1030 / 0.771 / 100);
    // fees = 0.029 x revenue + 0.30 x 100; profit = 20% of revenue by construction
    assertClose(r.fees, 0.029 * (1030 / 0.771) + 30);
    assertClose(r.profit, 0.2 * (1030 / 0.771), "profit is the margin share of revenue", 1e-6);
  });

  it("fee settings are ignored when fees are switched off", () => {
    const off = requiredPrice(500, 1000, s({ share: 10, fees: false, feePercent: 20, feeFixed: 5 }));
    assertClose(off.revenue, 500);
  });

  it("is infeasible when nobody pays", () => {
    const r = requiredPrice(500, 1000, s({ share: 0 }));
    assert.equal(r.feasible, false);
    assert.equal(r.payers, 0);
    assert.equal(r.pricePerPayer, 0);
    assert.equal(r.operatingCost, 500);
  });

  it("is infeasible when margin plus fees reach 100% (and feasible just below)", () => {
    assert.equal(requiredPrice(500, 1000, s({ margin: 90, fees: true, feePercent: 10 })).feasible, false, "denominator exactly 0");
    assert.equal(requiredPrice(500, 1000, s({ margin: 90, fees: true, feePercent: 20 })).feasible, false, "negative");
    // 1 - 0.5 - 0.5 is exactly 0 in floating point: dividing by it would give Infinity.
    const edge = requiredPrice(500, 1000, s({ margin: 50, fees: true, feePercent: 50, feeFixed: 0 }));
    assert.equal(edge.feasible, false, "denominator exactly 0");
    assert.equal(edge.revenue, 0);
    assert.equal(requiredPrice(500, 1000, s({ margin: 89, fees: true, feePercent: 10, feeFixed: 0 })).feasible, true, "denominator 0.01");
  });

  it("works out payers as a share of users", () => {
    assert.equal(requiredPrice(1, 2000, s({ share: 2.5 })).payers, 50);
  });
});

describe("pricePoint", () => {
  it("is null below $1", () => {
    assert.equal(pricePoint(0.5), null);
    assert.equal(pricePoint(0.99), null);
  });
  it("rounds up to the next .99", () => {
    assert.equal(pricePoint(1), 1.99, "$1 itself is above 0.99, so the next point");
    assert.equal(pricePoint(4.5), 4.99);
    assert.equal(pricePoint(4.99), 4.99, "already a price point");
    assert.equal(pricePoint(4.995), 5.99);
    assert.equal(pricePoint(5), 5.99);
  });
});

describe("validatePricing", () => {
  it("accepts the defaults and both edges of every range", () => {
    assert.deepEqual(validatePricing(DEFAULT_PRICING), DEFAULT_PRICING);
    assert.ok(validatePricing(s({ share: 0.1, margin: 0, feePercent: 0, feeFixed: 0 })));
    assert.ok(validatePricing(s({ share: 100, margin: 90, feePercent: 20, feeFixed: 5 })));
  });
  it("rejects one step outside every range", () => {
    const bad: [string, Partial<PricingSettings>][] = [
      ["share low", { share: 0.09 }], ["share high", { share: 100.01 }],
      ["margin low", { margin: -0.01 }], ["margin high", { margin: 90.01 }],
      ["feePercent low", { feePercent: -0.01 }], ["feePercent high", { feePercent: 20.01 }],
      ["feeFixed low", { feeFixed: -0.01 }], ["feeFixed high", { feeFixed: 5.01 }],
      ["NaN", { share: NaN }], ["Infinity", { feeFixed: Infinity }],
    ];
    for (const [name, change] of bad) assert.equal(validatePricing(s(change)), null, name);
  });
  it("rejects wrong shapes and drops unknown keys", () => {
    assert.equal(validatePricing(null), null);
    assert.equal(validatePricing("x"), null);
    assert.equal(validatePricing({}), null);
    assert.equal(validatePricing({ ...DEFAULT_PRICING, fees: "yes" }), null);
    assert.equal(validatePricing({ ...DEFAULT_PRICING, share: "5" }), null);
    assert.deepEqual(validatePricing({ ...DEFAULT_PRICING, extra: 1 }), DEFAULT_PRICING);
  });
});
