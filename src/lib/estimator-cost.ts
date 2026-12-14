// The price engine: turns "how much of each meter you use" into dollars for one plan.
//
// Pure functions only (no network, no globals), so every rule can be unit-tested with numbers
// worked out by hand. Ported from the standalone cost-estimator project.
import type { Charge, Plan } from "./estimator-schema.ts";

/** Usage per meter id for one month, e.g. `{ emails: 25000, db_storage_gb: 3 }`. */
export type Usage = Record<string, number>;

export interface LineItem {
  label: string;
  amount: number;
  kind: "base" | "usage" | "credit" | "minimum";
  meter?: string;
  usage?: number;
}

export interface PlanResult {
  total: number;
  lines: LineItem[];
  /** False when the plan cannot serve this usage (free-tier cap, top of a step table, hard credit cap). */
  feasible: boolean;
  reasons: string[];
}

export interface ChargeResult {
  amount: number;
  feasible: boolean;
  reason?: string;
}

/** Floating point sums drift by tiny amounts; this is "close enough to equal" for dollars. */
const EPSILON = 1e-9;

/** Dollars for ONE charge line at a given usage. Six ways to price, see `ChargeModels` in the schema. */
export function chargeAmount(c: Charge, usage: number): ChargeResult {
  // Units left after the free allowance. Never negative.
  const billable = Math.max(0, usage - c.included);

  switch (c.model) {
    case "per_unit":
      // Price is quoted "per `per` units", e.g. $0.60 per 1,000,000 invocations.
      return { amount: (billable / c.per) * (c.unitPrice ?? 0), feasible: true };

    case "percent":
      // unitPrice is a fraction (0.029 = 2.9%), so usage in dollars times it is the fee.
      return { amount: billable * (c.unitPrice ?? 0), feasible: true };

    case "package": {
      // Sold in blocks: one unit over a block boundary buys the whole next block.
      const packs = Math.ceil(billable / (c.packageSize ?? 1));
      return { amount: packs * (c.unitPrice ?? 0), feasible: true };
    }

    case "graduated": {
      // Each band prices only the usage that falls inside it (like income tax brackets).
      // The free allowance eats the bottom of the first bands.
      let lower = 0;
      let sum = 0;
      for (const t of c.tiers ?? []) {
        const hi = t.upTo ?? Infinity;
        const start = Math.max(lower, c.included);
        const end = Math.min(usage, hi);
        if (end > start) sum += ((end - start) / c.per) * (t.unitPrice ?? 0);
        lower = hi;
        if (usage <= hi) break;
      }
      return { amount: sum, feasible: true };
    }

    case "volume": {
      // The band you reach sets ONE price for all billable usage.
      const tier = (c.tiers ?? []).find((t) => usage <= (t.upTo ?? Infinity));
      return { amount: (billable / c.per) * (tier?.unitPrice ?? 0), feasible: true };
    }

    case "step": {
      // The band you fall into has a flat monthly price. Above the top band there is no
      // published price ("contact sales"), so the plan cannot serve that usage.
      const tier = (c.tiers ?? []).find((t) => usage <= (t.upTo ?? Infinity));
      if (!tier) {
        return {
          amount: 0,
          feasible: false,
          reason: "Usage is above the largest published tier (contact sales)",
        };
      }
      return { amount: tier.flat ?? 0, feasible: true };
    }
  }
}

/**
 * Price one plan for one month of usage.
 * total = base + max(0, metered - credit), raised to `minCommit` if that is higher.
 */
export function computePlan(
  plan: Plan,
  usage: Usage,
  meterLabel: (id: string) => string = (id) => id,
): PlanResult {
  const lines: LineItem[] = [];
  const reasons: string[] = [];
  let feasible = true;

  if (plan.base > 0) lines.push({ label: "Plan fee", amount: plan.base, kind: "base" });

  let metered = 0;
  for (const c of plan.charges) {
    const u = usage[c.meter] ?? 0;
    const r = chargeAmount(c, u);
    if (!r.feasible) {
      feasible = false;
      if (r.reason) reasons.push(`${meterLabel(c.meter)}: ${r.reason}`);
    }
    metered += r.amount;
    if (r.amount > 0) {
      lines.push({
        label: c.label ?? meterLabel(c.meter),
        amount: r.amount,
        kind: "usage",
        meter: c.meter,
        usage: u,
      });
    }
  }

  // The bundled credit can only cancel usage charges, never the plan fee.
  const creditApplied = Math.min(plan.credit, metered);
  if (creditApplied > 0) {
    lines.push({ label: "Included usage credit", amount: -creditApplied, kind: "credit" });
  }
  // Some plans stop working at the credit instead of billing overage.
  if (plan.hardCreditCap && metered > plan.credit + EPSILON) {
    feasible = false;
    reasons.push("Usage exceeds the plan's included credit and the plan stops at its limit");
  }

  // Free-tier style limits.
  for (const cap of plan.caps) {
    const u = usage[cap.meter] ?? 0;
    if (u > cap.limit) {
      feasible = false;
      reasons.push(`${meterLabel(cap.meter)} is over the plan limit`);
    }
  }

  let total = plan.base + metered - creditApplied;
  if (plan.minCommit !== undefined && total < plan.minCommit) {
    lines.push({ label: "Minimum monthly commitment", amount: plan.minCommit - total, kind: "minimum" });
    total = plan.minCommit;
  }

  return { total, lines, feasible, reasons };
}
