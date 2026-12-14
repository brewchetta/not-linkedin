// Tests for the estimator's strict data checks: defaults are filled in, and every rule rejects
// input one step past its limit while accepting the limit itself. Failure tests check the
// message names the right field, not just that something threw.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_AI_FEATURES,
  normalizeAiFeature,
  normalizeCharge,
  normalizeLlmCatalog,
  normalizeLlmModel,
  normalizePlan,
  normalizeVendor,
  normalizeVendors,
  validate,
  validateAiFeatures,
} from "./estimator-schema.ts";

const throwsAbout = (fn: () => unknown, text: string | RegExp) => assert.throws(fn, (e: Error) => (typeof text === "string" ? e.message.includes(text) : text.test(e.message)));

const perUnit = { meter: "m", model: "per_unit", unitPrice: 1 };

describe("normalizeCharge", () => {
  it("fills in defaults", () => {
    const c = normalizeCharge(perUnit);
    assert.equal(c.per, 1);
    assert.equal(c.included, 0);
    assert.equal(c.label, undefined);
  });
  it("keeps values it was given", () => {
    const c = normalizeCharge({ ...perUnit, label: "L", per: 1000, included: 5 });
    assert.deepEqual([c.label, c.per, c.included], ["L", 1000, 5]);
  });
  it("needs a meter and a known model", () => {
    throwsAbout(() => normalizeCharge({ model: "per_unit", unitPrice: 1 }), "charge.meter");
    throwsAbout(() => normalizeCharge({ meter: "m", model: "nope" }), "charge.model");
    throwsAbout(() => normalizeCharge(null), "must be an object");
    throwsAbout(() => normalizeCharge([]), "must be an object");
    throwsAbout(() => normalizeCharge({ ...perUnit, meter: "" }), "charge.meter");
  });
  it("per must be above zero, included may be zero but not negative", () => {
    throwsAbout(() => normalizeCharge({ ...perUnit, per: 0 }), "charge.per");
    assert.equal(normalizeCharge({ ...perUnit, per: 0.001 }).per, 0.001);
    throwsAbout(() => normalizeCharge({ ...perUnit, included: -1 }), "charge.included");
    assert.equal(normalizeCharge({ ...perUnit, included: 0 }).included, 0);
  });
  it("rejects numbers that are not finite or not numbers", () => {
    throwsAbout(() => normalizeCharge({ ...perUnit, unitPrice: NaN }), "unitPrice");
    throwsAbout(() => normalizeCharge({ ...perUnit, unitPrice: Infinity }), "unitPrice");
    throwsAbout(() => normalizeCharge({ ...perUnit, unitPrice: "1" }), "unitPrice");
    throwsAbout(() => normalizeCharge({ ...perUnit, unitPrice: -0.01 }), "unitPrice");
    assert.equal(normalizeCharge({ ...perUnit, unitPrice: 0 }).unitPrice, 0);
  });
  it("per_unit and percent need unitPrice", () => {
    throwsAbout(() => normalizeCharge({ meter: "m", model: "per_unit" }), "needs unitPrice");
    throwsAbout(() => normalizeCharge({ meter: "m", model: "percent" }), "needs unitPrice");
    assert.equal(normalizeCharge({ meter: "m", model: "percent", unitPrice: 0.03 }).unitPrice, 0.03);
  });
  it("package needs unitPrice and a positive packageSize", () => {
    throwsAbout(() => normalizeCharge({ meter: "m", model: "package", unitPrice: 1 }), "needs unitPrice and packageSize");
    throwsAbout(() => normalizeCharge({ meter: "m", model: "package", packageSize: 5 }), "needs unitPrice and packageSize");
    throwsAbout(() => normalizeCharge({ meter: "m", model: "package", unitPrice: 1, packageSize: 0 }), "packageSize");
    assert.equal(normalizeCharge({ meter: "m", model: "package", unitPrice: 1, packageSize: 5 }).packageSize, 5);
  });
  it("tiered models need tiers", () => {
    for (const model of ["graduated", "volume", "step"]) {
      throwsAbout(() => normalizeCharge({ meter: "m", model }), "needs tiers");
      throwsAbout(() => normalizeCharge({ meter: "m", model, tiers: [] }), "needs tiers");
    }
    throwsAbout(() => normalizeCharge({ meter: "m", model: "step", tiers: "x" }), "must be a list");
  });
  it("graduated and volume: every tier needs unitPrice and the last must be unbounded", () => {
    for (const model of ["graduated", "volume"]) {
      throwsAbout(() => normalizeCharge({ meter: "m", model, tiers: [{ upTo: null }] }), "every tier needs unitPrice");
      throwsAbout(() => normalizeCharge({ meter: "m", model, tiers: [{ upTo: 10, unitPrice: 1 }] }), "last tier must be unbounded");
      const ok = normalizeCharge({ meter: "m", model, tiers: [{ upTo: 10, unitPrice: 1 }, { upTo: null, unitPrice: 2 }] });
      assert.equal(ok.tiers?.length, 2);
    }
  });
  it("step: every tier needs flat; the last tier may be bounded", () => {
    throwsAbout(() => normalizeCharge({ meter: "m", model: "step", tiers: [{ upTo: 10 }] }), "every tier needs flat");
    const ok = normalizeCharge({ meter: "m", model: "step", tiers: [{ upTo: 10, flat: 0 }] });
    assert.equal(ok.tiers?.[0].flat, 0);
  });
  it("tier bounds must strictly increase", () => {
    const tiers = (a: number, b: number) => [{ upTo: a, unitPrice: 1 }, { upTo: b, unitPrice: 1 }, { upTo: null, unitPrice: 1 }];
    throwsAbout(() => normalizeCharge({ meter: "m", model: "graduated", tiers: tiers(10, 10) }), "bounds must increase");
    throwsAbout(() => normalizeCharge({ meter: "m", model: "graduated", tiers: tiers(10, 9) }), "bounds must increase");
    assert.ok(normalizeCharge({ meter: "m", model: "graduated", tiers: tiers(10, 11) }));
    // A null bound before the end is "infinity", and nothing can follow it.
    throwsAbout(
      () => normalizeCharge({ meter: "m", model: "step", tiers: [{ upTo: null, flat: 1 }, { upTo: 5, flat: 1 }] }),
      "bounds must increase",
    );
  });
  it("tier bounds must be positive numbers or null", () => {
    throwsAbout(() => normalizeCharge({ meter: "m", model: "step", tiers: [{ upTo: 0, flat: 1 }] }), "upTo");
    throwsAbout(() => normalizeCharge({ meter: "m", model: "step", tiers: [{ flat: 1 }] }), "upTo");
    throwsAbout(() => normalizeCharge({ meter: "m", model: "step", tiers: [{ upTo: 5, flat: -1 }] }), "flat");
    throwsAbout(() => normalizeCharge({ meter: "m", model: "graduated", tiers: [{ upTo: null, unitPrice: -1 }] }), "unitPrice");
  });
});

const planBase = { id: "p", name: "P", tier: "paid" };

describe("normalizePlan", () => {
  it("fills in defaults", () => {
    const p = normalizePlan(planBase);
    assert.deepEqual(
      [p.base, p.credit, p.hardCreditCap, p.commercialUse, p.charges, p.caps, p.notes, p.minCommit],
      [0, 0, false, true, [], [], [], undefined],
    );
  });
  it("keeps given values", () => {
    const p = normalizePlan({
      ...planBase, base: 20, credit: 5, minCommit: 50, hardCreditCap: true, commercialUse: false,
      caps: [{ meter: "a", limit: 1 }], notes: ["n"], charges: [perUnit],
    });
    assert.deepEqual([p.base, p.credit, p.minCommit, p.hardCreditCap, p.commercialUse], [20, 5, 50, true, false]);
    assert.deepEqual(p.caps, [{ meter: "a", limit: 1 }]);
    assert.deepEqual(p.notes, ["n"]);
    assert.equal(p.charges.length, 1);
  });
  it("checks each field", () => {
    throwsAbout(() => normalizePlan({ ...planBase, tier: "gold" }), "plan.tier");
    throwsAbout(() => normalizePlan({ ...planBase, id: "" }), "plan.id");
    throwsAbout(() => normalizePlan({ ...planBase, name: 5 }), "plan.name");
    throwsAbout(() => normalizePlan({ ...planBase, base: -1 }), "plan.base");
    throwsAbout(() => normalizePlan({ ...planBase, credit: -1 }), "plan.credit");
    throwsAbout(() => normalizePlan({ ...planBase, minCommit: -1 }), "plan.minCommit");
    throwsAbout(() => normalizePlan({ ...planBase, hardCreditCap: "yes" }), "hardCreditCap");
    throwsAbout(() => normalizePlan({ ...planBase, commercialUse: 1 }), "commercialUse");
    throwsAbout(() => normalizePlan({ ...planBase, caps: [{ meter: "a", limit: 0 }] }), "limit");
    throwsAbout(() => normalizePlan({ ...planBase, caps: [{ limit: 1 }] }), "meter");
    throwsAbout(() => normalizePlan({ ...planBase, notes: [""] }), "notes[0]");
    throwsAbout(() => normalizePlan({ ...planBase, charges: [{ meter: "m", model: "x" }] }), "charges[0]");
    assert.equal(normalizePlan({ ...planBase, minCommit: 0 }).minCommit, 0);
  });
});

const vendorBase = {
  id: "v", name: "V", category: "hosting", sourceUrl: "https://example.com/p", lastVerified: "2026-12-14",
  plans: [planBase],
};

describe("normalizeVendor / normalizeVendors", () => {
  it("accepts a good vendor and defaults confidence to medium", () => {
    const v = normalizeVendor(vendorBase);
    assert.equal(v.confidence, "medium");
    assert.equal(v.plans.length, 1);
    assert.equal(normalizeVendor({ ...vendorBase, confidence: "low" }).confidence, "low");
  });
  it("checks each field", () => {
    throwsAbout(() => normalizeVendor({ ...vendorBase, category: "pets" }), "vendor.category");
    throwsAbout(() => normalizeVendor({ ...vendorBase, confidence: "sure" }), "vendor.confidence");
    throwsAbout(() => normalizeVendor({ ...vendorBase, plans: [] }), "at least one plan");
    throwsAbout(() => normalizeVendor({ ...vendorBase, plans: "x" }), "vendor.plans");
    throwsAbout(() => normalizeVendor({ ...vendorBase, lastVerified: "2026-1-14" }), "vendor.lastVerified");
    throwsAbout(() => normalizeVendor({ ...vendorBase, lastVerified: "2026-12-14T00" }), "vendor.lastVerified");
    throwsAbout(() => normalizeVendor({ ...vendorBase, lastVerified: 5 }), "vendor.lastVerified");
  });
  it("only allows https links (no javascript: or plain http)", () => {
    throwsAbout(() => normalizeVendor({ ...vendorBase, sourceUrl: "javascript:alert(1)" }), "https");
    throwsAbout(() => normalizeVendor({ ...vendorBase, sourceUrl: "http://example.com" }), "https");
    throwsAbout(() => normalizeVendor({ ...vendorBase, sourceUrl: "" }), "sourceUrl");
  });
  it("names the position of a bad vendor in a list", () => {
    assert.equal(normalizeVendors([vendorBase]).length, 1);
    throwsAbout(() => normalizeVendors([vendorBase, { ...vendorBase, id: 5 }]), "vendors[1].id");
    throwsAbout(() => normalizeVendors({}), "vendors: must be a list");
  });
});

const modelBase = { id: "m", provider: "openai", name: "M", tier: "small", inputPerM: 1, outputPerM: 2 };

describe("normalizeLlmModel / normalizeLlmCatalog", () => {
  it("accepts a model, optional fields stay absent", () => {
    const m = normalizeLlmModel(modelBase);
    assert.deepEqual([m.cacheReadPerM, m.cacheWritePerM, m.notes], [undefined, undefined, undefined]);
    const full = normalizeLlmModel({ ...modelBase, cacheReadPerM: 0, cacheWritePerM: 3, notes: "n" });
    assert.deepEqual([full.cacheReadPerM, full.cacheWritePerM, full.notes], [0, 3, "n"]);
  });
  it("checks each field", () => {
    throwsAbout(() => normalizeLlmModel({ ...modelBase, provider: "acme" }), "model.provider");
    throwsAbout(() => normalizeLlmModel({ ...modelBase, tier: "huge" }), "model.tier");
    throwsAbout(() => normalizeLlmModel({ ...modelBase, inputPerM: -1 }), "inputPerM");
    throwsAbout(() => normalizeLlmModel({ ...modelBase, outputPerM: "2" }), "outputPerM");
    throwsAbout(() => normalizeLlmModel({ ...modelBase, cacheReadPerM: -1 }), "cacheReadPerM");
    throwsAbout(() => normalizeLlmModel({ ...modelBase, cacheWritePerM: -1 }), "cacheWritePerM");
    throwsAbout(() => normalizeLlmModel({ ...modelBase, notes: "" }), "notes");
    assert.equal(normalizeLlmModel({ ...modelBase, inputPerM: 0 }).inputPerM, 0);
  });
  const catBase = { sourceUrls: ["https://example.com"], lastVerified: "2026-12-14", confidence: "high", models: [modelBase] };
  it("accepts a catalog and checks its parts", () => {
    assert.equal(normalizeLlmCatalog(catBase).models.length, 1);
    throwsAbout(() => normalizeLlmCatalog({ ...catBase, models: [] }), "at least one model");
    throwsAbout(() => normalizeLlmCatalog({ ...catBase, sourceUrls: ["ftp://x"] }), "llm.sourceUrls[0]");
    throwsAbout(() => normalizeLlmCatalog({ ...catBase, lastVerified: "yesterday" }), "llm.lastVerified");
    throwsAbout(() => normalizeLlmCatalog({ ...catBase, confidence: undefined }), "llm.confidence");
    throwsAbout(() => normalizeLlmCatalog({ ...catBase, models: [{ ...modelBase, id: "" }] }), "llm.models[0].id");
  });
});

const featureBase = { id: "f", kind: "chat", name: "F", model: "m", requestsPerUser: 1, inputTokens: 1, outputTokens: 1 };

describe("normalizeAiFeature", () => {
  it("fills in defaults", () => {
    const f = normalizeAiFeature(featureBase);
    assert.deepEqual([f.steps, f.contextGrowth, f.cacheHit, f.batchShare], [1, 0, 0, 0]);
  });
  it("accepts both ends of every range", () => {
    const f = normalizeAiFeature({ ...featureBase, steps: 1, cacheHit: 1, batchShare: 1, requestsPerUser: 0, inputTokens: 0, outputTokens: 0, contextGrowth: 0 });
    assert.deepEqual([f.steps, f.cacheHit, f.batchShare], [1, 1, 1]);
  });
  it("rejects one step outside every range", () => {
    throwsAbout(() => normalizeAiFeature({ ...featureBase, steps: 0.99 }), "ai.steps");
    throwsAbout(() => normalizeAiFeature({ ...featureBase, cacheHit: 1.01 }), "ai.cacheHit");
    throwsAbout(() => normalizeAiFeature({ ...featureBase, cacheHit: -0.01 }), "ai.cacheHit");
    throwsAbout(() => normalizeAiFeature({ ...featureBase, batchShare: 1.01 }), "ai.batchShare");
    throwsAbout(() => normalizeAiFeature({ ...featureBase, batchShare: -0.01 }), "ai.batchShare");
    throwsAbout(() => normalizeAiFeature({ ...featureBase, requestsPerUser: -1 }), "requestsPerUser");
    throwsAbout(() => normalizeAiFeature({ ...featureBase, inputTokens: -1 }), "inputTokens");
    throwsAbout(() => normalizeAiFeature({ ...featureBase, outputTokens: -1 }), "outputTokens");
    throwsAbout(() => normalizeAiFeature({ ...featureBase, contextGrowth: -1 }), "contextGrowth");
    throwsAbout(() => normalizeAiFeature({ ...featureBase, kind: "swarm" }), "ai.kind");
    throwsAbout(() => normalizeAiFeature({ ...featureBase, name: "" }), "ai.name");
    throwsAbout(() => normalizeAiFeature({ ...featureBase, model: "" }), "ai.model");
    throwsAbout(() => normalizeAiFeature({ ...featureBase, id: "" }), "ai.id");
  });
});

describe("validate / validateAiFeatures (input from a visitor: null instead of an exception)", () => {
  it("validate returns the value or null", () => {
    const check = validate(normalizeCharge);
    assert.ok(check(perUnit));
    assert.equal(check({}), null);
  });
  it("accepts up to the maximum number of features and refuses one more", () => {
    const list = (n: number) => Array.from({ length: n }, (_, i) => ({ ...featureBase, id: `f${i}` }));
    assert.equal(MAX_AI_FEATURES, 12);
    assert.equal(validateAiFeatures(list(12))?.length, 12);
    assert.equal(validateAiFeatures(list(13)), null);
    assert.deepEqual(validateAiFeatures([]), []);
  });
  it("returns null for anything malformed", () => {
    assert.equal(validateAiFeatures("x"), null);
    assert.equal(validateAiFeatures({}), null);
    assert.equal(validateAiFeatures([{ ...featureBase, kind: "x" }]), null);
    assert.equal(validateAiFeatures(null), null);
  });
});
