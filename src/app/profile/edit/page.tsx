import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import Link from "next/link";
import type { ReactNode } from "react";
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
import SpotlightSetting from "../../_components/SpotlightSetting";
import IndustryPhotoPicker from "../../_components/IndustryPhotoPicker";
import JobPostingForm from "../../_components/JobPostingForm";
import RichTextEditor from "../../_components/RichTextEditor";
import { INDUSTRIES } from "@/lib/industries";
import { MAX_RESUME_BYTES, formatFileSize, resumeErrorMessage } from "@/lib/resume";
import { describeStudy, describeYears, educationErrorMessage } from "@/lib/education";
import { importNoticeText, parseNoticeCount } from "@/lib/resume-import";
import { profileTextErrorMessage } from "@/lib/profile-text";
import { profileErrorMessage, tickerErrorMessage } from "@/lib/profile-messages";
import { SOCIAL_PLATFORMS, socialErrorMessage, socialErrorPlatform } from "@/lib/social-links";
import { addCompanyPerk, deleteCompanyPerk } from "../../perk-actions";
import { availableCategories, perkErrorMessage, perkLabel, sortPerks } from "@/lib/perks";
import ShowToast from "../../_components/ShowToast";
import { signupFeeNoticeMessage } from "@/lib/signup-fee";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Edit profile" };

// ---------- Layout pieces (Dec 2026 "Add formatting for Edit Profile") ----------
//
// The page used to be a long run of bare <p><label> lines and browser-default buttons. It is now a
// column of `.card` sections, one per topic, with a "Jump to" list at the top so a person can go
// straight to the part they came to change. Everything uses the shared tokens and classes only
// (`.card`, `.btn*`, `.alert*`, `text-fg-soft`...), never a side name, so the worker and corporate
// looks both style it. All the forms are still plain Server-Action forms that work without JavaScript.
//
// MATCHING THE REST OF THE SITE (owner, Dec 23 2026). The finished signed-in pages (/p/<handle>, /search,
// /matches, /happy-hour, /resources, /jobs/<id>) share a few patterns, which this page now follows:
//   - The header is NOT in a card: an `.eyebrow` in the emphasis colour above the page's plain `h1`, a short
//     intro paragraph, then actions as `.btn` / `.btn-secondary` links in a wrapping row (Search, Happy Hour).
//   - Content sits in `.card` surfaces; a card's heading is an `h2` with `m-0` at `text-2xl sm:text-3xl`
//     (Happy Hour, Resources), and quiet meta lines use `.eyebrow text-muted`.
//   - The person's profile (/p/<handle>), the page this one edits, centres its column and section headings, so
//     the header and every section heading here are centred too; the form fields stay left-aligned for reading.
//   - A card INSIDE a card (the entry rows) uses the shared `.board-card` surface from My board: its own edge
//     and a soft shadow, so it doesn't blend into the card it sits on.
//   - Each section card sits on a `.card-lift` wrapper for a soft shadow (see globals.css for why a wrapper).
//
// SPACING (owner, Dec 23 2026: "more breathing room above and below"): the numbers below were raised
// from the first version (sections p-5/gap-5, fields gap-4, rows py-3). Phones keep a little less than wide
// screens (the `sm:` steps) so a section still fits on one screen without feeling empty.
//
// Tailwind only sees complete class strings, so these are written out in full.

// One topic of the page. `grid-cols-1` keeps a long line inside from widening the grid past the
// screen (the body clips sideways overflow, it never scrolls; see CLAUDE.md).
const SECTION = "card grid grid-cols-1 gap-6 px-5 py-7 sm:gap-8 sm:px-8 sm:py-10";
// The topic heading: the card's padding already spaces it, so the global heading margins go.
const SECTION_HEADING = "m-0 text-center text-2xl sm:text-3xl";
// A form inside a section: fields stacked with even gaps; `m-0` drops the global form margins.
const FORM = "m-0 grid grid-cols-1 gap-6 sm:gap-7";
// Fields that are short (a year, a date, a degree) sit two to a row from small screens up.
const FIELD_PAIR = "grid grid-cols-1 gap-6 sm:grid-cols-2 sm:gap-x-6 sm:gap-y-7";
// Text boxes fill their column; the column is capped so lines stay readable on a wide screen.
const INPUT = "w-full";
// Text areas get the darker `bg-field` ground (owner, Dec 23 2026) so a big empty box doesn't vanish into the
// card; the token has a value per look in globals.css. Placeholders move to fg-soft to stay above 4.5:1 on it.
const TEXTAREA = "w-full bg-field placeholder:text-fg-soft";
const FIELD_COLUMN = "mx-auto grid w-full max-w-2xl grid-cols-1 gap-6 sm:gap-7";

// A section's action buttons (Save, Upload, Add...) are centred under the fields (owner, Dec 23 2026), and wrap
// centred on a phone. The centring is on this WRAPPER (flex + justify-center), never a display utility on the
// `.btn*` itself (CLAUDE.md). Fields stay left-aligned. Row buttons (each row's Remove) stay at the row's end,
// and the one-line "Add a skill" forms keep their button beside the field it belongs to.
const BUTTON_ROW = "flex flex-wrap justify-center gap-3";
// A ConfirmAction (a <details>) centred the same way. Its <summary> is an inline-flex `.btn*`, which auto margins
// can't move, so the <details> centres it as text (`text-center`); the confirm card that opens under it puts the
// text back to the left (`[&>form]:text-left`).
const CENTRED_CONFIRM = "text-center [&>form]:text-left";
// A form or field column capped at max-w-2xl sits in the MIDDLE of its card (`mx-auto w-full`), so its centred
// buttons line up with the centred heading above; the fields inside stay left-aligned.
const NARROW = "mx-auto w-full max-w-2xl";

// Skills and work preferences are drawn as a responsive grid of rows (owner, Dec 17 2026): each row is about
// 500px across (`500px` columns, as many as fit; a row shrinks to the screen width on a phone, `min(100%, ...)`),
// with only a 4px gap between rows (`gap-1`).
// (The old `my-6` around the grid is gone: the section card's gap now spaces it from the heading and the form.)
const ROW_GRID =
  "m-0 grid list-none gap-1 p-0 [grid-template-columns:repeat(auto-fill,minmax(min(100%,500px),500px))]";
const ROW = "board-card m-0 flex items-center justify-between gap-4 px-4 py-2";
// Longer entries (a job, a school, a posting): one per line, the text and its button side by side, the button
// dropping under the text on a narrow screen (`flex-wrap`).
const ENTRY_LIST = "m-0 grid list-none grid-cols-1 gap-3 p-0";
const ENTRY = "board-card m-0 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-4 py-4 sm:px-5 sm:py-5";

// One labelled field: the label text in bold above the control, and an optional hint UNDER it.
// The hint is outside the <label> on purpose: inside, a screen reader would read it as part of the
// field's name every time. The control points at it with `aria-describedby={hintId}` instead.
function Field({ label, hint, hintId, children }: { label: ReactNode; hint?: ReactNode; hintId?: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-2">
      <label className="grid grid-cols-1 gap-2">
        <span className="font-bold">{label}</span>
        {children}
      </label>
      {hint && (
        <small id={hintId} className="block">
          {hint}
        </small>
      )}
    </div>
  );
}

// A checkbox with its explanation indented under it (lined up with the label text, past the box).
function Switch({ name, defaultChecked, label, hint, hintId }: { name: string; defaultChecked: boolean; label: ReactNode; hint: ReactNode; hintId: string }) {
  return (
    <div className="grid grid-cols-1 gap-2">
      <label className="flex items-start gap-3">
        <input type="checkbox" name={name} defaultChecked={defaultChecked} aria-describedby={hintId} className="mt-1 shrink-0" />
        <span className="font-bold">{label}</span>
      </label>
      <small id={hintId} className="block pl-8">
        {hint}
      </small>
    </div>
  );
}

// The page header, the same build as the site's other signed-in pages: an emphasis eyebrow, the plain h1, a
// short intro and the actions, all centred like the profile page it edits. "View my profile" opens the public
// page so a person can check what others see (the handle is the account's own, from the query above).
function PageHeader({ eyebrow, title, intro, handle, children }: { eyebrow: string; title: string; intro: string; handle: string; children?: ReactNode }) {
  return (
    <header className="grid grid-cols-1 justify-items-center gap-5 text-center">
      <div>
        <p className="eyebrow mb-3 text-emphasis">{eyebrow}</p>
        <h1 className="mb-0">{title}</h1>
      </div>
      <p className="m-0 max-w-2xl">{intro}</p>
      <p className="m-0 flex flex-wrap justify-center gap-3">
        <Link href={`/p/${handle}`} className="btn-secondary">
          View my profile
        </Link>
      </p>
      {children}
    </header>
  );
}

// The "Jump to" list: in-page links to each section's `id`. A <nav> with its own name, so a screen
// reader lists it as a landmark ("Profile sections") apart from the site menu.
function JumpTo({ links }: { links: [href: string, label: string][] }) {
  return (
    <nav aria-label="Profile sections">
      <p className="m-0 flex flex-wrap items-baseline justify-center gap-x-5 gap-y-2">
        <span className="eyebrow">Jump to</span>
        {links.map(([href, label]) => (
          <a key={href} href={href}>
            {label}
          </a>
        ))}
      </p>
    </nav>
  );
}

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
    // A short CODE from saveCompanyProfile when a social media link is refused (src/lib/social-links.ts), e.g.
    // `facebook_wrong_site`. Turned into text only through the fixed list; it also says which field to show it by.
    social_error: socialError,
    resume_error: resumeErrorCode,
    education_error: educationErrorCode,
    // A short CODE from the perk Server Actions (see src/lib/perks.ts), turned into text only through the fixed list.
    perk_error: perkErrorCode,
    // A short CODE from savePersonProfile when "About me" or "What I'm working toward" breaks a rule
    // (src/lib/profile-text.ts), also turned into text only through a fixed list.
    profile_error: profileErrorCode,
    // After "Add selected" on the import page: `import=done` plus how many of each were added (numbers only).
    import: importDone,
    import_jobs: importJobs,
    import_skills: importSkills,
    import_schools: importSchools,
    // `fee=paid` after a new company's signup fee is confirmed with Stripe (migration 0068), looked up in a fixed list.
    fee,
  } = await searchParams;
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  const uid = auth.user.id;

  const { data: account } = await supabase
    .from("accounts")
    .select("account_type, display_name, avatar_url, handle")
    .eq("id", uid)
    .single();
  if (!account) redirect("/login");

  // Page-level results pop up as toasts (Toaster.tsx); each <ShowToast> then removes its codes from the address.
  const savedMsg = <ShowToast kind="notice" text={saved ? "Saved." : null} clear={["saved"]} />;
  // Only companies pay the fee, so only the company branch below shows this.
  const feeMsg = <ShowToast kind="notice" text={signupFeeNoticeMessage(fee)} clear={["fee"]} />;
  // The notice after an import is built from three whole numbers (parseNoticeCount turns anything else into 0),
  // never from text in the URL.
  const importText =
    importDone === "done"
      ? importNoticeText({ jobs: parseNoticeCount(importJobs), skills: parseNoticeCount(importSkills), schools: parseNoticeCount(importSchools) })
      : null;
  const importMsg = <ShowToast kind="notice" text={importText} clear={["import", "import_jobs", "import_skills", "import_schools"]} />;
  // `error` is a short CODE (photo uploads, photo and company-settings limits), turned into a sentence only through
  // the fixed table in src/lib/profile-messages.ts: a crafted `?error=<sentence>` shows nothing.
  const errorMsg = <ShowToast kind="error" text={profileErrorMessage(error)} clear={["error"]} />;
  // The ticker error stays INLINE beside its field (a field's error belongs next to the field), also from a code.
  const tickerErrorMsg = tickerErrorMessage(tickerError);

  // The profile-photo section. It's the same for people and companies (both keep
  // their photo in `accounts`), so we build it once and drop it into either page.
  // It uses its OWN <form>s, separate from the profile form, because a file upload
  // and a text save are different Server Actions. A function passed as a form's
  // `action` makes React send the form as multipart data automatically, which is
  // what lets the file travel to the server.
  const photoSection = (
    <div className="card-lift">
      <section id="photo" aria-labelledby="photo-heading" className={SECTION}>
        <h2 id="photo-heading" className={SECTION_HEADING}>
          Profile photo
        </h2>
        {errorMsg}
        {/* The photo with its controls beside it from `sm` up; on a phone the photo is centred above them, the
            same way the profile banner on /p/<handle> stacks (a side-by-side row squeezed the file picker). */}
        <div className="flex flex-col items-center gap-6 sm:flex-row sm:items-start">
          <Avatar url={account.avatar_url} name={account.display_name} size="lg" />
          <div className="grid w-full min-w-0 flex-1 grid-cols-1 gap-5">
            <form action={uploadAvatar} className={FORM}>
              {/* A small Client Component: warns about a too-big/wrong-type file right away.
                  The server re-checks type and size regardless. */}
              <AvatarFileInput />
              {/* `id` lets the file input point at this hint with aria-describedby (see AvatarFileInput). */}
              <small id="avatar-hint" className="block">
                JPG, PNG or WebP, up to 2 MB.
              </small>
              <div className={BUTTON_ROW}>
                <button type="submit" className="btn-secondary">
                  Upload photo
                </button>
              </div>
            </form>
            {/* Only offer "Remove" when there is a photo to remove. */}
            {account.avatar_url && (
              <ConfirmAction
                action={removeAvatar}
                label="Remove photo"
                className="btn-quiet"
                wrapperClassName={CENTRED_CONFIRM}
                warning="Your profile photo will be removed and your initial will be shown instead."
                confirmLabel="Yes, remove my photo"
              />
            )}
          </div>
        </div>
      </section>
    </div>
  );

  if (account.account_type === "company") {
    const [{ data: c }, { data: listings }, { data: perkRows }] = await Promise.all([
      supabase
        .from("companies")
        .select("name, industry, size_range, website, description, location, stock_ticker, facebook_url, youtube_url, instagram_url, tiktok_url, x_url")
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
    const socialErrorMsg = socialErrorMessage(socialError);
    // Which field the message belongs beside; "blocked" (the language screen) isn't tied to one, so it goes on top.
    const socialErrorSite = socialErrorPlatform(socialError);
    const perkErrorMsg = perkErrorMessage(typeof perkErrorCode === "string" ? perkErrorCode : undefined);
    return (
      <div className="mx-auto grid max-w-5xl grid-cols-1 gap-10 sm:gap-12">
        <PageHeader
          eyebrow="Your company"
          title="Edit company profile"
          intro="What people see when they look your company up: your details, benefits and open jobs."
          handle={account.handle}
        >
          <JumpTo
            links={[
              ["#photo", "Photo"],
              ["#details", "Company details"],
              ["#perks", "Benefits and perks"],
              ["#postings", "Job postings"],
            ]}
          />
          {savedMsg}
          {feeMsg}
        </PageHeader>
        {photoSection}

        <div className="card-lift">

          <section id="details" aria-labelledby="details-heading" className={SECTION}>
          <h2 id="details-heading" className={SECTION_HEADING}>
            Company details
          </h2>
          <form action={saveCompanyProfile} className={`${FORM} ${NARROW}`}>
            <Field label="Name (required)">
              <input name="name" defaultValue={c?.name ?? ""} required autoComplete="organization" className={INPUT} />
            </Field>
            <Field label="Industry" hint="We use your industry to pick the background photo on your profile." hintId="industry-hint">
              <input name="industry" defaultValue={c?.industry ?? ""} list="industry-options" aria-describedby="industry-hint" className={INPUT} />
            </Field>
            {/* Autocomplete suggestions; the profile banner photo is chosen from this word automatically. */}
            <datalist id="industry-options">
              {INDUSTRIES.map((i) => <option key={i} value={i} />)}
            </datalist>
            <div className={FIELD_PAIR}>
              <Field label="Size">
                <input name="size_range" defaultValue={c?.size_range ?? ""} placeholder="e.g. 11-50" className={INPUT} />
              </Field>
              <Field label="Location">
                <input name="location" defaultValue={c?.location ?? ""} autoComplete="off" className={INPUT} />
              </Field>
            </div>
            <Field label="Website">
              <input name="website" inputMode="url" defaultValue={c?.website ?? ""} autoComplete="url" className={INPUT} />
            </Field>
            {/* Optional stock symbol (e.g. XEL). When set, we show the company's share price
                and recent news headlines from CNBC, refreshed at most once a day
                (src/lib/stock-snapshot.ts). The server re-checks the format; the
                `pattern` here just gives quicker feedback in the browser. */}
            <Field
              label="Stock ticker (optional)"
              hint="Publicly traded? Add your symbol to show your stock price and recent news on your profile."
              hintId="ticker-hint"
            >
              <input
                name="stock_ticker"
                defaultValue={c?.stock_ticker ?? ""}
                placeholder="e.g. XEL"
                maxLength={12}
                pattern="[A-Za-z0-9][A-Za-z0-9.\-]{0,11}"
                title="1-12 letters or digits; may include . or - (e.g. BRK.A)"
                aria-describedby="ticker-hint"
                className="w-40"
              />
            </Field>
            {tickerErrorMsg && (
              <p role="alert" className="alert m-0">
                {tickerErrorMsg}
              </p>
            )}
            {/* Social media links (migration 0067). One field per site; a blank field means "we don't use that site",
                and the profile leaves it out. `type="text"`, not `type="url"`: people paste "facebook.com/acme"
                without the https://, which the server adds (src/lib/social-links.ts). The server checks each
                address belongs to that site, and the database checks again. */}
            <fieldset id="social" className="m-0 grid grid-cols-1 gap-4 border-0 p-0" aria-describedby="social-hint">
              <legend className="mb-2 p-0 font-bold">Social media (optional)</legend>
              <small id="social-hint" className="block">
                Add the sites your company uses. Leave a site blank and it won&apos;t appear on your profile.
              </small>
              {socialErrorMsg && socialErrorSite === null && (
                <p role="alert" className="alert m-0">
                  {socialErrorMsg}
                </p>
              )}
              {SOCIAL_PLATFORMS.map((p) => {
                const hasError = socialErrorMsg !== null && socialErrorSite === p.key;
                return (
                  <div key={p.key} className="grid grid-cols-1 gap-2">
                    <Field label={p.label}>
                      <input
                        name={p.column}
                        inputMode="url"
                        defaultValue={c?.[p.column] ?? ""}
                        placeholder={`e.g. ${p.example}`}
                        maxLength={300}
                        autoComplete="off"
                        aria-invalid={hasError || undefined}
                        aria-describedby={hasError ? `${p.key}-error` : undefined}
                        className={INPUT}
                      />
                    </Field>
                    {hasError && (
                      <p id={`${p.key}-error`} role="alert" className="alert m-0">
                        {socialErrorMsg}
                      </p>
                    )}
                  </div>
                );
              })}
            </fieldset>
            {/* Plain text on purpose: the owner chose formatting for people's bios only (Dec 2026). */}
            <Field label="Description">
              <textarea name="description" defaultValue={c?.description ?? ""} rows={6} className={TEXTAREA} />
            </Field>
            <div className={BUTTON_ROW}>
              <button type="submit" className="btn">
                Save company details
              </button>
            </div>
          </form>
          </section>
        </div>

        {/* Benefits and perks: shown as their own section on the public profile. The category comes from a
            fixed list; the detail is one short line. Plain forms, so it works without JavaScript. */}
        <div className="card-lift">
          <section id="perks" aria-labelledby="perks-heading" className={SECTION}>
            <h2 id="perks-heading" className={SECTION_HEADING}>
              Benefits and perks
            </h2>
            <ShowToast kind="error" text={perkErrorMsg} clear={["perk_error"]} />
            {perks.length ? (
              <ul className={ENTRY_LIST}>
                {perks.map((p) => (
                  <li key={p.id} className={ENTRY}>
                    <span>
                      <strong>{perkLabel(p.category)}</strong>
                      {p.detail ? `: ${p.detail}` : ""}
                    </span>
                    <form action={deleteCompanyPerk} className="m-0">
                      <input type="hidden" name="id" value={p.id} />
                      <button type="submit" className="btn-quiet">
                        Remove<span className="sr-only"> {perkLabel(p.category)}</span>
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="m-0 text-fg-soft">No perks listed yet.</p>
            )}
            <form action={addCompanyPerk} className={`${FORM} ${NARROW}`}>
              <h3 className="m-0">Add a perk</h3>
              <Field label="Benefit">
                <select name="category" required defaultValue="">
                  <option value="" disabled>Choose one…</option>
                  {availableCategories(perks.map((p) => p.category)).map((cat) => (
                    <option key={cat.slug} value={cat.slug}>{cat.label}</option>
                  ))}
                </select>
              </Field>
              <Field
                label={<>Detail (optional; required for &ldquo;Other&rdquo;)</>}
                hint="Shown to everyone signed in on your public profile. Keep it factual: these are your own claims."
                hintId="perk-hint"
              >
                <input name="detail" maxLength={200} placeholder="e.g. 4% match, vests immediately" aria-describedby="perk-hint" className={INPUT} />
              </Field>
              <div className={BUTTON_ROW}>
                <button type="submit" className="btn-secondary">
                  Add perk
                </button>
              </div>
            </form>
          </section>
        </div>

        {/* Job postings the company lists on NotLinkedIn. Each one has a page that shows
            the company its top candidate matches (see src/app/jobs/[id]/page.tsx). */}
        <div className="card-lift">
          <section id="postings" aria-labelledby="postings-heading" className={SECTION}>
            <h2 id="postings-heading" className={SECTION_HEADING}>
              Job postings
            </h2>
            {listings?.length ? (
              <ul className={ENTRY_LIST}>
                {listings.map((l) => (
                  <li key={l.id} className={ENTRY}>
                    <span>
                      <Link href={`/jobs/${l.id}`}>{l.title}</Link> <span className="text-fg-soft">(see top matches)</span>
                    </span>
                    {/* Deleting a posting also deletes its screening interviews, so it asks first (ConfirmAction). */}
                    <ConfirmAction
                      action={deleteJobListing}
                      label="Remove"
                      className="btn-quiet"
                      warning={`Remove the posting "${l.title}"? Its screening interviews are deleted with it. This cannot be undone.`}
                      confirmLabel="Yes, remove this posting"
                    >
                      <input type="hidden" name="id" value={l.id} />
                    </ConfirmAction>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="m-0 text-fg-soft">No postings yet.</p>
            )}
            <h3 className="m-0">Post a new job</h3>
            <JobPostingForm />
          </section>
        </div>
      </div>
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
  const profileErrorMsg = profileTextErrorMessage(typeof profileErrorCode === "string" ? profileErrorCode : undefined);
  const resumeSection = (
    <div className="card-lift">
      <section id="resume" aria-labelledby="resume-heading" className={SECTION}>
        <h2 id="resume-heading" className={SECTION_HEADING}>
          Resume
        </h2>
        <p className="m-0 text-fg-soft">Only you can see your resume. Nobody else can open it, and companies can&apos;t see it.</p>
        <ShowToast kind="error" text={resumeErrorMsg} clear={["resume_error"]} />
        {resume ? (
          <p className="m-0">
            {/* A plain link to the /resume route, which checks who is asking and streams the PDF. A
                new tab keeps this page open. The file name is text from the user: React escapes it. */}
            <a href="/resume" target="_blank" rel="noopener">{resume.file_name}</a>{" "}
            <small>
              ({formatFileSize(resume.size_bytes)}, uploaded {new Date(resume.uploaded_at).toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" })})
            </small>
          </p>
        ) : (
          <p className="m-0 text-fg-soft">No resume uploaded yet.</p>
        )}
        <form action={uploadResume} className={FORM}>
          <ResumeFileInput />
          <small className="block">PDF only, up to {MAX_RESUME_BYTES / (1024 * 1024)} MB. A new upload replaces the old one.</small>
          <div className={BUTTON_ROW}>
            <button type="submit" className="btn-secondary">
              {resume ? "Replace resume" : "Upload resume"}
            </button>
          </div>
        </form>
        {resume && (
          <ConfirmAction
            action={removeResume}
            label="Remove resume"
            className="btn-quiet"
            wrapperClassName={CENTRED_CONFIRM}
            warning="Your resume file will be deleted for good. Employers can no longer be shown it. You can upload it again later."
            confirmLabel="Yes, remove my resume"
          />
        )}
        {/* Optional, and only ever started by the person: it opens a consent screen first (nothing is sent to
            anyone until they agree there, and nothing is saved until they confirm what was found). */}
        {resume && (
          <p className="m-0 text-center">
            <Link href="/profile/edit/import-resume">Import work experience, skills and education from this resume</Link>
          </p>
        )}
      </section>
    </div>
  );

  return (
    <div className="mx-auto grid max-w-5xl grid-cols-1 gap-10 sm:gap-12">
      <PageHeader
        eyebrow="Your profile"
        title="Edit profile"
        intro="What companies and other members see about you. Anything only you can see says so next to it."
        handle={account.handle}
      >
        <JumpTo
          links={[
            ["#photo", "Photo"],
            ["#resume", "Resume"],
            ["#about", "About you"],
            ["#experience", "Experience"],
            ["#education", "Education"],
            ["#skills", "Skills"],
            ["#preferences", "Work preferences"],
          ]}
        />
        {savedMsg}
        {importMsg}
      </PageHeader>
      {photoSection}
      {resumeSection}

      <div className="card-lift">

        <section id="about" aria-labelledby="about-heading" className={SECTION}>
        <h2 id="about-heading" className={SECTION_HEADING}>
          About you
        </h2>
        {/* A problem with one of the two formatted texts stops the whole save (see savePersonProfile). It pops up
            as an error toast (Toaster.tsx), and the redirect's #about anchor brings the person back to this form. */}
        <ShowToast
          kind="error"
          text={profileErrorMsg ? `${profileErrorMsg} Nothing was saved, please fix it and press Save again.` : null}
          clear={["profile_error"]}
        />
        <form action={savePersonProfile} className={FORM}>
          <div className={FIELD_COLUMN}>
            <Field label="Name (required)">
              <input name="display_name" defaultValue={account.display_name} required autoComplete="name" className={INPUT} />
            </Field>
            <Field label="Headline">
              <input name="headline" defaultValue={p?.headline ?? ""} autoComplete="organization-title" className={INPUT} />
            </Field>
            <Field label="Location">
              <input name="location" defaultValue={p?.location ?? ""} autoComplete="address-level2" className={INPUT} />
            </Field>
          </div>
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
          {/* The two texts people write about themselves get light formatting: bold, italic, lists and links
              (the owner's choice, Dec 2026; no headings). The editor is the job-posting one in "profile" mode:
              a plain textarea named `bio` / `looking_for`, so the form posts exactly as before, plus a toolbar
              and a live preview once JavaScript runs. The server re-checks with src/lib/profile-text.ts. */}
          <RichTextEditor
            name="bio"
            profileField="bio"
            label="About me"
            defaultValue={p?.bio ?? ""}
            help="A few lines about you: what you do, what you're good at, what you care about. Optional."
          />
          <RichTextEditor
            name="looking_for"
            profileField="looking_for"
            label="What I'm working toward"
            defaultValue={p?.looking_for ?? ""}
            help="The next step you're aiming for. Optional."
          />
          {/* The privacy and email switches, grouped so a screen reader announces the group's name before each one. */}
          <fieldset className="m-0 grid grid-cols-1 gap-6 border-2 border-line px-4 py-6 sm:px-6 sm:py-7">
            <legend className="px-2 font-bold">Privacy and email</legend>
            <Switch
              name="is_job_seeking"
              defaultChecked={!!seeking}
              label="I'm currently job seeking"
              hint="Private: only you can see this. Your employer and coworkers never can."
              hintId="seeking-hint"
            />
            <Switch
              name="open_to_matches"
              defaultChecked={!!openToMatches}
              label="Let companies find me in their candidate matches"
              hint="Off unless you turn it on. Companies that post a job can then see your name, photo, headline and skills if you rank among their top matches. This is separate from job seeking above, which stays private."
              hintId="matches-hint"
            />
            <Switch
              name="email_daily_digest"
              defaultChecked={(emailPrefs as { topic: string; subscribed: boolean }[] | null)?.some((r) => r.topic === "daily_digest" && r.subscribed) ?? false}
              label="Email me my daily job matches"
              hint="Off unless you turn it on. Every email has an unsubscribe link."
              hintId="digest-hint"
            />
          </fieldset>
          <div className={BUTTON_ROW}>
            <button type="submit" className="btn">
              Save
            </button>
          </div>
        </form>
        </section>
      </div>

      {/* "Show me in New members" (migration 0065): a self-contained block with its own form and action. */}
      <SpotlightSetting />

      <div className="card-lift">

        <section id="experience" aria-labelledby="experience-heading" className={SECTION}>
        <h2 id="experience-heading" className={SECTION_HEADING}>
          Experience
        </h2>
        {experiences?.length ? (
          <ul className={ENTRY_LIST}>
            {experiences.map((e) => (
              <li key={e.id} className={ENTRY}>
                <span>
                  <strong>{e.title}</strong> at {e.company_name}{" "}
                  <span className="text-fg-soft">
                    ({e.start_date} – {e.end_date ?? "present"})
                  </span>
                </span>
                <form action={deleteExperience} className="m-0">
                  {/* Every Remove button repeats the same word, so a screen reader list of buttons says "Remove, Remove, Remove". The hidden suffix (read out, never shown) names the item; the visible word stays the start of the name (WCAG 2.4.4, 2.5.3). */}
                  <input type="hidden" name="id" value={e.id} />
                  <button type="submit" className="btn-quiet">
                    Remove<span className="sr-only"> {e.title} at {e.company_name}</span>
                  </button>
                </form>
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-fg-soft">No work experience yet.</p>
        )}
        <form action={addExperience} className={`${FORM} ${NARROW}`}>
          <h3 className="m-0">Add experience</h3>
          <div className={FIELD_PAIR}>
            <Field label="Title (required)">
              <input name="title" required className={INPUT} />
            </Field>
            <Field label="Company (required)">
              <input name="company_name" required className={INPUT} />
            </Field>
          </div>
          <Field label="Type">
            <select name="employment_type" defaultValue="">
              <option value="">—</option>
              <option value="full_time">Full time</option>
              <option value="part_time">Part time</option>
              <option value="contract">Contract</option>
              <option value="internship">Internship</option>
              <option value="freelance">Freelance</option>
            </select>
          </Field>
          <div className={FIELD_PAIR}>
            <Field label="Start (required)">
              <input name="start_date" type="date" required className={INPUT} />
            </Field>
            <Field label="End (blank = current)">
              <input name="end_date" type="date" className={INPUT} />
            </Field>
          </div>
          <Field label="Description">
            <textarea name="description" rows={3} className={TEXTAREA} />
          </Field>
          <div className={BUTTON_ROW}>
            <button type="submit" className="btn-secondary">
              Add experience
            </button>
          </div>
        </form>
        </section>
      </div>

      {/* Education: added by hand here, or imported from the resume (a person's choice, see the
          resume section above). The anchor id lets the Server Actions send you back to this spot. */}
      <div className="card-lift">
        <section id="education" aria-labelledby="education-heading" className={SECTION}>
          <h2 id="education-heading" className={SECTION_HEADING}>
            Education
          </h2>
          <ShowToast kind="error" text={educationErrorMsg} clear={["education_error"]} />
          {schools?.length ? (
            <ul className={ENTRY_LIST}>
              {schools.map((e) => (
                <li key={e.id} className={ENTRY}>
                  <span>
                    <strong>{e.school_name}</strong>
                    {describeStudy(e) && <>, {describeStudy(e)}</>}
                    {describeYears(e) && <span className="text-fg-soft"> ({describeYears(e)})</span>}
                  </span>
                  <form action={deleteEducation} className="m-0">
                    <input type="hidden" name="id" value={e.id} />
                    <button type="submit" className="btn-quiet">
                      Remove<span className="sr-only"> {e.school_name}</span>
                    </button>
                  </form>
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-fg-soft">No education yet.</p>
          )}
          <form action={addEducation} className={`${FORM} ${NARROW}`}>
            <h3 className="m-0">Add education</h3>
            <Field label="School (required)">
              <input name="school_name" maxLength={120} required className={INPUT} />
            </Field>
            <div className={FIELD_PAIR}>
              <Field label="Degree">
                <input name="degree" maxLength={120} placeholder="e.g. B.S." className={INPUT} />
              </Field>
              <Field label="Field of study">
                <input name="field_of_study" maxLength={120} placeholder="e.g. Computer Science" className={INPUT} />
              </Field>
            </div>
            <div className={FIELD_PAIR}>
              <Field label="Start year">
                <input name="start_year" type="number" min={1950} max={2100} step={1} className={INPUT} />
              </Field>
              <Field label="End year (blank = still studying)">
                <input name="end_year" type="number" min={1950} max={2100} step={1} className={INPUT} />
              </Field>
            </div>
            <div className={BUTTON_ROW}>
              <button type="submit" className="btn-secondary">
                Add education
              </button>
            </div>
          </form>
        </section>
      </div>

      <div className="card-lift">

        <section id="skills" aria-labelledby="skills-heading" className={SECTION}>
        <h2 id="skills-heading" className={SECTION_HEADING}>
          Skills
        </h2>
        {skills?.length ? (
          <ul className={ROW_GRID}>
            {skills.map((s) => {
              const sk = s.skills as unknown as { id: string; name: string } | null;
              return (
                sk && (
                  <li key={sk.id} className={ROW}>
                    <span>{sk.name}</span>
                    <form action={removeSkill} className="m-0">
                      <input type="hidden" name="skill_id" value={sk.id} />
                      <button type="submit" className="btn-quiet">
                        Remove<span className="sr-only"> {sk.name}</span>
                      </button>
                    </form>
                  </li>
                )
              );
            })}
          </ul>
        ) : (
          <p className="m-0 text-fg-soft">No skills yet. Skills are what companies are matched on.</p>
        )}
        <form action={addSkill} className="m-0 flex flex-wrap items-center gap-3">
          {/* A placeholder disappears as soon as you type and is not a label for screen readers, so the field gets
              a real accessible name (WCAG 1.3.1, 3.3.2, 4.1.2). */}
          <input name="name" placeholder="Add a skill" aria-label="Skill to add" required className="min-w-0 flex-1 sm:max-w-sm" />
          <button type="submit" className="btn-secondary">
            Add
          </button>
        </form>
        </section>
      </div>

      <div className="card-lift">

        <section id="preferences" aria-labelledby="preferences-heading" className={SECTION}>
        <h2 id="preferences-heading" className={SECTION_HEADING}>
          Work preferences
        </h2>
        {prefs?.length ? (
          <ul className={ROW_GRID}>
            {prefs.map((x) => (
              <li key={x.id} className={ROW}>
                <span>{x.kind === "like" ? "Likes" : "Dislikes"}: {x.label}</span>
                <form action={deletePreference} className="m-0">
                  <input type="hidden" name="id" value={x.id} />
                  <button type="submit" className="btn-quiet">
                    Remove<span className="sr-only"> {x.label}</span>
                  </button>
                </form>
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-fg-soft">No work preferences yet.</p>
        )}
        <form action={addPreference} className="m-0 flex flex-wrap items-center gap-3">
          {/* Both controls need names of their own: there is no <label> here, only a placeholder and a lone dropdown. */}
          <select name="kind" defaultValue="like" aria-label="Like or dislike">
            <option value="like">I like</option>
            <option value="dislike">I dislike</option>
          </select>
          <input name="label" placeholder="e.g. remote work, big meetings" aria-label="Work preference" required className="min-w-0 flex-1 sm:max-w-sm" />
          <button type="submit" className="btn-secondary">
            Add
          </button>
        </form>
        </section>
      </div>
    </div>
  );
}
