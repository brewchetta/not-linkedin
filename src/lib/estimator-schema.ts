// Shapes (types) and strict checks for the app feature cost estimator's data.
//
// WHY hand-written checks and not a schema library? The estimator was first built as a separate
// project with the `zod` library. NotLinkedIn has no such dependency and its unit tests run on
// Node's built-in runner, so the same rules are written here as small plain functions. Each
// `normalize...` function takes UNTRUSTED data (a JSON file, or a value a visitor put in the URL)
// and either returns a clean, fully-filled-in object or throws / returns null. The rest of the
// code can then trust the types.
//
// No `server-only` and no `@/` imports on purpose, so Node can import this file in a test.

/** The groups of services an app needs. Each gets its own row in the estimate. */
export const CATEGORIES = [
  "hosting",
  "domains",
  "database",
  "cache",
  "storage",
  "auth",
  "email",
  "sms",
  "payments",
  "errors",
  "analytics",
  "search",
  "maps",
] as const;
export type CategoryId = (typeof CATEGORIES)[number];

/**
 * One pricing band. `upTo` is an ABSOLUTE usage bound (null = no upper bound), so a vendor's
 * published bands ("50k-100k", "100k-1M") can be copied over as they are.
 */
export interface Tier {
  upTo: number | null;
  unitPrice?: number; // graduated / volume
  flat?: number; // step
}

/** How a charge turns usage into dollars (see `chargeAmount` in estimator-cost.ts). */
export const CHARGE_MODELS = ["per_unit", "percent", "package", "graduated", "volume", "step"] as const;
export type ChargeModel = (typeof CHARGE_MODELS)[number];

export interface Charge {
  meter: string;
  label?: string;
  model: ChargeModel;
  /** Prices are quoted per `per` units (e.g. per 1,000 emails). Default 1. */
  per: number;
  /** Free units used up before this charge starts billing. Default 0. */
  included: number;
  unitPrice?: number;
  packageSize?: number;
  tiers?: Tier[];
}

export interface Cap {
  meter: string;
  limit: number;
}

export interface Plan {
  id: string;
  name: string;
  tier: "free" | "paid";
  /** Flat monthly platform fee. */
  base: number;
  /** Usage counts toward this minimum, e.g. "$50/mo minimum". */
  minCommit?: number;
  /** Monthly usage credit bundled with the fee (Vercel Pro's $20, etc.). */
  credit: number;
  /** If true, usage past `credit` is blocked rather than billed. */
  hardCreditCap: boolean;
  commercialUse: boolean;
  charges: Charge[];
  /** Free-tier style limits: above them the plan can't serve the usage. */
  caps: Cap[];
  notes: string[];
}

export type Confidence = "high" | "medium" | "low";

export interface Vendor {
  id: string;
  name: string;
  category: CategoryId;
  sourceUrl: string;
  /** `YYYY-MM-DD`: when someone last checked the prices against the vendor's page. */
  lastVerified: string;
  confidence: Confidence;
  plans: Plan[];
}

export interface LlmModel {
  id: string;
  provider: "anthropic" | "openai" | "google";
  name: string;
  /** USD per 1M tokens. */
  inputPerM: number;
  outputPerM: number;
  cacheReadPerM?: number;
  cacheWritePerM?: number;
  tier: "flagship" | "balanced" | "small";
  notes?: string;
}

export interface LlmCatalog {
  sourceUrls: string[];
  lastVerified: string;
  confidence: Confidence;
  models: LlmModel[];
}

export const AI_KINDS = ["chat", "rag", "agent"] as const;
export type AiKind = (typeof AI_KINDS)[number];

export interface AiFeature {
  id: string;
  kind: AiKind;
  name: string;
  model: string;
  /** Requests (or agent runs) per monthly active user per month. */
  requestsPerUser: number;
  /** Input tokens per request (agent: the starting context). */
  inputTokens: number;
  /** Output tokens per request (agent: per step). */
  outputTokens: number;
  /** Agent only: model calls per run. */
  steps: number;
  /** Agent only: context tokens added per step (tool results, history). */
  contextGrowth: number;
  /** Share of input tokens served from the prompt cache (0-1). */
  cacheHit: number;
  /** Share of requests sent through a 50%-off batch API (0-1). */
  batchShare: number;
}

// ---- tiny checking helpers --------------------------------------------------------------------
// Every one returns the value, or throws a message naming the field (so a bad catalog row is
// easy to find). `validate` catches the throw and turns it into `null` for URL input.

type Obj = Record<string, unknown>;

function obj(v: unknown, where: string): Obj {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error(`${where}: must be an object`);
  return v as Obj;
}

function str(v: unknown, where: string): string {
  if (typeof v !== "string" || v === "") throw new Error(`${where}: must be a non-empty string`);
  return v;
}

/** A finite number in [min, max]. `Number.isFinite` also rejects NaN and Infinity. */
function num(v: unknown, where: string, min: number, max = Infinity): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) {
    throw new Error(`${where}: must be a number from ${min} to ${max}`);
  }
  return v;
}

/** Same, but a missing value (undefined) becomes `fallback`. */
function numOr(v: unknown, where: string, fallback: number, min: number, max = Infinity): number {
  return v === undefined ? fallback : num(v, where, min, max);
}

function bool(v: unknown, where: string, fallback: boolean): boolean {
  if (v === undefined) return fallback;
  if (typeof v !== "boolean") throw new Error(`${where}: must be true or false`);
  return v;
}

function oneOf<T extends string>(v: unknown, where: string, allowed: readonly T[]): T {
  // `includes` with a typed array: the cast is safe because we only return after the check.
  if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) {
    throw new Error(`${where}: must be one of ${allowed.join(", ")}`);
  }
  return v as T;
}

function list(v: unknown, where: string): unknown[] {
  if (!Array.isArray(v)) throw new Error(`${where}: must be a list`);
  return v;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function isoDay(v: unknown, where: string): string {
  if (typeof v !== "string" || !ISO_DAY.test(v)) throw new Error(`${where}: must look like 2026-12-14`);
  return v;
}

/** Only https links: these end up in `href`, and `javascript:` links must never get through. */
function httpsUrl(v: unknown, where: string): string {
  const s = str(v, where);
  if (!s.startsWith("https://")) throw new Error(`${where}: must be an https link`);
  return s;
}

// ---- charges and plans ------------------------------------------------------------------------

function normalizeTier(v: unknown, where: string): Tier {
  const o = obj(v, where);
  // `upTo` must be present: a positive number, or null for "no upper bound".
  const upTo = o.upTo === null ? null : num(o.upTo, `${where}.upTo`, Number.MIN_VALUE);
  const tier: Tier = { upTo };
  if (o.unitPrice !== undefined) tier.unitPrice = num(o.unitPrice, `${where}.unitPrice`, 0);
  if (o.flat !== undefined) tier.flat = num(o.flat, `${where}.flat`, 0);
  return tier;
}

export function normalizeCharge(v: unknown, where = "charge"): Charge {
  const o = obj(v, where);
  const meter = str(o.meter, `${where}.meter`);
  const model = oneOf(o.model, `${where}.model`, CHARGE_MODELS);
  const bad = (message: string): never => {
    throw new Error(`${where} ${meter} (${model}): ${message}`);
  };

  const charge: Charge = {
    meter,
    model,
    per: numOr(o.per, `${where}.per`, 1, Number.MIN_VALUE),
    included: numOr(o.included, `${where}.included`, 0, 0),
  };
  if (o.label !== undefined) charge.label = str(o.label, `${where}.label`);
  if (o.unitPrice !== undefined) charge.unitPrice = num(o.unitPrice, `${where}.unitPrice`, 0);
  if (o.packageSize !== undefined) charge.packageSize = num(o.packageSize, `${where}.packageSize`, Number.MIN_VALUE);

  if (model === "per_unit" || model === "percent") {
    if (charge.unitPrice === undefined) bad("needs unitPrice");
  } else if (model === "package") {
    if (charge.unitPrice === undefined || charge.packageSize === undefined) bad("needs unitPrice and packageSize");
  } else {
    // graduated, volume and step all need a list of bands.
    const tiers = list(o.tiers ?? [], `${where}.tiers`).map((t, i) => normalizeTier(t, `${where}.tiers[${i}]`));
    if (tiers.length === 0) bad("needs tiers");
    if (model === "step") {
      if (tiers.some((t) => t.flat === undefined)) bad("every tier needs flat");
    } else {
      if (tiers.some((t) => t.unitPrice === undefined)) bad("every tier needs unitPrice");
      if (tiers[tiers.length - 1].upTo !== null) bad("last tier must be unbounded (upTo: null)");
    }
    // Bounds must strictly increase (null counts as infinity).
    const bounds = tiers.map((t) => t.upTo ?? Infinity);
    if (bounds.some((b, i) => i > 0 && b <= bounds[i - 1])) bad("tier bounds must increase");
    charge.tiers = tiers;
  }
  return charge;
}

export function normalizePlan(v: unknown, where = "plan"): Plan {
  const o = obj(v, where);
  const plan: Plan = {
    id: str(o.id, `${where}.id`),
    name: str(o.name, `${where}.name`),
    tier: oneOf(o.tier, `${where}.tier`, ["free", "paid"] as const),
    base: numOr(o.base, `${where}.base`, 0, 0),
    credit: numOr(o.credit, `${where}.credit`, 0, 0),
    hardCreditCap: bool(o.hardCreditCap, `${where}.hardCreditCap`, false),
    commercialUse: bool(o.commercialUse, `${where}.commercialUse`, true),
    charges: list(o.charges ?? [], `${where}.charges`).map((c, i) => normalizeCharge(c, `${where}.charges[${i}]`)),
    caps: list(o.caps ?? [], `${where}.caps`).map((c, i) => {
      const cap = obj(c, `${where}.caps[${i}]`);
      return {
        meter: str(cap.meter, `${where}.caps[${i}].meter`),
        limit: num(cap.limit, `${where}.caps[${i}].limit`, Number.MIN_VALUE),
      };
    }),
    notes: list(o.notes ?? [], `${where}.notes`).map((n, i) => str(n, `${where}.notes[${i}]`)),
  };
  if (o.minCommit !== undefined) plan.minCommit = num(o.minCommit, `${where}.minCommit`, 0);
  return plan;
}

export function normalizeVendor(v: unknown, where = "vendor"): Vendor {
  const o = obj(v, where);
  const plans = list(o.plans, `${where}.plans`).map((p, i) => normalizePlan(p, `${where}.plans[${i}]`));
  if (plans.length === 0) throw new Error(`${where}.plans: needs at least one plan`);
  return {
    id: str(o.id, `${where}.id`),
    name: str(o.name, `${where}.name`),
    category: oneOf(o.category, `${where}.category`, CATEGORIES),
    sourceUrl: httpsUrl(o.sourceUrl, `${where}.sourceUrl`),
    lastVerified: isoDay(o.lastVerified, `${where}.lastVerified`),
    confidence: o.confidence === undefined ? "medium" : oneOf(o.confidence, `${where}.confidence`, ["high", "medium", "low"] as const),
    plans,
  };
}

export function normalizeVendors(v: unknown): Vendor[] {
  return list(v, "vendors").map((x, i) => normalizeVendor(x, `vendors[${i}]`));
}

// ---- LLM catalog and AI features --------------------------------------------------------------

export function normalizeLlmModel(v: unknown, where = "model"): LlmModel {
  const o = obj(v, where);
  const m: LlmModel = {
    id: str(o.id, `${where}.id`),
    provider: oneOf(o.provider, `${where}.provider`, ["anthropic", "openai", "google"] as const),
    name: str(o.name, `${where}.name`),
    inputPerM: num(o.inputPerM, `${where}.inputPerM`, 0),
    outputPerM: num(o.outputPerM, `${where}.outputPerM`, 0),
    tier: oneOf(o.tier, `${where}.tier`, ["flagship", "balanced", "small"] as const),
  };
  if (o.cacheReadPerM !== undefined) m.cacheReadPerM = num(o.cacheReadPerM, `${where}.cacheReadPerM`, 0);
  if (o.cacheWritePerM !== undefined) m.cacheWritePerM = num(o.cacheWritePerM, `${where}.cacheWritePerM`, 0);
  if (o.notes !== undefined) m.notes = str(o.notes, `${where}.notes`);
  return m;
}

export function normalizeLlmCatalog(v: unknown): LlmCatalog {
  const o = obj(v, "llm");
  const models = list(o.models, "llm.models").map((m, i) => normalizeLlmModel(m, `llm.models[${i}]`));
  if (models.length === 0) throw new Error("llm.models: needs at least one model");
  return {
    sourceUrls: list(o.sourceUrls, "llm.sourceUrls").map((u, i) => httpsUrl(u, `llm.sourceUrls[${i}]`)),
    lastVerified: isoDay(o.lastVerified, "llm.lastVerified"),
    confidence: oneOf(o.confidence, "llm.confidence", ["high", "medium", "low"] as const),
    models,
  };
}

export function normalizeAiFeature(v: unknown, where = "ai"): AiFeature {
  const o = obj(v, where);
  return {
    id: str(o.id, `${where}.id`),
    kind: oneOf(o.kind, `${where}.kind`, AI_KINDS),
    name: str(o.name, `${where}.name`),
    model: str(o.model, `${where}.model`),
    requestsPerUser: num(o.requestsPerUser, `${where}.requestsPerUser`, 0),
    inputTokens: num(o.inputTokens, `${where}.inputTokens`, 0),
    outputTokens: num(o.outputTokens, `${where}.outputTokens`, 0),
    steps: numOr(o.steps, `${where}.steps`, 1, 1),
    contextGrowth: numOr(o.contextGrowth, `${where}.contextGrowth`, 0, 0),
    cacheHit: numOr(o.cacheHit, `${where}.cacheHit`, 0, 0, 1),
    batchShare: numOr(o.batchShare, `${where}.batchShare`, 0, 0, 1),
  };
}

/** At most this many AI features (a long list makes the page slow and the numbers meaningless). */
export const MAX_AI_FEATURES = 12;

/**
 * Wrap a normalizer so bad input gives `null` instead of an exception. Used for anything a visitor
 * could have typed, so a broken saved scenario falls back to the defaults instead of crashing.
 */
export function validate<T>(normalize: (v: unknown) => T): (v: unknown) => T | null {
  return (v) => {
    try {
      return normalize(v);
    } catch {
      return null;
    }
  };
}

export const validateAiFeatures = validate((v: unknown): AiFeature[] => {
  const items = list(v, "ai");
  if (items.length > MAX_AI_FEATURES) throw new Error("ai: too many features");
  return items.map((x, i) => normalizeAiFeature(x, `ai[${i}]`));
});
