// Pay on a job posting (migration 0067): a minimum, an optional maximum, and whether it is per hour or per year.
//
// Every NEW posting must state its pay (the owner's choice, Dec 2026: it fits the site's transparency promise).
// Postings made before this existed keep no pay and simply show none.
//
// The rules are checked here, in the Server Action (addJobListing), to give a readable message, and AGAIN in the
// database by CHECKs on job_listings, because anyone can insert a posting through the API with the public key.
// src/lib/job-pay.test.ts reads the migration so the two sets of numbers can't drift apart.
//
// Amounts are US dollars. Stored as numbers (numeric(12,2)), never as text, so they can't carry words.
//
// Kept free of `server-only` and `@/` imports so the Node test runner can import it.

export type PayPeriod = "hour" | "year";
export const PAY_PERIODS: readonly PayPeriod[] = ["hour", "year"];

// The highest amount we accept, per period. Well above any real pay, low enough to catch a typo
// such as an annual salary typed into the hourly field ("$60000 an hour"). Same numbers as the CHECK.
export const MAX_PAY: Readonly<Record<PayPeriod, number>> = { hour: 1000, year: 10_000_000 };

export type Pay = { min: number; max: number | null; period: PayPeriod };

export type PayError = "pay_missing" | "pay_invalid" | "pay_range" | "pay_too_high";

export const PAY_ERRORS: Readonly<Record<PayError, string>> = {
  pay_missing: "Add the pay for this job: at least a starting amount, and whether it's per hour or per year.",
  pay_invalid: "Pay must be a dollar amount above zero, like 25 or 62,500.",
  pay_range: "The top of the pay range can't be lower than the starting amount.",
  pay_too_high: `That pay looks too high. The limit is $${MAX_PAY.hour.toLocaleString("en-US")} an hour or $${MAX_PAY.year.toLocaleString("en-US")} a year. Did you pick the right period?`,
};

// "62,500", "$62,500.00", " 25 " -> a number with at most 2 decimals. Anything else -> NaN.
// Commas and a leading "$" are allowed because that's how people write pay; letters, signs and exponents aren't.
function readAmount(raw: string): number {
  const cleaned = raw.trim().replace(/^\$/, "").replaceAll(",", "");
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(cleaned)) return Number.NaN;
  return Number(cleaned);
}

// Reads the three form fields. The minimum and the period are required; the maximum is optional
// (blank = a single amount, e.g. "$25 an hour"). A maximum equal to the minimum is stored as no maximum.
export function parsePay(rawMin: unknown, rawMax: unknown, rawPeriod: unknown): { ok: true; value: Pay } | { ok: false; error: PayError } {
  const minText = typeof rawMin === "string" ? rawMin.trim() : "";
  const maxText = typeof rawMax === "string" ? rawMax.trim() : "";
  const period = PAY_PERIODS.find((p) => p === rawPeriod);
  if (minText === "" || period === undefined) return { ok: false, error: "pay_missing" };
  const min = readAmount(minText);
  const max = maxText === "" ? null : readAmount(maxText);
  if (!(min > 0) || (max !== null && !(max > 0))) return { ok: false, error: "pay_invalid" };
  if (max !== null && max < min) return { ok: false, error: "pay_range" };
  if ((max ?? min) > MAX_PAY[period]) return { ok: false, error: "pay_too_high" };
  return { ok: true, value: { min, max: max === min ? null : max, period } };
}

// The three columns as the database returns them (numeric arrives as a string or a number), or null when the
// posting has no pay (made before pay was required) or the row doesn't make sense.
export function payFromRow(row: { pay_min?: unknown; pay_max?: unknown; pay_period?: unknown }): Pay | null {
  const period = PAY_PERIODS.find((p) => p === row.pay_period);
  const min = Number(row.pay_min);
  if (period === undefined || row.pay_min == null || !(min > 0)) return null;
  const max = row.pay_max == null ? null : Number(row.pay_max);
  return { min, max: max !== null && max > min ? max : null, period };
}

// "$25", "$62,500", "$25.50": whole dollars without cents, otherwise two decimals.
function dollars(amount: number): string {
  const whole = Number.isInteger(amount);
  return `$${amount.toLocaleString("en-US", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
}

// "$25 an hour", "$25–$30 an hour", "$60,000–$75,000 a year". Words, not "/hr", so a screen reader says it well.
export function formatPay(pay: Pay): string {
  const amount = pay.max === null ? dollars(pay.min) : `${dollars(pay.min)}–${dollars(pay.max)}`;
  return `${amount} ${pay.period === "hour" ? "an hour" : "a year"}`;
}
