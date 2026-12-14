// Ties the estimator's pieces together: usage meters, vendor plans, AI features and the
// "what to charge" step. This is the one module the page calls.
//
// Pure (no React, no network), so it is unit tested with numbers worked out by hand.
import { computePlan, type PlanResult, type Usage } from "./estimator-cost.ts";
import { llmFeatureCost, type AiFeatureResult } from "./estimator-llm.ts";
import { CATEGORIES, validateAiFeatures, type AiFeature, type CategoryId } from "./estimator-schema.ts";
import { LLM_BY_ID, plansFor, type PlanRef } from "./estimator-catalog.ts";
import { CATEGORY_META, METERS, METER_BY_ID } from "./estimator-meters.ts";

/** Per category: "auto" = cheapest plan that can serve the usage, "off" = not used, or a plan id. */
export type Selection = Record<string, string>;
/** Usage numbers the visitor typed in, replacing the automatic guess for that meter. */
export type Overrides = Record<string, number>;

export interface Scenario {
  /** Monthly active users. */
  mau: number;
  sel: Selection;
  ov: Overrides;
  ai: AiFeature[];
}

export interface Option extends PlanRef {
  result: PlanResult;
}

export interface CategoryEval {
  id: CategoryId;
  mode: "off" | "auto" | "manual";
  /** Every plan of the category, priced at this usage. */
  options: Option[];
  chosen: Option | null;
  cheapestId: string | null;
  /** Counted toward the total (0 if off or the chosen plan is infeasible). */
  amount: number;
}

export interface AiEval {
  total: number;
  features: { feature: AiFeature; result: AiFeatureResult | null }[];
}

export interface Evaluation {
  usage: Usage;
  categories: CategoryEval[];
  ai: AiEval;
  total: number;
  /** Selected plans that can't serve the usage. */
  problems: { category: CategoryId; plan: Option }[];
}

/** Usage numbers rounded to this many decimals (cuts floating point noise like 0.30000000000000004). */
const USAGE_DECIMALS = 1000;

/** Automatic usage for every meter at `mau` users, with the visitor's overrides on top. */
export function resolveUsage(mau: number, ov: Overrides): Usage {
  const usage: Usage = {};
  for (const m of METERS) {
    // `Object.hasOwn`: an override named "constructor" must not be read from Object.prototype.
    usage[m.id] = Object.hasOwn(ov, m.id) ? ov[m.id] : Math.round((m.fixed + m.perUser * mau) * USAGE_DECIMALS) / USAGE_DECIMALS;
  }
  return usage;
}

const meterLabel = (id: string) => METER_BY_ID.get(id)?.label ?? id;

/** Price the whole scenario: every category, every AI feature, the total and the problems. */
export function evaluate(s: Scenario): Evaluation {
  const usage = resolveUsage(s.mau, s.ov);
  const problems: Evaluation["problems"] = [];

  const categories: CategoryEval[] = CATEGORIES.map((id) => {
    const options: Option[] = plansFor(id).map((ref) => ({
      ...ref,
      result: computePlan(ref.plan, usage, meterLabel),
    }));
    // "Cheapest" only considers plans that can serve the usage and are allowed for commercial
    // use, so a hobby-only tier never wins by default.
    const feasible = options.filter((o) => o.result.feasible && o.plan.commercialUse);
    const cheapest = feasible.length
      ? feasible.reduce((a, b) => (b.result.total < a.result.total ? b : a))
      : null;

    const raw = (Object.hasOwn(s.sel, id) ? s.sel[id] : undefined) ?? (CATEGORY_META[id].defaultOn ? "auto" : "off");
    const mode: CategoryEval["mode"] = raw === "off" ? "off" : raw === "auto" ? "auto" : "manual";

    let chosen: Option | null = null;
    if (mode === "auto") chosen = cheapest;
    // An unknown plan id (an old saved link) falls back to the cheapest plan.
    if (mode === "manual") chosen = options.find((o) => o.id === raw) ?? cheapest;

    if (chosen && !chosen.result.feasible) problems.push({ category: id, plan: chosen });

    return {
      id,
      mode,
      options,
      chosen,
      cheapestId: cheapest?.id ?? null,
      amount: chosen && chosen.result.feasible ? chosen.result.total : 0,
    };
  });

  const features = s.ai.map((feature) => {
    const model = LLM_BY_ID.get(feature.model);
    return { feature, result: model ? llmFeatureCost(feature, model, s.mau) : null };
  });
  const aiTotal = features.reduce((sum, f) => sum + (f.result?.monthly ?? 0), 0);

  return {
    usage,
    categories,
    ai: { total: aiTotal, features },
    total: categories.reduce((sum, c) => sum + c.amount, 0) + aiTotal,
    problems,
  };
}

/**
 * The operating cost a price has to cover. Payment processing fees are worked out inside the price
 * itself (see `requiredPrice`), so the "payments" category is taken out here to avoid counting it twice.
 */
export function operatingCost(ev: Evaluation): { cost: number; paymentsExcluded: boolean } {
  const payments = ev.categories.find((c) => c.id === "payments");
  const excluded = payments && payments.mode !== "off" ? payments.amount : 0;
  return { cost: ev.total - excluded, paymentsExcluded: excluded > 0 };
}

// ---- "how does the cost scale?" ---------------------------------------------------------------

export interface ScalingPoint {
  mau: number;
  total: number;
  /** Cost per category (and "ai") at this many users. */
  parts: Record<string, number>;
}

export interface PlanSwitch {
  category: CategoryId;
  from: string;
  to: string;
  /** Approximate user count where the cheapest plan changed. */
  at: number;
}

/** Sample points between 10 and 10 million users, evenly spaced on a log scale. */
export const SCALING_POINTS = 25;
const SCALING_MIN_EXP = 1;
const SCALING_MAX_EXP = 7;

/**
 * Price the same stack at many user counts, and note where a category set to "Cheapest available"
 * moves to a different plan (a free tier running out, for example).
 */
export function sweepScaling(scenario: Scenario, points = SCALING_POINTS): { data: ScalingPoint[]; switches: PlanSwitch[] } {
  const data: ScalingPoint[] = [];
  const switches: PlanSwitch[] = [];
  const previous: Record<string, string> = {};

  for (let i = 0; i < points; i++) {
    const mau = Math.round(10 ** (SCALING_MIN_EXP + ((SCALING_MAX_EXP - SCALING_MIN_EXP) * i) / (points - 1)));
    const ev = evaluate({ ...scenario, mau });
    const parts: Record<string, number> = {};
    for (const c of ev.categories) {
      parts[c.id] = c.amount;
      if (c.mode === "auto") {
        const name = c.chosen ? `${c.chosen.vendor.name} ${c.chosen.plan.name}` : "custom quote";
        if (previous[c.id] !== undefined && previous[c.id] !== name) {
          switches.push({ category: c.id, from: previous[c.id], to: name, at: Number(mau.toPrecision(2)) });
        }
        previous[c.id] = name;
      }
    }
    parts.ai = ev.ai.total;
    data.push({ mau, total: ev.total, parts });
  }
  return { data, switches };
}

// ---- defaults ---------------------------------------------------------------------------------

export const DEFAULT_MAU = 5000;
export const MIN_MAU = 1;
export const MAX_MAU = 100_000_000;

export const AI_DEFAULTS: Record<AiFeature["kind"], Omit<AiFeature, "id">> = {
  chat: {
    kind: "chat",
    name: "Chat assistant",
    model: "claude-sonnet-5-5",
    requestsPerUser: 12,
    inputTokens: 1800,
    outputTokens: 400,
    steps: 1,
    contextGrowth: 0,
    cacheHit: 0.5,
    batchShare: 0,
  },
  rag: {
    kind: "rag",
    name: "Document Q&A",
    model: "claude-haiku-5-5",
    requestsPerUser: 6,
    inputTokens: 5000,
    outputTokens: 500,
    steps: 1,
    contextGrowth: 0,
    cacheHit: 0.3,
    batchShare: 0,
  },
  agent: {
    kind: "agent",
    name: "Agent runs",
    model: "claude-sonnet-5-5",
    requestsPerUser: 1,
    inputTokens: 4000,
    outputTokens: 500,
    steps: 8,
    contextGrowth: 1500,
    cacheHit: 0.8,
    batchShare: 0,
  },
};

/** A new feature of the given kind with starter numbers. The id only has to be unique on the page. */
export function newAiFeature(kind: AiFeature["kind"], id: string): AiFeature {
  return { id, ...AI_DEFAULTS[kind] };
}

export const DEFAULT_AI: AiFeature[] = [
  { id: "chat", ...AI_DEFAULTS.chat },
  { id: "agent", ...AI_DEFAULTS.agent },
];

export const DEFAULT_SEL: Selection = {};
export const DEFAULT_OV: Overrides = {};

export const PRESETS = [
  { label: "Hobby", mau: 100 },
  { label: "Startup", mau: 5_000 },
  { label: "Growth", mau: 100_000 },
  { label: "Scale", mau: 1_000_000 },
];

/** Check a list of AI features that came from outside; null if anything is wrong. */
export const validateAi = validateAiFeatures;

/** Keep a typed-in user count a whole number inside the supported range. */
export function clampMau(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_MAU;
  return Math.min(MAX_MAU, Math.max(MIN_MAU, Math.round(value)));
}

// ---- small editing helpers for the page's form fields -------------------------------------------

/**
 * Read a number the visitor typed. Returns null for an empty box, text that isn't a number, or a
 * value outside [min, max], so the caller can simply ignore the keystroke.
 */
export function parseAmount(text: string, min = 0, max = Infinity): number | null {
  // `Number("")` is 0, which would silently turn an empty box into a zero, so check for it first.
  if (text.trim() === "") return null;
  const n = Number(text);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

/** A copy of the usage overrides with one meter set, or cleared when `value` is null. */
export function withOverride(ov: Overrides, meterId: string, value: number | null): Overrides {
  // Spreading into a new object (rather than editing `ov`) is what lets React notice the change.
  const next = { ...ov };
  if (value === null) delete next[meterId];
  else next[meterId] = value;
  return next;
}
