"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getIndustryImage, getPhoto, searchPhotos, trackDownload, type Photo } from "@/lib/unsplash";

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
    })
    .eq("account_id", user.id);
  // Fetch + cache this industry's photo now, so the first visitor to the public
  // profile doesn't have to wait on Unsplash. Does nothing if it's already cached.
  await getIndustryImage(industry);
  revalidatePath("/profile/edit");
  redirect("/profile/edit?saved=1");
}
