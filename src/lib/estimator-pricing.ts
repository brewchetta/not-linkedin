// "What should I charge?": the monthly price per paying user that covers the estimated costs.
// Pure maths; ported from the standalone cost-estimator project.

export interface PricingSettings {
  /** Percent of active users who pay (0.1-100). */
  share: number;
  /** Target profit as a percent of revenue (0-90). 0 = break even. */
  margin: number;
  /** Include payment processing fees in the price. */
  fees: boolean;
  /** Processor fee as a percent of each charge (0-20). */
  feePercent: number;
  /** Processor fee in dollars per charge (0-5). */
  feeFixed: number;
}

export const DEFAULT_PRICING: PricingSettings = {
  share: 5,
  margin: 0,
  fees: true,
  feePercent: 2.9,
  feeFixed: 0.3,
};

export interface PricingResult {
  feasible: boolean;
  payers: number;
  /** Monthly price each paying user must be charged. */
  pricePerPayer: number;
  /** Revenue spread across all active users, free and paid. */
  pricePerUser: number;
  revenue: number;
  operatingCost: number;
  fees: number;
  profit: number;
}

/**
 * Check pricing settings that came from outside (a saved scenario). Returns clean settings, or
 * null if anything is missing or out of range.
 */
export function validatePricing(v: unknown): PricingSettings | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  const inRange = (x: unknown, min: number, max: number): x is number =>
    typeof x === "number" && Number.isFinite(x) && x >= min && x <= max;
  if (
    !inRange(o.share, 0.1, 100) ||
    !inRange(o.margin, 0, 90) ||
    typeof o.fees !== "boolean" ||
    !inRange(o.feePercent, 0, 20) ||
    !inRange(o.feeFixed, 0, 5)
  ) {
    return null;
  }
  return { share: o.share, margin: o.margin, fees: o.fees, feePercent: o.feePercent, feeFixed: o.feeFixed };
}

/**
 * The monthly price per paying user that covers operating costs, payment processing fees and the
 * target margin:
 *
 *   revenue = cost + fees + margin * revenue
 *   fees    = feePercent * revenue + feeFixed * payers
 *   => revenue = (cost + feeFixed * payers) / (1 - margin - feePercent)
 *
 * Infeasible when nobody pays, or when margin plus fees consume all revenue.
 */
export function requiredPrice(cost: number, users: number, s: PricingSettings): PricingResult {
  const payers = (users * s.share) / 100;
  const pct = s.fees ? s.feePercent / 100 : 0;
  const fixed = s.fees ? s.feeFixed : 0;
  const margin = s.margin / 100;
  const denominator = 1 - margin - pct;

  const empty: PricingResult = {
    feasible: false,
    payers,
    pricePerPayer: 0,
    pricePerUser: 0,
    revenue: 0,
    operatingCost: cost,
    fees: 0,
    profit: 0,
  };
  if (payers <= 0 || denominator <= 0) return empty;

  const revenue = (cost + fixed * payers) / denominator;
  const fees = pct * revenue + fixed * payers;
  return {
    feasible: true,
    payers,
    pricePerPayer: revenue / payers,
    pricePerUser: revenue / users,
    revenue,
    operatingCost: cost,
    fees,
    profit: revenue - fees - cost,
  };
}

/** Nearest friendly price point at or above `price`, like $4.99. Null under $1. */
export function pricePoint(price: number): number | null {
  if (price < 1) return null;
  const candidate = Math.ceil(price) - 0.01;
  return candidate >= price ? candidate : Math.ceil(price) + 0.99;
}
