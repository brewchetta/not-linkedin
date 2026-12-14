// "Your hosted events": the pure rules for the side-panel section that lists the upcoming events the
// signed-in account ORGANIZES, with how many people signed up. No database, no `@/` imports, so Node's
// test runner can import it (hosting.test.ts).
//
// The rows come from the read-only RPC `get_my_hosted_events()` (migration 0037): one query, the
// caller's own events only (organizer = auth.uid() inside the database), with the signup COUNT, the
// capacity and whether signups are closed. It never returns who signed up (that stays on the
// organizer-only roster page).
import { takesSignups } from "./signups.ts";

// The panel shows at most this many hosted events; more than this and a "see all" link appears.
export const HOSTED_PANEL_LIMIT = 10;

// One row of get_my_hosted_events().
export type HostedRow = {
  event_id: string;
  event_type: string;
  title: string;
  starts_at: string;
  ends_at: string | null;
  signup_count: number;
  capacity: number | null;
  closed: boolean;
};

// An unreadable start time counts as "very late" so it sinks to the bottom instead of breaking the sort.
const startMs = (iso: string): number => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms;
};

// Soonest first, at most `limit`, plus the total so the panel can say "See all 12". `hasMore` is true only
// when there are MORE than `limit` (exactly `limit` is not "more"). Equal start times keep their input order.
export function hostedPanel(rows: readonly HostedRow[], limit: number = HOSTED_PANEL_LIMIT): { shown: HostedRow[]; total: number; hasMore: boolean } {
  const sorted = [...rows].sort((a, b) => {
    const x = startMs(a.starts_at);
    const y = startMs(b.starts_at);
    return x < y ? -1 : x > y ? 1 : 0;
  });
  return { shown: sorted.slice(0, limit), total: sorted.length, hasMore: sorted.length > limit };
}

// The status line under a hosted event, in WORDS (never colour alone):
//   no capacity:          "12 signed up"            (+ " · closed" when the organizer closed signups)
//   with a capacity:      "12 / 20 signed up"       (+ " · full" when count >= capacity, else " · closed" when closed)
// "full" wins over "closed" when both are true: a full event needs no extra word. A count of 1 reads
// "1 signed up". Event types that take no signups (career postings) have no line: null.
export function hostedStatus(row: Pick<HostedRow, "event_type" | "signup_count" | "capacity" | "closed">): string | null {
  if (!takesSignups(row.event_type)) return null;
  const count = row.signup_count;
  const base = row.capacity === null ? `${count} signed up` : `${count} / ${row.capacity} signed up`;
  if (row.capacity !== null && count >= row.capacity) return `${base} · full`;
  if (row.closed) return `${base} · closed`;
  return base;
}

// "See all 12 hosted events" for the link under a full panel.
export function seeAllHostedLabel(total: number): string {
  return `See all ${total} hosted events`;
}
