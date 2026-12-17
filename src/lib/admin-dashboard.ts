// Pure rules for the admin dashboard (the Overview page, migration 0044).
//
// The database function `admin_get_dashboard()` returns one jsonb document of COUNTS. This file turns
// that untrusted-shaped value into a typed object (`parseDashboard`, strict: any missing or odd number
// refuses the whole document, so the page shows "unavailable" instead of drawing wrong numbers) and holds
// the small calculations the page needs (trend wording, bar heights, share bars). No `server-only` or `@/`
// imports, so the unit tests (admin-dashboard.test.ts) can run it, and so a drift test can read the migration.

export const DASHBOARD_DAYS = 14; // length of the daily series (the migration's `today - 13 .. today`)
export const MAX_CATEGORIES = 12; // more categories than this are cut (there are 9 today)

export type DailyPoint = { day: string; accounts: number; posts: number; blocked: number };
export type CategoryPoint = { slug: string; name: string; posts7d: number };

export type Dashboard = {
  generatedAt: string;
  accounts: { people: number; companies: number; new7d: number; newPrev7d: number; disabled: number };
  board: { threads: number; posts: number; posts24h: number; posts7d: number; postsPrev7d: number; chat24h: number };
  moderation: {
    openReports: number;
    openFlags: number;
    openChatReports: number;
    blocked24h: number;
    blocked7d: number;
    removed7d: number;
  };
  content: { reviews: number; jobs: number; eventsUpcoming: number; signups7d: number };
  security: { openAlerts: number; criticalAlerts: number };
  daily: DailyPoint[];
  categories: CategoryPoint[];
};

// ---------- Reading the document ----------
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// A count: a whole number, not negative. Postgres sends `count(*)` as a JSON number.
function count(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

// Reads the named counts of one object; null if the object or any one of them is wrong.
function counts<K extends string>(v: unknown, keys: readonly K[]): Record<K, number> | null {
  if (!isObject(v)) return null;
  const out = {} as Record<K, number>;
  for (const key of keys) {
    const n = count(v[key]);
    if (n === null) return null;
    out[key] = n;
  }
  return out;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The typed dashboard, or null when the value is not exactly the document the migration describes. */
export function parseDashboard(value: unknown): Dashboard | null {
  if (!isObject(value)) return null;
  const generatedAt = value.generated_at;
  if (typeof generatedAt !== "string" || Number.isNaN(Date.parse(generatedAt))) return null;

  const a = counts(value.accounts, ["people", "companies", "new_7d", "new_prev_7d", "disabled"] as const);
  const b = counts(value.board, ["threads", "posts", "posts_24h", "posts_7d", "posts_prev_7d", "chat_24h"] as const);
  const m = counts(value.moderation, ["open_reports", "open_flags", "open_chat_reports", "blocked_24h", "blocked_7d", "removed_7d"] as const);
  const c = counts(value.content, ["reviews", "jobs", "events_upcoming", "signups_7d"] as const);
  const s = counts(value.security, ["open_alerts", "critical_alerts"] as const);
  if (!a || !b || !m || !c || !s) return null;

  if (!Array.isArray(value.daily) || value.daily.length !== DASHBOARD_DAYS) return null;
  const daily: DailyPoint[] = [];
  for (const row of value.daily) {
    if (!isObject(row) || typeof row.day !== "string" || !DAY.test(row.day)) return null;
    const n = counts(row, ["accounts", "posts", "blocked"] as const);
    if (!n) return null;
    daily.push({ day: row.day, ...n });
  }

  if (!Array.isArray(value.categories)) return null;
  const categories: CategoryPoint[] = [];
  for (const row of value.categories.slice(0, MAX_CATEGORIES)) {
    if (!isObject(row) || typeof row.slug !== "string" || typeof row.name !== "string") return null;
    const posts7d = count(row.posts_7d);
    if (posts7d === null) return null;
    categories.push({ slug: row.slug, name: row.name, posts7d });
  }

  return {
    generatedAt,
    accounts: { people: a.people, companies: a.companies, new7d: a.new_7d, newPrev7d: a.new_prev_7d, disabled: a.disabled },
    board: { threads: b.threads, posts: b.posts, posts24h: b.posts_24h, posts7d: b.posts_7d, postsPrev7d: b.posts_prev_7d, chat24h: b.chat_24h },
    moderation: {
      openReports: m.open_reports,
      openFlags: m.open_flags,
      openChatReports: m.open_chat_reports,
      blocked24h: m.blocked_24h,
      blocked7d: m.blocked_7d,
      removed7d: m.removed_7d,
    },
    content: { reviews: c.reviews, jobs: c.jobs, eventsUpcoming: c.events_upcoming, signups7d: c.signups_7d },
    security: { openAlerts: s.open_alerts, criticalAlerts: s.critical_alerts },
    daily,
    categories,
  };
}

// ---------- Small calculations ----------

export type Trend = { direction: "up" | "down" | "flat" | "new"; label: string };

/**
  Compares this week with the week before, as WORDS (never colour alone):
    both zero            -> flat, "no change"
    before zero, now > 0 -> new, "new this week" (a percentage of zero is meaningless)
    otherwise            -> up / down with a whole-number percentage, rounded half up, or flat when it rounds to 0.
*/
export function trend(current: number, previous: number): Trend {
  if (previous === 0) return current === 0 ? { direction: "flat", label: "No change" } : { direction: "new", label: "New this week" };
  const percent = Math.round(((current - previous) / previous) * 100);
  if (percent === 0) return { direction: "flat", label: "No change" };
  return percent > 0
    ? { direction: "up", label: `Up ${percent}%` }
    : { direction: "down", label: `Down ${Math.abs(percent)}%` };
}

/**
  Bar heights for a series, as whole percentages of the tallest bar. A bar with any value is at least
  `MIN_BAR_PERCENT` tall so a small count never disappears, and an all-zero series is all zero.
*/
export const MIN_BAR_PERCENT = 4;
export function barPercents(values: readonly number[]): number[] {
  const max = Math.max(0, ...values);
  if (max === 0) return values.map(() => 0);
  return values.map((v) => (v <= 0 ? 0 : Math.max(MIN_BAR_PERCENT, Math.round((v / max) * 100))));
}

/** Sum of a series (the total the little chart sits under). */
export function total(values: readonly number[]): number {
  return values.reduce((sum, v) => sum + v, 0);
}

/** "1 report" / "2 reports" for the queue tiles. */
export function pluralize(n: number, one: string, many: string = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The short day label of a chart bar ("12/16"), from a YYYY-MM-DD string, without any time-zone maths. */
export function shortDay(day: string): string {
  const [, month, date] = day.split("-");
  return `${Number(month)}/${Number(date)}`;
}
