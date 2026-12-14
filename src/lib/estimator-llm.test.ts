// Tests for AI token costs. Model used unless stated: $2 input, $10 output, $0.10 cache read,
// $2.50 cache write per million tokens. Every expected number is worked out by hand.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { llmFeatureCost } from "./estimator-llm.ts";
import { normalizeAiFeature, normalizeLlmModel } from "./estimator-schema.ts";
import { assertClose } from "./test-helpers.ts";

const model = (m: object = {}) =>
  normalizeLlmModel({
    id: "m", provider: "anthropic", name: "M", tier: "balanced",
    inputPerM: 2, outputPerM: 10, cacheReadPerM: 0.1, cacheWritePerM: 2.5, ...m,
  });
const feature = (f: object) =>
  normalizeAiFeature({ id: "f", kind: "chat", name: "F", model: "m", requestsPerUser: 12, inputTokens: 1800, outputTokens: 400, ...f });

describe("llmFeatureCost", () => {
  it("chat: half the input is cached", () => {
    const r = llmFeatureCost(feature({ cacheHit: 0.5 }), model(), 1000);
    // fresh 900 x 2 = 1800, cached 900 x 0.1 = 90, output 400 x 10 = 4000 -> 5890 / 1e6 = 0.00589 per request
    assertClose(r.perRun, 0.00589);
    assert.equal(r.runs, 12_000, "1000 users x 12 requests");
    assertClose(r.monthly, 70.68, "0.00589 x 12,000");
    assert.equal(r.inputTokensPerRun, 1800);
    assert.equal(r.outputTokensPerRun, 400);
  });

  it("chat ignores agent settings (steps and growth)", () => {
    const r = llmFeatureCost(feature({ steps: 8, contextGrowth: 999 }), model({ cacheReadPerM: undefined }), 1);
    assert.equal(r.inputTokensPerRun, 1800, "one step, no growth");
    assert.equal(r.outputTokensPerRun, 400);
  });

  it("a model with no cache price cannot use the cache", () => {
    const r = llmFeatureCost(feature({ cacheHit: 0.9 }), model({ cacheReadPerM: undefined, cacheWritePerM: undefined }), 1);
    // all 1800 fresh x 2 = 3600, output 4000 -> 7600 / 1e6
    assertClose(r.perRun, 0.0076);
  });

  it("agent: input grows every step and the context is written to the cache once", () => {
    const f = feature({ kind: "agent", requestsPerUser: 1, inputTokens: 4000, outputTokens: 500, steps: 8, contextGrowth: 1500, cacheHit: 0.8 });
    const r = llmFeatureCost(f, model(), 1000);
    // input = 8 x 4000 + 1500 x 8 x 7 / 2 = 32,000 + 42,000 = 74,000; output = 8 x 500 = 4,000
    assert.equal(r.inputTokensPerRun, 74_000);
    assert.equal(r.outputTokensPerRun, 4_000);
    // cached 59,200 x 0.1 = 5,920; fresh 14,800 x 2 = 29,600; output 4,000 x 10 = 40,000
    // written = min(74,000, 4,000 + 1,500 x 7 = 14,500) x (2.5 - 2) = 7,250
    // sum 82,770 / 1e6 = 0.08277 per run
    assertClose(r.perRun, 0.08277);
    assertClose(r.monthly, 82.77, "x 1000 runs");
  });

  it("agent with one step has no growth", () => {
    const r = llmFeatureCost(feature({ kind: "agent", steps: 1, contextGrowth: 500 }), model(), 1);
    assert.equal(r.inputTokensPerRun, 1800);
  });

  it("without a cache-write price the premium is 25% over the input price", () => {
    const m = model({ inputPerM: 4, outputPerM: 0, cacheReadPerM: 0.4, cacheWritePerM: undefined });
    const f = feature({ kind: "agent", requestsPerUser: 1, inputTokens: 1000, outputTokens: 0, steps: 2, contextGrowth: 500, cacheHit: 1 });
    // input = 2 x 1000 + 500 x 2 x 1 / 2 = 2,500, all cached: 2,500 x 0.4 = 1,000
    // written = min(2,500, 1,000 + 500 x 1) = 1,500 x (4 x 1.25 - 4 = 1) = 1,500 -> 2,500 / 1e6
    assertClose(llmFeatureCost(f, m, 1).perRun, 0.0025);
  });

  it("a cache-write price below the input price adds no premium", () => {
    const m = model({ cacheWritePerM: 1 });
    const f = feature({ kind: "agent", requestsPerUser: 1, inputTokens: 1000, outputTokens: 0, steps: 1, cacheHit: 1 });
    // cached 1,000 x 0.1 = 100; premium max(0, 1 - 2) = 0 -> 100 / 1e6
    assertClose(llmFeatureCost(f, m, 1).perRun, 0.0001);
  });

  it("no cache hits means nothing is written to the cache either", () => {
    const f = feature({ kind: "agent", requestsPerUser: 1, inputTokens: 1000, outputTokens: 0, steps: 1, cacheHit: 0 });
    assertClose(llmFeatureCost(f, model(), 1).perRun, 0.002, "1,000 x 2 / 1e6");
  });

  it("batch share gives half price on that share of requests", () => {
    const base = llmFeatureCost(feature({ cacheHit: 0.5 }), model(), 1).perRun;
    assertClose(llmFeatureCost(feature({ cacheHit: 0.5, batchShare: 1 }), model(), 1).perRun, base * 0.5);
    assertClose(llmFeatureCost(feature({ cacheHit: 0.5, batchShare: 0.5 }), model(), 1).perRun, base * 0.75);
  });

  it("zero users cost nothing", () => {
    const r = llmFeatureCost(feature({}), model(), 0);
    assert.equal(r.monthly, 0);
    assert.equal(r.runs, 0);
  });
});
