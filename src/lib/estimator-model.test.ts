// Tests for the estimator's scenario maths. Hand-computed expected values are explained in
// comments; the catalog prices they rely on are quoted from the JSON files.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AI_DEFAULTS, DEFAULT_AI, DEFAULT_MAU, MAX_MAU, MIN_MAU, PRESETS, SCALING_POINTS,
  clampMau, evaluate, newAiFeature, operatingCost, parseAmount, resolveUsage, sweepScaling, validateAi, withOverride,
} from "./estimator-model.ts";
import { LLM_BY_ID } from "./estimator-catalog.ts";
import { assertClose } from "./test-helpers.ts";

const scenario = (s: Partial<Parameters<typeof evaluate>[0]> = {}) => ({ mau: 100, sel: {}, ov: {}, ai: [], ...s });
const cat = (ev: ReturnType<typeof evaluate>, id: string) => ev.categories.find((c) => c.id === id)!;

describe("resolveUsage", () => {
  it("is fixed + perUser x users, rounded to 3 decimals", () => {
    const u = resolveUsage(5000, {});
    assert.equal(u.requests, 600_000, "120 x 5000");
    assertClose(u.db_storage_gb, 20.1, "0.1 + 0.004 x 5000");
    assertClose(u.cpu_hours, 3, "0.0006 x 5000");
    assert.equal(u.emails, 25_000, "5 x 5000");
    assert.equal(u.seats, 1, "fixed 1, no per-user part");
    assert.equal(resolveUsage(1, {}).cpu_hours, 0.001, "0.0006 rounds to 0.001");
  });
  it("lets an override replace the guess, even with 0", () => {
    const u = resolveUsage(5000, { emails: 7, requests: 0 });
    assert.equal(u.emails, 7);
    assert.equal(u.requests, 0);
    assert.equal(u.seats, 1, "other meters untouched");
  });
});

describe("evaluate: categories", () => {
  it("domains: annual renewal is billed as a twelfth per month", () => {
    // Porkbun .com renewal $11.81/yr, .ai $82.70/yr (porkbun page, see estimator-data/domains.json)
    const one = evaluate(scenario({ sel: { domains: "porkbun.renewal" } }));
    assertClose(cat(one, "domains").amount, 11.81 / 12);
    const more = evaluate(scenario({ sel: { domains: "porkbun.renewal" }, ov: { domains_com: 2, domains_ai: 1 } }));
    assertClose(cat(more, "domains").amount, (2 * 11.81 + 82.7) / 12);
  });

  it("auto picks the cheapest plan that can serve the usage and may be commercial-use only", () => {
    const tiny = evaluate(scenario({ mau: 10 }));
    assert.equal(cat(tiny, "auth").chosen?.plan.tier, "free");
    assert.equal(cat(tiny, "auth").mode, "auto");
    // Vercel Hobby is free but not for commercial use, so it must never win.
    for (const mau of [10, 100, 10_000]) {
      assert.notEqual(cat(evaluate(scenario({ mau })), "hosting").chosen?.id, "vercel.hobby");
    }
    const big = evaluate(scenario({ mau: 1_000_000 }));
    assert.equal(cat(big, "hosting").chosen?.plan.tier, "paid");
  });

  it("the chosen auto plan is never beaten by another feasible commercial plan", () => {
    for (const mau of [10, 5000, 100_000, 10_000_000]) {
      const ev = evaluate(scenario({ mau }));
      for (const c of ev.categories.filter((x) => x.mode === "auto" && x.chosen)) {
        const best = Math.min(...c.options.filter((o) => o.result.feasible && o.plan.commercialUse).map((o) => o.result.total));
        assert.equal(c.chosen!.result.total, best, `${c.id} @ ${mau}`);
        assert.equal(c.chosen!.id, c.cheapestId);
      }
    }
  });

  it("categories that start off are off, and 'off' means no plan and no cost", () => {
    const ev = evaluate(scenario({ sel: { hosting: "off", sms: "auto" } }));
    assert.equal(cat(ev, "cache").mode, "off", "cache starts off");
    assert.equal(cat(ev, "hosting").mode, "off");
    assert.equal(cat(ev, "hosting").chosen, null);
    assert.equal(cat(ev, "hosting").amount, 0);
    assert.equal(cat(ev, "sms").mode, "auto", "a category that starts off can be switched on");
  });

  it("a manual choice uses that plan; an unknown plan id falls back to the cheapest", () => {
    const ev = evaluate(scenario({ mau: 5000, sel: { email: "resend.pro" } }));
    assert.equal(cat(ev, "email").mode, "manual");
    assert.equal(cat(ev, "email").chosen?.id, "resend.pro");
    const stale = evaluate(scenario({ sel: { email: "gone.plan" } }));
    assert.equal(cat(stale, "email").mode, "manual");
    assert.equal(cat(stale, "email").chosen?.id, cat(stale, "email").cheapestId);
  });

  it("a manual plan that cannot serve the usage is a problem and adds nothing", () => {
    const ev = evaluate(scenario({ mau: 1_000_000, sel: { hosting: "vercel.hobby" } }));
    assert.equal(ev.problems.length, 1);
    assert.equal(ev.problems[0].category, "hosting");
    assert.equal(ev.problems[0].plan.id, "vercel.hobby");
    assert.equal(cat(ev, "hosting").amount, 0);
    assert.ok(cat(ev, "hosting").chosen, "still shown, just not counted");
    assert.equal(evaluate(scenario({ mau: 10, sel: { hosting: "vercel.hobby" } })).problems.length, 0);
  });

  it("an infeasible plan that still has a computed price is not counted", () => {
    // Netlify Free stops at its $2 credit, but its computed total (metered - 2) is above zero.
    const ev = evaluate(scenario({ mau: 1_000_000, sel: { hosting: "netlify.free" } }));
    const hosting = cat(ev, "hosting");
    assert.equal(hosting.chosen?.result.feasible, false);
    assert.ok(hosting.chosen!.result.total > 0, "the plan has a price, it just cannot serve this usage");
    assert.equal(hosting.amount, 0);
    assert.equal(ev.problems.length, 1);
  });

  it("an inherited name like 'constructor' is not read as a selection", () => {
    const ev = evaluate(scenario({ sel: Object.create({ hosting: "off" }) }));
    assert.equal(cat(ev, "hosting").mode, "auto", "prototype values are ignored");
  });

  it("total is every counted category plus AI", () => {
    const ev = evaluate(scenario({ mau: 1000, ai: DEFAULT_AI }));
    const sum = ev.categories.reduce((s, c) => s + c.amount, 0);
    assertClose(ev.total, sum + ev.ai.total);
  });
});

describe("evaluate: AI features", () => {
  it("prices the default features with the sonnet catalog price", () => {
    const ev = evaluate(scenario({ mau: 1000, ai: DEFAULT_AI }));
    // Sonnet 5.5: $2 in / $10 out / $0.10 cache read / $2.50 cache write per million.
    // chat: (900 x 2 + 900 x 0.1 + 400 x 10) / 1e6 x 12,000 requests = 0.00589 x 12,000 = 70.68
    // agent: 0.08277 per run x 1,000 runs = 82.77 (worked out in estimator-llm.test.ts)
    assertClose(ev.ai.features[0].result!.monthly, 70.68);
    assertClose(ev.ai.features[1].result!.monthly, 82.77);
    assertClose(ev.ai.total, 153.45);
  });
  it("a feature with an unknown model has no result and costs nothing", () => {
    const ev = evaluate(scenario({ ai: [{ ...newAiFeature("chat", "x"), model: "no-such-model" }] }));
    assert.equal(ev.ai.features[0].result, null);
    assert.equal(ev.ai.total, 0);
  });
});

describe("operatingCost", () => {
  it("leaves out the payments category when it is switched on", () => {
    const on = evaluate(scenario({ mau: 1000, sel: { payments: "stripe.cards" } }));
    const pay = cat(on, "payments").amount;
    assert.ok(pay > 0);
    const r = operatingCost(on);
    assertClose(r.cost, on.total - pay);
    assert.equal(r.paymentsExcluded, true);
  });
  it("changes nothing when payments is off", () => {
    const off = evaluate(scenario({ mau: 1000 }));
    assert.deepEqual(operatingCost(off), { cost: off.total, paymentsExcluded: false });
  });
});

describe("sweepScaling", () => {
  it("samples evenly on a log scale from 10 to 10 million", () => {
    const { data } = sweepScaling(scenario());
    assert.equal(SCALING_POINTS, 25);
    assert.equal(data.length, 25);
    assert.equal(data[0].mau, 10);
    assert.equal(data[6].mau, 316, "10^(1 + 6 x 6/24) = 10^2.5 = 316.2");
    assert.equal(data[12].mau, 10_000, "10^(1 + 6 x 12/24) = 10^4");
    assert.equal(data[24].mau, 10_000_000);
    const two = sweepScaling(scenario(), 2).data;
    assert.deepEqual(two.map((p) => p.mau), [10, 10_000_000]);
  });
  it("each point matches a direct evaluation", () => {
    const sc = scenario({ ai: DEFAULT_AI });
    const { data } = sweepScaling(sc);
    const direct = evaluate({ ...sc, mau: data[12].mau });
    assertClose(data[12].total, direct.total);
    assertClose(data[12].parts.ai, direct.ai.total);
    assertClose(data[12].parts.email, cat(direct, "email").amount);
  });
  it("reports where an automatic category changes plan", () => {
    const { switches } = sweepScaling(scenario());
    assert.ok(switches.length > 0, "free tiers run out somewhere between 10 and 10M users");
    for (const s of switches) {
      assert.notEqual(s.from, s.to);
      assert.ok(s.at >= 10 && s.at <= 10_000_000);
    }
  });
  it("a manual or off category never 'switches'", () => {
    const sel = Object.fromEntries(["hosting", "domains", "database", "storage", "auth", "email", "errors", "analytics"].map((c) => [c, "off"]));
    assert.deepEqual(sweepScaling(scenario({ sel })).switches, []);
  });
});

describe("defaults and helpers", () => {
  it("default AI features use catalog models and pass validation", () => {
    for (const f of DEFAULT_AI) assert.ok(LLM_BY_ID.has(f.model), f.model);
    for (const k of ["chat", "rag", "agent"] as const) assert.ok(LLM_BY_ID.has(AI_DEFAULTS[k].model), k);
    assert.deepEqual(validateAi(DEFAULT_AI), DEFAULT_AI);
  });
  it("pins the starting numbers", () => {
    assert.equal(DEFAULT_MAU, 5000);
    assert.deepEqual(PRESETS.map((p) => p.mau), [100, 5000, 100_000, 1_000_000]);
    assert.equal(AI_DEFAULTS.agent.steps, 8);
  });
  it("newAiFeature copies the starter numbers under the given id", () => {
    const f = newAiFeature("rag", "abc");
    assert.equal(f.id, "abc");
    assert.equal(f.name, "Document Q&A");
    assert.equal(f.kind, "rag");
  });
  it("clampMau keeps the count a whole number in range", () => {
    assert.deepEqual([MIN_MAU, MAX_MAU], [1, 100_000_000]);
    assert.equal(clampMau(NaN), DEFAULT_MAU);
    assert.equal(clampMau(Infinity), DEFAULT_MAU);
    assert.equal(clampMau(0), 1);
    assert.equal(clampMau(1), 1);
    assert.equal(clampMau(1.6), 2);
    assert.equal(clampMau(100_000_000), 100_000_000);
    assert.equal(clampMau(100_000_001), 100_000_000);
  });
});

describe("form helpers", () => {
  it("parseAmount reads numbers and refuses everything else", () => {
    assert.equal(parseAmount("12.5"), 12.5);
    assert.equal(parseAmount("0"), 0, "zero is a real answer, unlike an empty box");
    assert.equal(parseAmount(""), null);
    assert.equal(parseAmount("   "), null);
    assert.equal(parseAmount("abc"), null);
    assert.equal(parseAmount("Infinity"), null);
    assert.equal(parseAmount("-1"), null, "default minimum is 0");
  });
  it("parseAmount honours both ends of the range", () => {
    assert.equal(parseAmount("5", 5, 10), 5);
    assert.equal(parseAmount("4.99", 5, 10), null);
    assert.equal(parseAmount("10", 5, 10), 10);
    assert.equal(parseAmount("10.01", 5, 10), null);
  });
  it("withOverride returns a new object and never edits the old one", () => {
    const before = { emails: 5 };
    const set = withOverride(before, "requests", 9);
    assert.deepEqual(set, { emails: 5, requests: 9 });
    assert.deepEqual(before, { emails: 5 });
    const cleared = withOverride(set, "emails", null);
    assert.deepEqual(cleared, { requests: 9 });
    assert.deepEqual(set, { emails: 5, requests: 9 });
    assert.deepEqual(withOverride({}, "emails", 0), { emails: 0 }, "0 is kept, only null clears");
  });
});
