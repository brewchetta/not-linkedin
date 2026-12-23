// Admin: one bug report in full, with who filed it, the automatic context, similar reports on the
// same page, and the single form that updates it (migration 0045).
//
// `admin_get_bug_report` checks the staff list inside the database and returns nothing otherwise, so
// even if the layout's check were missing this page would draw nothing. The reporter's EMAIL is
// deliberately not shown anywhere: the account page has what staff need.
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ADMIN_SEVERITIES,
  BUG_STATUSES,
  MAX_ADMIN_NOTE_LENGTH,
  MAX_REPORTER_MESSAGE_LENGTH,
  adminBugErrorMessage,
  adminBugHref,
  adminBugNoticeMessage,
  adminBugsHref,
  parseBugId,
  severityLabel,
  statusLabel,
  type AdminBugDetail,
  type BugStatus,
} from "@/lib/bug-report";
import { adminAccountHref } from "@/lib/moderation";
import { createClient } from "@/lib/supabase/server";
import { updateBugReport } from "../../../admin-bug-actions";
import { boardTime, firstParam } from "../../../happy-hour/shared";
import { BackLink } from "../../../_components/Breadcrumb";
import ShowToast from "@/app/_components/ShowToast";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Admin: bug report" };

export default async function AdminBugReportPage({ params, searchParams }: PageProps<"/admin/bugs/[id]">) {
  const { id: rawId } = await params;
  const id = parseBugId(rawId);
  if (!id) notFound();

  const supabase = await createClient();
  const { data } = await supabase.rpc("admin_get_bug_report", { p_id: id });
  const r = ((data ?? []) as AdminBugDetail[])[0];
  if (!r) notFound();

  const query = await searchParams;
  const error = adminBugErrorMessage(firstParam(query.error));
  const notice = adminBugNoticeMessage(firstParam(query.notice));
  const similar = Array.isArray(r.similar) ? r.similar : [];

  return (
    <>
      <p className="m-0">
        <BackLink href={adminBugsHref()}>Bug reports</BackLink>
      </p>
      {/* Results of the last action pop up as toasts (Toaster.tsx); each <ShowToast> then removes its code. */}
      <ShowToast kind="error" text={error} clear={["error"]} />
      <ShowToast kind="notice" text={notice} clear={["notice"]} />

      <h2 className="mb-2 mt-4">
        #{String(r.id)} {r.title}
      </h2>
      <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="tag">{statusLabel(r.status)}</span>
        {r.is_security && <span className="tag tag-accent">Security / privacy: do not forward anywhere</span>}
        {r.screen_category && <span className="tag tag-quiet">Language flag: {r.screen_category}</span>}
        <span className="eyebrow text-fg-soft">
          filed {boardTime(r.created_at)}
          {r.resolved_at ? ` · closed ${boardTime(r.resolved_at)}` : ""}
        </span>
      </p>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        {/* ---------- What they wrote ---------- */}
        <section aria-labelledby="wrote-heading" className="card space-y-4 p-5">
          <h3 id="wrote-heading" className="mt-0 text-xl">What they wrote</h3>
          <p className="m-0 text-sm text-fg-soft">Severity chosen by the reporter: {severityLabel(r.reporter_severity)}</p>
          <Block label="What happened" text={r.actual} />
          {r.expected && <Block label="What they expected" text={r.expected} />}
          {r.steps && <Block label="Steps" text={r.steps} />}
        </section>

        {/* ---------- Who and where ---------- */}
        <aside className="space-y-6">
          <section aria-labelledby="who-heading" className="card p-5">
            <h3 id="who-heading" className="mt-0 text-xl">Who</h3>
            <p className="m-0">
              <Link href={adminAccountHref(r.reporter_id)}>{r.reporter_name}</Link>{" "}
              <span className="eyebrow text-fg-soft">@{r.reporter_handle} · {r.reporter_type}</span>
            </p>
            <p className="m-0 mt-2 text-sm text-fg-soft">
              {Number(r.reporter_total)} {Number(r.reporter_total) === 1 ? "report" : "reports"} in all, {Number(r.reporter_spam)} marked as spam.
            </p>
          </section>

          <section aria-labelledby="where-heading" className="card p-5">
            <h3 id="where-heading" className="mt-0 text-xl">Where</h3>
            <dl className="m-0 space-y-1 text-sm">
              <Row label="Page" value={r.page_route ?? "none"} />
              <Row label="Site version" value={r.app_version ?? "unknown"} />
              <Row label="Browser" value={r.client_class ?? "unknown"} />
              <Row label="Site look" value={r.site_look} />
              <Row label="Environment" value={r.environment} />
            </dl>
          </section>

          <section aria-labelledby="similar-heading" className="card p-5">
            <h3 id="similar-heading" className="mt-0 text-xl">Same page, last 90 days</h3>
            {similar.length === 0 ? (
              <p className="m-0 text-sm text-fg-soft">No other reports on this page.</p>
            ) : (
              <ul className="m-0 list-none space-y-2 p-0 text-sm">
                {similar.map((s) => (
                  <li key={s.id}>
                    <Link href={adminBugHref(String(s.id))}>#{s.id} {s.title}</Link>{" "}
                    <span className="text-fg-soft">({statusLabel(s.status)}, {boardTime(s.created_at)})</span>
                  </li>
                ))}
              </ul>
            )}
            {Number(r.duplicate_count) > 0 && (
              <p className="m-0 mt-3 text-sm text-fg-soft">
                {Number(r.duplicate_count)} {Number(r.duplicate_count) === 1 ? "report is" : "reports are"} merged into this one.
              </p>
            )}
          </section>
        </aside>
      </div>

      {/* ---------- The one update form ---------- */}
      <form action={updateBugReport} className="card mt-8 space-y-5 p-5">
        <h3 className="m-0 text-xl">Decision</h3>
        <input type="hidden" name="id" value={String(r.id)} />

        <fieldset className="m-0 border-0 p-0">
          <legend className="eyebrow text-fg-soft">Status</legend>
          {(Object.keys(BUG_STATUSES) as BugStatus[]).map((s) => (
            <label key={s} className="mt-1 flex items-center gap-2 text-base">
              <input type="radio" name="status" value={s} required defaultChecked={r.status === s} />
              {BUG_STATUSES[s]}
            </label>
          ))}
        </fieldset>

        <div>
          <label htmlFor="duplicate-of" className="eyebrow block text-fg-soft">
            Duplicate of report number (only for &ldquo;Duplicate&rdquo;)
          </label>
          <input
            id="duplicate-of"
            name="duplicate_of"
            inputMode="numeric"
            defaultValue={r.duplicate_of ? String(r.duplicate_of) : ""}
            className="mt-1 w-40"
            autoComplete="off"
          />
          <p className="m-0 mt-1 text-sm text-fg-soft">Linked to the original report, even if that one is itself a duplicate.</p>
        </div>

        <div>
          <label htmlFor="admin-severity" className="eyebrow block text-fg-soft">
            Your severity
          </label>
          <select id="admin-severity" name="severity" defaultValue={r.admin_severity ?? ""} className="mt-1">
            <option value="">Not set</option>
            {(Object.keys(ADMIN_SEVERITIES) as (keyof typeof ADMIN_SEVERITIES)[]).map((s) => (
              <option key={s} value={s}>
                {ADMIN_SEVERITIES[s]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="admin-message" className="eyebrow block text-fg-soft">
            Message to the reporter (shown on their report page; blank = a standard sentence for the status)
          </label>
          <textarea
            id="admin-message"
            name="message"
            rows={3}
            maxLength={MAX_REPORTER_MESSAGE_LENGTH}
            defaultValue={r.reporter_message ?? ""}
            className="mt-1 w-full"
          />
        </div>

        <div>
          <label htmlFor="admin-note" className="eyebrow block text-fg-soft">
            Private note (staff only)
          </label>
          <textarea id="admin-note" name="note" rows={3} maxLength={MAX_ADMIN_NOTE_LENGTH} defaultValue={r.admin_note ?? ""} className="mt-1 w-full" />
        </div>

        <div>
          <label htmlFor="github-url" className="eyebrow block text-fg-soft">
            GitHub issue link (optional, you paste it after filing the issue yourself)
          </label>
          <input
            id="github-url"
            name="github_url"
            type="url"
            placeholder="https://github.com/owner/repo/issues/123"
            defaultValue={r.github_issue_url ?? ""}
            className="mt-1 w-full"
            autoComplete="off"
          />
        </div>

        <button type="submit" className="btn">
          Save
        </button>
        <p className="m-0 text-sm text-fg-soft">
          Nothing is emailed. The reporter sees the status and your message on their own report page.
        </p>
      </form>
    </>
  );
}

// A labelled block of the reporter's own text. React escapes it; `whitespace-pre-wrap` keeps their line breaks.
function Block({ label, text }: { label: string; text: string }) {
  return (
    <div>
      <p className="eyebrow m-0 text-fg-soft">{label}</p>
      <p className="m-0 mt-1 whitespace-pre-wrap break-words border-l-4 border-line/40 pl-3">{text}</p>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <dt className="min-w-28 text-fg-soft">{label}</dt>
      <dd className="m-0 break-words">{value}</dd>
    </div>
  );
}
