import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import Link from "next/link";
import {
  addExperience,
  addJobListing,
  addPreference,
  addSkill,
  deleteExperience,
  deleteJobListing,
  deletePreference,
  removeAvatar,
  removeSkill,
  saveCompanyProfile,
  savePersonProfile,
  uploadAvatar,
} from "../../actions";
import Avatar from "../../_components/Avatar";
import AvatarFileInput from "../../_components/AvatarFileInput";
import IndustryPhotoPicker from "../../_components/IndustryPhotoPicker";
import { INDUSTRIES } from "@/lib/industries";

export default async function EditProfilePage({ searchParams }: PageProps<"/profile/edit">) {
  // `error` is set by the avatar Server Actions when an upload is rejected.
  // `listing_error` is set by the job-posting Server Action when a posting is rejected.
  // `ticker_error` is set by saveCompanyProfile when the stock ticker isn't valid.
  const { saved, error, listing_error: listingError, ticker_error: tickerError, fec_error: fecError } = await searchParams;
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
        <small>JPG, PNG or WebP, up to 2 MB.</small>
      </form>
      {/* Only offer "Remove" when there is a photo to remove. */}
      {account.avatar_url && (
        <form action={removeAvatar}>
          <button type="submit">Remove photo</button>
        </form>
      )}
    </section>
  );

  if (account.account_type === "company") {
    const [{ data: c }, { data: listings }] = await Promise.all([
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
    ]);
    // The FEC links, read separately: if migration 0011 isn't applied these columns don't
    // exist, and putting them in the select above would break the whole form.
    const { data: fec } = await supabase
      .from("companies")
      .select("fec_committee_ids, donation_employer_names")
      .eq("account_id", uid)
      .maybeSingle();
    return (
      <>
        <h1>Edit company profile</h1>
        {savedMsg}
        {photoSection}
        <h2>Company details</h2>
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
          {/* Optional links to US campaign-finance records (FEC). When set, the profile shows
              the company PAC's totals and employees' donations, refreshed at most weekly
              (src/lib/political-snapshot.ts). Both are re-checked on the server; see
              parseCommitteeIds / parseEmployerNames in src/lib/fec.ts. */}
          <p>
            <label>
              FEC committee id(s) (optional){" "}
              <input
                name="fec_committee_ids"
                defaultValue={((fec?.fec_committee_ids as string[] | null) ?? []).join(", ")}
                placeholder="e.g. C00227546"
              />
            </label>
            <br />
            <small>
              Does your company run a political action committee (PAC)? Find its id (a C and 8 digits) by searching
              your company name at fec.gov/data/committees. Separate several with commas.
            </small>
          </p>
          <p>
            <label>
              Employer names on donations (optional) <br />
              <textarea
                name="donation_employer_names"
                defaultValue={((fec?.donation_employer_names as string[] | null) ?? []).join("\n")}
                rows={3}
                cols={30}
                placeholder={"e.g.\nMICROSOFT\nMICROSOFT CORPORATION"}
              />
            </label>
            <br />
            <small>
              One spelling per line (up to 5). Donors type their employer by hand, so we add up donations from
              people who wrote exactly these names. Leave blank to skip.
            </small>
            {typeof fecError === "string" && <><br /><span role="alert">{fecError}</span></>}
          </p>
          <p><label>Description <br /><textarea name="description" defaultValue={c?.description ?? ""} rows={5} cols={50} /></label></p>
          <button type="submit">Save</button>
        </form>

        {/* Job postings the company lists on NotLinkedIn. Each one has a page that shows
            the company its top candidate matches (see src/app/jobs/[id]/page.tsx). */}
        <h2>Job postings</h2>
        {typeof listingError === "string" && <p role="alert">{listingError}</p>}
        {listings?.length ? (
          <ul>
            {listings.map((l) => (
              <li key={l.id}>
                <Link href={`/jobs/${l.id}`}>{l.title}</Link> (see top matches)
                <form action={deleteJobListing} style={{ display: "inline" }}>
                  <input type="hidden" name="id" value={l.id} /> <button type="submit">Remove</button>
                </form>
              </li>
            ))}
          </ul>
        ) : (
          <p>No postings yet.</p>
        )}
        <form action={addJobListing}>
          <p><label>Job title <input name="title" maxLength={120} required /></label></p>
          <p>
            <label>
              Description <br />
              <textarea name="description" rows={8} cols={60} maxLength={10000} required />
            </label>
            <br />
            <small>
              We match candidates by the skills named in your description. Name specific skills, and put
              must-haves under a &ldquo;Requirements&rdquo; heading and extras under &ldquo;Nice to have&rdquo;.
            </small>
          </p>
          <button type="submit">Post job</button>
        </form>
      </>
    );
  }

  const [{ data: p }, { data: seeking }, { data: openToMatches }, { data: experiences }, { data: skills }, { data: prefs }] =
    await Promise.all([
      supabase
        .from("people")
        .select("headline, bio, looking_for, location, industry, bg_photo_id, bg_image_url, bg_photographer_name, bg_photographer_url, bg_photo_page_url")
        .eq("account_id", uid)
        .single(),
      supabase.rpc("get_my_job_seeking"), // owner-only
      supabase.rpc("get_my_open_to_matches"), // owner-only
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
      {photoSection}

      <h2>About you</h2>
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
