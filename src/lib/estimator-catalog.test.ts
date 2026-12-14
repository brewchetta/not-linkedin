// Tests for the price catalog: the real data loads and passes its checks, and the checks catch
// the mistakes they exist for (fed deliberately broken catalogs).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { LLM, LLM_BY_ID, PLANS, STALE_AFTER_DAYS, VENDORS, checkCatalog, daysSince, isStale, plansFor, type PlanRef } from "./estimator-catalog.ts";
import { CATEGORIES, normalizeVendor, type Vendor } from "./estimator-schema.ts";

describe("the real catalog", () => {
  it("loads", () => {
    assert.equal(VENDORS.length, 29);
    assert.equal(PLANS.length, 54);
    assert.equal(LLM.models.length, 10);
    assert.equal(LLM_BY_ID.get("claude-sonnet-5-5")?.inputPerM, 2);
  });
  it("every category has at least one plan, and plansFor filters by category", () => {
    for (const c of CATEGORIES) {
      const plans = plansFor(c);
      assert.ok(plans.length > 0, `${c} has no plans`);
      assert.ok(plans.every((p) => p.vendor.category === c));
    }
    assert.equal(plansFor("sms").length, 1);
    assert.equal(plansFor("hosting").length, 9);
  });
  it("plan ids are vendor.plan and unique", () => {
    assert.equal(new Set(PLANS.map((p) => p.id)).size, PLANS.length);
    assert.ok(PLANS.some((p) => p.id === "vercel.pro"));
    for (const p of PLANS) assert.equal(p.id, `${p.vendor.id}.${p.plan.id}`);
  });
  it("every source link is https", () => {
    for (const v of VENDORS) assert.ok(v.sourceUrl.startsWith("https://"), v.id);
  });
});

const vendor = (category: Vendor["category"], plan: object): Vendor =>
  normalizeVendor({
    id: "v", name: "V", category, sourceUrl: "https://example.com", lastVerified: "2026-12-14",
    plans: [{ id: "p", name: "P", tier: "paid", ...plan }],
  });
const ref = (v: Vendor, id = `${v.id}.${v.plans[0].id}`): PlanRef => ({ id, vendor: v, plan: v.plans[0] });

describe("checkCatalog", () => {
  it("accepts a plan that prices a meter of its own category", () => {
    const v = vendor("email", { charges: [{ meter: "emails", model: "per_unit", unitPrice: 1 }] });
    assert.doesNotThrow(() => checkCatalog([ref(v)]));
  });
  it("catches a duplicate plan id", () => {
    const v = vendor("email", {});
    assert.throws(() => checkCatalog([ref(v), ref(v)]), /Duplicate plan id: v\.p/);
  });
  it("catches an unknown meter in a charge", () => {
    const v = vendor("email", { charges: [{ meter: "pigeons", model: "per_unit", unitPrice: 1 }] });
    assert.throws(() => checkCatalog([ref(v)]), /unknown meter "pigeons"/);
  });
  it("catches an unknown meter in a cap", () => {
    const v = vendor("email", { caps: [{ meter: "pigeons", limit: 1 }] });
    assert.throws(() => checkCatalog([ref(v)]), /unknown meter "pigeons"/);
  });
  it("catches a meter from another category", () => {
    const v = vendor("email", { charges: [{ meter: "requests", model: "per_unit", unitPrice: 1 }] });
    assert.throws(() => checkCatalog([ref(v)]), /requests, a hosting meter, in category email/);
  });
});

describe("staleness", () => {
  it("counts whole days from UTC midnight", () => {
    assert.equal(daysSince("2026-12-14", new Date("2026-12-14T00:00:00Z")), 0);
    assert.equal(daysSince("2026-12-14", new Date("2026-12-15T12:00:00Z")), 1, "1.5 days = 1");
    assert.equal(daysSince("2026-12-14", new Date("2026-12-13T12:00:00Z")), -1, "future dates floor downward");
  });
  it("prices go stale only after 45 whole days", () => {
    const v = vendor("email", {}); // lastVerified 2026-12-14
    assert.equal(STALE_AFTER_DAYS, 45);
    // 2026-12-14 + 45 days = 2027-01-28
    assert.equal(isStale(v, new Date("2027-01-28T00:00:00Z")), false, "exactly 45 days");
    assert.equal(isStale(v, new Date("2027-01-29T00:00:00Z")), true, "46 days");
  });
});
