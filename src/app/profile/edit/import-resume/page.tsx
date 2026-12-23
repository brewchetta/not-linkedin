// "Import details from my resume": the page a person reaches from the Resume section of /profile/edit.
//
// This Server Component only decides WHAT to show: it checks who is looking (signed in, a person, with a saved
// resume, and the feature switched on) and then hands over to the ResumeImport Client Component, which holds the
// consent screen and the review step. The real protection is not here but in the Server Actions the component
// calls (src/app/resume-import-actions.ts), which check everything again.
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import ResumeImport from "../../../_components/ResumeImport";
import { importErrorMessage } from "@/lib/resume-import";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Import from your resume" };

export default async function ImportResumePage() {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  // Only people have resumes. (`people` has a row exactly for person accounts.)
  const { data: person } = await supabase.from("people").select("account_id").eq("account_id", auth.user.id).maybeSingle();
  if (!person) {
    return (
      <>
        <h1>Import from your resume</h1>
        <p>{importErrorMessage("not_person")}</p>
        <p>
          <Link href="/profile/edit">Back to my profile</Link>
        </p>
      </>
    );
  }

  // RLS: you can only read your own row, so this is YOUR resume or nothing.
  const { data: resume } = await supabase.from("person_resumes").select("file_name").eq("person_id", auth.user.id).maybeSingle();
  if (!resume) {
    return (
      <>
        <h1>Import from your resume</h1>
        <p>{importErrorMessage("no_resume")}</p>
        <p>
          <Link href="/profile/edit#resume">Go to the resume section</Link>
        </p>
      </>
    );
  }

  // Without the Claude key the feature can't work: say so instead of showing a form that always fails.
  if (!process.env.ANTHROPIC_API_KEY) {
    return (
      <>
        <h1>Import from your resume</h1>
        <p>{importErrorMessage("not_configured")}</p>
        <p>
          <Link href="/profile/edit#resume">Back to my profile</Link>
        </p>
      </>
    );
  }

  // Same column as the Edit profile page (max-w-5xl, centred), with a way back at the top: this page is a
  // side trip from the resume section there, so the link returns to that spot (#resume).
  return (
    <div className="mx-auto grid max-w-5xl grid-cols-1 gap-8 sm:gap-10">
      <p className="m-0">
        <Link href="/profile/edit#resume">&larr; Back to Edit profile</Link>
      </p>
      <h1 className="m-0">Import from your resume</h1>
      <p className="m-0 text-fg-soft">Save typing: let us read your resume and fill in your work experience, skills and education. You stay in control of every step.</p>
      <ResumeImport resumeName={resume.file_name} />
    </div>
  );
}
