// The "Report a bug" form. A plain <form> bound to the `submitBugReport` Server Action, so it works
// without JavaScript. Both site looks use it: only the shared semantic classes appear here
// (.card, .eyebrow, .btn, .alert, .chip), never a side's own colours.
//
// `?from=` is the page the person was on (the footer link adds it). It is shown to them and sent
// back as a hidden field, and the server normalises it AGAIN (src/lib/bug-report.ts), because the
// address is outside text.
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  MAX_ACTUAL_LENGTH,
  MAX_EXPECTED_LENGTH,
  MAX_STEPS_LENGTH,
  MAX_TITLE_LENGTH,
  REPORTER_SEVERITIES,
  bugErrorMessage,
  bugsHref,
  normalizeRoute,
} from "@/lib/bug-report";
import { createClient } from "@/lib/supabase/server";
import { submitBugReport } from "../../bug-actions";
import { firstParam } from "../../happy-hour/shared";
import ShowToast from "@/app/_components/ShowToast";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Report a bug" };

export default async function NewBugReportPage({ searchParams }: PageProps<"/bugs/new">) {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");

  const query = await searchParams;
  const route = normalizeRoute(firstParam(query.from));
  const error = bugErrorMessage(firstParam(query.error));

  return (
    <div className="max-w-3xl">
      <p className="eyebrow m-0 text-fg-soft">
        <Link href={bugsHref()}>My bug reports</Link>
      </p>
      <h1 className="mt-4 text-3xl sm:text-5xl">Report a bug</h1>
      <p className="text-fg-soft">
        Something broken, confusing or ugly? Tell us. Site staff can read your report and see your name. Please don&apos;t paste
        passwords or other people&apos;s private information. We attach the page you were on, the site version and your browser
        type, and nothing else.
      </p>

      {/* A refused report pops up as an error toast (Toaster.tsx), then the code leaves the address. */}
      <ShowToast kind="error" text={error} clear={["error"]} />

      <form action={submitBugReport} className="card space-y-5 p-5 sm:p-6">
        {route && <input type="hidden" name="page_route" value={route} />}

        <div>
          <label htmlFor="bug-title" className="eyebrow block text-fg-soft">
            Summary
          </label>
          <input id="bug-title" name="title" required maxLength={MAX_TITLE_LENGTH} className="mt-1 w-full" autoComplete="off" />
          <p className="m-0 mt-1 text-sm text-fg-soft">One line, like a subject: &ldquo;Save button does nothing on my profile&rdquo;.</p>
        </div>

        <div>
          <label htmlFor="bug-actual" className="eyebrow block text-fg-soft">
            What happened?
          </label>
          <textarea id="bug-actual" name="actual" required rows={5} maxLength={MAX_ACTUAL_LENGTH} className="mt-1 w-full" />
        </div>

        <div>
          <label htmlFor="bug-expected" className="eyebrow block text-fg-soft">
            What did you expect to happen? (optional)
          </label>
          <textarea id="bug-expected" name="expected" rows={3} maxLength={MAX_EXPECTED_LENGTH} className="mt-1 w-full" />
        </div>

        <div>
          <label htmlFor="bug-steps" className="eyebrow block text-fg-soft">
            Steps to make it happen again (optional)
          </label>
          <textarea
            id="bug-steps"
            name="steps"
            rows={4}
            maxLength={MAX_STEPS_LENGTH}
            placeholder={"1. Open my profile\n2. Click Edit\n3. Click Save"}
            className="mt-1 w-full"
          />
        </div>

        <fieldset className="m-0 border-0 p-0">
          <legend className="eyebrow text-fg-soft">How bad is it?</legend>
          <div className="mt-2 space-y-2">
            {(Object.keys(REPORTER_SEVERITIES) as (keyof typeof REPORTER_SEVERITIES)[]).map((key, i) => (
              <label key={key} className="flex items-start gap-3 text-base">
                <input type="radio" name="severity" value={key} required defaultChecked={i === 1} className="mt-1" />
                <span>
                  <span className="font-bold">{REPORTER_SEVERITIES[key].label}</span>
                  <span className="block text-sm text-fg-soft">{REPORTER_SEVERITIES[key].hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div>
          <label className="flex items-start gap-3 text-base">
            <input type="checkbox" name="is_security" className="mt-1" />
            <span>
              <span className="font-bold">This might be a security or privacy problem</span>
              <span className="block text-sm text-fg-soft">
                For example: seeing something you shouldn&apos;t, or being able to do something you shouldn&apos;t. We read these
                first and never share them. Please don&apos;t describe an exploit in public anywhere else.
              </span>
            </span>
          </label>
        </div>

        <p className="m-0 text-sm text-fg-soft">
          {route ? (
            <>
              Reported from: <code>{route}</code>
            </>
          ) : (
            "No page is attached to this report."
          )}
        </p>

        <button type="submit" className="btn">
          Send report
        </button>
      </form>
    </div>
  );
}
