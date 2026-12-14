// The estimator's price catalog: every vendor plan and AI model, loaded from the JSON files in
// `estimator-data/` and checked when this module is first imported.
//
// WHY check at import time? A typo in a price file (a meter that doesn't exist, two plans with the
// same id) would otherwise show up as a wrong number on the page. Failing at import means the unit
// tests and `next build` catch it first.
import hosting from "./estimator-data/hosting.json" with { type: "json" };
import database from "./estimator-data/database.json" with { type: "json" };
import domains from "./estimator-data/domains.json" with { type: "json" };
import storage from "./estimator-data/storage.json" with { type: "json" };
import auth from "./estimator-data/auth.json" with { type: "json" };
import email from "./estimator-data/email.json" with { type: "json" };
import messagingPayments from "./estimator-data/messaging-payments.json" with { type: "json" };
import monitoring from "./estimator-data/monitoring.json" with { type: "json" };
import searchMaps from "./estimator-data/search-maps.json" with { type: "json" };
import llm from "./estimator-data/llm.json" with { type: "json" };
import { METER_BY_ID } from "./estimator-meters.ts";
import {
  normalizeLlmCatalog,
  normalizeVendors,
  type CategoryId,
  type Plan,
  type Vendor,
} from "./estimator-schema.ts";

export const VENDORS: Vendor[] = normalizeVendors([
  ...hosting,
  ...domains,
  ...database,
  ...storage,
  ...auth,
  ...email,
  ...messagingPayments,
  ...monitoring,
  ...searchMaps,
]);

export const LLM = normalizeLlmCatalog(llm);
export const LLM_BY_ID = new Map(LLM.models.map((m) => [m.id, m]));

export interface PlanRef {
  /** Globally unique: `${vendor.id}.${plan.id}` */
  id: string;
  vendor: Vendor;
  plan: Plan;
}

export const PLANS: PlanRef[] = VENDORS.flatMap((vendor) =>
  vendor.plans.map((plan) => ({ id: `${vendor.id}.${plan.id}`, vendor, plan })),
);

/** Every plan of one category (all the hosting plans, all the email plans...). */
export function plansFor(category: CategoryId): PlanRef[] {
  return PLANS.filter((p) => p.vendor.category === category);
}

/**
 * Cross-checks the files can't express on their own. Exported (and given the data to check) so a
 * test can feed it a broken catalog and see it complain; the real catalog is checked right below.
 */
export function checkCatalog(plans: PlanRef[]): void {
  const ids = new Set<string>();
  for (const p of plans) {
    if (ids.has(p.id)) throw new Error(`Duplicate plan id: ${p.id}`);
    ids.add(p.id);
    const meters = [...p.plan.charges.map((c) => c.meter), ...p.plan.caps.map((c) => c.meter)];
    for (const m of meters) {
      const meter = METER_BY_ID.get(m);
      if (!meter) throw new Error(`${p.id} references unknown meter "${m}"`);
      // A plan may only price meters of its own category, or "hosting" usage could leak into "email".
      if (meter.category !== p.vendor.category) {
        throw new Error(`${p.id} uses ${m}, a ${meter.category} meter, in category ${p.vendor.category}`);
      }
    }
  }
}
checkCatalog(PLANS);

/** A vendor's prices count as "old" after this many days without being re-checked. */
export const STALE_AFTER_DAYS = 45;
const MS_PER_DAY = 86_400_000;

/** Whole days from `isoDate` (YYYY-MM-DD, read as UTC midnight) to `now`. */
export function daysSince(isoDate: string, now = new Date()): number {
  return Math.floor((now.getTime() - new Date(isoDate + "T00:00:00Z").getTime()) / MS_PER_DAY);
}

export function isStale(vendor: Vendor, now = new Date()): boolean {
  return daysSince(vendor.lastVerified, now) > STALE_AFTER_DAYS;
}
