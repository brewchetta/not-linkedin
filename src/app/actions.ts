"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";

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

export async function savePersonProfile(formData: FormData) {
  const { supabase, user } = await requireUser();
  await supabase.from("accounts").update({ display_name: str(formData, "display_name") }).eq("id", user.id);
  await supabase
    .from("people")
    .update({
      headline: opt(formData, "headline"),
      bio: opt(formData, "bio"),
      looking_for: opt(formData, "looking_for"),
      location: opt(formData, "location"),
    })
    .eq("account_id", user.id);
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
  await supabase.from("accounts").update({ display_name: name }).eq("id", user.id);
  await supabase
    .from("companies")
    .update({
      name,
      industry: opt(formData, "industry"),
      size_range: opt(formData, "size_range"),
      website: opt(formData, "website"),
      description: opt(formData, "description"),
      location: opt(formData, "location"),
    })
    .eq("account_id", user.id);
  revalidatePath("/profile/edit");
  redirect("/profile/edit?saved=1");
}
