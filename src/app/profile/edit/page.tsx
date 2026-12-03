import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import {
  addExperience,
  addPreference,
  addSkill,
  deleteExperience,
  deletePreference,
  removeSkill,
  saveCompanyProfile,
  savePersonProfile,
} from "../../actions";
import IndustryPhotoPicker from "../../_components/IndustryPhotoPicker";
import { INDUSTRIES } from "@/lib/industries";

export default async function EditProfilePage({ searchParams }: PageProps<"/profile/edit">) {
  const { saved } = await searchParams;
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  const uid = auth.user.id;

  const { data: account } = await supabase
    .from("accounts")
    .select("account_type, display_name")
    .eq("id", uid)
    .single();
  if (!account) redirect("/login");

  const savedMsg = saved ? <p role="status">Saved.</p> : null;

  if (account.account_type === "company") {
    const { data: c } = await supabase
      .from("companies")
      .select("name, industry, size_range, website, description, location")
      .eq("account_id", uid)
      .single();
    return (
      <>
        <h1>Edit company profile</h1>
        {savedMsg}
        <form action={saveCompanyProfile}>
          <p><label>Name <input name="name" defaultValue={c?.name ?? ""} required /></label></p>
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
          <p><label>Location <input name="location" defaultValue={c?.location ?? ""} /></label></p>
          <p><label>Website <input name="website" defaultValue={c?.website ?? ""} /></label></p>
          <p><label>Description <br /><textarea name="description" defaultValue={c?.description ?? ""} rows={5} cols={50} /></label></p>
          <button type="submit">Save</button>
        </form>
      </>
    );
  }

  const [{ data: p }, { data: seeking }, { data: experiences }, { data: skills }, { data: prefs }] =
    await Promise.all([
      supabase
        .from("people")
        .select("headline, bio, looking_for, location, industry, bg_photo_id, bg_image_url, bg_photographer_name, bg_photographer_url, bg_photo_page_url")
        .eq("account_id", uid)
        .single(),
      supabase.rpc("get_my_job_seeking"), // owner-only
      supabase
        .from("work_experiences")
        .select("id, company_name, title, start_date, end_date")
        .eq("person_id", uid)
        .order("start_date", { ascending: false }),
      supabase.from("person_skills").select("skills(id, name)").eq("person_id", uid),
      supabase.from("work_preferences").select("id, kind, label").eq("person_id", uid),
    ]);

  return (
    <>
      <h1>Edit profile</h1>
      {savedMsg}

      <form action={savePersonProfile}>
        <p><label>Name <input name="display_name" defaultValue={account.display_name} required /></label></p>
        <p><label>Headline <input name="headline" defaultValue={p?.headline ?? ""} /></label></p>
        <p><label>Location <input name="location" defaultValue={p?.location ?? ""} /></label></p>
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
        <button type="submit">Save</button>
      </form>

      <h2>Experience</h2>
      <ul>
        {experiences?.map((e) => (
          <li key={e.id}>
            {e.title} at {e.company_name} ({e.start_date} – {e.end_date ?? "present"})
            <form action={deleteExperience} style={{ display: "inline" }}>
              <input type="hidden" name="id" value={e.id} /> <button type="submit">Remove</button>
            </form>
          </li>
        ))}
      </ul>
      <form action={addExperience}>
        <p><label>Title <input name="title" required /></label></p>
        <p><label>Company <input name="company_name" required /></label></p>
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
        <p><label>Start <input name="start_date" type="date" required /></label></p>
        <p><label>End (blank = current) <input name="end_date" type="date" /></label></p>
        <p><label>Description <br /><textarea name="description" rows={3} cols={50} /></label></p>
        <button type="submit">Add experience</button>
      </form>

      <h2>Skills</h2>
      <ul>
        {skills?.map((s) => {
          const sk = s.skills as unknown as { id: string; name: string } | null;
          return (
            sk && (
              <li key={sk.id}>
                {sk.name}
                <form action={removeSkill} style={{ display: "inline" }}>
                  <input type="hidden" name="skill_id" value={sk.id} /> <button type="submit">Remove</button>
                </form>
              </li>
            )
          );
        })}
      </ul>
      <form action={addSkill}>
        <input name="name" placeholder="Add a skill" required /> <button type="submit">Add</button>
      </form>

      <h2>Work preferences</h2>
      <ul>
        {prefs?.map((x) => (
          <li key={x.id}>
            {x.kind === "like" ? "Likes" : "Dislikes"}: {x.label}
            <form action={deletePreference} style={{ display: "inline" }}>
              <input type="hidden" name="id" value={x.id} /> <button type="submit">Remove</button>
            </form>
          </li>
        ))}
      </ul>
      <form action={addPreference}>
        <select name="kind" defaultValue="like">
          <option value="like">I like</option>
          <option value="dislike">I dislike</option>
        </select>{" "}
        <input name="label" placeholder="e.g. remote work, big meetings" required />{" "}
        <button type="submit">Add</button>
      </form>
    </>
  );
}
