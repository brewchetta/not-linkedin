"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { AVATAR_TYPES, MAX_AVATAR_BYTES } from "@/lib/avatar";
import { getIndustryImage, getPhoto, searchPhotos, trackDownload, type Photo } from "@/lib/unsplash";
import { normalizeTicker } from "@/lib/cnbc";
import { parseCommitteeIds, parseEmployerNames } from "@/lib/fec";
import { parseReviewForm, sameCompanyName } from "@/lib/reviews";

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

export async function signUp(formData: FormData) {
  const supabase = await createClient();
  const handle = str(formData, "handle").toLowerCase();
  const { error } = await supabase.auth.signUp({
    email: str(formData, "email"),
    password: str(formData, "password"),
    options: {
      data: {
        account_type: str(formData, "account_type") === "company" ? "company" : "person",
        handle,
        display_name: str(formData, "display_name"),
      },
    },
  });
  if (error) redirect(`/signup?error=${encodeURIComponent(error.message)}`);
  redirect("/profile/edit");
}

export async function signIn(formData: FormData) {
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({
    email: str(formData, "email"),
    password: str(formData, "password"),
  });
  if (error) redirect(`/login?error=${encodeURIComponent(error.message)}`);
  redirect("/");
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}

// ---------- Profile photo (people AND companies) ----------
//
// Both account types keep their picture in `accounts.avatar_url`, so these two
// Server Actions serve everyone. The file itself lives in the Supabase Storage
// bucket "avatars" (created in migration 0004).

// The size limit and allowed image types live in src/lib/avatar.ts so the browser's
// file picker (AvatarFileInput) uses exactly the same rules as this server check.

// Sends the user back to the edit page with a message in the URL to show.
function avatarError(message: string): never {
  redirect(`/profile/edit?error=${encodeURIComponent(message)}`);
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
  if (!admin) avatarError("Photo uploads aren't configured on this server.");

  // Anything in FormData is untrusted: it might be missing, or not a file at all.
  const file = formData.get("avatar");
  if (!(file instanceof File) || file.size === 0) avatarError("Please choose a photo to upload.");
  const ext = AVATAR_TYPES[file.type];
  if (!ext) avatarError("Photos must be JPG, PNG or WebP images.");
  if (file.size > MAX_AVATAR_BYTES) avatarError("That photo is too big. The limit is 2 MB.");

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
  if (uploadError) avatarError("Sorry, the upload failed. Please try again.");

  // The public URL is built from the project URL + bucket + path; no network call.
  const { data: urlData } = supabase.storage.from("avatars").getPublicUrl(path);
  const { error: saveError } = await admin!.from("accounts").update({ avatar_url: urlData.publicUrl }).eq("id", user.id);
  if (saveError) {
    // Don't leave an orphan file behind that no profile points at.
    await supabase.storage.from("avatars").remove([path]);
    avatarError("Sorry, we couldn't save your photo. Please try again.");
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
  if (!admin) avatarError("Photo uploads aren't configured on this server.");

  // Clear the profile first so nothing points at a file we're about to delete.
  await admin!.from("accounts").update({ avatar_url: null }).eq("id", user.id);
  await deleteOldAvatars(supabase, user.id);

  revalidatePath("/", "layout");
  redirect("/profile/edit?saved=1");
}

// ---------- Profile (person) ----------

// Called from the photo picker (a Client Component) when a person clicks
// "Find photos". It's a Server Action so the secret Unsplash key never reaches
// the browser. We require a signed-in user so strangers can't burn through our
// small hourly Unsplash quota.
export async function searchIndustryPhotos(industry: string): Promise<Photo[]> {
  await requireUser();
  return searchPhotos(industry, 6);
}

export async function savePersonProfile(formData: FormData) {
  const { supabase, user } = await requireUser();
  const industry = opt(formData, "industry");
  // The picker submits the Unsplash photo id the person chose ("" = no photo).
  const photoId = str(formData, "bg_photo_id");

  await supabase.from("accounts").update({ display_name: str(formData, "display_name") }).eq("id", user.id);
  await supabase
    .from("people")
    .update({
      headline: opt(formData, "headline"),
      bio: opt(formData, "bio"),
      looking_for: opt(formData, "looking_for"),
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
      // A new photo: look it up by id (never trust a URL sent from the browser).
      const photo = await getPhoto(photoId);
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
  revalidatePath("/profile/edit");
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
  const industry = opt(formData, "industry");
  // Stock ticker is optional: blank means "not publicly traded" (stored as null).
  // Anything else is cleaned up (" xel " -> "XEL") and checked by normalizeTicker(),
  // which uses the same rule as the database's CHECK constraint (migration 0008).
  // We check BEFORE saving anything, so a typo doesn't half-save the form, and the
  // company sees a readable message instead of a raw database error.
  const tickerInput = str(formData, "stock_ticker");
  const stockTicker = tickerInput ? normalizeTicker(tickerInput) : null;
  if (tickerInput && !stockTicker) {
    redirect(
      `/profile/edit?ticker_error=${encodeURIComponent(
        "That doesn't look like a stock ticker. Use 1-12 letters or digits, e.g. XEL or BRK.A.",
      )}`,
    );
  }
  // The FEC links (migration 0011) are optional too. Both are checked BEFORE saving, for the
  // same reason as the ticker: a typo shouldn't half-save the form, and the company
  // should see a readable message instead of a raw database CHECK error.
  const committees = parseCommitteeIds(str(formData, "fec_committee_ids"));
  const employers = parseEmployerNames(str(formData, "donation_employer_names"));
  // redirect() never returns, so after these two lines TypeScript knows both parses succeeded.
  if (!committees.ok) redirect(`/profile/edit?fec_error=${encodeURIComponent(committees.error)}`);
  if (!employers.ok) redirect(`/profile/edit?fec_error=${encodeURIComponent(employers.error)}`);
  await supabase.from("accounts").update({ display_name: name }).eq("id", user.id);
  await supabase
    .from("companies")
    .update({
      name,
      industry,
      size_range: opt(formData, "size_range"),
      website: opt(formData, "website"),
      description: opt(formData, "description"),
      location: opt(formData, "location"),
      stock_ticker: stockTicker,
    })
    .eq("account_id", user.id);
  // Saved in a SEPARATE update so that a database without migration 0011 (no such columns
  // yet) only loses this one step instead of failing the whole profile save above.
  // RLS still limits this to the company's own row.
  await supabase
    .from("companies")
    .update({
      fec_committee_ids: committees.values,
      donation_employer_names: employers.values,
    })
    .eq("account_id", user.id);
  // Fetch + cache this industry's photo now, so the first visitor to the public
  // profile doesn't have to wait on Unsplash. Does nothing if it's already cached.
  await getIndustryImage(industry);
  revalidatePath("/profile/edit");
  redirect("/profile/edit?saved=1");
}

// ---------- Job listings (company) ----------

// Limits for a listing. They match the CHECK constraints in migration 0006, so the
// person gets a friendly message here instead of a raw database error.
const MAX_LISTING_TITLE = 120;
const MAX_LISTING_DESCRIPTION = 10000;

// Sends the company back to the edit page with a message about their listing.
// (A separate URL parameter from `error`, which belongs to the photo section.)
function listingError(message: string): never {
  redirect(`/profile/edit?listing_error=${encodeURIComponent(message)}`);
}

export async function addJobListing(formData: FormData) {
  // Why a Server Action: the checks below run on the server, where they can't be
  // skipped. The database then enforces the same rules again (RLS + CHECKs) as a
  // second lock, because anyone can call the Supabase API without using our form.
  const { supabase, user } = await requireUser();
  const title = str(formData, "title");
  const description = str(formData, "description");
  if (!title || !description) listingError("A job posting needs a title and a description.");
  if (title.length > MAX_LISTING_TITLE) listingError(`The title can be at most ${MAX_LISTING_TITLE} characters.`);
  if (description.length > MAX_LISTING_DESCRIPTION) {
    listingError(`The description can be at most ${MAX_LISTING_DESCRIPTION.toLocaleString("en-US")} characters.`);
  }

  // company_id must be the signed-in user. RLS only allows that, and the foreign key
  // to `companies` means a person account can't create a listing at all.
  const { error } = await supabase.from("job_listings").insert({ company_id: user.id, title, description });
  if (error) listingError("Only company accounts can post jobs.");
  revalidatePath("/profile/edit");
  redirect("/profile/edit?saved=1");
}

export async function deleteJobListing(formData: FormData) {
  const { supabase, user } = await requireUser();
  // `.eq("company_id", user.id)` is belt and braces: RLS already restricts deletes
  // to the owner's own rows.
  await supabase.from("job_listings").delete().eq("id", str(formData, "id")).eq("company_id", user.id);
  revalidatePath("/profile/edit");
}

// ---------- Company reviews (people) ----------
//
// Reviews are ANONYMOUS: the database never lets a user read `reviewer_id` (see
// migration 0009). That shapes how these actions work:
//   - Writing a NEW review is a normal INSERT. The insert policy in the database
//     checks that you are the reviewer and that the work experience you point at
//     is really yours and at this company.
//   - Reading, editing and deleting your OWN review go through database functions
//     (RPCs), because a plain SELECT/UPDATE/DELETE would need access to reviewer_id.

// Sends the reviewer back to the review form with a message to show.
function reviewError(handle: string, message: string): never {
  redirect(`/p/${handle}/review?error=${encodeURIComponent(message)}`);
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
  const { data: company } = await supabase.from("companies").select("name").eq("account_id", account.id).single();

  // Validate everything BEFORE touching the database (see src/lib/reviews.ts). The
  // database re-checks the same rules (CHECK constraints), as a second lock.
  const parsed = parseReviewForm((name) => formData.get(name));
  if (!parsed.ok) reviewError(account.handle, parsed.error);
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
    if (error) reviewError(account.handle, "Sorry, we couldn't save your changes. Please try again.");
  } else {
    // NEW review. It must point at one of the person's OWN work experiences at this company.
    // Experiences are readable by everyone, so we filter by person_id ourselves to make
    // sure it is one of the caller's own.
    const { data: exp } = await supabase
      .from("work_experiences")
      .select("id, company_id, company_name")
      .eq("id", str(formData, "work_experience_id"))
      .eq("person_id", user.id)
      .maybeSingle();
    if (!exp) reviewError(account.handle, "Please choose the job you held at this company.");

    // Experiences typed in on the profile page only have a company NAME, not a link to
    // the company's account. If the name matches this company, link it now, so the
    // database can verify "this person worked here" when we insert the review.
    // (Self-reported, like the experience itself; see the caveat in migration 0009.)
    if (exp.company_id !== account.id) {
      const matches = exp.company_id === null && sameCompanyName(exp.company_name, company?.name ?? "");
      if (!matches) reviewError(account.handle, "That job isn't listed at this company.");
      const { error: linkError } = await supabase
        .from("work_experiences")
        .update({ company_id: account.id })
        .eq("id", exp.id)
        .eq("person_id", user.id);
      if (linkError) reviewError(account.handle, "Sorry, we couldn't link that job to the company.");
    }

    // The insert policy re-checks that reviewer_id is us and the experience is ours and
    // at this company. Person accounts only: `reviewer_id` references `people`, so a
    // company account fails here.
    const { error } = await supabase.from("company_reviews").insert({
      company_id: account.id,
      reviewer_id: user.id,
      work_experience_id: exp.id,
      overall_rating: ratings.overall,
      culture_rating: ratings.culture,
      compensation_rating: ratings.compensation,
      work_life_balance_rating: ratings.work_life_balance,
      management_rating: ratings.management,
      career_growth_rating: ratings.career_growth,
      culture_comment: comments.culture,
      compensation_comment: comments.compensation,
      work_life_balance_comment: comments.work_life_balance,
      management_comment: comments.management,
      career_growth_comment: comments.career_growth,
      headline,
      pros,
      cons,
    });
    if (error) {
      reviewError(
        account.handle,
        error.code === "23505"
          ? "You've already reviewed this company."
          : "Sorry, we couldn't save your review. Only people who have worked at the company can review it.",
      );
    }
  }

  revalidatePath(`/p/${account.handle}`);
  redirect(`/p/${account.handle}?reviewed=1#reviews`);
}

export async function deleteCompanyReview(formData: FormData) {
  const { supabase } = await requireUser();
  const companyId = str(formData, "company_id");
  const { data: account } = await supabase.from("accounts").select("handle").eq("id", companyId).maybeSingle();
  // The function only ever deletes the CALLER's own review of this company.
  await supabase.rpc("delete_my_company_review", { p_company_id: companyId });
  if (account) revalidatePath(`/p/${account.handle}`);
  redirect(account ? `/p/${account.handle}#reviews` : "/search");
}
