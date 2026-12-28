// The admin panel's reports page (the front page is the Overview dashboard, ../page.tsx): the reports queue (open and resolved) and the list of disabled
// accounts. Each reported POST is one card, however many people reported it: the post, who really
// wrote it (an admin sees through an alias), every report with its reason, and the form to close them.
// Phones (owner, Dec 18 2026): each REPORT card in the queue is taller, with about twice the vertical space between its
// parts (the `max-sm:` margins and paddings on the card, its heading, lists and decision form; each report under the "N reports"
// heading is a column with 12px between its tag, "from" line, details and note, and 40px between one report and the next); from `sm` up it is as
// compact as before.
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  ADMIN_TABS,
  DISABLED_PER_PAGE,
  FLAG_ACTIONS,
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
  type FlagRow,
  type QueueRow,
} from "@/lib/moderation";
import { REPORT_REASONS, threadHref } from "@/lib/board";
import { clampPage, pageRange, parsePage, totalPages } from "@/lib/pagination";
import { createClient } from "@/lib/supabase/server";
import { resolveLanguageFlag, resolveReports } from "../../admin-actions";
import { boardTime, firstParam } from "../../happy-hour/shared";
import ShowToast from "@/app/_components/ShowToast";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Admin: reports" };

const SMALL_BUTTON =
  "ml-0 cursor-pointer border-2 border-line bg-transparent px-2 py-0.5 font-mono text-xs font-bold normal-case tracking-normal text-fg hover:bg-raised hover:text-fg";

export default async function AdminHomePage({ searchParams }: PageProps<"/admin/reports">) {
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
  let flags: FlagRow[] = [];
  let openFlags = 0; // shown as a hint on the Open reports tab
  if (tab === "disabled") {
    const { data } = await supabase.rpc("admin_get_disabled_accounts", { p_limit: perPage, p_offset: from });
    disabled = (data ?? []) as DisabledRow[];
  } else if (tab === "flags") {
    const { data } = await supabase.rpc("admin_get_language_flags", { p_limit: perPage, p_offset: from });
    flags = (data ?? []) as FlagRow[];
  } else {
    const { data } = await supabase.rpc("admin_get_report_queue", { p_status: tab, p_limit: perPage, p_offset: from });
    queue = (data ?? []) as QueueRow[];
    if (tab === "open") {
      // Automatic reports from the language screen live on their own tab; say if any are waiting.
      const { data: f } = await supabase.rpc("admin_get_language_flags", { p_limit: 1, p_offset: 0 });
      openFlags = Number(((f ?? []) as FlagRow[])[0]?.total_count ?? 0);
    }
  }
  const rows = tab === "disabled" ? disabled : tab === "flags" ? flags : queue;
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

      {/* Results of the last action pop up as toasts (Toaster.tsx); each <ShowToast> then removes its code. */}
      <ShowToast kind="error" text={error} clear={["error"]} />
      <ShowToast kind="notice" text={notice} clear={["notice"]} />

      {tab === "open" && openFlags > 0 && (
        <p role="status" className="tag">
          {openFlags} {openFlags === 1 ? "account is" : "accounts are"} flagged for repeated blocked language.{" "}
          <Link href={adminHref({ tab: "flags" })}>Review the language flags</Link>
        </p>
      )}

      {tab === "flags" ? (
        flags.length === 0 ? (
          <p>No open language flags. An account is flagged automatically after repeated blocked posts.</p>
        ) : (
          <ul className="m-0 list-none space-y-6 p-0">
            {flags.map((f) => (
              <li key={f.flag_id} className="card p-5">
                <p className="m-0 text-xl">
                  <Link href={adminAccountHref(f.account_id)}>{f.display_name}</Link>{" "}
                  <span className="eyebrow text-muted">@{f.handle} · {f.account_type}</span>
                  {f.account_disabled && <span className="tag ml-2">Account disabled</span>}
                </p>
                <p className="eyebrow mb-0 mt-2 text-muted">
                  {Number(f.attempt_count)} blocked {Number(f.attempt_count) === 1 ? "attempt" : "attempts"} · first {boardTime(f.first_attempt_at)} · latest{" "}
                  {boardTime(f.last_attempt_at)}
                </p>
                <h2 className="mb-2 mt-5 text-xl">What they tried to post (newest first)</h2>
                <ul className="m-0 list-none space-y-3 p-0">
                  {(f.attempts ?? []).map((a, i) => (
                    <li key={i} className="text-sm">
                      <span className="tag mr-2">{a.category}</span>
                      <span className="eyebrow text-muted">{a.kind.replace("_", " ")} · {boardTime(a.created_at)}</span>
                      <span className="mt-1 block whitespace-pre-wrap break-words border-l-4 border-line/40 pl-3 text-base">{a.body}</span>
                    </li>
                  ))}
                </ul>
                <form action={resolveLanguageFlag} className="mt-5 space-y-3 border-t-2 border-line/30 pt-4">
                  <input type="hidden" name="flag_id" value={String(f.flag_id)} />
                  <input type="hidden" name="page" value={String(page)} />
                  <fieldset className="m-0 border-0 p-0">
                    <legend className="eyebrow text-muted">Decision</legend>
                    {(Object.keys(FLAG_ACTIONS) as (keyof typeof FLAG_ACTIONS)[]).map((a, i) => (
                      <label key={a} className="mt-1 flex items-center gap-2 text-base">
                        <input type="radio" name="action" value={a} required defaultChecked={i === 0} />
                        {FLAG_ACTIONS[a]}
                      </label>
                    ))}
                  </fieldset>
                  <div>
                    <label htmlFor={`flag-note-${f.flag_id}`} className="eyebrow block text-muted">
                      Note for the record (optional, not emailed)
                    </label>
                    <textarea id={`flag-note-${f.flag_id}`} name="note" rows={2} maxLength={MAX_NOTE_LENGTH} className="w-full" />
                  </div>
                  <button type="submit" className={SMALL_BUTTON}>
                    Close this flag
                  </button>
                  <p className="m-0 text-sm text-muted">Closing a flag does not change the account. To switch it off, open their page. New blocked attempts count from now.</p>
                </form>
              </li>
            ))}
          </ul>
        )
      ) : tab === "disabled" ? (
        disabled.length === 0 ? (
          <p>No accounts are disabled.</p>
        ) : (
          <ul className="m-0 list-none space-y-4 p-0">
            {disabled.map((d) => (
              <li key={d.account_id} className="card p-5">
                <p className="m-0 text-xl">
                  <Link href={adminAccountHref(d.account_id)}>{d.display_name}</Link>{" "}
                  <span className="eyebrow text-muted">@{d.handle} · {d.account_type}</span>
                </p>
                <p className="eyebrow mb-0 mt-2 text-muted">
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
        <ul className="m-0 list-none space-y-6 p-0 max-sm:space-y-8">
          {queue.map((r) => (
            <li key={r.post_id} className="card p-5 max-sm:py-8">
              <p className="eyebrow m-0 text-muted">
                {r.category_name} · in{" "}
                <Link href={threadHref(r.thread_id, { post: r.post_id })}>{r.thread_title}</Link>
              </p>

              {/* Who really wrote it. For an alias post we show the alias AND the account behind it. */}
              <p className="m-0 mt-3 text-lg max-sm:mt-6">
                <Link href={adminAccountHref(r.author_id)}>{r.author_name}</Link>{" "}
                <span className="eyebrow text-muted">@{r.author_handle} · {r.author_type}</span>
                {r.is_anonymous && <span className="tag-quiet ml-2 px-1">posted as alias “{r.alias}”</span>}
                {r.author_disabled && <span className="tag ml-2">Account disabled</span>}
              </p>
              <p className="eyebrow mb-0 mt-1 text-muted max-sm:mt-3">
                {boardTime(r.post_created_at)} · {postStateLabel(r.post_hidden_reason)}
              </p>
              <p className="m-0 mt-3 whitespace-pre-wrap break-words border-l-4 border-line/40 pl-4 text-base leading-relaxed max-sm:mt-6">{r.body}</p>

              <h2 className="mb-2 mt-6 text-xl text-danger max-sm:mb-6 max-sm:mt-10">
                {Number(r.report_count)} {Number(r.report_count) === 1 ? "report" : "reports"}
              </h2>
              <ul className="m-0 list-none space-y-2 p-0 max-sm:space-y-10">
                {(r.reports ?? []).map((rep) => (
                  <li key={rep.id} className="text-sm max-sm:flex max-sm:flex-col max-sm:items-center max-sm:gap-3 max-sm:[&>*]:max-w-full max-sm:[&>*]:[overflow-wrap:anywhere]">
                    <span className="tag mr-2">{Object.hasOwn(REPORT_REASONS, rep.reason) ? REPORT_REASONS[rep.reason as keyof typeof REPORT_REASONS] : rep.reason}</span>
                    from @{rep.reporter_handle} · {boardTime(rep.created_at)}
                    {rep.status !== "open" && <span className="tag-quiet ml-2 px-1">{rep.status}</span>}
                    {rep.details && <span className="block whitespace-pre-wrap break-words text-muted [overflow-wrap:anywhere]">“{rep.details}”</span>}
                    {rep.resolution_note && <span className="block text-muted [overflow-wrap:anywhere]">Admin note: {rep.resolution_note}</span>}
                  </li>
                ))}
              </ul>

              {tab === "open" && (
                <form action={resolveReports} className="mt-5 space-y-3 border-t-2 border-line/30 pt-4 max-sm:mt-10 max-sm:space-y-6 max-sm:pt-8">
                  <input type="hidden" name="post_id" value={r.post_id} />
                  <input type="hidden" name="tab" value={tab} />
                  <input type="hidden" name="page" value={String(page)} />
                  <fieldset className="m-0 border-0 p-0">
                    <legend className="eyebrow text-muted">Decision</legend>
                    {(Object.keys(RESOLVE_ACTIONS) as (keyof typeof RESOLVE_ACTIONS)[]).map((a, i) => (
                      <label key={a} className="mt-1 flex items-center gap-2 text-base max-sm:mt-3">
                        <input type="radio" name="action" value={a} required defaultChecked={i === 0} />
                        {RESOLVE_ACTIONS[a]}
                      </label>
                    ))}
                  </fieldset>
                  <div>
                    <label htmlFor={`note-${r.post_id}`} className="eyebrow block text-muted">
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
          <span className="eyebrow text-muted">
            Page {page} of {pages}
          </span>
          {page < pages ? <Link href={adminHref({ tab, page: page + 1 })}>Next →</Link> : <span className="text-muted">Next →</span>}
        </nav>
      )}
    </>
  );
}
