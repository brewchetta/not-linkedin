// Tests for the price engine. Every expected number is worked out by hand in a comment; none is
// computed with the code under test. Both sides of each boundary are checked.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chargeAmount, computePlan } from "./estimator-cost.ts";
import { normalizeCharge, normalizePlan } from "./estimator-schema.ts";
import { assertClose } from "./test-helpers.ts";

const charge = (c: object) => normalizeCharge({ meter: "m", ...c });
const plan = (p: object) => normalizePlan({ id: "p", name: "P", tier: "paid", ...p });

describe("chargeAmount: per_unit", () => {
  // 10,000 free, then $2 per 1,000.
  const c = charge({ model: "per_unit", per: 1000, included: 10_000, unitPrice: 2 });
  it("is free up to the included amount", () => {
    assert.equal(chargeAmount(c, 5_000).amount, 0);
    assert.equal(chargeAmount(c, 10_000).amount, 0, "exactly at the allowance");
  });
  it("bills the part above it", () => {
    assertClose(chargeAmount(c, 25_000).amount, 30, "15,000 over = 15 blocks of 1,000 x $2");
    assertClose(chargeAmount(c, 10_001).amount, 0.002, "1 unit over = 1/1000 x $2");
  });
  it("always says feasible", () => assert.equal(chargeAmount(c, 1e12).feasible, true));
});

describe("chargeAmount: percent", () => {
  it("charges a fraction of usage", () => {
    const c = charge({ model: "percent", unitPrice: 0.029 });
    assertClose(chargeAmount(c, 10_000).amount, 290, "10,000 x 2.9%");
  });
  it("applies the included amount first", () => {
    const c = charge({ model: "percent", unitPrice: 0.029, included: 1000 });
    assertClose(chargeAmount(c, 10_000).amount, 261, "9,000 x 2.9%");
  });
});

describe("chargeAmount: package", () => {
  // Blocks of 100 at $5, first 50 free.
  const c = charge({ model: "package", packageSize: 100, unitPrice: 5, included: 50 });
  it("rounds up to whole packages", () => {
    assert.equal(chargeAmount(c, 40).amount, 0);
    assert.equal(chargeAmount(c, 50).amount, 0, "exactly the allowance: no package");
    assert.equal(chargeAmount(c, 51).amount, 5, "1 over buys a whole package");
    assert.equal(chargeAmount(c, 150).amount, 5, "exactly 100 over = 1 package");
    assert.equal(chargeAmount(c, 151).amount, 10, "101 over = 2 packages");
  });
});

describe("chargeAmount: graduated (Clerk-style: 50k free, $0.02 to 100k, $0.018 to 1M, then $0.015)", () => {
  const c = charge({
    model: "graduated",
    included: 50_000,
    tiers: [
      { upTo: 100_000, unitPrice: 0.02 },
      { upTo: 1_000_000, unitPrice: 0.018 },
      { upTo: null, unitPrice: 0.015 },
    ],
  });
  it("is free inside the allowance", () => {
    assert.equal(chargeAmount(c, 40_000).amount, 0);
    assert.equal(chargeAmount(c, 50_000).amount, 0);
  });
  it("prices only the usage inside each band", () => {
    assertClose(chargeAmount(c, 100_000).amount, 1000, "50,000 x 0.02 (exactly at the band edge)");
    assertClose(chargeAmount(c, 120_000).amount, 1360, "1000 + 20,000 x 0.018 = 1000 + 360");
    // 1000 + 900,000 x 0.018 (=16,200) + 200,000 x 0.015 (=3,000) = 20,200
    assertClose(chargeAmount(c, 1_200_000).amount, 20_200);
  });
  it("divides by `per` and starts at zero without an allowance", () => {
    const k = charge({
      model: "graduated",
      per: 1000,
      tiers: [{ upTo: 1000, unitPrice: 1 }, { upTo: null, unitPrice: 0.5 }],
    });
    assertClose(chargeAmount(k, 1000).amount, 1, "one full first band");
    assertClose(chargeAmount(k, 1500).amount, 1.25, "1 + (500/1000) x 0.5");
  });
  it("lets an allowance bigger than the first band swallow it", () => {
    const k = charge({
      model: "graduated",
      included: 150_000,
      tiers: [{ upTo: 100_000, unitPrice: 0.02 }, { upTo: 1_000_000, unitPrice: 0.018 }, { upTo: null, unitPrice: 0.015 }],
    });
    // first band is entirely free; second band bills 150,000..200,000 = 50,000 x 0.018 = 900
    assertClose(chargeAmount(k, 200_000).amount, 900);
  });
});

describe("chargeAmount: volume", () => {
  const c = charge({ model: "volume", tiers: [{ upTo: 1000, unitPrice: 1 }, { upTo: null, unitPrice: 0.5 }] });
  it("prices ALL usage at the price of the band reached", () => {
    assert.equal(chargeAmount(c, 800).amount, 800);
    assert.equal(chargeAmount(c, 1000).amount, 1000, "the band edge belongs to the lower band");
    assert.equal(chargeAmount(c, 1001).amount, 500.5, "1001 x 0.5");
    assert.equal(chargeAmount(c, 2000).amount, 1000);
  });
  it("applies the allowance and `per`", () => {
    const k = charge({ model: "volume", per: 10, included: 100, tiers: [{ upTo: null, unitPrice: 2 }] });
    assert.equal(chargeAmount(k, 200).amount, 20, "(200-100)/10 x $2");
  });
});

describe("chargeAmount: step (Auth0-style flat price per band)", () => {
  const c = charge({
    model: "step",
    tiers: [{ upTo: 500, flat: 35 }, { upTo: 1000, flat: 70 }, { upTo: 5000, flat: 350 }],
  });
  it("returns the flat price of the band", () => {
    assert.equal(chargeAmount(c, 500).amount, 35, "edge belongs to the lower band");
    assert.equal(chargeAmount(c, 501).amount, 70);
    assert.equal(chargeAmount(c, 3000).amount, 350);
    assert.equal(chargeAmount(c, 5000).amount, 350);
  });
  it("is infeasible, with a reason, above the top band", () => {
    const r = chargeAmount(c, 5001);
    assert.equal(r.feasible, false);
    assert.equal(r.amount, 0);
    assert.match(r.reason ?? "", /contact sales/);
  });
  it("a band with no upper bound never runs out", () => {
    const k = charge({ model: "step", tiers: [{ upTo: 10, flat: 1 }, { upTo: null, flat: 9 }] });
    assert.deepEqual(chargeAmount(k, 1e12), { amount: 9, feasible: true });
  });
});

describe("computePlan", () => {
  const meter = { meter: "a", model: "per_unit", unitPrice: 0.5 };

  it("adds the plan fee and usage, and lists lines", () => {
    const r = computePlan(plan({ base: 20, charges: [meter] }), { a: 10 });
    assert.equal(r.total, 25, "20 + 10 x 0.5");
    assert.deepEqual(r.lines.map((l) => [l.kind, l.amount]), [["base", 20], ["usage", 5]]);
    assert.equal(r.lines[1].meter, "a");
    assert.equal(r.lines[1].usage, 10);
    assert.equal(r.feasible, true);
    assert.deepEqual(r.reasons, []);
  });

  it("omits the fee line when the fee is zero and skips zero-amount charges", () => {
    const r = computePlan(plan({ charges: [meter] }), { a: 0 });
    assert.deepEqual(r.lines, []);
    assert.equal(r.total, 0);
  });

  it("treats a meter missing from usage as 0", () => {
    assert.equal(computePlan(plan({ charges: [meter] }), {}).total, 0);
  });

  it("uses a charge's own label, else the meter label", () => {
    const labelled = plan({ charges: [{ ...meter, label: "Seats" }] });
    assert.equal(computePlan(labelled, { a: 2 }, () => "ignored").lines[0].label, "Seats");
    assert.equal(computePlan(plan({ charges: [meter] }), { a: 2 }, (id) => `meter ${id}`).lines[0].label, "meter a");
    assert.equal(computePlan(plan({ charges: [meter] }), { a: 2 }).lines[0].label, "a", "default label is the id");
  });

  it("applies the bundled credit to usage only (Vercel Pro: $20 fee, $20 credit)", () => {
    const p = plan({ base: 20, credit: 20, charges: [meter] });
    const small = computePlan(p, { a: 10 }); // metered 5, credit 5
    assert.equal(small.total, 20, "20 + 5 - 5");
    assert.deepEqual(small.lines.map((l) => l.amount), [20, 5, -5]);
    const big = computePlan(p, { a: 100 }); // metered 50, credit 20
    assert.equal(big.total, 50, "20 + 50 - 20");
    assert.equal(big.lines[2].kind, "credit");
    // No usage = no credit line.
    assert.equal(computePlan(p, { a: 0 }).lines.some((l) => l.kind === "credit"), false);
  });

  it("hard credit cap: fine up to the credit, infeasible one cent past it", () => {
    const p = plan({ credit: 2, hardCreditCap: true, charges: [{ meter: "a", model: "per_unit", unitPrice: 1 }] });
    assert.equal(computePlan(p, { a: 2 }).feasible, true, "metered == credit");
    const over = computePlan(p, { a: 2.01 });
    assert.equal(over.feasible, false);
    assert.match(over.reasons[0], /included credit/);
    // Without the flag the same usage is just billed.
    const soft = plan({ credit: 2, charges: [{ meter: "a", model: "per_unit", unitPrice: 1 }] });
    assert.equal(computePlan(soft, { a: 3 }).feasible, true);
  });

  it("caps: usage at the limit is fine, over it is infeasible and named", () => {
    const p = plan({ caps: [{ meter: "a", limit: 100 }] });
    assert.equal(computePlan(p, { a: 100 }).feasible, true);
    const over = computePlan(p, { a: 101 }, (id) => `Label ${id}`);
    assert.equal(over.feasible, false);
    assert.deepEqual(over.reasons, ["Label a is over the plan limit"]);
  });

  it("an infeasible step charge makes the plan infeasible and names the meter", () => {
    const p = plan({ charges: [{ meter: "a", model: "step", tiers: [{ upTo: 10, flat: 5 }] }] });
    const r = computePlan(p, { a: 11 }, (id) => `Label ${id}`);
    assert.equal(r.feasible, false);
    assert.equal(r.reasons.length, 1);
    assert.match(r.reasons[0], /^Label a: Usage is above/);
  });

  it("raises the total to the minimum commitment", () => {
    const p = plan({ minCommit: 50, charges: [{ meter: "a", model: "per_unit", unitPrice: 1 }] });
    const low = computePlan(p, { a: 10 });
    assert.equal(low.total, 50);
    assert.deepEqual(low.lines.map((l) => [l.kind, l.amount]), [["usage", 10], ["minimum", 40]]);
    assert.equal(computePlan(p, { a: 50 }).total, 50, "exactly the minimum: no extra line");
    assert.equal(computePlan(p, { a: 50 }).lines.some((l) => l.kind === "minimum"), false);
    assert.equal(computePlan(p, { a: 60 }).total, 60);
  });
});
