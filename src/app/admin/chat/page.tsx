// Admin: the reports on live-chat messages (migration 0039). One card per reported MESSAGE, with who
// really wrote it (an admin sees through an alias), every report, and the form to close them.
// The layout above this page already hides it from non-admins, and admin_get_chat_reports checks
// the staff list again inside the database, so this page only ever draws what an admin may see.
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  CHAT_RESOLVE_ACTIONS,
  MAX_CHAT_NOTE_LENGTH,
  adminChatHref,
  adminChatResultMessage,
  type ChatReportRow,
} from "@/lib/board-chat";
import { REPORT_REASONS, categoryHref } from "@/lib/board";
import { adminAccountHref } from "@/lib/moderation";
import { clampPage, pageRange, parsePage, totalPages } from "@/lib/pagination";
import { createClient } from "@/lib/supabase/server";
import { resolveChatReports } from "../../admin-actions";
import { boardTime, firstParam } from "../../happy-hour/shared";
import ShowToast from "@/app/_components/ShowToast";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Admin: chat" };

const PER_PAGE = 10;
const SMALL_BUTTON =
  "ml-0 cursor-pointer border-2 border-line bg-transparent px-2 py-0.5 font-mono text-xs font-bold normal-case tracking-normal text-fg hover:bg-raised hover:text-fg";

export default async function AdminChatReportsPage({ searchParams }: PageProps<"/admin/chat">) {
  const query = await searchParams;
  const page = parsePage(query.page);
  const result = adminChatResultMessage(firstParam(query.result));
  const { from } = pageRange(page, PER_PAGE);

  const supabase = await createClient();
  const { data } = await supabase.rpc("admin_get_chat_reports", { p_status: "open", p_limit: PER_PAGE, p_offset: from });
  const rows = (data ?? []) as ChatReportRow[];
  const pages = totalPages(Number(rows[0]?.total_count ?? 0), PER_PAGE);
  // The last report on a page was just closed: step back to the last real page.
  if (rows.length === 0 && page > 1) redirect(adminChatHref({ page: clampPage(page, Math.max(pages, 1)) }));

  return (
    <>
      <h2 className="mt-0">Chat reports</h2>
      <p className="text-muted">Open reports on live-chat messages. Messages are kept 30 days, so a report on an older message disappears with it.</p>
      {/* The result of the last review pops up as a notice toast (Toaster.tsx), then `?result` leaves the address. */}
      <ShowToast kind="notice" text={result} clear={["result"]} />

      {rows.length === 0 ? (
        <p>No open chat reports.</p>
      ) : (
        <ul className="m-0 list-none space-y-6 p-0">
          {rows.map((r) => (
            <li key={r.message_id} className="card p-5">
              <p className="eyebrow m-0 text-muted">
                Live chat in <Link href={categoryHref(r.room)}>{r.room}</Link>
              </p>
              {/* Who really wrote it. For an alias message we show the alias AND the account behind it. */}
              <p className="m-0 mt-3 text-lg">
                <Link href={adminAccountHref(r.author_id)}>{r.author_name}</Link>{" "}
                <span className="eyebrow text-muted">@{r.author_handle} · {r.author_type}</span>
                {r.is_anonymous && <span className="tag-quiet ml-2 px-1">sent as alias “{r.alias}”</span>}
              </p>
              <p className="eyebrow mb-0 mt-1 text-muted">
                {boardTime(r.message_created_at)}
                {r.message_hidden ? " · already hidden" : ""}
              </p>
              <p className="m-0 mt-3 whitespace-pre-wrap break-words border-l-4 border-line/40 pl-4 text-base leading-relaxed">{r.body}</p>

              <h3 className="mb-2 mt-6 text-xl">
                {Number(r.report_count)} {Number(r.report_count) === 1 ? "report" : "reports"}
              </h3>
              <ul className="m-0 list-none space-y-2 p-0">
                {(r.reports ?? []).map((rep) => (
                  <li key={rep.id} className="text-sm">
                    <span className="tag mr-2">{Object.hasOwn(REPORT_REASONS, rep.reason) ? REPORT_REASONS[rep.reason as keyof typeof REPORT_REASONS] : rep.reason}</span>
                    from @{rep.reporter_handle} · {boardTime(rep.created_at)}
                    {rep.details && <span className="block whitespace-pre-wrap break-words text-muted">“{rep.details}”</span>}
                  </li>
                ))}
              </ul>

              <form action={resolveChatReports} className="mt-5 space-y-3 border-t-2 border-line/30 pt-4">
                <input type="hidden" name="message_id" value={String(r.message_id)} />
                <input type="hidden" name="page" value={String(page)} />
                <fieldset className="m-0 border-0 p-0">
                  <legend className="eyebrow text-muted">Decision</legend>
                  {(Object.keys(CHAT_RESOLVE_ACTIONS) as (keyof typeof CHAT_RESOLVE_ACTIONS)[]).map((a, i) => (
                    <label key={a} className="mt-1 flex items-center gap-2 text-base">
                      <input type="radio" name="action" value={a} required defaultChecked={i === 0} />
                      {CHAT_RESOLVE_ACTIONS[a]}
                    </label>
                  ))}
                </fieldset>
                <div>
                  <label htmlFor={`chat-note-${r.message_id}`} className="eyebrow block text-muted">
                    Note for the record (optional, not emailed)
                  </label>
                  <textarea id={`chat-note-${r.message_id}`} name="note" rows={2} maxLength={MAX_CHAT_NOTE_LENGTH} className="w-full" />
                </div>
                <button type="submit" className={SMALL_BUTTON}>
                  Close these reports
                </button>
                <p className="m-0 text-sm text-muted">Hiding does not change the account. To switch it off, open the author&apos;s page.</p>
              </form>
            </li>
          ))}
        </ul>
      )}

      {pages > 1 && (
        <nav aria-label="Pages" className="mt-8 flex items-center gap-4">
          {page > 1 ? <Link href={adminChatHref({ page: page - 1 })}>← Previous</Link> : <span className="text-muted">← Previous</span>}
          <span className="eyebrow text-muted">Page {page} of {pages}</span>
          {page < pages ? <Link href={adminChatHref({ page: page + 1 })}>Next →</Link> : <span className="text-muted">Next →</span>}
        </nav>
      )}
    </>
  );
}
