// One of the signed-in person's own bug reports: what they wrote and where it stands.
//
// `get_my_bug_report` (migration 0045) returns a row only when the report is the caller's, so a
// number belonging to somebody else (or a made-up one) is a plain 404, indistinguishable from "no
// such report". It also never returns the staff note, staff severity or language flag.
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  bugNoticeMessage,
  bugsHref,
  bugsNewHref,
  parseBugId,
  reporterView,
  severityLabel,
  type MyBugDetail,
} from "@/lib/bug-report";
import { createClient } from "@/lib/supabase/server";
import { boardTime, firstParam } from "../../happy-hour/shared";
import { BackLink } from "../../_components/Breadcrumb";
import ShowToast from "@/app/_components/ShowToast";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Bug report" };

export default async function MyBugReportPage({ params, searchParams }: PageProps<"/bugs/[id]">) {
  const { id: rawId } = await params;
  const id = parseBugId(rawId);
  if (!id) notFound();

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const { data } = await supabase.rpc("get_my_bug_report", { p_id: id });
  const report = ((data ?? []) as MyBugDetail[])[0];
  if (!report) notFound();

  const query = await searchParams;
  const notice = bugNoticeMessage(firstParam(query.notice));
  const view = reporterView(report);

  return (
    <div className="max-w-3xl">
      <p className="eyebrow m-0 text-fg-soft">
        <BackLink href={bugsHref()}>My bug reports</BackLink>
      </p>
      {/* "Report sent" and similar pop up as a notice toast (Toaster.tsx), then the code leaves the address. */}
      <ShowToast kind="notice" text={notice} clear={["notice"]} />
      <h1 className="mt-4 text-3xl sm:text-4xl">{report.title}</h1>
      <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="tag">{view.label}</span>
        <span className="eyebrow text-fg-soft">
          Report #{String(report.id)} · sent {boardTime(report.created_at)}
          {report.updated_at !== report.created_at ? ` · updated ${boardTime(report.updated_at)}` : ""}
        </span>
      </p>

      {/* What staff say about it (their own message, or a fixed sentence for the status). */}
      <section aria-labelledby="status-heading" className="card mt-6 p-5">
        <h2 id="status-heading" className="mt-0 text-xl">
          Where it stands
        </h2>
        <p className="m-0 whitespace-pre-wrap break-words">{view.message}</p>
      </section>

      <section aria-labelledby="yours-heading" className="card mt-6 space-y-4 p-5">
        <h2 id="yours-heading" className="mt-0 text-xl">
          What you wrote
        </h2>
        <p className="m-0 text-sm text-fg-soft">
          {severityLabel(report.reporter_severity)}
          {report.is_security ? " · marked as a security or privacy problem" : ""}
          {report.page_route ? ` · reported from ${report.page_route}` : ""}
        </p>
        <Field label="What happened" text={report.actual} />
        {report.expected && <Field label="What you expected" text={report.expected} />}
        {report.steps && <Field label="Steps" text={report.steps} />}
      </section>

      <p className="mt-6">
        <Link href={bugsNewHref()}>Report another problem</Link>
      </p>
    </div>
  );
}

// A labelled block of the reporter's own text. React escapes it; `whitespace-pre-wrap` keeps their line breaks.
function Field({ label, text }: { label: string; text: string }) {
  return (
    <div>
      <p className="eyebrow m-0 text-fg-soft">{label}</p>
      <p className="m-0 mt-1 whitespace-pre-wrap break-words">{text}</p>
    </div>
  );
}
