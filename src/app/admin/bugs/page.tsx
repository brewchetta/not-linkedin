// Admin: the bug report queue (migration 0045). Tabs: Open, Security, Closed, Spam, each with a count.
//
// The layout above this page already hides it from non-admins, and `admin_get_bug_reports` checks
// the staff list again inside the database. Open lists put security-flagged reports first, then the
// staff severity, then what the reporter said, then the oldest.
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  ADMIN_BUG_TABS,
  ADMIN_REPORTS_PER_PAGE,
  ADMIN_SEVERITIES,
  adminBugHref,
  adminBugsHref,
  isAdminSeverity,
  parseBugTab,
  severityLabel,
  statusLabel,
  type AdminBugCounts,
  type AdminBugListRow,
  type AdminBugTab,
} from "@/lib/bug-report";
import { adminAccountHref } from "@/lib/moderation";
import { clampPage, pageRange, parsePage, totalPages } from "@/lib/pagination";
import { createClient } from "@/lib/supabase/server";
import { boardTime } from "../../happy-hour/shared";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Admin: bug reports" };

const COUNT_KEY: Record<AdminBugTab, keyof AdminBugCounts> = {
  open: "open_count",
  security: "security_count",
  closed: "closed_count",
  spam: "spam_count",
};

export default async function AdminBugReportsPage({ searchParams }: PageProps<"/admin/bugs">) {
  const query = await searchParams;
  const tab = parseBugTab(query.tab);
  const page = parsePage(query.page);
  const { from } = pageRange(page, ADMIN_REPORTS_PER_PAGE);

  const supabase = await createClient();
  const [{ data: listData }, { data: countData }] = await Promise.all([
    supabase.rpc("admin_get_bug_reports", { p_tab: tab, p_limit: ADMIN_REPORTS_PER_PAGE, p_offset: from }),
    supabase.rpc("admin_bug_report_counts"),
  ]);
  const rows = (listData ?? []) as AdminBugListRow[];
  const counts = ((countData ?? []) as AdminBugCounts[])[0];
  const pages = totalPages(Number(rows[0]?.total_count ?? 0), ADMIN_REPORTS_PER_PAGE);
  if (rows.length === 0 && page > 1) redirect(adminBugsHref({ tab, page: clampPage(page, Math.max(pages, 1)) }));

  return (
    <>
      <h2 className="mt-0">Bug reports</h2>
      <p className="text-fg-soft">
        What members reported. Open reports list security problems first, then by severity, then oldest first.
      </p>

      <nav aria-label="Lists" className="mb-6 flex flex-wrap gap-3">
        {(Object.keys(ADMIN_BUG_TABS) as AdminBugTab[]).map((t) => (
          <Link
            key={t}
            href={adminBugsHref({ tab: t })}
            aria-current={t === tab ? "page" : undefined}
            className={t === tab ? "chip chip-on no-underline" : "chip no-underline"}
          >
            {ADMIN_BUG_TABS[t]}
            {counts ? ` (${Number(counts[COUNT_KEY[t]])})` : ""}
          </Link>
        ))}
      </nav>

      {rows.length === 0 ? (
        <p>No reports here.</p>
      ) : (
        <ul className="m-0 list-none space-y-4 p-0">
          {rows.map((r) => (
            <li key={String(r.id)} className="card p-5">
              <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="tag">{statusLabel(r.status)}</span>
                {r.is_security && <span className="tag tag-accent">Security / privacy</span>}
                {r.admin_severity && isAdminSeverity(r.admin_severity) && (
                  <span className="tag">Staff severity: {ADMIN_SEVERITIES[r.admin_severity]}</span>
                )}
                {r.screen_category && <span className="tag tag-quiet">Language flag: {r.screen_category}</span>}
                {r.environment !== "production" && <span className="tag tag-quiet">{r.environment}</span>}
              </p>
              <h3 className="mb-1 mt-3 text-xl">
                <Link href={adminBugHref(String(r.id))}>
                  #{String(r.id)} {r.title}
                </Link>
              </h3>
              <p className="m-0 text-sm text-fg-soft">
                {severityLabel(r.reporter_severity)} (reporter) · {r.page_route ?? "no page"} · {boardTime(r.created_at)} ·{" "}
                <Link href={adminAccountHref(r.reporter_id)}>{r.reporter_name}</Link> @{r.reporter_handle} ({r.reporter_type})
              </p>
            </li>
          ))}
        </ul>
      )}

      {pages > 1 && (
        <nav aria-label="Pages" className="mt-8 flex items-center gap-4">
          {page > 1 ? <Link href={adminBugsHref({ tab, page: page - 1 })}>← Previous</Link> : <span className="text-fg-soft">← Previous</span>}
          <span className="eyebrow text-fg-soft">
            Page {page} of {pages}
          </span>
          {page < pages ? <Link href={adminBugsHref({ tab, page: page + 1 })}>Next →</Link> : <span className="text-fg-soft">Next →</span>}
        </nav>
      )}
    </>
  );
}
