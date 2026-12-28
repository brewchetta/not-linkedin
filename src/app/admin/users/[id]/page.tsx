// One account, as an admin sees it: who it is, how many reports it has attracted, everything it has
// posted on the board (including archived and removed posts and the posts it made under an alias),
// and the button to disable or enable it.
//
// Deliberately NOT shown: the account's email address. The panel needs to recognise the account,
// not to read its owner's mail.
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  ACCOUNT_POSTS_PER_PAGE,
  MAX_NOTE_LENGTH,
  adminAccountHref,
  adminErrorMessage,
  adminNoticeMessage,
  adminUsersHref,
  postStateLabel,
  type AccountPostRow,
  type AccountRow,
} from "@/lib/moderation";
import { parseBoardId, threadHref } from "@/lib/board";
import { clampPage, pageRange, parsePage, totalPages } from "@/lib/pagination";
import { createClient } from "@/lib/supabase/server";
import { disableAccount, enableAccount } from "../../../admin-actions";
import { boardTime, firstParam } from "../../../happy-hour/shared";
import { BackLink } from "../../../_components/Breadcrumb";
import ShowToast from "@/app/_components/ShowToast";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Admin: user" };

const SMALL_BUTTON =
  "ml-0 cursor-pointer border-2 border-line bg-transparent px-2 py-0.5 font-mono text-xs font-bold normal-case tracking-normal text-fg hover:bg-raised hover:text-fg";

export default async function AdminAccountPage({ params, searchParams }: PageProps<"/admin/users/[id]">) {
  const { id: rawId } = await params;
  const query = await searchParams;
  const accountId = parseBoardId(rawId);
  if (!accountId) notFound();

  const supabase = await createClient();
  const { data: accountData } = await supabase.rpc("admin_get_account", { p_account_id: accountId });
  const account = ((accountData ?? []) as AccountRow[])[0];
  if (!account) notFound();

  const page = parsePage(query.page);
  const { from } = pageRange(page, ACCOUNT_POSTS_PER_PAGE);
  const { data: postData } = await supabase.rpc("admin_get_account_posts", {
    p_account_id: accountId,
    p_limit: ACCOUNT_POSTS_PER_PAGE,
    p_offset: from,
  });
  const posts = (postData ?? []) as AccountPostRow[];
  const total = Number(posts[0]?.total_count ?? 0);
  const pages = totalPages(total, ACCOUNT_POSTS_PER_PAGE);
  if (posts.length === 0 && page > 1) redirect(adminAccountHref(accountId, { page: clampPage(page, Math.max(pages, 1)) }));

  const error = adminErrorMessage(firstParam(query.error));
  const notice = adminNoticeMessage(firstParam(query.notice));

  return (
    <>
      <p className="m-0">
        <BackLink href={adminUsersHref()}>Find an account</BackLink>
      </p>
      <h2 className="mt-4 text-4xl">{account.display_name}</h2>
      <p className="eyebrow m-0 text-muted">
        <Link href={`/p/${account.handle}`}>@{account.handle}</Link> · {account.account_type} · joined {boardTime(account.joined_at)}
        {account.is_admin && <span className="tag ml-2">Staff</span>}
        {account.is_disabled && <span className="tag ml-2">Disabled</span>}
      </p>

      {/* Results of the last action pop up as toasts (Toaster.tsx); each <ShowToast> then removes its code. */}
      <ShowToast kind="error" text={error} clear={["error"]} />
      <ShowToast kind="notice" text={notice} clear={["notice"]} />

      <dl className="mt-6 grid max-w-2xl grid-cols-2 gap-3 sm:grid-cols-3">
        {[
          ["Board posts", account.post_count],
          ["Removed by admins", account.moderated_post_count],
          ["Reports on their posts", account.reports_against],
          ["Of those, still open", account.open_reports_against],
          ["Reports they filed", account.reports_filed],
        ].map(([label, value]) => (
          <div key={String(label)} className="card p-3">
            <dt className="eyebrow text-muted">{label}</dt>
            <dd className="m-0 font-heading text-2xl">{Number(value)}</dd>
          </div>
        ))}
      </dl>

      <h3 className="mb-2 mt-10 text-3xl">Account status</h3>
      {account.is_admin ? (
        <p>Staff accounts can&apos;t be disabled from the panel.</p>
      ) : account.is_disabled ? (
        <div className="card max-w-2xl space-y-3 p-5">
          <p className="m-0">
            Disabled {account.disabled_at ? boardTime(account.disabled_at) : ""}. It can&apos;t sign in, post or report.
          </p>
          <p className="m-0 whitespace-pre-wrap break-words text-muted">Reason: {account.disabled_reason}</p>
          <form action={enableAccount}>
            <input type="hidden" name="account_id" value={account.account_id} />
            <button type="submit" className={SMALL_BUTTON}>
              Enable this account again
            </button>
          </form>
        </div>
      ) : (
        <form action={disableAccount} className="card max-w-2xl space-y-3 p-5">
          <input type="hidden" name="account_id" value={account.account_id} />
          <div>
            <label htmlFor="disable-reason" className="eyebrow block text-muted">
              Reason (required). Kept as a record AND emailed to the person, so write it for them.
            </label>
            <textarea id="disable-reason" name="reason" required rows={3} maxLength={MAX_NOTE_LENGTH} className="w-full" />
          </div>
          <p className="m-0 text-sm text-muted">
            Disabling stops this account from signing in, posting and reporting, and emails the person the reason (while testing, the email goes to the test inbox). Its existing posts stay visible until you hide them from the
            reports list. You can enable it again later.
          </p>
          <button type="submit" className="btn">
            Disable this account
          </button>
        </form>
      )}

      <h3 className="mb-2 mt-10 text-3xl">Board posts</h3>
      {posts.length === 0 ? (
        <p>This account hasn&apos;t posted on the board.</p>
      ) : (
        <ul className="m-0 list-none space-y-4 p-0">
          {posts.map((p) => (
            <li key={p.post_id} className="card p-5">
              <p className="eyebrow m-0 text-muted">
                In <Link href={threadHref(p.thread_id, { post: p.post_id })}>{p.thread_title}</Link> · {boardTime(p.created_at)} ·{" "}
                {postStateLabel(p.hidden_reason)}
                {p.is_anonymous && <span className="tag-quiet ml-2 px-1">alias “{p.alias}”</span>}
                {Number(p.report_count) > 0 && <span className="tag ml-2">{Number(p.report_count)} reported</span>}
              </p>
              <p className="m-0 mt-2 whitespace-pre-wrap break-words text-base leading-relaxed">{p.body}</p>
            </li>
          ))}
        </ul>
      )}

      {pages > 1 && (
        <nav aria-label="Pages" className="mt-8 flex items-center gap-4">
          {page > 1 ? <Link href={adminAccountHref(accountId, { page: page - 1 })}>← Previous</Link> : <span className="text-muted">← Previous</span>}
          <span className="eyebrow text-muted">
            Page {page} of {pages}
          </span>
          {page < pages ? <Link href={adminAccountHref(accountId, { page: page + 1 })}>Next →</Link> : <span className="text-muted">Next →</span>}
        </nav>
      )}
    </>
  );
}
