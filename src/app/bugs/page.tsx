// "My bug reports": the signed-in person's own reports, newest first, with the status of each.
//
// The list comes from `get_my_bug_reports` (migration 0045), which returns ONLY the caller's rows
// and only the columns meant for a reporter (never the staff note, staff severity or language flag),
// so this page can't show anything it shouldn't even if it tried.
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  MY_REPORTS_PER_PAGE,
  bugHref,
  bugsHref,
  bugsNewHref,
  reporterView,
  severityLabel,
  type MyBugRow,
} from "@/lib/bug-report";
import { clampPage, pageRange, parsePage, totalPages } from "@/lib/pagination";
import { createClient } from "@/lib/supabase/server";
import { boardTime } from "../happy-hour/shared";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "My bug reports" };

export default async function MyBugReportsPage({ searchParams }: PageProps<"/bugs">) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const query = await searchParams;
  const page = parsePage(query.page);
  const { from } = pageRange(page, MY_REPORTS_PER_PAGE);
  const { data } = await supabase.rpc("get_my_bug_reports", { p_limit: MY_REPORTS_PER_PAGE, p_offset: from });
  const rows = (data ?? []) as MyBugRow[];
  const pages = totalPages(Number(rows[0]?.total_count ?? 0), MY_REPORTS_PER_PAGE);
  // An old bookmark past the last page: go back to the last real one.
  if (rows.length === 0 && page > 1) redirect(bugsHref({ page: clampPage(page, Math.max(pages, 1)) }));

  return (
    <div className="max-w-3xl">
      <h1 className="mt-0 text-3xl sm:text-5xl">My bug reports</h1>
      <p className="text-fg-soft">
        The problems you reported, and where each one stands. Only you and the site staff can see them.
      </p>
      <p>
        <Link href={bugsNewHref()} className="btn no-underline">
          Report a bug
        </Link>
      </p>

      {rows.length === 0 ? (
        <p>You haven&apos;t reported anything yet.</p>
      ) : (
        <ul className="m-0 mt-6 list-none space-y-4 p-0">
          {rows.map((r) => {
            const view = reporterView(r);
            return (
              <li key={String(r.id)} className="card p-5">
                <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="tag">{view.label}</span>
                  <span className="eyebrow text-fg-soft">
                    #{String(r.id)} · {boardTime(r.created_at)}
                  </span>
                </p>
                <h2 className="mb-1 mt-3 text-xl">
                  <Link href={bugHref(String(r.id))}>{r.title}</Link>
                </h2>
                <p className="m-0 text-sm text-fg-soft">
                  {severityLabel(r.reporter_severity)}
                  {r.is_security ? " · marked as a security or privacy problem" : ""}
                  {r.updated_at !== r.created_at ? ` · updated ${boardTime(r.updated_at)}` : ""}
                </p>
              </li>
            );
          })}
        </ul>
      )}

      {pages > 1 && (
        <nav aria-label="Pages" className="mt-8 flex items-center gap-4">
          {page > 1 ? <Link href={bugsHref({ page: page - 1 })}>← Previous</Link> : <span className="text-fg-soft">← Previous</span>}
          <span className="eyebrow text-fg-soft">
            Page {page} of {pages}
          </span>
          {page < pages ? <Link href={bugsHref({ page: page + 1 })}>Next →</Link> : <span className="text-fg-soft">Next →</span>}
        </nav>
      )}
    </div>
  );
}
