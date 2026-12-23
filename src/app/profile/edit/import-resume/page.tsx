// "Import details from my resume": the page a person reaches from the Resume section of /profile/edit.
//
// This Server Component only decides WHAT to show: it checks who is looking (signed in, a person, with a saved
// resume, and the feature switched on) and then hands over to the ResumeImport Client Component, which holds the
// consent screen and the review step. The real protection is not here but in the Server Actions the component
// calls (src/app/resume-import-actions.ts), which check everything again.
import Link from "next/link";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import ResumeImport from "../../../_components/ResumeImport";
import { importErrorMessage } from "@/lib/resume-import";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Import from your resume" };

// The page header, built like the Edit profile header and the site's other signed-in pages: an emphasis eyebrow
// over the plain h1, then a short line and the action, centred. `children` is the message or intro line; `back`
// is where the button returns to. Every branch of this page (the import itself and the three "can't import"
// messages) uses it, so they all look the same.
function ImportHeader({ children, back, backLabel }: { children: ReactNode; back: string; backLabel: string }) {
  return (
    <header className="grid grid-cols-1 justify-items-center gap-5 text-center">
      <div>
        <p className="eyebrow mb-3 text-emphasis">Your profile</p>
        <h1 className="mb-0">Import from your resume</h1>
      </div>
      <p className="m-0 max-w-2xl">{children}</p>
      <p className="m-0">
        <Link href={back} className="btn-secondary">
          {backLabel}
        </Link>
      </p>
    </header>
  );
}

// The same centred column as Edit profile.
const COLUMN = "mx-auto grid max-w-5xl grid-cols-1 gap-10 sm:gap-12";

export default async function ImportResumePage() {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  // Only people have resumes. (`people` has a row exactly for person accounts.)
  const { data: person } = await supabase.from("people").select("account_id").eq("account_id", auth.user.id).maybeSingle();
  if (!person) {
    return (
      <div className={COLUMN}>
        <ImportHeader back="/profile/edit" backLabel="Back to my profile">{importErrorMessage("not_person")}</ImportHeader>
      </div>
    );
  }

  // RLS: you can only read your own row, so this is YOUR resume or nothing.
  const { data: resume } = await supabase.from("person_resumes").select("file_name").eq("person_id", auth.user.id).maybeSingle();
  if (!resume) {
    return (
      <div className={COLUMN}>
        <ImportHeader back="/profile/edit#resume" backLabel="Go to the resume section">{importErrorMessage("no_resume")}</ImportHeader>
      </div>
    );
  }

  // Without the Claude key the feature can't work: say so instead of showing a form that always fails.
  if (!process.env.ANTHROPIC_API_KEY) {
    return (
      <div className={COLUMN}>
        <ImportHeader back="/profile/edit#resume" backLabel="Back to my profile">{importErrorMessage("not_configured")}</ImportHeader>
      </div>
    );
  }

  // Same column and header as the Edit profile page, with a way back: this page is a side trip from the resume
  // section there, so the button returns to that spot (#resume).
  return (
    <div className={COLUMN}>
      <ImportHeader back="/profile/edit#resume" backLabel="Back to Edit profile">
        Save typing: let us read your resume and fill in your work experience, skills and education. You stay in control of every step.
      </ImportHeader>
      <ResumeImport resumeName={resume.file_name} />
    </div>
  );
}
