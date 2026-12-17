// Unit tests for the admin dashboard rules (src/lib/admin-dashboard.ts) and a drift test that reads migration 0044.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DASHBOARD_DAYS,
  MAX_CATEGORIES,
  MIN_BAR_PERCENT,
  barPercents,
  parseDashboard,
  pluralize,
  shortDay,
  total,
  trend,
} from "./admin-dashboard.ts";

// A valid document, built by hand like the database builds it.
function doc(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const daily = Array.from({ length: DASHBOARD_DAYS }, (_, i) => ({
    day: `2026-12-${String(i + 3).padStart(2, "0")}`,
    accounts: i,
    posts: i * 2,
    blocked: 0,
  }));
  return {
    generated_at: "2026-12-16T15:00:00Z",
    accounts: { people: 190, companies: 54, new_7d: 6, new_prev_7d: 4, disabled: 1 },
    board: { threads: 45, posts: 40, posts_24h: 3, posts_7d: 12, posts_prev_7d: 10, chat_24h: 2 },
    moderation: { open_reports: 2, open_flags: 1, open_chat_reports: 0, blocked_24h: 4, blocked_7d: 9, removed_7d: 1 },
    content: { reviews: 164, jobs: 100, events_upcoming: 27, signups_7d: 8 },
    security: { open_alerts: 0, critical_alerts: 0 },
    daily,
    categories: [{ slug: "venting", name: "Venting", posts_7d: 5 }],
    ...overrides,
  };
}

describe("parseDashboard", () => {
  it("reads a valid document into typed numbers", () => {
    const d = parseDashboard(doc());
    assert.ok(d);
    assert.equal(d.accounts.people, 190);
    assert.equal(d.accounts.newPrev7d, 4);
    assert.equal(d.board.posts24h, 3);
    assert.equal(d.moderation.openChatReports, 0);
    assert.equal(d.content.eventsUpcoming, 27);
    assert.equal(d.security.criticalAlerts, 0);
    assert.equal(d.daily.length, 14);
    assert.deepEqual(d.daily[2], { day: "2026-12-05", accounts: 2, posts: 4, blocked: 0 });
    assert.deepEqual(d.categories, [{ slug: "venting", name: "Venting", posts7d: 5 }]);
  });

  it("returns null for NULL (what a non-admin gets) and for non-objects", () => {
    for (const bad of [null, undefined, 5, "x", [], true]) assert.equal(parseDashboard(bad), null, `value ${String(bad)}`);
  });

  it("refuses a missing or wrong number in each group", () => {
    for (const group of ["accounts", "board", "moderation", "content", "security"]) {
      const base = doc();
      const part = { ...(base[group] as Record<string, unknown>) };
      const firstKey = Object.keys(part)[0];
      delete part[firstKey];
      assert.equal(parseDashboard({ ...base, [group]: part }), null, `${group}: missing ${firstKey}`);
      assert.equal(parseDashboard({ ...base, [group]: { ...part, [firstKey]: -1 } }), null, `${group}: negative`);
      assert.equal(parseDashboard({ ...base, [group]: { ...part, [firstKey]: 1.5 } }), null, `${group}: fraction`);
      assert.equal(parseDashboard({ ...base, [group]: { ...part, [firstKey]: "3" } }), null, `${group}: a string`);
      assert.equal(parseDashboard({ ...base, [group]: null }), null, `${group}: null`);
    }
  });

  it("accepts zero everywhere and refuses a bad timestamp", () => {
    assert.ok(parseDashboard(doc({ accounts: { people: 0, companies: 0, new_7d: 0, new_prev_7d: 0, disabled: 0 } })));
    assert.equal(parseDashboard(doc({ generated_at: "not a date" })), null);
    assert.equal(parseDashboard(doc({ generated_at: 5 })), null);
  });

  it("needs exactly 14 well-formed daily rows", () => {
    const good = doc().daily as { day: string; accounts: number; posts: number; blocked: number }[];
    assert.equal(parseDashboard(doc({ daily: good.slice(1) })), null, "13 rows");
    assert.equal(parseDashboard(doc({ daily: [...good, good[0]] })), null, "15 rows");
    assert.equal(parseDashboard(doc({ daily: "x" })), null);
    assert.equal(parseDashboard(doc({ daily: good.map((r, i) => (i === 0 ? { ...r, day: "12/03/2026" } : r)) })), null, "bad day");
    assert.equal(parseDashboard(doc({ daily: good.map((r, i) => (i === 5 ? { ...r, posts: -2 } : r)) })), null, "bad count");
    assert.equal(parseDashboard(doc({ daily: good.map((r, i) => (i === 5 ? { day: r.day, accounts: 1, posts: 1 } : r)) })), null, "missing key");
  });

  it("refuses odd category rows and cuts a long list to the maximum", () => {
    assert.equal(parseDashboard(doc({ categories: "x" })), null);
    assert.equal(parseDashboard(doc({ categories: [{ slug: "a", name: "A" }] })), null, "no count");
    assert.equal(parseDashboard(doc({ categories: [{ slug: 1, name: "A", posts_7d: 1 }] })), null, "slug not a string");
    assert.equal(parseDashboard(doc({ categories: [{ slug: "a", name: 2, posts_7d: 1 }] })), null, "name not a string");
    const many = Array.from({ length: MAX_CATEGORIES + 3 }, (_, i) => ({ slug: `c${i}`, name: `C${i}`, posts_7d: i }));
    assert.equal(parseDashboard(doc({ categories: many }))?.categories.length, MAX_CATEGORIES);
    assert.deepEqual(parseDashboard(doc({ categories: [] }))?.categories, []);
  });

  it("pins the policy numbers", () => {
    assert.equal(DASHBOARD_DAYS, 14);
    assert.equal(MAX_CATEGORIES, 12);
    assert.equal(MIN_BAR_PERCENT, 4);
  });
});

describe("trend", () => {
  // Hand-computed: (12-10)/10 = +20%; (9-12)/12 = -25%; (101-100)/100 = +1%; (3-2)/2 = +50%.
  it("says up, down, flat and new in words", () => {
    assert.deepEqual(trend(12, 10), { direction: "up", label: "Up 20%" });
    assert.deepEqual(trend(9, 12), { direction: "down", label: "Down 25%" });
    assert.deepEqual(trend(10, 10), { direction: "flat", label: "No change" });
    assert.deepEqual(trend(0, 0), { direction: "flat", label: "No change" });
    assert.deepEqual(trend(5, 0), { direction: "new", label: "New this week" });
    assert.deepEqual(trend(0, 4), { direction: "down", label: "Down 100%" });
    assert.deepEqual(trend(3, 2), { direction: "up", label: "Up 50%" });
  });

  it("rounds to a whole percent and calls a change under half a percent flat", () => {
    assert.deepEqual(trend(101, 100), { direction: "up", label: "Up 1%" });
    assert.deepEqual(trend(1003, 1000), { direction: "flat", label: "No change" }, "0.3% rounds to 0");
    assert.deepEqual(trend(997, 1000), { direction: "flat", label: "No change" });
    assert.deepEqual(trend(1005, 1000), { direction: "up", label: "Up 1%" }, "0.5% rounds half up");
    assert.deepEqual(trend(2, 3), { direction: "down", label: "Down 33%" }, "-33.3%");
  });
});

describe("barPercents", () => {
  // Tallest 8 -> 100; 4 -> 50; 2 -> 25; 1 -> 12.5 rounds to 13; 0 -> 0.
  it("scales to the tallest bar", () => {
    assert.deepEqual(barPercents([8, 4, 2, 1, 0]), [100, 50, 25, 13, 0]);
  });
  it("keeps a tiny non-zero bar visible and an all-zero series flat", () => {
    assert.deepEqual(barPercents([100, 1]), [100, MIN_BAR_PERCENT], "1% would vanish: raised to the minimum");
    assert.deepEqual(barPercents([100, 4]), [100, 4], "exactly at the minimum");
    assert.deepEqual(barPercents([0, 0, 0]), [0, 0, 0]);
    assert.deepEqual(barPercents([]), []);
    assert.deepEqual(barPercents([-3, 5]), [0, 100], "a negative value is drawn as nothing");
  });
});

describe("small helpers", () => {
  it("total adds up a series", () => {
    assert.equal(total([1, 2, 3]), 6);
    assert.equal(total([]), 0);
  });
  it("pluralize picks one or many (0 is plural)", () => {
    assert.equal(pluralize(1, "report"), "1 report");
    assert.equal(pluralize(0, "report"), "0 reports");
    assert.equal(pluralize(2, "flag"), "2 flags");
    assert.equal(pluralize(2, "category", "categories"), "2 categories");
  });
  it("shortDay drops the year and the leading zeros", () => {
    assert.equal(shortDay("2026-12-03"), "12/3");
    assert.equal(shortDay("2026-01-30"), "1/30");
  });
});

describe("migration 0044 (drift)", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0044_admin_dashboard.sql", import.meta.url), "utf8");
  it("checks staff inside Postgres, pins the search path and is closed to anon", () => {
    assert.match(sql, /if not is_site_admin\(\) then\s+return null;/);
    assert.match(sql, /security definer set search_path = public/);
    assert.match(sql, /revoke execute on function admin_get_dashboard\(\) from public, anon;/);
    assert.match(sql, /grant execute on function admin_get_dashboard\(\) to authenticated;/);
  });
  it("covers exactly the series length and every key the parser reads", () => {
    assert.match(sql, /today - 13, today/, "14 days = today and the 13 before");
    for (const key of [
      "people", "companies", "new_7d", "new_prev_7d", "disabled", "threads", "posts_24h", "posts_7d", "posts_prev_7d", "chat_24h",
      "open_reports", "open_flags", "open_chat_reports", "blocked_24h", "blocked_7d", "removed_7d", "reviews", "jobs",
      "events_upcoming", "signups_7d", "open_alerts", "critical_alerts", "generated_at",
    ]) {
      assert.ok(sql.includes(`'${key}'`), `migration builds ${key}`);
    }
  });
  it("returns no personal data: no author, handle, email or text columns", () => {
    for (const word of ["author_id", "handle", "email", "body", "display_name", "reviewer_id"]) {
      assert.ok(!sql.replace(/--.*$/gm, "").includes(word), `${word} must not appear in the function`);
    }
  });
});
