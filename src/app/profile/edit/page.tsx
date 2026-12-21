import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import Link from "next/link";
import {
  addEducation,
  addExperience,
  addPreference,
  addSkill,
  deleteEducation,
  deleteExperience,
  deleteJobListing,
  deletePreference,
  removeAvatar,
  removeResume,
  removeSkill,
  saveCompanyProfile,
  savePersonProfile,
  uploadAvatar,
  uploadResume,
} from "../../actions";
import Avatar from "../../_components/Avatar";
import AvatarFileInput from "../../_components/AvatarFileInput";
import ConfirmAction from "../../_components/ConfirmAction";
import ResumeFileInput from "../../_components/ResumeFileInput";
import IndustryPhotoPicker from "../../_components/IndustryPhotoPicker";
import JobPostingForm from "../../_components/JobPostingForm";
import { INDUSTRIES } from "@/lib/industries";
import { MAX_RESUME_BYTES, formatFileSize, resumeErrorMessage } from "@/lib/resume";
import { describeStudy, describeYears, educationErrorMessage } from "@/lib/education";
import { importNoticeText, parseNoticeCount } from "@/lib/resume-import";
import { addCompanyPerk, deleteCompanyPerk } from "../../perk-actions";
import { availableCategories, perkErrorMessage, perkLabel, sortPerks } from "@/lib/perks";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Edit profile" };

// Skills and work preferences are drawn as a responsive grid of rows (owner, Dec 17 2026): each row is about
// 500px across (`500px` columns, as many as fit; a row shrinks to the screen width on a phone, `min(100%, ...)`),
// with only a 4px gap between rows (`gap-1`) and plenty of room above and below the whole grid (`my-6`).
// Tailwind only sees complete class strings, so these are written out in full.
const ROW_GRID =
  "my-6 grid list-none gap-1 p-0 [grid-template-columns:repeat(auto-fill,minmax(min(100%,500px),500px))]";
const ROW = "m-0 flex items-center justify-between gap-4 border border-line bg-raised px-4 py-2";

export default async function EditProfilePage({ searchParams }: PageProps<"/profile/edit">) {
  // `error` is set by the avatar Server Actions when an upload is rejected.
  // (A refused job posting is reported inside the form itself, see JobPostingForm.tsx.)
  // `ticker_error` is set by saveCompanyProfile when the stock ticker isn't valid.
  // `resume_error` is a short CODE set by the resume Server Actions; it is turned into text only
  // through the fixed list in src/lib/resume.ts, never shown as it is.
  // `education_error` is a short CODE too (see src/lib/education.ts).
  const {
    saved,
    error,
    ticker_error: tickerError,
    resume_error: resumeErrorCode,
    education_error: educationErrorCode,
    // A short CODE from the perk Server Actions (see src/lib/perks.ts), turned into text only through the fixed list.
    perk_error: perkErrorCode,
    // After "Add selected" on the import page: `import=done` plus how many of each were added (numbers only).
    import: importDone,
    import_jobs: importJobs,
    import_skills: importSkills,
    import_schools: importSchools,
  } = await searchParams;
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  const uid = auth.user.id;

  const { data: account } = await supabase
    .from("accounts")
    .select("account_type, display_name, avatar_url")
    .eq("id", uid)
    .single();
  if (!account) redirect("/login");

  const savedMsg = saved ? <p role="status">Saved.</p> : null;
  // The notice after an import is built from three whole numbers (parseNoticeCount turns anything else into 0),
  // never from text in the URL.
  const importMsg =
    importDone === "done" ? (
      <p role="status">{importNoticeText({ jobs: parseNoticeCount(importJobs), skills: parseNoticeCount(importSkills), schools: parseNoticeCount(importSchools) })}</p>
    ) : null;
  // role="alert" makes screen readers announce the problem right away.
  const errorMsg = typeof error === "string" ? <p role="alert">{error}</p> : null;

  // The profile-photo section. It's the same for people and companies (both keep
  // their photo in `accounts`), so we build it once and drop it into either page.
  // It uses its OWN <form>s, separate from the profile form, because a file upload
  // and a text save are different Server Actions. A function passed as a form's
  // `action` makes React send the form as multipart data automatically, which is
  // what lets the file travel to the server.
  const photoSection = (
    <section>
      <h2>Profile photo</h2>
      {errorMsg}
      <Avatar url={account.avatar_url} name={account.display_name} size="lg" />
      <form action={uploadAvatar}>
        <p>
          {/* A small Client Component: warns about a too-big/wrong-type file right away.
              The server re-checks type and size regardless. */}
          <AvatarFileInput />
        </p>
        <button type="submit">Upload photo</button>
        <br />
        {/* `id` lets the file input point at this hint with aria-describedby (see AvatarFileInput). */}
        <small id="avatar-hint">JPG, PNG or WebP, up to 2 MB.</small>
      </form>
      {/* Only offer "Remove" when there is a photo to remove. */}
      {account.avatar_url && (
        <ConfirmAction
          action={removeAvatar}
          label="Remove photo"
          warning="Your profile photo will be removed and your initial will be shown instead."
          confirmLabel="Yes, remove my photo"
        />
      )}
    </section>
  );

  if (account.account_type === "company") {
    const [{ data: c }, { data: listings }, { data: perkRows }] = await Promise.all([
      supabase
        .from("companies")
        .select("name, industry, size_range, website, description, location, stock_ticker")
        .eq("account_id", uid)
        .single(),
      // This company's own job postings, newest first.
      supabase
        .from("job_listings")
        .select("id, title, created_at")
        .eq("company_id", uid)
        .order("created_at", { ascending: false }),
      // This company's own benefits and perks (migration 0041). Everyone signed in can read them, the owner edits them.
      supabase.from("company_perks").select("id, category, detail, created_at").eq("company_id", uid),
    ]);
    const perks = sortPerks(perkRows ?? []);
    const perkErrorMsg = perkErrorMessage(typeof perkErrorCode === "string" ? perkErrorCode : undefined);
    return (
      <>
        <h1>Edit company profile</h1>
        {savedMsg}
        {photoSection}
        <h2>Company details</h2>
        <form action={saveCompanyProfile}>
          <p><label>Name (required) <input name="name" defaultValue={c?.name ?? ""} required autoComplete="organization" /></label></p>
          <p>
            <label>
              Industry <input name="industry" defaultValue={c?.industry ?? ""} list="industry-options" />
            </label>
            {/* Autocomplete suggestions; the profile banner photo is chosen from this word automatically. */}
            <datalist id="industry-options">
              {INDUSTRIES.map((i) => <option key={i} value={i} />)}
            </datalist>
            <br />
            <small>We use your industry to pick the background photo on your profile.</small>
          </p>
          <p><label>Size <input name="size_range" defaultValue={c?.size_range ?? ""} placeholder="e.g. 11-50" /></label></p>
          <p><label>Location <input name="location" defaultValue={c?.location ?? ""} autoComplete="off" /></label></p>
          <p><label>Website <input name="website" inputMode="url" defaultValue={c?.website ?? ""} autoComplete="url" /></label></p>
          {/* Optional stock symbol (e.g. XEL). When set, we show the company's share price
              and recent news headlines from CNBC, refreshed at most once a day
              (src/lib/stock-snapshot.ts). The server re-checks the format; the
              `pattern` here just gives quicker feedback in the browser. */}
          <p>
            <label>
              Stock ticker (optional){" "}
              <input
                name="stock_ticker"
                defaultValue={c?.stock_ticker ?? ""}
                placeholder="e.g. XEL"
                maxLength={12}
                pattern="[A-Za-z0-9][A-Za-z0-9.\-]{0,11}"
                title="1-12 letters or digits; may include . or - (e.g. BRK.A)"
              />
            </label>
            <br />
            <small>Publicly traded? Add your symbol to show your stock price and recent news on your profile.</small>
            {typeof tickerError === "string" && <><br /><span role="alert">{tickerError}</span></>}
          </p>
          <p><label>Description <br /><textarea name="description" defaultValue={c?.description ?? ""} rows={5} cols={50} /></label></p>
          <button type="submit">Save</button>
        </form>

        {/* Benefits and perks: shown as their own section on the public profile. The category comes from a
            fixed list; the detail is one short line. Plain forms, so it works without JavaScript. */}
        <section id="perks">
          <h2>Benefits and perks</h2>
          {perkErrorMsg && <p role="alert">{perkErrorMsg}</p>}
          {perks.length ? (
            <ul>
              {perks.map((p) => (
                <li key={p.id}>
                  <strong>{perkLabel(p.category)}</strong>
                  {p.detail ? `: ${p.detail}` : ""}
                  <form action={deleteCompanyPerk} style={{ display: "inline" }}>
                    <input type="hidden" name="id" value={p.id} /> <button type="submit">Remove<span className="sr-only"> {perkLabel(p.category)}</span></button>
                  </form>
                </li>
              ))}
            </ul>
          ) : (
            <p>No perks listed yet.</p>
          )}
          <form action={addCompanyPerk}>
            <p>
              <label>
                Benefit{" "}
                <select name="category" required defaultValue="">
                  <option value="" disabled>Choose one…</option>
                  {availableCategories(perks.map((p) => p.category)).map((cat) => (
                    <option key={cat.slug} value={cat.slug}>{cat.label}</option>
                  ))}
                </select>
              </label>
            </p>
            <p>
              <label>
                Detail (optional; required for &ldquo;Other&rdquo;){" "}
                <input name="detail" maxLength={200} size={50} placeholder="e.g. 4% match, vests immediately" />
              </label>
            </p>
            <button type="submit">Add perk</button>
            <br />
            <small>Shown to everyone signed in on your public profile. Keep it factual: these are your own claims.</small>
          </form>
        </section>

        {/* Job postings the company lists on NotLinkedIn. Each one has a page that shows
            the company its top candidate matches (see src/app/jobs/[id]/page.tsx). */}
        <h2>Job postings</h2>
        {listings?.length ? (
          <ul>
            {listings.map((l) => (
              <li key={l.id}>
                <Link href={`/jobs/${l.id}`}>{l.title}</Link> (see top matches)
                {/* Deleting a posting also deletes its screening interviews, so it asks first (ConfirmAction). */}
                <ConfirmAction
                  action={deleteJobListing}
                  label="Remove"
                  warning={`Remove the posting "${l.title}"? Its screening interviews are deleted with it. This cannot be undone.`}
                  confirmLabel="Yes, remove this posting"
                >
                  <input type="hidden" name="id" value={l.id} />
                </ConfirmAction>
              </li>
            ))}
          </ul>
        ) : (
          <p>No postings yet.</p>
        )}
        <JobPostingForm />
      </>
    );
  }

  const [{ data: p }, { data: seeking }, { data: openToMatches }, { data: emailPrefs }, { data: experiences }, { data: skills }, { data: prefs }, { data: resume }, { data: schools }] =
    await Promise.all([
      supabase
        .from("people")
        .select("headline, bio, looking_for, location, industry, bg_photo_id, bg_image_url, bg_photographer_name, bg_photographer_url, bg_photo_page_url")
        .eq("account_id", uid)
        .single(),
      supabase.rpc("get_my_job_seeking"), // owner-only
      supabase.rpc("get_my_open_to_matches"), // owner-only
      supabase.rpc("get_my_email_preferences"), // owner-only (migration 0035)
      supabase
        .from("work_experiences")
        .select("id, company_name, title, start_date, end_date")
        .eq("person_id", uid)
        .order("start_date", { ascending: false }),
      supabase.from("person_skills").select("skills(id, name)").eq("person_id", uid),
      supabase.from("work_preferences").select("id, kind, label").eq("person_id", uid),
      // The current resume's description (row level security: you can only read your own).
      // Only the display facts are selected here, never the file itself.
      supabase.from("person_resumes").select("file_name, size_bytes, uploaded_at").eq("person_id", uid).maybeSingle(),
      // This person's education, most recent first (open-ended entries, which have no end year, first).
      supabase
        .from("education")
        .select("id, school_name, degree, field_of_study, start_year, end_year")
        .eq("person_id", uid)
        .order("end_year", { ascending: false, nullsFirst: true })
        .order("start_year", { ascending: false, nullsFirst: false }),
    ]);

  // The resume section: people only, and PRIVATE for now (only you can open it). It has its own
  // <form>s for the same reason as the photo: a file upload is a different Server Action from
  // the profile save. The anchor id lets the Server Actions send you back to this spot.
  const resumeErrorMsg = resumeErrorMessage(typeof resumeErrorCode === "string" ? resumeErrorCode : undefined);
  const educationErrorMsg = educationErrorMessage(typeof educationErrorCode === "string" ? educationErrorCode : undefined);
  const resumeSection = (
    <section id="resume">
      <h2>Resume</h2>
      <p>
        <small>Only you can see your resume. Nobody else can open it, and companies can&apos;t see it.</small>
      </p>
      {resumeErrorMsg && <p role="alert">{resumeErrorMsg}</p>}
      {resume ? (
        <p>
          {/* A plain link to the /resume route, which checks who is asking and streams the PDF. A
              new tab keeps this page open. The file name is text from the user: React escapes it. */}
          <a href="/resume" target="_blank" rel="noopener">{resume.file_name}</a>{" "}
          <small>
            ({formatFileSize(resume.size_bytes)}, uploaded {new Date(resume.uploaded_at).toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" })})
          </small>
        </p>
      ) : (
        <p>No resume uploaded yet.</p>
      )}
      <form action={uploadResume}>
        <p>
          <ResumeFileInput />
        </p>
        <button type="submit">{resume ? "Replace resume" : "Upload resume"}</button>
        <br />
        <small>PDF only, up to {MAX_RESUME_BYTES / (1024 * 1024)} MB. A new upload replaces the old one.</small>
      </form>
      {resume && (
        <ConfirmAction
          action={removeResume}
          label="Remove resume"
          warning="Your resume file will be deleted for good. Employers can no longer be shown it. You can upload it again later."
          confirmLabel="Yes, remove my resume"
        />
      )}
      {/* Optional, and only ever started by the person: it opens a consent screen first (nothing is sent to
          anyone until they agree there, and nothing is saved until they confirm what was found). */}
      {resume && (
        <p>
          <Link href="/profile/edit/import-resume">Import work experience, skills and education from this resume</Link>
        </p>
      )}
    </section>
  );

  return (
    <>
      <h1>Edit profile</h1>
      {savedMsg}
      {importMsg}
      {photoSection}
      {resumeSection}

      <h2>About you</h2>
      <form action={savePersonProfile}>
        <p><label>Name (required) <input name="display_name" defaultValue={account.display_name} required autoComplete="name" /></label></p>
        <p><label>Headline <input name="headline" defaultValue={p?.headline ?? ""} autoComplete="organization-title" /></label></p>
        <p><label>Location <input name="location" defaultValue={p?.location ?? ""} autoComplete="address-level2" /></label></p>
        {/* Industry + choose-a-photo picker (a Client Component inside this form). */}
        <IndustryPhotoPicker
          initialIndustry={p?.industry ?? ""}
          currentPhotoId={p?.bg_photo_id ?? null}
          currentPhoto={
            p?.bg_image_url
              ? {
                  imageUrl: p.bg_image_url,
                  photographerName: p.bg_photographer_name ?? "",
                  photographerUrl: p.bg_photographer_url ?? "",
                  photoPageUrl: p.bg_photo_page_url ?? "",
                }
              : null
          }
        />
        <p><label>About me <br /><textarea name="bio" defaultValue={p?.bio ?? ""} rows={4} cols={50} /></label></p>
        <p><label>What I&apos;m working toward <br /><textarea name="looking_for" defaultValue={p?.looking_for ?? ""} rows={3} cols={50} /></label></p>
        <p>
          <label>
            <input type="checkbox" name="is_job_seeking" defaultChecked={!!seeking} /> I&apos;m currently job seeking
          </label>
          <br />
          <small>Private: only you can see this. Your employer and coworkers never can.</small>
        </p>
        <p>
          <label>
            <input type="checkbox" name="open_to_matches" defaultChecked={!!openToMatches} /> Let companies find me
            in their candidate matches
          </label>
          <br />
          <small>
            Off unless you turn it on. Companies that post a job can then see your name, photo, headline and skills
            if you rank among their top matches. This is separate from job seeking above, which stays private.
          </small>
        </p>
        <p>
          <label>
            <input
              type="checkbox"
              name="email_daily_digest"
              defaultChecked={(emailPrefs as { topic: string; subscribed: boolean }[] | null)?.some((r) => r.topic === "daily_digest" && r.subscribed) ?? false}
            />{" "}
            Email me my daily job matches
          </label>
          <br />
          <small>Off unless you turn it on. Every email has an unsubscribe link.</small>
        </p>
        <button type="submit">Save</button>
      </form>

      <h2 id="experience">Experience</h2>
      <ul>
        {experiences?.map((e) => (
          <li key={e.id}>
            {e.title} at {e.company_name} ({e.start_date} – {e.end_date ?? "present"})
            <form action={deleteExperience} style={{ display: "inline" }}>
              {/* Every Remove button repeats the same word, so a screen reader list of buttons says "Remove, Remove, Remove". The hidden suffix (read out, never shown) names the item; the visible word stays the start of the name (WCAG 2.4.4, 2.5.3). */}
              <input type="hidden" name="id" value={e.id} /> <button type="submit">Remove<span className="sr-only"> {e.title} at {e.company_name}</span></button>
            </form>
          </li>
        ))}
      </ul>
      <form action={addExperience}>
        <p><label>Title (required) <input name="title" required /></label></p>
        <p><label>Company (required) <input name="company_name" required /></label></p>
        <p>
          <label>
            Type{" "}
            <select name="employment_type" defaultValue="">
              <option value="">—</option>
              <option value="full_time">Full time</option>
              <option value="part_time">Part time</option>
              <option value="contract">Contract</option>
              <option value="internship">Internship</option>
              <option value="freelance">Freelance</option>
            </select>
          </label>
        </p>
        <p><label>Start (required) <input name="start_date" type="date" required /></label></p>
        <p><label>End (blank = current) <input name="end_date" type="date" /></label></p>
        <p><label>Description <br /><textarea name="description" rows={3} cols={50} /></label></p>
        <button type="submit">Add experience</button>
      </form>

      {/* Education: added by hand here, or imported from the resume (a person's choice, see the
          resume section above). The anchor id lets the Server Actions send you back to this spot. */}
      <h2 id="education">Education</h2>
      {educationErrorMsg && <p role="alert">{educationErrorMsg}</p>}
      <ul>
        {schools?.map((e) => (
          <li key={e.id}>
            {e.school_name}
            {describeStudy(e) && <>, {describeStudy(e)}</>}
            {describeYears(e) && <> ({describeYears(e)})</>}
            <form action={deleteEducation} style={{ display: "inline" }}>
              <input type="hidden" name="id" value={e.id} /> <button type="submit">Remove<span className="sr-only"> {e.school_name}</span></button>
            </form>
          </li>
        ))}
      </ul>
      <form action={addEducation}>
        <p><label>School (required) <input name="school_name" maxLength={120} required /></label></p>
        <p><label>Degree <input name="degree" maxLength={120} placeholder="e.g. B.S." /></label></p>
        <p><label>Field of study <input name="field_of_study" maxLength={120} placeholder="e.g. Computer Science" /></label></p>
        <p><label>Start year <input name="start_year" type="number" min={1950} max={2100} step={1} /></label></p>
        <p><label>End year (blank = still studying) <input name="end_year" type="number" min={1950} max={2100} step={1} /></label></p>
        <button type="submit">Add education</button>
      </form>

      <h2>Skills</h2>
      <ul className={ROW_GRID}>
        {skills?.map((s) => {
          const sk = s.skills as unknown as { id: string; name: string } | null;
          return (
            sk && (
              <li key={sk.id} className={ROW}>
                <span>{sk.name}</span>
                <form action={removeSkill} className="m-0">
                  <input type="hidden" name="skill_id" value={sk.id} /> <button type="submit">Remove<span className="sr-only"> {sk.name}</span></button>
                </form>
              </li>
            )
          );
        })}
      </ul>
      <form action={addSkill} className="mb-10">
        {/* A placeholder disappears as soon as you type and is not a label for screen readers, so the field gets
            a real accessible name (WCAG 1.3.1, 3.3.2, 4.1.2). */}
        <input name="name" placeholder="Add a skill" aria-label="Skill to add" required /> <button type="submit">Add</button>
      </form>

      <h2>Work preferences</h2>
      <ul className={ROW_GRID}>
        {prefs?.map((x) => (
          <li key={x.id} className={ROW}>
            <span>{x.kind === "like" ? "Likes" : "Dislikes"}: {x.label}</span>
            <form action={deletePreference} className="m-0">
              <input type="hidden" name="id" value={x.id} /> <button type="submit">Remove<span className="sr-only"> {x.label}</span></button>
            </form>
          </li>
        ))}
      </ul>
      <form action={addPreference} className="mb-10">
        {/* Both controls need names of their own: there is no <label> here, only a placeholder and a lone dropdown. */}
        <select name="kind" defaultValue="like" aria-label="Like or dislike">
          <option value="like">I like</option>
          <option value="dislike">I dislike</option>
        </select>{" "}
        <input name="label" placeholder="e.g. remote work, big meetings" aria-label="Work preference" required />{" "}
        <button type="submit">Add</button>
      </form>
    </>
  );
}
