// Turns stock data into one "trend" number from 0 (falling hard) to 100 (rising strongly).
//
// Two ways to measure, used in this order:
//   1. A REAL trend: the price change over roughly the last 30 days, from the daily
//      closing prices we record in `company_stock_history` (migration 0010).
//   2. A proxy, used until enough history has been recorded: where today's price sits
//      between its 52-week low and high, nudged by today's change. It's a weaker
//      signal (a stock near its yearly high isn't necessarily rising right now), and
//      the result says so, so the UI can be honest about it.
//
// Plain TypeScript with no framework imports (like match.ts), so Node can unit-test it
// in src/lib/stock-trend.test.ts.

// ---------- Tunable numbers ----------

// How far back the real trend looks.
export const TREND_WINDOW_DAYS = 30;
// We need at least this many days between the oldest and newest recorded price before
// we trust the history over the proxy. (A 2-day "trend" would be mostly noise.)
export const MIN_HISTORY_SPAN_DAYS = 14;
// A +20% move over the window scores 100, a -20% move scores 0, flat scores 50.
export const FULL_SCALE_RETURN_PCT = 20;
// For the proxy: how much of the score comes from the 52-week position vs today's move.
const PROXY_POSITION_WEIGHT = 0.7;
// Today's change of +5% (or -5%) counts as the extreme for the proxy's daily part.
const PROXY_FULL_SCALE_DAY_PCT = 5;

export type HistoryPoint = { day: string; last: number }; // day = "YYYY-MM-DD"

// The few quote fields we need (CNBC's display strings; see StockQuote in cnbc.ts).
export type TrendQuote = {
  last: string | null;
  changePct: string | null;
  yearHigh: string | null;
  yearLow: string | null;
};

export type TrendResult = {
  score: number; // 0-100
  // "history" = a real N-day return; "proxy" = 52-week position + today's move.
  basis: "history" | "proxy";
  // Short, plain-language explanation for the UI.
  detail: string;
};

// "1,234.50" -> 1234.5, "-0.19%" -> -0.19, "$82.25" -> 82.25. Returns null for anything
// else (null, empty, "52.794B", "N/A"): we'd rather skip a figure than guess it.
export function parseNumber(text: string | null | undefined): number | null {
  if (!text) return null;
  const cleaned = text.replace(/[,%$\s]/g, "");
  if (!/^[+-]?\d+(\.\d+)?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const daysBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
const signed = (n: number, digits = 1) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(digits)}%`;

// `history` may be in any order and may include old rows; we sort and window it here.
// Returns null when there is nothing usable at all (no price).
export function stockTrend(quote: TrendQuote, history: HistoryPoint[]): TrendResult | null {
  const last = parseNumber(quote.last);

  // ----- 1. Real trend from recorded prices -----
  // Use the newest recorded price as "now" and compare with the oldest price that is
  // still inside the window.
  const sorted = history
    .filter((p) => Number.isFinite(p.last) && p.last > 0)
    .sort((a, b) => a.day.localeCompare(b.day));
  if (sorted.length >= 2) {
    const newest = sorted[sorted.length - 1];
    const inWindow = sorted.filter((p) => daysBetween(p.day, newest.day) <= TREND_WINDOW_DAYS);
    const oldest = inWindow[0];
    const span = daysBetween(oldest.day, newest.day);
    if (span >= MIN_HISTORY_SPAN_DAYS) {
      const returnPct = (newest.last / oldest.last - 1) * 100;
      return {
        score: Math.round(clamp(50 + (returnPct / FULL_SCALE_RETURN_PCT) * 50, 0, 100)),
        basis: "history",
        detail: `Share price ${signed(returnPct)} over the last ${Math.round(span)} days.`,
      };
    }
  }

  // ----- 2. Proxy: 52-week position + today's move -----
  if (last === null) return null;
  const high = parseNumber(quote.yearHigh);
  const low = parseNumber(quote.yearLow);
  const dayPct = parseNumber(quote.changePct);

  const position = high !== null && low !== null && high > low ? clamp((last - low) / (high - low), 0, 1) : null;
  const dayScore = dayPct === null ? null : clamp(50 + (dayPct / PROXY_FULL_SCALE_DAY_PCT) * 50, 0, 100);
  if (position === null && dayScore === null) return null;

  // Blend what we have: if one part is missing, the other counts fully.
  const parts: [value: number, weight: number][] = [];
  if (position !== null) parts.push([position * 100, PROXY_POSITION_WEIGHT]);
  if (dayScore !== null) parts.push([dayScore, 1 - PROXY_POSITION_WEIGHT]);
  const totalWeight = parts.reduce((sum, [, w]) => sum + w, 0);
  const score = Math.round(parts.reduce((sum, [v, w]) => sum + v * w, 0) / totalWeight);

  const bits: string[] = [];
  if (position !== null) bits.push(`${Math.round(position * 100)}% of the way up its 52-week range`);
  if (dayPct !== null) bits.push(`${signed(dayPct, 2)} today`);
  return {
    score,
    basis: "proxy",
    detail: `${bits.join(", ")}. A longer trend appears once we've recorded about a month of prices.`,
  };
}
