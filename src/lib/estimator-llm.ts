// Cost of one AI feature (chat, document Q&A or an agent) for a month, from token prices.
// Pure maths; ported from the standalone cost-estimator project.
import type { AiFeature, LlmModel } from "./estimator-schema.ts";

export interface AiFeatureResult {
  /** Monthly cost in USD. */
  monthly: number;
  /** Cost of one request / agent run in USD. */
  perRun: number;
  runs: number;
  inputTokensPerRun: number;
  outputTokensPerRun: number;
}

/** Prices are quoted per million tokens. */
const TOKENS_PER_PRICE_UNIT = 1_000_000;
/** The batch API charges half price. */
const BATCH_DISCOUNT = 0.5;
/** When a model lists no cache-write price, assume the common "25% more than input" premium. */
const DEFAULT_CACHE_WRITE_MULTIPLIER = 1.25;

/**
 * Cost of one AI feature for a month.
 *
 * Agents re-send their growing context on every step, so for S steps with a starting context C
 * and growth g per step the input tokens are
 *   S*C + g*S(S-1)/2
 * (quadratic in steps). Cached input is billed at the cache-read rate; for agents the context is
 * also written to the cache once per run, which costs the write premium over the normal input price.
 */
export function llmFeatureCost(f: AiFeature, model: LlmModel, users: number): AiFeatureResult {
  const runs = users * f.requestsPerUser;
  const steps = f.kind === "agent" ? Math.max(1, f.steps) : 1;
  const growth = f.kind === "agent" ? f.contextGrowth : 0;

  const inTok = steps * f.inputTokens + (growth * steps * (steps - 1)) / 2;
  const outTok = steps * f.outputTokens;

  // A model with no cache-read price can't use the cache at all.
  const canCache = model.cacheReadPerM !== undefined;
  const hit = canCache ? f.cacheHit : 0;
  const cachedTok = inTok * hit;
  const freshTok = inTok - cachedTok;

  const writePrice = model.cacheWritePerM ?? model.inputPerM * DEFAULT_CACHE_WRITE_MULTIPLIER;
  // The context at the last step is the biggest thing an agent writes to the cache in one run.
  const writtenTok =
    hit > 0 && f.kind === "agent" ? Math.min(inTok, f.inputTokens + growth * (steps - 1)) : 0;

  const raw =
    (freshTok * model.inputPerM +
      cachedTok * (model.cacheReadPerM ?? 0) +
      writtenTok * Math.max(0, writePrice - model.inputPerM) +
      outTok * model.outputPerM) /
    TOKENS_PER_PRICE_UNIT;

  const perRun = raw * (1 - BATCH_DISCOUNT * f.batchShare);
  return {
    monthly: perRun * runs,
    perRun,
    runs,
    inputTokensPerRun: inTok,
    outputTokensPerRun: outTok,
  };
}
