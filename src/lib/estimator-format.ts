// Number formatting and the slider's scale for the cost estimator. Pure, so it is unit tested.
// Prices are US dollars; the formats are fixed to en-US so the server and the browser agree
// (a mismatch would make React complain that the page "hydrated" differently).

const usd0 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd4 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 4, maximumFractionDigits: 4 });
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const plain = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

/** Dollars: cents under $10, whole dollars from $10 up, "—" for anything that isn't a real number. */
export function money(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n === 0) return "$0";
  if (Math.abs(n) < 10) return usd2.format(n);
  return usd0.format(n);
}

/** Small per-unit amounts, like cost per user or per request (four decimals under one cent). */
export function moneyPrecise(n: number): string {
  if (n === 0) return "$0";
  if (n < 0.01) return usd4.format(n);
  return usd2.format(n);
}

/** Counts: "1,234" below 10,000, then "12K", "3.4M". */
export function count(n: number): string {
  if (Math.abs(n) >= 10_000) return compact.format(n);
  return plain.format(n);
}

export function fullCount(n: number): string {
  return new Intl.NumberFormat("en-US").format(n);
}

/** Slider position (0-1000) <-> users on a log scale from 10 to 10M. */
export const MAU_MIN_EXP = 1;
export const MAU_MAX_EXP = 7;
export const SLIDER_STEPS = 1000;

export function posToMau(pos: number): number {
  const raw = 10 ** (MAU_MIN_EXP + (pos / SLIDER_STEPS) * (MAU_MAX_EXP - MAU_MIN_EXP));
  // Two significant digits (e.g. 4,300 rather than 4,317) make friendlier slider values.
  return Math.max(10, Math.round(Number(raw.toPrecision(2))));
}

export function mauToPos(mau: number): number {
  const clamped = Math.min(10 ** MAU_MAX_EXP, Math.max(10, mau));
  return Math.round(((Math.log10(clamped) - MAU_MIN_EXP) / (MAU_MAX_EXP - MAU_MIN_EXP)) * SLIDER_STEPS);
}
