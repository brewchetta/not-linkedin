// /admin/contact: the messages visitors sent through the "Contact us" form on the login page
// (table `contact_messages`, migration 0046).
//
// Staff only, in three layers: the admin layout already hides this page from everyone else, the Server
// Action checks the staff list again, and the `admin_*` database functions below check it a third time
// inside Postgres (a non-staff caller gets NO rows). Nothing is emailed: staff read a message here and
// answer from their own mailbox, using the sender's address shown on the card.
//
// EVERY WORD ON THIS PAGE THAT CAME FROM THE SENDER IS UNTRUSTED TEXT from a stranger. It is drawn as plain
// text only: React escapes it, line breaks are kept with `whitespace-pre-wrap`, and nothing is turned into a
// link or markup (the reply address is shown as text, not as a `mailto:` link, so a crafted "address" can't
// become a clickable trick). `break-words` stops a very long word from pushing the page sideways.
//
// Three tabs (New / Read / Archived, the shared pattern in src/lib/admin-inbox.ts), 20 messages a page,
// newest first. Mark read / Mark new / Archive are plain forms bound to a Server Action, so it works
// without JavaScript. No message is ever deleted.
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  ADMIN_CONTACT_HREF,
  contactAdminErrorMessage,
  contactAdminNoticeMessage,
  contactTopicLabel,
  type ContactRow,
} from "@/lib/contact";
import {
  INBOX_PAGE_SIZE,
  INBOX_STATUSES,
  inboxHref,
  inboxTabLabel,
  parseInboxStatus,
  type InboxCounts,
  type InboxStatus,
} from "@/lib/admin-inbox";
import { clampPage, pageRange, parsePage, totalPages } from "@/lib/pagination";
import { createClient } from "@/lib/supabase/server";
import { updateContactMessage } from "../../admin-actions";
import { boardTime, firstParam } from "../../happy-hour/shared";
import ShowToast from "@/app/_components/ShowToast";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Admin: contact messages" };

// Small buttons, the same look as the other admin pages.
const SMALL_BUTTON =
  "ml-0 cursor-pointer border-2 border-line bg-transparent px-2 py-0.5 font-mono text-xs font-bold normal-case tracking-normal text-fg hover:bg-raised hover:text-fg";

// The buttons each tab offers: [state wanted, label]. A message can always go back to "new".
const ACTIONS_FOR: Record<InboxStatus, [string, string][]> = {
  new: [["read", "Mark read"], ["archived", "Archive"]],
  read: [["new", "Mark new"], ["archived", "Archive"]],
  archived: [["new", "Move back to New"]],
};

export default async function ContactMessagesPage({ searchParams }: PageProps<"/admin/contact">) {
  const query = await searchParams;
  const status = parseInboxStatus(firstParam(query.status));
  const page = parsePage(query.page);
  const error = contactAdminErrorMessage(firstParam(query.error));
  const notice = contactAdminNoticeMessage(firstParam(query.notice));

  const supabase = await createClient();

  // The counts for the three tab labels (one row; no row at all would mean "not staff", which the layout
  // has already ruled out, so zeros are a harmless fallback).
  const { data: countData } = await supabase.rpc("admin_get_contact_counts");
  const c = ((countData ?? []) as { new_count: number | string; read_count: number | string; archived_count: number | string }[])[0];
  const counts: InboxCounts = {
    new: Number(c?.new_count ?? 0),
    read: Number(c?.read_count ?? 0),
    archived: Number(c?.archived_count ?? 0),
  };

  // The page of messages for this tab.
  const { from } = pageRange(page, INBOX_PAGE_SIZE);
  const { data } = await supabase.rpc("admin_get_contact_messages", { p_status: status, p_limit: INBOX_PAGE_SIZE, p_offset: from });
  const rows = (data ?? []) as ContactRow[];
  const pages = totalPages(counts[status], INBOX_PAGE_SIZE);
  // A page past the end (an old bookmark, or the last message of the page was just moved): go back to the last real page.
  if (rows.length === 0 && page > 1) redirect(inboxHref(ADMIN_CONTACT_HREF, { status, page: clampPage(page, pages) }));

  return (
    <>
      <h2 className="text-3xl">Contact messages</h2>
      <p>
        Messages sent from the “Contact us” form on the front page. Nothing is emailed automatically: read a message here and reply from
        your own mailbox. Messages are kept (archiving only moves them out of the way). The text comes from strangers, so it is shown as plain
        text and nothing in it is clickable.
      </p>

      {/* Results of the last action pop up as toasts (Toaster.tsx); each <ShowToast> then removes its code. */}
      <ShowToast kind="error" text={error} clear={["error"]} />
      <ShowToast kind="notice" text={notice} clear={["notice"]} />

      {/* The tabs. The current one is named in words ("current tab") as well as drawn differently. */}
      <nav aria-label="Message state" className="mb-6 flex flex-wrap gap-x-6 gap-y-2">
        {INBOX_STATUSES.map((s) =>
          s === status ? (
            <span key={s} aria-current="page" className="font-heading underline decoration-2 underline-offset-4">
              {inboxTabLabel(s, counts)}
              <span className="sr-only"> (current tab)</span>
            </span>
          ) : (
            <Link key={s} href={inboxHref(ADMIN_CONTACT_HREF, { status: s })}>{inboxTabLabel(s, counts)}</Link>
          ),
        )}
      </nav>

      {rows.length === 0 ? (
        <p>{status === "new" ? "No new messages." : status === "read" ? "No read messages." : "No archived messages."}</p>
      ) : (
        <ul className="m-0 list-none space-y-4 p-0">
          {rows.map((m) => (
            <li key={m.id} className="card p-5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className="tag">{contactTopicLabel(m.topic)}</span>
                <span className="eyebrow m-0 text-muted">{boardTime(m.created_at)}</span>
              </div>

              {/* Who wrote it, as plain text. The name is optional. */}
              <p className="mb-0 mt-3 break-words text-base">
                <span className="eyebrow text-muted">From: </span>
                {m.name ? `${m.name} ` : ""}
                <span className="break-all">&lt;{m.email}&gt;</span>
              </p>

              {/* The message. whitespace-pre-wrap keeps the sender's line breaks; React escapes the text. */}
              <p className="mb-0 mt-3 whitespace-pre-wrap break-words text-base">{m.message}</p>

              {/* Mark read / Archive. Each button sends the state WANTED, so a double click is harmless. */}
              <div className="mt-4 flex flex-wrap gap-3">
                {ACTIONS_FOR[status].map(([wanted, label]) => (
                  <form key={wanted} action={updateContactMessage}>
                    <input type="hidden" name="message_id" value={m.id} />
                    <input type="hidden" name="status" value={wanted} />
                    <input type="hidden" name="tab" value={status} />
                    <input type="hidden" name="page" value={String(page)} />
                    <button type="submit" className={SMALL_BUTTON}>{label}</button>
                  </form>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}

      {pages > 1 && (
        <nav aria-label="Pages" className="mt-8 flex items-center gap-4">
          {page > 1 ? <Link href={inboxHref(ADMIN_CONTACT_HREF, { status, page: page - 1 })}>← Previous</Link> : <span className="text-muted">← Previous</span>}
          <span className="eyebrow text-muted">Page {page} of {pages}</span>
          {page < pages ? <Link href={inboxHref(ADMIN_CONTACT_HREF, { status, page: page + 1 })}>Next →</Link> : <span className="text-muted">Next →</span>}
        </nav>
      )}
    </>
  );
}
