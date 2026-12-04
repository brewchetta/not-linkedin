import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getIndustryImage } from "@/lib/unsplash";
import IndustryBanner from "../../_components/IndustryBanner";
import Avatar from "../../_components/Avatar";
import CompanyStock from "../../_components/CompanyStock";
import CompanyReviews from "../../_components/CompanyReviews";
import CompanyScore from "../../_components/CompanyScore";
import CompanyPolitics from "../../_components/CompanyPolitics";
import { type PoliticalMapping } from "@/lib/fec";

export default async function ProfilePage({ params, searchParams }: PageProps<"/p/[handle]">) {
  const { handle } = await params;
  // `reviewed` is added to the URL by the review form's Server Action after a save.
  const { reviewed } = await searchParams;
  const supabase = await createClient();

  const { data: account } = await supabase
    .from("accounts")
    // avatar_url: public URL of the uploaded profile photo (null if none).
    .select("id, account_type, handle, display_name, avatar_url")
    .eq("handle", handle.toLowerCase())
    .maybeSingle();
  if (!account) notFound();

  if (account.account_type === "company") {
    const { data: c } = await supabase
      .from("companies")
      // stock_ticker: e.g. "XEL", or null when the company isn't publicly traded.
      .select("name, industry, size_range, website, description, location, stock_ticker")
      .eq("account_id", account.id)
      .single();
    // The FEC records the company linked (its PAC ids and employer spellings). Read in a
    // SEPARATE query from the details above on purpose: if migration 0011 hasn't been
    // applied yet these columns don't exist, and putting them in the main select would
    // make that whole query fail and blank the rest of the profile. Here a failure just
    // means "nothing linked" and the card shows its empty state.
    const { data: fec } = await supabase
      .from("companies")
      .select("fec_committee_ids, donation_employer_names")
      .eq("account_id", account.id)
      .maybeSingle();
    const politicalMapping: PoliticalMapping = {
      committeeIds: (fec?.fec_committee_ids as string[] | null) ?? [],
      employerNames: (fec?.donation_employer_names as string[] | null) ?? [],
    };
    // Companies don't pick a photo: it comes from their industry text, cached
    // in our database after the first Unsplash lookup (see getIndustryImage).
    const photo = await getIndustryImage(c?.industry);
    // The jobs this company has posted on NotLinkedIn, newest first.
    const { data: listings } = await supabase
      .from("job_listings")
      .select("id, title")
      .eq("company_id", account.id)
      .order("created_at", { ascending: false });
    return (
      <>
        <IndustryBanner photo={photo}>
          {/* Big round logo/photo on the left, name and handle beside it. */}
          <div className="flex flex-wrap items-center gap-6">
            <Avatar url={account.avatar_url} name={c?.name ?? account.display_name} size="lg" />
            <div>
              <h1>{c?.name ?? account.display_name}</h1>
              <p>Company · @{account.handle}</p>
            </div>
          </div>
        </IndustryBanner>
        <dl>
          {c?.industry && (<><dt>Industry</dt><dd>{c.industry}</dd></>)}
          {c?.size_range && (<><dt>Size</dt><dd>{c.size_range}</dd></>)}
          {c?.location && (<><dt>Location</dt><dd>{c.location}</dd></>)}
          {c?.website && (<><dt>Website</dt><dd>{c.website}</dd></>)}
        </dl>
        {c?.description && <p>{c.description}</p>}
        {/* The combined 0-100 score (reviews + stock trend + headline sentiment) with its breakdown. */}
        <CompanyScore companyId={account.id} ticker={c?.stock_ticker ?? null} />
        {/* Share price + recent headlines from CNBC, or a "not publicly traded" note.
            The card streams in on its own (it has a Suspense boundary inside), so a
            slow CNBC scrape never holds up the rest of this page. */}
        <CompanyStock ticker={c?.stock_ticker ?? null} companyName={c?.name ?? account.display_name} />
        {/* Campaign-finance summary from the FEC (company PAC + employee donations). Streams in
            on its own, like the stock card, and calls the FEC at most once a week. */}
        <CompanyPolitics
          companyId={account.id}
          companyName={c?.name ?? account.display_name}
          mapping={politicalMapping}
        />
        {/* Average ratings + the most recent anonymous reviews, and a "Write a review" button for people. */}
        <CompanyReviews
          companyId={account.id}
          companyHandle={account.handle}
          companyName={c?.name ?? account.display_name}
          justReviewed={reviewed === "1"}
        />
        {listings && listings.length > 0 && (
          <>
            <h2>Open positions</h2>
            <ul>
              {listings.map((l) => (
                <li key={l.id}><Link href={`/jobs/${l.id}`}>{l.title}</Link></li>
              ))}
            </ul>
          </>
        )}
      </>
    );
  }

  // NOTE: never select people.is_job_seeking here — it is private to the owner.
  const [{ data: p }, { data: experiences }, { data: skills }, { data: prefs }] = await Promise.all([
    supabase
      .from("people")
      .select("headline, bio, looking_for, location, industry, bg_image_url, bg_photographer_name, bg_photographer_url, bg_photo_page_url")
      .eq("account_id", account.id)
      .single(),
    supabase
      .from("work_experiences")
      .select("id, company_name, title, employment_type, start_date, end_date, description")
      .eq("person_id", account.id)
      .order("start_date", { ascending: false }),
    supabase.from("person_skills").select("skills(id, name)").eq("person_id", account.id),
    supabase.from("work_preferences").select("id, kind, label").eq("person_id", account.id),
  ]);

  const likes = prefs?.filter((x) => x.kind === "like") ?? [];
  const dislikes = prefs?.filter((x) => x.kind === "dislike") ?? [];

  return (
    <>
      {/* A person's photo is the one they picked, saved on their own row. */}
      <IndustryBanner
        photo={
          p?.bg_image_url
            ? {
                imageUrl: p.bg_image_url,
                photographerName: p.bg_photographer_name ?? "Unknown",
                photographerUrl: p.bg_photographer_url ?? "https://unsplash.com",
                photoPageUrl: p.bg_photo_page_url ?? "https://unsplash.com",
              }
            : null
        }
      >
        {/* Same layout as the company banner: round photo, then the text. */}
        <div className="flex flex-wrap items-center gap-6">
          <Avatar url={account.avatar_url} name={account.display_name} size="lg" />
          <div>
            <h1>{account.display_name}</h1>
            <p>
              @{account.handle}
              {p?.headline && <> · {p.headline}</>}
              {p?.industry && <> · {p.industry}</>}
              {p?.location && <> · {p.location}</>}
            </p>
          </div>
        </div>
      </IndustryBanner>

      {p?.bio && (<><h2>About</h2><p>{p.bio}</p></>)}
      {p?.looking_for && (<><h2>Working toward</h2><p>{p.looking_for}</p></>)}

      <h2>Experience</h2>
      {experiences?.length ? (
        <ul>
          {experiences.map((e) => (
            <li key={e.id}>
              <strong>{e.title}</strong> at {e.company_name} ({e.start_date} – {e.end_date ?? "present"})
              {e.description && <p>{e.description}</p>}
            </li>
          ))}
        </ul>
      ) : (
        <p>None listed.</p>
      )}

      <h2>Skills</h2>
      {skills?.length ? (
        <ul>
          {skills.map((s) => {
            const sk = s.skills as unknown as { id: string; name: string } | null;
            return sk && <li key={sk.id}>{sk.name}</li>;
          })}
        </ul>
      ) : (
        <p>None listed.</p>
      )}

      <h2>Work preferences</h2>
      <h3>Likes</h3>
      <ul>{likes.map((x) => <li key={x.id}>{x.label}</li>)}</ul>
      <h3>Dislikes</h3>
      <ul>{dislikes.map((x) => <li key={x.id}>{x.label}</li>)}</ul>
    </>
  );
}
