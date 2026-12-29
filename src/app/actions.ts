"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { MAX_AVATAR_BYTES, avatarExtension } from "@/lib/avatar";
import {
  MAX_RESUME_BYTES,
  RESUME_ERRORS,
  RESUME_MIME_TYPE,
  cleanResumeFileName,
  isResumeType,
  looksLikePdf,
  resumeStoragePath,
} from "@/lib/resume";
import { getIndustryImage, getPhoto, searchPhotos, trackDownload, type Photo } from "@/lib/unsplash";
import { normalizeTicker } from "@/lib/cnbc";
import { parseReviewForm } from "@/lib/reviews";
import { headers } from "next/headers";
import { takeAllBudgets, takeBudget } from "@/lib/api-budget";
import { perAccountBudget } from "@/lib/api-limits";
import { clientIp, signInBudgets, signUpBudgets } from "@/lib/login-limits";
import { signInErrorCode, signUpErrorCode } from "@/lib/auth-messages";
import type { ProfileErrorCode, TickerErrorCode } from "@/lib/profile-messages";
import { MAX_INDUSTRY_LENGTH } from "@/lib/industries";
import { parseSocialLinks } from "@/lib/social-links";
import { parseEducationForm } from "@/lib/education";
import { validateProfileTexts } from "@/lib/profile-text";
import { parseListing, type ListingFormState } from "@/lib/job-listing";
import { parsePay } from "@/lib/job-pay";
// Security logging (audit F8). Each call below records one event; see src/lib/security-log.ts
// for what an event may contain. Always log BEFORE redirect(): redirect() works by throwing,
// so nothing after it runs.
import { logSecurityEvent } from "@/lib/security-events";

// Values that blank out a person's saved photo.
const NO_PHOTO = {
  bg_photo_id: null,
  bg_image_url: null,
  bg_photographer_name: null,
  bg_photographer_url: null,
  bg_photo_page_url: null,
};

const str = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim();
const opt = (fd: FormData, key: string) => str(fd, key) || null;

async function requireUser() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  return { supabase, user: data.user };
}

// ---------- Auth ----------

// Sign-in and sign-up failures redirect with a SHORT CODE (`?error=rate_limited`), never a sentence and never
// Supabase's own error text: /login and /signup look the code up in src/lib/auth-messages.ts and show it as a toast.
// (They used to print `?error=<text>` as it was, so a crafted link could put any words on our sign-in page.)
// "rate_limited" is worded the same whether or not the email has an account, so it reveals nothing about who is
// registered.

// Brute-force protection (security audit F7). Supabase Auth rate-limits by IP address, but
// it only ever sees OUR server's address (we call it on the visitor's behalf), so it can't
// tell visitors apart. We count attempts ourselves, per account and per visitor IP, and ask
// BEFORE calling Supabase: the answer must not depend on whether the account exists.
// See src/lib/login-limits.ts for the numbers and the reasoning. Fails closed: if the
// counters can't be read (a database error), the attempt is refused.
async function authAttemptAllowed(kind: "signin" | "signup", email: string): Promise<boolean> {
  const h = await headers();
  // The visitor's IP, as reported by the proxy in front of the app (null on a plain local
  // dev server, in which case only the per-account limit applies).
  const ip = clientIp(h.get("x-forwarded-for"), h.get("x-real-ip"));
  return takeAllBudgets(kind === "signin" ? signInBudgets(email, ip) : signUpBudgets(email, ip));
}

export async function signUp(formData: FormData) {
  const email = str(formData, "email");
  if (!(await authAttemptAllowed("signup", email))) {
    // The email is passed only to be turned into a fingerprint, never stored as it is.
    await logSecurityEvent({ type: "auth.signup_rate_limited", email });
    redirect("/signup?error=rate_limited");
  }
  const supabase = await createClient();
  const handle = str(formData, "handle").toLowerCase();
  const accountType = str(formData, "account_type") === "company" ? "company" : "person";
  const { data: signUpData, error } = await supabase.auth.signUp({
    email,
    password: str(formData, "password"),
    options: {
      data: {
        account_type: accountType,
        handle,
        display_name: str(formData, "display_name"),
      },
    },
  });
  if (error) {
    // Supabase's error CODE (e.g. "user_already_exists"), not its message, is enough to
    // tell attempts apart later.
    await logSecurityEvent({ type: "auth.signup_failed", email, details: { code: error.code ?? null } });
    // Supabase's error CODE becomes one of ours (unknown ones: "failed"); its message is never shown.
    redirect(`/signup?error=${signUpErrorCode(error.code)}`);
  }
  // The account type matters for security: anyone can sign up as a "company" (audit F2), and
  // a burst of new company accounts is one thing the `signup_burst` alert watches for.
  await logSecurityEvent({
    type: "auth.signup",
    actorId: signUpData.user?.id ?? null,
    email,
    details: { accountType },
  });
  // A NEW COMPANY isn't fully signed up until it has paid the one-time signup fee (migration 0068, Stripe
  // sandbox). The signup trigger has already recorded the fee as due, so we go straight to the payment page.
  // (If someone skipped this redirect, the proxy would send them there anyway, and the database refuses an unpaid
  // company's job postings and profile edits whatever page they use.) People go to their profile as before.
  redirect(accountType === "company" ? "/signup/pay" : "/profile/edit");
}

export async function signIn(formData: FormData) {
  const email = str(formData, "email");
  if (!(await authAttemptAllowed("signin", email))) {
    await logSecurityEvent({ type: "auth.signin_rate_limited", email });
    redirect("/login?error=rate_limited");
  }
  const supabase = await createClient();
  const { data: signInData, error } = await supabase.auth.signInWithPassword({
    email,
    password: str(formData, "password"),
  });
  if (error) {
    // The `brute_force_account` / `brute_force_source` alerts (migration 0015) count these.
    // We never log the password, not even a fingerprint of it.
    await logSecurityEvent({ type: "auth.signin_failed", email, details: { code: error.code ?? null } });
    // Supabase's error CODE becomes one of ours (unknown ones: "failed"); its message is never shown.
    redirect(`/login?error=${signInErrorCode(error.code)}`);
  }
  // Successful sign-ins are kept too: after an account takeover, "when and from where did
  // this account sign in?" is the first question.
  await logSecurityEvent({ type: "auth.signin_succeeded", actorId: signInData.user?.id ?? null, email });
  redirect("/");
}

export async function signOut() {
  const supabase = await createClient();
  // Read who is signing out BEFORE the session is gone, for the log.
  const { data } = await supabase.auth.getUser();
  await supabase.auth.signOut();
  await logSecurityEvent({ type: "auth.signout", actorId: data.user?.id ?? null });
  redirect("/login");
}

// ---------- Profile photo (people AND companies) ----------
//
// Both account types keep their picture in `accounts.avatar_url`, so these two
// Server Actions serve everyone. The file itself lives in the Supabase Storage
// bucket "avatars" (created in migration 0004).

// The size limit and allowed image types live in src/lib/avatar.ts so the browser's
// file picker (AvatarFileInput) uses exactly the same rules as this server check.

// Sends the user back to the edit page with a short CODE in the URL. The page looks it up in the fixed table in
// src/lib/profile-messages.ts and shows it as a toast; the address never carries the sentence itself.
function avatarError(code: ProfileErrorCode): never {
  redirect(`/profile/edit?error=${code}`);
}

// Deletes every file in the user's own avatar folder, optionally keeping one.
// Files are stored as "<user id>/<timestamp>.<ext>", so one folder = one user.
async function deleteOldAvatars(
  supabase: Awaited<ReturnType<typeof requireUser>>["supabase"],
  userId: string,
  keepName?: string,
) {
  // list() needs the "owner can read own files" policy; remove() needs the delete policy.
  const { data: files } = await supabase.storage.from("avatars").list(userId);
  const stale = (files ?? []).filter((f) => f.name !== keepName).map((f) => `${userId}/${f.name}`);
  if (stale.length) await supabase.storage.from("avatars").remove(stale);
}

export async function uploadAvatar(formData: FormData) {
  // Why a Server Action: the browser just submits a normal <form>, and all the
  // checking happens here on the server, where the user can't tamper with it.
  const { supabase, user } = await requireUser();

  // Writing avatar_url needs the admin client (users can't write it, see 0004).
  // Check up front so we don't upload a file we then can't attach to the profile.
  const admin = createAdminClient();
  if (!admin) avatarError("avatar_unconfigured");

  // Anything in FormData is untrusted: it might be missing, or not a file at all.
  const file = formData.get("avatar");
  if (!(file instanceof File) || file.size === 0) avatarError("avatar_missing");
  const ext = avatarExtension(file.type); // the ONE "is this type allowed?" rule (see avatar.ts)
  // The browser's file picker already blocks these, so a refused type or size here usually
  // means someone sent the form by hand: worth a log line. (Only the declared type and the
  // size are logged, never the file name, which can contain personal information.)
  if (!ext) {
    await logSecurityEvent({ type: "upload.rejected", actorId: user.id, details: { reason: "type", declaredType: file.type.slice(0, 60) } });
    avatarError("avatar_type");
  }
  if (file.size > MAX_AVATAR_BYTES) {
    await logSecurityEvent({ type: "upload.rejected", actorId: user.id, details: { reason: "size", bytes: file.size } });
    avatarError("avatar_too_big");
  }

  // A NEW file name every time (instead of overwriting one fixed name) means the
  // URL changes whenever the photo does, so browsers never show a stale cached
  // picture. The first path segment is the user's id, which is what the Storage
  // RLS policies in 0004 check.
  const fileName = `${Date.now()}.${ext}`;
  const path = `${user.id}/${fileName}`;

  // We upload with the USER's client (not admin), so Storage RLS double-checks that
  // this user may write to this folder.
  const { error: uploadError } = await supabase.storage
    .from("avatars")
    .upload(path, file, { contentType: file.type });
  if (uploadError) avatarError("avatar_upload_failed");

  // The public URL is built from the project URL + bucket + path; no network call.
  const { data: urlData } = supabase.storage.from("avatars").getPublicUrl(path);
  const { error: saveError } = await admin!.from("accounts").update({ avatar_url: urlData.publicUrl }).eq("id", user.id);
  if (saveError) {
    // Don't leave an orphan file behind that no profile points at.
    await supabase.storage.from("avatars").remove([path]);
    avatarError("avatar_save_failed");
  }

  // Tidy up: the previous photo(s) are no longer used, so delete them.
  await deleteOldAvatars(supabase, user.id, fileName);

  // The photo appears in the nav bar (the root layout), so refresh the whole app's cache.
  revalidatePath("/", "layout");
  redirect("/profile/edit?saved=1");
}

export async function removeAvatar() {
  const { supabase, user } = await requireUser();
  const admin = createAdminClient();
  if (!admin) avatarError("avatar_unconfigured");

  // Clear the profile first so nothing points at a file we're about to delete.
  await admin!.from("accounts").update({ avatar_url: null }).eq("id", user.id);
  await deleteOldAvatars(supabase, user.id);

  revalidatePath("/", "layout");
  redirect("/profile/edit?saved=1");
}

// ---------- Resume (people only, PRIVATE) ----------
//
// A person keeps ONE PDF resume. Only its owner can open it (through the /resume route); later
// companies the person applies to will be allowed to as well. The file lives in the PRIVATE
// Storage bucket "resumes" and a row in `person_resumes` describes it (both created by
// migration 0025). As with the profile photo, the browser's own checks are only a convenience:
// everything is re-checked here, on the server. Limits and rules: src/lib/resume.ts.

// Sends the person back to the edit page's resume section with a fixed error CODE in the URL
// (never free text: the page only shows messages from RESUME_ERRORS, see resume.ts).
function resumeError(code: keyof typeof RESUME_ERRORS): never {
  redirect(`/profile/edit?resume_error=${code}#resume`);
}

export async function uploadResume(formData: FormData) {
  const { supabase, user } = await requireUser();

  // Writing the `person_resumes` row needs the admin client (users have no write access to the
  // table, see 0025). Check up front so we don't upload a file we then can't record.
  const admin = createAdminClient();
  if (!admin) resumeError("not_configured");

  // Only people have resumes. (A company never sees the form, so reaching this means someone
  // sent the request by hand: worth a log line.) We read `people` with the user's own client;
  // the row exists exactly for person accounts.
  const { data: person } = await supabase.from("people").select("account_id").eq("account_id", user.id).maybeSingle();
  if (!person) {
    await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "resume.upload" });
    resumeError("people_only");
  }

  // Per-person limit, checked BEFORE doing any work. (A refusal is logged inside takeBudget.)
  if (!(await takeBudget(perAccountBudget.resumeUpload(user.id)))) resumeError("rate_limited");

  // Anything in FormData is untrusted: it might be missing, or not a file at all.
  const file = formData.get("resume");
  if (!(file instanceof File) || file.size === 0) resumeError("missing");

  // The same three checks the browser picker does, repeated here because a hand-made request skips
  // the browser. Only the declared type, the reason and the size are logged, NEVER the file name
  // (it can contain personal information) or any of the contents.
  if (!isResumeType(file.type)) {
    await logSecurityEvent({ type: "upload.rejected", actorId: user.id, subject: "resume", details: { reason: "type", declaredType: file.type.slice(0, 60) } });
    resumeError("type");
  }
  if (file.size > MAX_RESUME_BYTES) {
    await logSecurityEvent({ type: "upload.rejected", actorId: user.id, subject: "resume", details: { reason: "size", bytes: file.size } });
    resumeError("size");
  }
  // The declared type is only what the uploader CLAIMS. Look at the real first bytes: every PDF
  // starts with "%PDF-". (We read just the first 16 bytes, not the whole file, for this.)
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  if (!looksLikePdf(head)) {
    await logSecurityEvent({ type: "upload.rejected", actorId: user.id, subject: "resume", details: { reason: "format" } });
    resumeError("not_pdf");
  }

  // Remember which file (if any) this upload replaces, to delete it once the new one is saved.
  const { data: previous } = await supabase.from("person_resumes").select("storage_path").eq("person_id", user.id).maybeSingle();

  // A NEW timestamped path for every upload, so a failure part-way leaves the old resume intact.
  // The first folder is the user's id, which is what the Storage policies in 0025 check.
  const path = resumeStoragePath(user.id, Date.now());

  // Upload with the USER's client (not admin) so Storage RLS double-checks that this user may
  // write to this folder.
  const { error: uploadError } = await supabase.storage.from("resumes").upload(path, file, { contentType: RESUME_MIME_TYPE });
  if (uploadError) resumeError("upload_failed");

  // Record it (insert or replace the one row for this person) with the service role.
  const { error: saveError } = await admin!.from("person_resumes").upsert({
    person_id: user.id,
    storage_path: path,
    file_name: cleanResumeFileName(file.name),
    size_bytes: file.size,
    uploaded_at: new Date().toISOString(),
  });
  if (saveError) {
    // Don't leave an orphan file behind that nothing points at.
    await supabase.storage.from("resumes").remove([path]);
    resumeError("save_failed");
  }

  // The new resume is saved: delete the old file (if there was one). A failure here only leaves
  // an unused file behind, which is not worth failing the upload for.
  if (previous?.storage_path && previous.storage_path !== path) {
    await supabase.storage.from("resumes").remove([previous.storage_path]);
  }

  await logSecurityEvent({ type: "resume.uploaded", actorId: user.id });
  revalidatePath("/profile/edit");
  redirect("/profile/edit?saved=1#resume");
}

export async function removeResume() {
  const { supabase, user } = await requireUser();
  const admin = createAdminClient();
  if (!admin) resumeError("not_configured");

  // The user's own client can read the row (RLS: your own only), so a stranger's id can't be used.
  const { data: current } = await supabase.from("person_resumes").select("storage_path").eq("person_id", user.id).maybeSingle();
  if (current) {
    // Delete the record first so nothing points at a file we're about to delete.
    await admin!.from("person_resumes").delete().eq("person_id", user.id);
    await supabase.storage.from("resumes").remove([current.storage_path]);
    await logSecurityEvent({ type: "resume.deleted", actorId: user.id });
  }

  revalidatePath("/profile/edit");
  redirect("/profile/edit?saved=1#resume");
}

// ---------- Profile (person) ----------

// Called from the photo picker (a Client Component) when a person clicks
// "Find photos". It's a Server Action so the secret Unsplash key never reaches
// the browser. We require a signed-in user so strangers can't burn through our
// small hourly Unsplash quota, and each signed-in user may only search so often
// (see perAccountBudget in src/lib/api-limits.ts): otherwise one account could use up
// the whole shared quota. Over the limit we return no photos, as if nothing matched.
export async function searchIndustryPhotos(industry: string): Promise<Photo[]> {
  const { user } = await requireUser();
  if (!(await takeBudget(perAccountBudget.unsplash(user.id)))) return [];
  return searchPhotos(String(industry).slice(0, MAX_INDUSTRY_LENGTH), 6);
}

export async function savePersonProfile(formData: FormData) {
  const { supabase, user } = await requireUser();
  // "About me" and "What I'm working toward" are formatted text (bold, italic, lists, links; see
  // src/lib/profile-text.ts). The editor already shows problems while typing, but anyone can post
  // this form by hand, so the server applies the same rules here. They are checked FIRST and a
  // problem stops the whole save before anything is written: a half-saved form would be confusing,
  // and the error code (a fixed code, never free text) names the box to fix.
  // (The language screen does not yet cover profile texts; that is a separate follow-up.)
  const texts = validateProfileTexts((key) => formData.get(key));
  if (!texts.ok) redirect(`/profile/edit?profile_error=${texts.error}#about`);
  // Capped at the same length as the database CHECK (migration 0014).
  const industry = opt(formData, "industry")?.slice(0, MAX_INDUSTRY_LENGTH) ?? null;
  // Set below if the person changed their photo too often. We must NOT redirect right
  // away: the rest of the form (including the privacy switches) still has to be saved.
  let photoLimited = false;
  // The picker submits the Unsplash photo id the person chose ("" = no photo).
  const photoId = str(formData, "bg_photo_id");

  await supabase.from("accounts").update({ display_name: str(formData, "display_name") }).eq("id", user.id);
  await supabase
    .from("people")
    .update({
      headline: opt(formData, "headline"),
      // The cleaned texts from the check above (null for an empty box), not the raw form values.
      bio: texts.bio,
      looking_for: texts.looking_for,
      location: opt(formData, "location"),
      industry,
    })
    .eq("account_id", user.id);

  // Photo columns can't be written with the user's own client (migration 0003
  // withholds that privilege so nobody can store an arbitrary URL). Instead we
  // verify the photo with Unsplash ourselves, then write with the admin client.
  const admin = createAdminClient();
  if (admin) {
    const { data: current } = await supabase.from("people").select("bg_photo_id").eq("account_id", user.id).single();
    if (!photoId) {
      // "No photo" chosen: clear all photo columns.
      await admin.from("people").update(NO_PHOTO).eq("account_id", user.id);
    } else if (photoId !== current?.bg_photo_id) {
      // A new photo costs two Unsplash requests (look it up, then count the download), so
      // it uses two units of this person's hourly Unsplash allowance. Over the limit, we
      // keep the old photo and tell the person at the end.
      photoLimited = !(await takeBudget(perAccountBudget.unsplash(user.id), 2));
      // A new photo: look it up by id (never trust a URL sent from the browser).
      const photo = photoLimited ? null : await getPhoto(photoId);
      if (photo) {
        await admin
          .from("people")
          .update({
            bg_photo_id: photo.id,
            bg_image_url: photo.imageUrl,
            bg_photographer_name: photo.photographerName,
            bg_photographer_url: photo.photographerUrl,
            bg_photo_page_url: photo.photoPageUrl,
          })
          .eq("account_id", user.id);
        await trackDownload(photo.downloadLocation); // required by Unsplash's rules
      }
    }
    // photoId === current id: unchanged, so no Unsplash calls needed.
  }
  await supabase.rpc("set_my_job_seeking", { seeking: formData.get("is_job_seeking") === "on" });
  // The explicit opt-in to appear in companies' "top candidate matches". It is a
  // SEPARATE checkbox from job seeking, off unless the person ticks it, and it is
  // written through its own owner-only function (migration 0006), like the line above.
  await supabase.rpc("set_my_open_to_matches", { opt_in: formData.get("open_to_matches") === "on" });
  // Opt-in to the daily job-match email (migration 0035). Written through the owner-only function;
  // the unsubscribe link in the email writes the same row with the opposite value.
  await supabase.rpc("set_my_email_preference", { p_topic: "daily_digest", p_subscribed: formData.get("email_daily_digest") === "on" });
  revalidatePath("/profile/edit");
  if (photoLimited) {
    // A short code (src/lib/profile-messages.ts), never the sentence itself.
    redirect("/profile/edit?error=photo_limited" satisfies `${string}=${ProfileErrorCode}`);
  }
  redirect("/profile/edit?saved=1");
}

export async function addExperience(formData: FormData) {
  const { supabase, user } = await requireUser();
  await supabase.from("work_experiences").insert({
    person_id: user.id,
    company_name: str(formData, "company_name"),
    title: str(formData, "title"),
    employment_type: opt(formData, "employment_type"),
    start_date: str(formData, "start_date"),
    end_date: opt(formData, "end_date"),
    description: opt(formData, "description"),
  });
  revalidatePath("/profile/edit");
}

export async function deleteExperience(formData: FormData) {
  const { supabase } = await requireUser();
  await supabase.from("work_experiences").delete().eq("id", str(formData, "id"));
  revalidatePath("/profile/edit");
}

// ---------- Education (people only; the table is in migration 0026) ----------
//
// Users write the `education` table with their OWN session: row level security (person_id = auth.uid())
// is the protection, so there is no admin client here. All the checking lives in src/lib/education.ts so
// the resume import applies exactly the same rules.

// Sends the person back to the education section with a fixed error CODE (never free text).
function educationError(code: string): never {
  redirect(`/profile/edit?education_error=${code}#education`);
}

export async function addEducation(formData: FormData) {
  const { supabase, user } = await requireUser();
  const parsed = parseEducationForm(formData);
  if (!parsed.ok) educationError(parsed.error);

  const { error } = await supabase.from("education").insert({ person_id: user.id, ...parsed.value });
  if (error) {
    // The form is only shown to people. A company reaching this (foreign key to `people` fails) is someone
    // calling the action by hand, so it is worth a log line. The subject is a fixed label, no values.
    await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "education.insert", details: { code: error.code ?? null } });
    educationError("save_failed");
  }
  await logSecurityEvent({ type: "education.added", actorId: user.id });
  revalidatePath("/profile/edit");
  redirect("/profile/edit?saved=1#education");
}

export async function deleteEducation(formData: FormData) {
  const { supabase, user } = await requireUser();
  // `.select("id")` returns the rows that were really deleted: RLS hides other people's rows, so a
  // delete that touches nothing is either a stale page (already deleted in another tab) or someone
  // targeting another person's entry. We can't tell which, so it is logged as a weak signal
  // (`access.denied` is only an alert after 5 per hour from one person).
  const { data: deleted } = await supabase.from("education").delete().eq("id", str(formData, "id")).select("id");
  if (deleted && deleted.length > 0) {
    await logSecurityEvent({ type: "education.deleted", actorId: user.id });
  } else {
    await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "education.delete" });
  }
  revalidatePath("/profile/edit");
  redirect("/profile/edit#education");
}

export async function addSkill(formData: FormData) {
  const { supabase, user } = await requireUser();
  const name = str(formData, "name");
  if (!name) return;
  let { data: skill } = await supabase.from("skills").select("id").ilike("name", name).maybeSingle();
  if (!skill) {
    const res = await supabase.from("skills").insert({ name }).select("id").single();
    skill = res.data;
  }
  if (skill) {
    await supabase.from("person_skills").upsert({ person_id: user.id, skill_id: skill.id });
  }
  revalidatePath("/profile/edit");
}

export async function removeSkill(formData: FormData) {
  const { supabase, user } = await requireUser();
  await supabase
    .from("person_skills")
    .delete()
    .eq("person_id", user.id)
    .eq("skill_id", str(formData, "skill_id"));
  revalidatePath("/profile/edit");
}

export async function addPreference(formData: FormData) {
  const { supabase, user } = await requireUser();
  const label = str(formData, "label");
  if (!label) return;
  await supabase.from("work_preferences").insert({
    person_id: user.id,
    kind: str(formData, "kind") === "dislike" ? "dislike" : "like",
    label,
  });
  revalidatePath("/profile/edit");
}

export async function deletePreference(formData: FormData) {
  const { supabase } = await requireUser();
  await supabase.from("work_preferences").delete().eq("id", str(formData, "id"));
  revalidatePath("/profile/edit");
}

// ---------- Profile (company) ----------

export async function saveCompanyProfile(formData: FormData) {
  const { supabase, user } = await requireUser();
  const name = str(formData, "name");
  // Capped at the same length as the database CHECK (migration 0014).
  const industry = opt(formData, "industry")?.slice(0, MAX_INDUSTRY_LENGTH) ?? null;
  // Stock ticker is optional: blank means "not publicly traded" (stored as null).
  // Anything else is cleaned up (" xel " -> "XEL") and checked by normalizeTicker(),
  // which uses the same rule as the database's CHECK constraint (migration 0008).
  // We check BEFORE saving anything, so a typo doesn't half-save the form, and the
  // company sees a readable message instead of a raw database error.
  const tickerInput = str(formData, "stock_ticker");
  const stockTicker = tickerInput ? normalizeTicker(tickerInput) : null;
  if (tickerInput && !stockTicker) {
    // A short code; the page shows the sentence from src/lib/profile-messages.ts beside the ticker field.
    redirect("/profile/edit?ticker_error=invalid" satisfies `${string}=${TickerErrorCode}`);
  }
  // Social media links (migration 0067). Each must be a page on that site's own domain (src/lib/social-links.ts).
  // Checked BEFORE saving, like the ticker, so a typo doesn't half-save the form; the first refused field comes
  // back as a short code (e.g. `facebook_wrong_site`) and the page shows the matching sentence beside that field.
  // The database CHECKs repeat the same rules, because the row can also be written directly through the API.
  const social = parseSocialLinks((field) => str(formData, field));
  if (!social.ok) redirect(`/profile/edit?social_error=${social.code}#social`);
  // Limit how often a company may CHANGE the settings that make our server call outside
  // services (security audit F6). A new ticker causes a CNBC scrape (and possibly a Claude
  // call), a new industry an Unsplash search; free accounts are easy to make, so without a
  // limit a few of them could use up those shared quotas. Saving the form WITHOUT changing
  // these is free, and the check comes before anything is saved, so a refused save doesn't
  // half-save the form.
  const { data: before } = await supabase
    .from("companies")
    .select("stock_ticker, industry")
    .eq("account_id", user.id)
    .maybeSingle();
  const changesOutsideCalls =
    (before?.stock_ticker ?? null) !== stockTicker || (before?.industry ?? null) !== industry;
  if (changesOutsideCalls && !(await takeBudget(perAccountBudget.companySettings(user.id)))) {
    redirect("/profile/edit?error=settings_limited" satisfies `${string}=${ProfileErrorCode}`);
  }

  // The companies row first: if the database's language screen refuses a social link (errcode 22023 from the
  // trigger in migration 0067), nothing at all is saved, not even the display name.
  const { error: companyError } = await supabase
    .from("companies")
    .update({
      name,
      industry,
      size_range: opt(formData, "size_range"),
      website: opt(formData, "website"),
      description: opt(formData, "description"),
      location: opt(formData, "location"),
      stock_ticker: stockTicker,
      ...social.links,
    })
    .eq("account_id", user.id);
  if (companyError?.code === "22023") redirect("/profile/edit?social_error=blocked#social");
  await supabase.from("accounts").update({ display_name: name }).eq("id", user.id);
  // Fetch + cache this industry's photo now, so the first visitor to the public
  // profile doesn't have to wait on Unsplash. Does nothing if it's already cached.
  await getIndustryImage(industry);
  // These settings feed outside calls and public cards (audit F4, F6), so changes to them are
  // logged. The values are public on the company's profile anyway; we log WHICH ones changed.
  if (changesOutsideCalls) {
    await logSecurityEvent({
      type: "company.settings_changed",
      actorId: user.id,
      details: {
        ticker: (before?.stock_ticker ?? null) !== stockTicker,
        industry: (before?.industry ?? null) !== industry,
      },
    });
  }
  revalidatePath("/profile/edit");
  redirect("/profile/edit?saved=1");
}

// ---------- Job listings (company) ----------

// The form is a Client Component using `useActionState` (src/app/_components/JobPostingForm.tsx), so
// that when a posting is refused the company's text is sent BACK and stays in the editor (a long
// rich-text description is painful to retype). On success the action redirects, as before.
//
// The rules (title length, description limit, allowed formatting, https-only links) are in
// src/lib/job-listing.ts and src/lib/rich-text.ts, shared with the editor's live hints and the tests.
// The database then enforces the lengths again (CHECKs in migration 0006) and RLS decides who may
// insert, because anyone can call the Supabase API without using our form.
export async function addJobListing(_previous: ListingFormState, formData: FormData): Promise<ListingFormState> {
  // Why a Server Action: the checks below run on the server, where they can't be skipped.
  const { supabase, user } = await requireUser();
  const rawTitle = formData.get("title");
  const rawDescription = formData.get("description");
  // What we send back if something is wrong: exactly what was typed (as text only), so the form refills.
  const rawPayMin = formData.get("pay_min");
  const rawPayMax = formData.get("pay_max");
  const rawPayPeriod = formData.get("pay_period");
  const typed: Omit<ListingFormState, "error"> = {
    title: typeof rawTitle === "string" ? rawTitle : "",
    description: typeof rawDescription === "string" ? rawDescription : "",
    // Pay amounts go back as typed (cut short: a pay field never needs more), the period only as one of
    // the two known words, so nothing odd can be echoed into the form.
    payMin: typeof rawPayMin === "string" ? rawPayMin.slice(0, 20) : "",
    payMax: typeof rawPayMax === "string" ? rawPayMax.slice(0, 20) : "",
    payPeriod: rawPayPeriod === "hour" || rawPayPeriod === "year" ? rawPayPeriod : "",
  };

  const parsed = parseListing(rawTitle, rawDescription);
  if (!parsed.ok) return { error: parsed.error, ...typed };
  // Pay is required on every new posting (migration 0067). The database checks the same rules again.
  const pay = parsePay(rawPayMin, rawPayMax, rawPayPeriod);
  if (!pay.ok) return { error: pay.error, ...typed };

  // company_id must be the signed-in user. RLS only allows that, and the foreign key
  // to `companies` means a person account can't create a listing at all.
  // What is stored is the CLEANED markdown (parsed.value.description), never the raw form text.
  const { data: listing, error } = await supabase
    .from("job_listings")
    .insert({
      company_id: user.id,
      title: parsed.value.title,
      description: parsed.value.description,
      pay_min: pay.value.min,
      pay_max: pay.value.max,
      pay_period: pay.value.period,
    })
    .select("id")
    .single();
  if (error) {
    // The form is only shown to companies, so a person reaching this is unusual.
    await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "job_listings.insert", details: { code: error.code ?? null } });
    return { error: "company_only", ...typed };
  }
  await logSecurityEvent({ type: "job_listing.created", actorId: user.id, subject: listing?.id ?? null });
  revalidatePath("/profile/edit");
  redirect("/profile/edit?saved=1");
}

export async function deleteJobListing(formData: FormData) {
  const { supabase, user } = await requireUser();
  // `.eq("company_id", user.id)` is belt and braces: RLS already restricts deletes
  // to the owner's own rows.
  // `.select("id")` returns the deleted rows. RLS doesn't report an error when it blocks a
  // delete, it just deletes nothing, so an empty result is how we notice "not allowed"
  // (someone sending another company's listing id).
  const { data: deleted } = await supabase
    .from("job_listings")
    .delete()
    .eq("id", str(formData, "id"))
    .eq("company_id", user.id)
    .select("id");
  if (deleted && deleted.length > 0) {
    await logSecurityEvent({ type: "job_listing.deleted", actorId: user.id, subject: deleted[0].id });
  } else {
    await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "job_listings.delete" });
  }
  revalidatePath("/profile/edit");
}

// ---------- Company reviews (people) ----------
//
// Reviews are ANONYMOUS: the database never lets a user read `reviewer_id` (see
// migration 0009), and nothing public may point at who reviewed what (migration 0013).
// That shapes how these actions work:
//   - Writing a NEW review goes through ONE database function, create_my_company_review.
//     It checks that you are a person and that the job you picked is really yours and at
//     this company, then inserts the review, all in a single transaction. We deliberately
//     do NOT touch the person's work experience from here (an earlier version linked it
//     to the company first, and that public link revealed who had written each review).
//   - Reading, editing and deleting your OWN review also go through database functions
//     (RPCs), because a plain SELECT/UPDATE/DELETE would need access to reviewer_id.

// Sends the reviewer back to the review form with a short CODE (a key of REVIEW_ERRORS in src/lib/reviews.ts). The
// form page looks it up and shows the sentence as a toast; the address never carries the sentence itself.
function reviewError(handle: string, code: string): never {
  redirect(`/p/${handle}/review?error=${encodeURIComponent(code)}`);
}

export async function submitCompanyReview(formData: FormData) {
  const { supabase, user } = await requireUser();

  // Which company? The form sends its id. We never trust it blindly: look it up
  // ourselves and make sure it really is a company account. (Its handle is also what
  // we use to build every redirect below, instead of a handle sent from the browser.)
  const companyId = str(formData, "company_id");
  const { data: account } = await supabase
    .from("accounts")
    .select("id, handle, account_type")
    .eq("id", companyId)
    .maybeSingle();
  if (!account || account.account_type !== "company") redirect("/search");

  // Validate everything BEFORE touching the database (see src/lib/reviews.ts). The
  // database re-checks the same rules (CHECK constraints), as a second lock.
  const parsed = parseReviewForm((name) => formData.get(name));
  if (!parsed.ok) reviewError(account.handle, parsed.code);
  const { ratings, comments, headline, pros, cons } = parsed.value;

  // Has this person already reviewed this company? (One review each.) This reads
  // through the owner-only function, never the table.
  const { data: existing } = await supabase.rpc("get_my_company_review", { p_company_id: account.id });

  if (existing && existing.length > 0) {
    // EDIT: only ratings and text can change. The company and the work experience
    // are not parameters of the function, so they can't be altered here.
    const { error } = await supabase.rpc("update_my_company_review", {
      p_company_id: account.id,
      p_overall_rating: ratings.overall,
      p_culture_rating: ratings.culture,
      p_compensation_rating: ratings.compensation,
      p_work_life_balance_rating: ratings.work_life_balance,
      p_management_rating: ratings.management,
      p_career_growth_rating: ratings.career_growth,
      p_culture_comment: comments.culture,
      p_compensation_comment: comments.compensation,
      p_work_life_balance_comment: comments.work_life_balance,
      p_management_comment: comments.management,
      p_career_growth_comment: comments.career_growth,
      p_headline: headline,
      p_pros: pros,
      p_cons: cons,
    });
    if (error) reviewError(account.handle, "update_failed");
    // Logged WITHOUT the company (buildEventRecord drops any subject/details for review
    // events): "who reviewed which company" must not appear in the log either.
    await logSecurityEvent({ type: "review.updated", actorId: user.id });
  } else {
    // NEW review. The person picked one of their own jobs on the form; the database
    // function re-checks everything (that it really is THEIR job, and at THIS company,
    // by comparing names), so nothing the browser sends is trusted. An empty value means
    // the person didn't choose a job.
    const experienceId = str(formData, "work_experience_id");
    if (!experienceId) reviewError(account.handle, "choose_job");

    // One call, one transaction: either the whole review is saved or nothing changes.
    // The ratings are passed as plain numbers; the function's smallint parameters (and
    // the CHECK constraints behind them) enforce 1-5 again.
    const { error } = await supabase.rpc("create_my_company_review", {
      p_company_id: account.id,
      p_work_experience_id: experienceId,
      p_overall_rating: ratings.overall,
      p_culture_rating: ratings.culture,
      p_compensation_rating: ratings.compensation,
      p_work_life_balance_rating: ratings.work_life_balance,
      p_management_rating: ratings.management,
      p_career_growth_rating: ratings.career_growth,
      p_culture_comment: comments.culture,
      p_compensation_comment: comments.compensation,
      p_work_life_balance_comment: comments.work_life_balance,
      p_management_comment: comments.management,
      p_career_growth_comment: comments.career_growth,
      p_headline: headline,
      p_pros: pros,
      p_cons: cons,
    });
    if (error) {
      // The function raises specific error codes (see migration 0013); turn each into one of our
      // codes (src/lib/reviews.ts) instead of showing raw database text.
      const code =
        error.code === "23505"
          ? "already_reviewed"
          : error.code === "P0002" || error.code === "22P02"
            ? // P0002: not your job / not at this company. 22P02: the job id wasn't a valid id.
              "job_not_here"
            : error.code === "42501"
              ? "people_only"
              : "save_failed";
      // A refused review (not your job, not a person...) can be someone trying to post fake
      // reviews (audit F3). The subject is a fixed label, NOT the company.
      if (error.code === "P0002" || error.code === "42501") {
        await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "create_my_company_review", details: { code: error.code } });
      }
      reviewError(account.handle, code);
    }
    await logSecurityEvent({ type: "review.created", actorId: user.id });
  }

  revalidatePath(`/p/${account.handle}`);
  redirect(`/p/${account.handle}?reviewed=1#reviews`);
}

export async function deleteCompanyReview(formData: FormData) {
  const { supabase, user } = await requireUser();
  const companyId = str(formData, "company_id");
  const { data: account } = await supabase.from("accounts").select("handle").eq("id", companyId).maybeSingle();
  // The function only ever deletes the CALLER's own review of this company.
  const { error } = await supabase.rpc("delete_my_company_review", { p_company_id: companyId });
  // No company in the log (anonymity), only that this account deleted a review.
  if (!error) await logSecurityEvent({ type: "review.deleted", actorId: user.id });
  if (account) revalidatePath(`/p/${account.handle}`);
  redirect(account ? `/p/${account.handle}#reviews` : "/search");
}
