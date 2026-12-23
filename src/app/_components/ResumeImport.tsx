"use client";

// The whole "import details from my resume" screen: the consent form, then the review of what was found.
//
// Why a Client Component? The review step is an interactive form (edit a row, tick or untick it) whose
// values must live in the browser until the person presses "Add selected". The parsed rows are deliberately
// NOT stored in our database in between: they only exist in this page's memory, so no extra copy of the
// person's data sits anywhere. (The cost: refreshing the page starts over, and reading again uses one of
// the person's hourly imports.)
//
// Everything this component does is only a convenience. The Server Actions re-check the consent and
// re-validate every row, because the browser can't be trusted (see resume-import-actions.ts).
import Link from "next/link";
import { useActionState, useState, useTransition } from "react";
import { applyResumeImport, extractResumeData } from "../resume-import-actions";
import {
  CATEGORY_FIELDS,
  EMPLOYMENT_TYPES,
  importErrorMessage,
  type ExtractState,
  type ImportPreview,
  type ImportedJob,
  type ResumeCategory,
} from "@/lib/resume-import";
import { MAX_EDUCATION_TEXT_LENGTH, type EducationInput } from "@/lib/education";

const EMPLOYMENT_LABELS: Record<(typeof EMPLOYMENT_TYPES)[number], string> = {
  full_time: "Full time",
  part_time: "Part time",
  contract: "Contract",
  internship: "Internship",
  freelance: "Freelance",
};

const IDLE: ExtractState = { status: "idle" };

export default function ResumeImport({ resumeName }: { resumeName: string }) {
  const [state, readResume, reading] = useActionState(extractResumeData, IDLE);

  // The checkboxes are controlled (kept in state) so that after an error the person's choices are still there.
  // Work experience starts ticked (it is what this feature is for); skills and education start unticked.
  const [chosen, setChosen] = useState<Record<ResumeCategory, boolean>>({ experience: true, skills: false, education: false });
  const [consent, setConsent] = useState(false);

  if (state.status === "review") return <Review preview={state.preview} categories={state.categories} />;

  const error = state.status === "error" ? importErrorMessage(state.error) : undefined;
  return (
    // More room above and below (owner, Dec 23 2026), matching the Edit profile cards; a little less on a phone.
    // `.card-lift`: the same soft shadow as the Edit profile section cards (a wrapper, see globals.css).
    <div className="card-lift">
      <section className="card px-5 py-7 sm:px-8 sm:py-10">
        <h2 className="mt-0 text-center text-2xl sm:text-3xl">Before we read your resume</h2>
        <ul className="list-disc space-y-2 pl-5 text-muted">
          <li>
            We will send your saved resume (<strong>{resumeName}</strong>) to an <strong>AI service (Anthropic)</strong> so it can read it
            and pick out the details you choose below. Only your resume is sent, not your other profile information.
          </li>
          <li>
            <strong>Nothing is saved yet.</strong> You will see what it found, can fix any row, and decide which rows to add to your
            profile.
          </li>
          <li>AI can make mistakes or miss things, so please check each row before you add it.</li>
          <li>Once you add something, it appears on your profile, which other signed-in people can see.</li>
        </ul>

        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}

        {/* The form calls the Server Action through React's `useActionState`. */}
        <form action={readResume} className="mt-6 space-y-6">
          <fieldset>
            <legend>What may we read from your resume?</legend>
            {(
              [
                ["experience", "Work experience"],
                ["skills", "Skills"],
                ["education", "Education"],
              ] as const
            ).map(([category, label]) => (
              <label key={category} className="flex items-center gap-3">
                <input
                  type="checkbox"
                  name={CATEGORY_FIELDS[category]}
                  checked={chosen[category]}
                  onChange={(e) => setChosen({ ...chosen, [category]: e.target.checked })}
                />
                <span>{label}</span>
              </label>
            ))}
          </fieldset>
          <label className="flex items-start gap-3">
            <input type="checkbox" name="consent" required checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1" />
            <span>I understand that my resume will be sent to Anthropic to be read, and I agree.</span>
          </label>
          {/* Centred, like the Edit profile buttons (owner, Dec 23 2026); the flex wrapper does it, not the button. */}
          <div className="flex flex-wrap justify-center gap-3">
            <button type="submit" disabled={reading || !Object.values(chosen).some(Boolean)}>
              {reading ? "Reading your resume…" : "Read my resume"}
            </button>
          </div>
          {/* aria-live so a screen reader announces the wait; reading can take up to a minute. */}
          <p aria-live="polite" className="text-center text-sm text-muted">
            {reading ? "This can take up to a minute. Please keep this page open." : ""}
          </p>
        </form>
        <p className="mt-4 text-center">
          <Link href="/profile/edit#resume">Back to my profile</Link>
        </p>
      </section>
    </div>
  );
}

// ---------- The review step ----------

// An editable job row. Dates are full dates (the browser's date picker), numbers stay text until sent.
type JobRow = { key: number; selected: boolean; duplicate: boolean; job: ImportedJob };
type SchoolRow = { key: number; selected: boolean; duplicate: boolean; school: Record<keyof EducationInput, string> };
type SkillRow = { key: number; selected: boolean; duplicate: boolean; name: string };

function Review({ preview, categories }: { preview: ImportPreview; categories: ResumeCategory[] }) {
  // The rows start from what the model found; rows already on the profile start unticked.
  const [jobs, setJobs] = useState<JobRow[]>(() =>
    preview.experience && "items" in preview.experience ? preview.experience.items.map((j, key) => ({ key, selected: !j.duplicate, duplicate: j.duplicate, job: j })) : [],
  );
  const [skills, setSkills] = useState<SkillRow[]>(() =>
    preview.skills && "items" in preview.skills ? preview.skills.items.map((s, key) => ({ key, selected: !s.duplicate, duplicate: s.duplicate, name: s.name })) : [],
  );
  const [schools, setSchools] = useState<SchoolRow[]>(() =>
    preview.education && "items" in preview.education
      ? preview.education.items.map((e, key) => ({
          key,
          selected: !e.duplicate,
          duplicate: e.duplicate,
          school: {
            school_name: e.school_name,
            degree: e.degree ?? "",
            field_of_study: e.field_of_study ?? "",
            start_year: e.start_year === null ? "" : String(e.start_year),
            end_year: e.end_year === null ? "" : String(e.end_year),
          },
        }))
      : [],
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  const chosenCount = jobs.filter((r) => r.selected).length + skills.filter((r) => r.selected).length + schools.filter((r) => r.selected).length;
  const anyApproximate = jobs.some((r) => r.job.dates_approximate);

  // Sends only the ticked rows. On success the Server Action redirects to the edit page; if it comes back, it
  // is to report a problem (a fixed code, shown as a sentence).
  function addSelected() {
    setError(null);
    startSaving(async () => {
      const outcome = await applyResumeImport({
        experience: jobs.filter((r) => r.selected).map((r) => ({ ...r.job, employment_type: r.job.employment_type, end_date: r.job.end_date || null })),
        skills: skills.filter((r) => r.selected).map((r) => r.name),
        education: schools.filter((r) => r.selected).map((r) => r.school),
      });
      setError(importErrorMessage(outcome.error) ?? "Something went wrong. Please try again.");
    });
  }

  const failed = (category: ResumeCategory) => {
    const c = preview[category];
    return c !== undefined && "failed" in c;
  };
  const notes = (category: ResumeCategory) => {
    const c = preview[category];
    if (!c || !("items" in c)) return null;
    return (
      <>
        {c.truncated && <p className="text-sm text-muted">The resume had more than we can show here, so only the first ones are listed.</p>}
        {c.skipped > 0 && <p className="text-sm text-muted">{c.skipped} {c.skipped === 1 ? "entry" : "entries"} couldn&apos;t be read and {c.skipped === 1 ? "was" : "were"} left out.</p>}
      </>
    );
  };

  return (
    <section>
      <h2 className="mt-0 text-center text-2xl sm:text-3xl">Here&apos;s what we found</h2>
      <p className="text-muted">
        Nothing has been added yet. Fix anything that looks wrong, untick what you don&apos;t want, then press &ldquo;Add selected&rdquo;. Rows
        already on your profile are unticked.
      </p>
      {anyApproximate && (
        <p className="text-sm text-muted">Where your resume gave only a month or a year, we filled in a day. Please check those dates.</p>
      )}

      {categories.includes("experience") && (
        <fieldset className="mt-10">
          <legend>Work experience</legend>
          {failed("experience") && <p role="alert">We couldn&apos;t read your work experience.</p>}
          {notes("experience")}
          {jobs.length === 0 && !failed("experience") && <p className="text-muted">No work experience was found.</p>}
          <ul className="m-0 list-none space-y-5 p-0">
            {jobs.map((row) => (
              <li key={row.key} className="card space-y-4 px-4 py-5 sm:px-6 sm:py-6">
                <label className="flex items-center gap-3">
                  <input type="checkbox" checked={row.selected} onChange={(e) => setJobs(update(jobs, row.key, { selected: e.target.checked }))} />
                  <span>
                    Add this job{row.duplicate && <> <span className="tag-quiet">already on your profile</span></>}
                  </span>
                </label>
                <JobFields row={row} onChange={(job) => setJobs(update(jobs, row.key, { job }))} />
              </li>
            ))}
          </ul>
        </fieldset>
      )}

      {categories.includes("skills") && (
        <fieldset className="mt-10">
          <legend>Skills</legend>
          {failed("skills") && <p role="alert">We couldn&apos;t read your skills.</p>}
          {notes("skills")}
          {skills.length === 0 && !failed("skills") && <p className="text-muted">No skills were found.</p>}
          <ul className="m-0 flex list-none flex-wrap gap-2.5 p-0">
            {skills.map((row) => (
              <li key={row.key}>
                <label className={`chip ${row.selected ? "chip-on" : "chip-off"} cursor-pointer`}>
                  <input
                    type="checkbox"
                    checked={row.selected}
                    onChange={(e) => setSkills(update(skills, row.key, { selected: e.target.checked }))}
                    className="mr-2"
                  />
                  {row.name}
                  {row.duplicate && <span className="ml-2 text-xs">(already on your profile)</span>}
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      )}

      {categories.includes("education") && (
        <fieldset className="mt-10">
          <legend>Education</legend>
          {failed("education") && <p role="alert">We couldn&apos;t read your education.</p>}
          {notes("education")}
          {schools.length === 0 && !failed("education") && <p className="text-muted">No education was found.</p>}
          <ul className="m-0 list-none space-y-5 p-0">
            {schools.map((row) => (
              <li key={row.key} className="card space-y-4 px-4 py-5 sm:px-6 sm:py-6">
                <label className="flex items-center gap-3">
                  <input type="checkbox" checked={row.selected} onChange={(e) => setSchools(update(schools, row.key, { selected: e.target.checked }))} />
                  <span>
                    Add this school{row.duplicate && <> <span className="tag-quiet">already on your profile</span></>}
                  </span>
                </label>
                <SchoolFields row={row} onChange={(school) => setSchools(update(schools, row.key, { school }))} />
              </li>
            ))}
          </ul>
        </fieldset>
      )}

      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <div className="mt-10 flex flex-wrap items-center justify-center gap-4">
        <button type="button" onClick={addSelected} disabled={saving || chosenCount === 0}>
          {saving ? "Adding…" : `Add selected (${chosenCount})`}
        </button>
        <Link href="/profile/edit#resume">Cancel</Link>
      </div>
    </section>
  );
}

// Returns a copy of `rows` with the row whose key matches changed (React state is never edited in place).
function update<T extends { key: number }>(rows: T[], key: number, change: Partial<T>): T[] {
  return rows.map((row) => (row.key === key ? { ...row, ...change } : row));
}

function JobFields({ row, onChange }: { row: JobRow; onChange: (job: ImportedJob) => void }) {
  const { job } = row;
  const set = (change: Partial<ImportedJob>) => onChange({ ...job, ...change });
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <label>
        Title <input value={job.title} maxLength={120} onChange={(e) => set({ title: e.target.value })} />
      </label>
      <label>
        Company <input value={job.company_name} maxLength={120} onChange={(e) => set({ company_name: e.target.value })} />
      </label>
      <label>
        Type{" "}
        <select value={job.employment_type ?? ""} onChange={(e) => set({ employment_type: (e.target.value || null) as ImportedJob["employment_type"] })}>
          <option value="">—</option>
          {EMPLOYMENT_TYPES.map((type) => (
            <option key={type} value={type}>
              {EMPLOYMENT_LABELS[type]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Start <input type="date" value={job.start_date} onChange={(e) => set({ start_date: e.target.value })} />
      </label>
      <label>
        End (blank = current) <input type="date" value={job.end_date ?? ""} onChange={(e) => set({ end_date: e.target.value || null })} />
      </label>
      <label className="sm:col-span-2">
        Description
        {/* `bg-field`: the darker text-box ground used on the Edit profile pages (a token with a value per look). */}
        <textarea
          value={job.description ?? ""}
          rows={3}
          maxLength={1000}
          onChange={(e) => set({ description: e.target.value || null })}
          className="w-full bg-field placeholder:text-fg-soft"
        />
      </label>
    </div>
  );
}

function SchoolFields({ row, onChange }: { row: SchoolRow; onChange: (school: SchoolRow["school"]) => void }) {
  const { school } = row;
  const set = (change: Partial<SchoolRow["school"]>) => onChange({ ...school, ...change });
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <label>
        School <input value={school.school_name} maxLength={MAX_EDUCATION_TEXT_LENGTH} onChange={(e) => set({ school_name: e.target.value })} />
      </label>
      <label>
        Degree <input value={school.degree} maxLength={MAX_EDUCATION_TEXT_LENGTH} onChange={(e) => set({ degree: e.target.value })} />
      </label>
      <label>
        Field of study <input value={school.field_of_study} maxLength={MAX_EDUCATION_TEXT_LENGTH} onChange={(e) => set({ field_of_study: e.target.value })} />
      </label>
      <label>
        Start year <input type="number" min={1950} max={2100} value={school.start_year} onChange={(e) => set({ start_year: e.target.value })} />
      </label>
      <label>
        End year (blank = still studying) <input type="number" min={1950} max={2100} value={school.end_year} onChange={(e) => set({ end_year: e.target.value })} />
      </label>
    </div>
  );
}
