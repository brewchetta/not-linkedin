// The admin panel's front page: a DASHBOARD. Everything staff need at a glance: what is waiting for a
// decision (the queues), how big the site is and how it is moving (accounts, the board, content), how
// the language screen is doing, and a 14-day look at activity.
//
// One database call (`admin_get_dashboard`, migration 0044) returns only COUNTS; no account, post text or
// reviewer is ever read here. The function checks the staff list itself, and so does the layout above,
// so this page only has to draw. If the function is missing (an older database) or the answer is not
// exactly the expected shape, the page says so instead of drawing wrong numbers.
import Link from "next/link";
import { adminHref, adminUsersHref } from "@/lib/moderation";
import { ADMIN_CHAT_HREF } from "@/lib/board-chat";
import { ADMIN_BUGS_HOME, type AdminBugCounts } from "@/lib/bug-report";
import { categoryHref } from "@/lib/board";
import {
  barPercents,
  parseDashboard,
  pluralize,
  shortDay,
  total,
  trend,
  type Dashboard,
  type DailyPoint,
} from "@/lib/admin-dashboard";
import { createClient } from "@/lib/supabase/server";
import { boardTime } from "../happy-hour/shared";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Admin: overview" };

// ---------- Small building blocks (plain functions, all server-rendered) ----------

// A number tile. `href` makes the whole tile a link (for the queues); the big number uses the numeral face.
function Stat({
  label,
  value,
  note,
  children,
}: {
  label: string;
  value: number;
  note?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="card p-5">
      <p className="eyebrow m-0 text-fg-soft">{label}</p>
      <p className="m-0 mt-2 font-display text-5xl leading-none">{value.toLocaleString("en-US")}</p>
      {note && <p className="m-0 mt-2 text-sm text-fg-soft">{note}</p>}
      {children}
    </div>
  );
}

// A trend line in WORDS with an arrow (the arrow is decoration; the words carry the meaning).
function TrendNote({ current, previous }: { current: number; previous: number }) {
  const t = trend(current, previous);
  const arrow = t.direction === "up" ? "▲" : t.direction === "down" ? "▼" : t.direction === "new" ? "●" : "■";
  return (
    <p className="m-0 mt-2 text-sm text-fg-soft">
      <span aria-hidden>{arrow} </span>
      {t.label} vs the week before
    </p>
  );
}

// A queue tile: a link to where the work is done, with a "Needs review" tag when anything is waiting.
function QueueTile({ label, count, href, hint }: { label: string; count: number; href: string; hint: string }) {
  return (
    <Link href={href} className="card block p-5 no-underline hover:no-underline">
      <p className="eyebrow m-0 text-fg-soft">{label}</p>
      <p className="m-0 mt-2 font-display text-5xl leading-none">{count.toLocaleString("en-US")}</p>
      <p className="m-0 mt-3">
        {count > 0 ? <span className="tag tag-accent">Needs review</span> : <span className="tag tag-quiet">All clear</span>}
      </p>
      <p className="m-0 mt-2 text-sm text-fg-soft">{hint}</p>
    </Link>
  );
}

// A 14-bar chart made of plain boxes (no chart library: it is 14 numbers). The bars are decoration; the
// same numbers are in a visually hidden list so a screen reader gets them too.
function DailyBars({ title, points, pick }: { title: string; points: DailyPoint[]; pick: (p: DailyPoint) => number }) {
  const values = points.map(pick);
  const heights = barPercents(values);
  const sum = total(values);
  const peak = Math.max(...values);
  return (
    <div className="card p-5">
      <p className="eyebrow m-0 text-fg-soft">{title}</p>
      <p className="m-0 mt-2 font-display text-4xl leading-none">{sum.toLocaleString("en-US")}</p>
      <p className="m-0 mt-1 text-sm text-fg-soft">in the last 14 days{peak > 0 ? ` · busiest day ${peak}` : ""}</p>
      <div aria-hidden className="mt-4 flex h-24 items-end gap-1 border-b-2 border-line">
        {points.map((p, i) => (
          <div
            key={p.day}
            title={`${shortDay(p.day)}: ${values[i]}`}
            className="flex-1 bg-fg"
            style={{ height: `${heights[i]}%`, minHeight: values[i] > 0 ? undefined : "2px", opacity: values[i] > 0 ? 1 : 0.25 }}
          />
        ))}
      </div>
      <div aria-hidden className="mt-1 flex justify-between text-xs text-fg-soft">
        <span>{shortDay(points[0].day)}</span>
        <span>{shortDay(points[points.length - 1].day)}</span>
      </div>
      <ul className="sr-only">
        {points.map((p, i) => (
          <li key={p.day}>
            {shortDay(p.day)}: {values[i]}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default async function AdminOverviewPage() {
  const supabase = await createClient();
  // One call. A non-admin would get null (the layout already stopped them); an older database without the
  // function gets an error, which shows the same "unavailable" message below.
  const { data, error } = await supabase.rpc("admin_get_dashboard");
  const d: Dashboard | null = error ? null : parseDashboard(data);
  // The bug report counts are a separate small call (migration 0045), so the dashboard's own function and its
  // strict shape check stay untouched. A database without 0045 gets an error here and the tile just isn't drawn.
  const { data: bugData } = await supabase.rpc("admin_bug_report_counts");
  const bugCounts = ((bugData ?? []) as AdminBugCounts[])[0] ?? null;

  if (!d) {
    return (
      <p role="alert" className="alert">
        The dashboard numbers are not available right now. (If this database is missing migration 0044, apply it; the
        other admin pages still work.){" "}
        <Link href={adminHref()}>Go to the reports</Link>
      </p>
    );
  }

  const topPosts = Math.max(1, ...d.categories.map((c) => c.posts7d));
  const queueTotal = d.moderation.openReports + d.moderation.openFlags + d.moderation.openChatReports + d.security.openAlerts;

  return (
    <div className="space-y-12">
      <p className="m-0 text-fg-soft">
        {queueTotal === 0
          ? "Nothing is waiting for a decision."
          : `${pluralize(queueTotal, "item")} waiting for a decision.`}{" "}
        Updated {boardTime(d.generatedAt)}. These are counts only: no names, posts or reviews are shown here.
      </p>

      {/* ---------- Needs attention ---------- */}
      <section aria-labelledby="queues-heading">
        <h2 id="queues-heading" className="mb-4 mt-0 text-2xl">Needs attention</h2>
        <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(15rem,1fr))]">
          <QueueTile label="Reported posts" count={d.moderation.openReports} href={adminHref()} hint="Posts members reported, waiting for a decision." />
          <QueueTile label="Language flags" count={d.moderation.openFlags} href={adminHref({ tab: "flags" })} hint="Accounts that kept trying to post blocked words." />
          <QueueTile label="Chat reports" count={d.moderation.openChatReports} href={ADMIN_CHAT_HREF} hint="Live chat messages members reported." />
          {bugCounts && (
            <QueueTile
              label="Bug reports"
              count={Number(bugCounts.open_count)}
              href={ADMIN_BUGS_HOME}
              hint={
                Number(bugCounts.security_count) > 0
                  ? `${Number(bugCounts.security_count)} marked as a security or privacy problem.`
                  : `${Number(bugCounts.new_count)} not looked at yet.`
              }
            />
          )}
          <Stat
            label="Security alerts"
            value={d.security.openAlerts}
            note={
              d.security.openAlerts === 0
                ? "None open."
                : `${d.security.criticalAlerts} critical. Review them in the Supabase table security_alerts.`
            }
          >
            <p className="m-0 mt-3">
              {d.security.criticalAlerts > 0 ? (
                <span className="tag tag-accent">Critical</span>
              ) : d.security.openAlerts > 0 ? (
                <span className="tag">Open</span>
              ) : (
                <span className="tag tag-quiet">All clear</span>
              )}
            </p>
          </Stat>
        </div>
      </section>

      {/* ---------- Members and the board ---------- */}
      <section aria-labelledby="site-heading">
        <h2 id="site-heading" className="mb-4 mt-0 text-2xl">The site</h2>
        <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(15rem,1fr))]">
          <Stat label="People" value={d.accounts.people} note="Person accounts." />
          <Stat label="Companies" value={d.accounts.companies} note="Company accounts." />
          <Stat label="New accounts, 7 days" value={d.accounts.new7d}>
            <TrendNote current={d.accounts.new7d} previous={d.accounts.newPrev7d} />
          </Stat>
          <Stat label="Disabled accounts" value={d.accounts.disabled} note="Currently blocked from signing in." />
          <Stat label="Posts, 24 hours" value={d.board.posts24h} note={`${d.board.chat24h.toLocaleString("en-US")} live chat ${d.board.chat24h === 1 ? "message" : "messages"} in the same time.`} />
          <Stat label="Posts, 7 days" value={d.board.posts7d}>
            <TrendNote current={d.board.posts7d} previous={d.board.postsPrev7d} />
          </Stat>
          <Stat label="Board threads" value={d.board.threads} note={`${d.board.posts.toLocaleString("en-US")} posts in all.`} />
          <Stat label="Hidden by moderators, 7 days" value={d.moderation.removed7d} note="Posts removed from the board." />
        </div>
      </section>

      {/* ---------- Activity ---------- */}
      <section aria-labelledby="activity-heading">
        <h2 id="activity-heading" className="mb-4 mt-0 text-2xl">The last 14 days</h2>
        <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(18rem,1fr))]">
          <DailyBars title="New accounts" points={d.daily} pick={(p) => p.accounts} />
          <DailyBars title="Board posts" points={d.daily} pick={(p) => p.posts} />
          <DailyBars title="Blocked-language attempts" points={d.daily} pick={(p) => p.blocked} />
        </div>
      </section>

      {/* ---------- Categories and content ---------- */}
      <div className="grid gap-8 lg:grid-cols-2">
        <section aria-labelledby="cats-heading" className="card p-5 sm:p-6">
          <h2 id="cats-heading" className="mb-4 mt-0 text-2xl">Busiest categories, 7 days</h2>
          {d.categories.length === 0 ? (
            <p className="m-0">No categories yet.</p>
          ) : (
            <ol className="m-0 list-none space-y-3 p-0">
              {d.categories.map((c) => (
                <li key={c.slug}>
                  <div className="flex items-baseline justify-between gap-3">
                    <Link href={categoryHref(c.slug)}>{c.name}</Link>
                    <span className="font-heading">{pluralize(c.posts7d, "post")}</span>
                  </div>
                  <div aria-hidden className="mt-1 h-3 border-2 border-line">
                    <div className="h-full bg-fg" style={{ width: `${Math.round((c.posts7d / topPosts) * 100)}%` }} />
                  </div>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section aria-labelledby="content-heading" className="card p-5 sm:p-6">
          <h2 id="content-heading" className="mb-4 mt-0 text-2xl">Content and language screen</h2>
          <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-5">
            {[
              ["Company reviews", d.content.reviews],
              ["Job listings", d.content.jobs],
              ["Upcoming events", d.content.eventsUpcoming],
              ["Event signups, 7 days", d.content.signups7d],
              ["Blocked attempts, 24 hours", d.moderation.blocked24h],
              ["Blocked attempts, 7 days", d.moderation.blocked7d],
            ].map(([label, value]) => (
              <div key={label as string}>
                <dt className="eyebrow text-fg-soft">{label}</dt>
                <dd className="m-0 font-display text-4xl leading-none">{(value as number).toLocaleString("en-US")}</dd>
              </div>
            ))}
          </dl>
          <p className="mb-0 mt-6 text-sm text-fg-soft">
            Need a particular person? <Link href={adminUsersHref()}>Find an account</Link>.
          </p>
        </section>
      </div>
    </div>
  );
}
