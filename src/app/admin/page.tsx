// The admin panel's front page: the reports queue (open and resolved) and the list of disabled
// accounts. Each reported POST is one card, however many people reported it: the post, who really
// wrote it (an admin sees through an alias), every report with its reason, and the form to close them.
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  ADMIN_TABS,
  DISABLED_PER_PAGE,
  QUEUE_PER_PAGE,
  RESOLVE_ACTIONS,
  MAX_NOTE_LENGTH,
  adminAccountHref,
  adminErrorMessage,
  adminHref,
  adminNoticeMessage,
  parseAdminTab,
  postStateLabel,
  type DisabledRow,
  type QueueRow,
} from "@/lib/moderation";
import { REPORT_REASONS, threadHref } from "@/lib/board";
import { clampPage, pageRange, parsePage, totalPages } from "@/lib/pagination";
import { createClient } from "@/lib/supabase/server";
import { resolveReports } from "../admin-actions";
import { boardTime, firstParam } from "../happy-hour/shared";

const SMALL_BUTTON =
  "ml-0 cursor-pointer border-2 border-bone bg-transparent px-2 py-0.5 font-mono text-xs font-bold normal-case tracking-normal text-bone hover:bg-bone hover:text-ink";

export default async function AdminHomePage({ searchParams }: PageProps<"/admin">) {
  const query = await searchParams;
  const tab = parseAdminTab(firstParam(query.tab));
  const page = parsePage(query.page);
  const error = adminErrorMessage(firstParam(query.error));
  const notice = adminNoticeMessage(firstParam(query.notice));

  const supabase = await createClient();
  const perPage = tab === "disabled" ? DISABLED_PER_PAGE : QUEUE_PER_PAGE;
  const { from } = pageRange(page, perPage);

  // One call per tab. Each returns nothing to a non-admin (the layout already stopped them).
  let queue: QueueRow[] = [];
  let disabled: DisabledRow[] = [];
  if (tab === "disabled") {
    const { data } = await supabase.rpc("admin_get_disabled_accounts", { p_limit: perPage, p_offset: from });
    disabled = (data ?? []) as DisabledRow[];
  } else {
    const { data } = await supabase.rpc("admin_get_report_queue", { p_status: tab, p_limit: perPage, p_offset: from });
    queue = (data ?? []) as QueueRow[];
  }
  const rows = tab === "disabled" ? disabled : queue;
  const total = Number(rows[0]?.total_count ?? 0);
  const pages = totalPages(total, perPage);
  // A page past the end (an old bookmark, or the last report on a page was just resolved): go back to the last real page.
  if (rows.length === 0 && page > 1) {
    redirect(adminHref({ tab, page: clampPage(page, Math.max(pages, 1)) }));
  }

  return (
    <>
      <nav aria-label="Lists" className="mb-6 flex flex-wrap gap-3">
        {(Object.keys(ADMIN_TABS) as (keyof typeof ADMIN_TABS)[]).map((t) => (
          <Link
            key={t}
            href={adminHref({ tab: t })}
            aria-current={t === tab ? "page" : undefined}
            className={t === tab ? "chip chip-on no-underline" : "chip no-underline"}
          >
            {ADMIN_TABS[t]}
          </Link>
        ))}
      </nav>

      {error && <p role="alert" className="alert-punk">{error}</p>}
      {notice && <p role="status" className="tag">{notice}</p>}

      {tab === "disabled" ? (
        disabled.length === 0 ? (
          <p>No accounts are disabled.</p>
        ) : (
          <ul className="m-0 list-none space-y-4 p-0">
            {disabled.map((d) => (
              <li key={d.account_id} className="panel p-5">
                <p className="m-0 text-xl">
                  <Link href={adminAccountHref(d.account_id)}>{d.display_name}</Link>{" "}
                  <span className="label-mono text-muted">@{d.handle} · {d.account_type}</span>
                </p>
                <p className="label-mono mb-0 mt-2 text-muted">
                  Disabled {boardTime(d.disabled_at)}
                  {d.disabled_by_handle ? ` by @${d.disabled_by_handle}` : ""}
                </p>
                <p className="m-0 mt-2 whitespace-pre-wrap break-words text-base">{d.disabled_reason}</p>
              </li>
            ))}
          </ul>
        )
      ) : queue.length === 0 ? (
        <p>{tab === "open" ? "No open reports. Nothing to review right now." : "No resolved reports yet."}</p>
      ) : (
        <ul className="m-0 list-none space-y-6 p-0">
          {queue.map((r) => (
            <li key={r.post_id} className="panel p-5">
              <p className="label-mono m-0 text-muted">
                {r.category_name} · in{" "}
                <Link href={threadHref(r.thread_id, { post: r.post_id })}>{r.thread_title}</Link>
              </p>

              {/* Who really wrote it. For an alias post we show the alias AND the account behind it. */}
              <p className="m-0 mt-3 text-lg">
                <Link href={adminAccountHref(r.author_id)}>{r.author_name}</Link>{" "}
                <span className="label-mono text-muted">@{r.author_handle} · {r.author_type}</span>
                {r.is_anonymous && <span className="tag-quiet ml-2 px-1">posted as alias “{r.alias}”</span>}
                {r.author_disabled && <span className="tag ml-2">Account disabled</span>}
              </p>
              <p className="label-mono mb-0 mt-1 text-muted">
                {boardTime(r.post_created_at)} · {postStateLabel(r.post_hidden_reason)}
              </p>
              <p className="m-0 mt-3 whitespace-pre-wrap break-words border-l-4 border-bone/40 pl-4 text-base leading-relaxed">{r.body}</p>

              <h2 className="mb-2 mt-6 text-xl">
                {Number(r.report_count)} {Number(r.report_count) === 1 ? "report" : "reports"}
              </h2>
              <ul className="m-0 list-none space-y-2 p-0">
                {(r.reports ?? []).map((rep) => (
                  <li key={rep.id} className="text-sm">
                    <span className="tag mr-2">{Object.hasOwn(REPORT_REASONS, rep.reason) ? REPORT_REASONS[rep.reason as keyof typeof REPORT_REASONS] : rep.reason}</span>
                    from @{rep.reporter_handle} · {boardTime(rep.created_at)}
                    {rep.status !== "open" && <span className="tag-quiet ml-2 px-1">{rep.status}</span>}
                    {rep.details && <span className="block whitespace-pre-wrap break-words text-muted">“{rep.details}”</span>}
                    {rep.resolution_note && <span className="block text-muted">Admin note: {rep.resolution_note}</span>}
                  </li>
                ))}
              </ul>

              {tab === "open" && (
                <form action={resolveReports} className="mt-5 space-y-3 border-t-2 border-bone/30 pt-4">
                  <input type="hidden" name="post_id" value={r.post_id} />
                  <input type="hidden" name="tab" value={tab} />
                  <input type="hidden" name="page" value={String(page)} />
                  <fieldset className="m-0 border-0 p-0">
                    <legend className="label-mono text-muted">Decision</legend>
                    {(Object.keys(RESOLVE_ACTIONS) as (keyof typeof RESOLVE_ACTIONS)[]).map((a, i) => (
                      <label key={a} className="mt-1 flex items-center gap-2 text-base">
                        <input type="radio" name="action" value={a} required defaultChecked={i === 0} />
                        {RESOLVE_ACTIONS[a]}
                      </label>
                    ))}
                  </fieldset>
                  <div>
                    <label htmlFor={`note-${r.post_id}`} className="label-mono block text-muted">
                      Note (optional). Kept as a record AND included in the email to the author if you hide the post.
                    </label>
                    <textarea id={`note-${r.post_id}`} name="note" rows={2} maxLength={MAX_NOTE_LENGTH} className="w-full" />
                  </div>
                  <button type="submit" className={SMALL_BUTTON}>
                    Close these reports
                  </button>
                  <p className="m-0 text-sm text-muted">Hiding a post keeps a copy in the database and emails its author what was removed and why (while testing, all emails go to the test inbox). To switch off the author’s account, open their page.</p>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}

      {pages > 1 && (
        <nav aria-label="Pages" className="mt-8 flex items-center gap-4">
          {page > 1 ? <Link href={adminHref({ tab, page: page - 1 })}>← Previous</Link> : <span className="text-muted">← Previous</span>}
          <span className="label-mono text-muted">
            Page {page} of {pages}
          </span>
          {page < pages ? <Link href={adminHref({ tab, page: page + 1 })}>Next →</Link> : <span className="text-muted">Next →</span>}
        </nav>
      )}
    </>
  );
}
