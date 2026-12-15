import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getIndustryImage } from "@/lib/unsplash";
import IndustryBanner from "../../_components/IndustryBanner";
import Avatar from "../../_components/Avatar";
import CompanyStock from "../../_components/CompanyStock";
import CompanyWikipedia from "../../_components/CompanyWikipedia";
import CompanyReviews from "../../_components/CompanyReviews";
import CompanyPerks from "../../_components/CompanyPerks";
import CompanyScore from "../../_components/CompanyScore";
import WatchButton from "../../_components/WatchButton";
import { describeStudy, describeYears } from "@/lib/education";

export default async function ProfilePage({ params, searchParams }: PageProps<"/p/[handle]">) {
  const { handle } = await params;
  // `reviewed` is added to the URL by the review form's Server Action after a save.
  // `error` / `notice` are fixed codes set by the watchlist Server Actions (see WatchButton).
  const { reviewed, error, notice } = await searchParams;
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
        {/* Marker for globals.css: this page uses the full width of the screen instead of the
            centred 72rem column. (An empty element: it draws nothing.) */}
        <div data-full-width hidden />
        <IndustryBanner photo={photo}>
          {/* Big round logo/photo on the left, name and handle beside it. */}
          <div className="flex flex-wrap items-center gap-6">
            <Avatar url={account.avatar_url} name={c?.name ?? account.display_name} size="lg" />
            <div>
              <h1 className="m-0 text-[clamp(3rem,9vw,7rem)]">{c?.name ?? account.display_name}</h1>
              <p className="label-mono m-0 mt-3 text-acid">Company / @{account.handle}</p>
              {/* Watch / Stop watching (only for a signed-in account that isn't this company). */}
              <WatchButton
                companyId={account.id}
                companyHandle={account.handle}
                error={typeof error === "string" ? error : undefined}
                notice={typeof notice === "string" ? notice : undefined}
              />
            </div>
          </div>
        </IndustryBanner>
        {/* Key facts as a row of labelled blocks. <dl> is the right HTML for label/value pairs; the
            `div` around each pair is allowed inside it and lets us style them as a unit. */}
        <dl className="my-8 flex flex-wrap gap-x-10 gap-y-5">
          {c?.industry && (<div><dt className="label-mono text-muted">Industry</dt><dd className="m-0 text-xl font-bold">{c.industry}</dd></div>)}
          {c?.size_range && (<div><dt className="label-mono text-muted">Size</dt><dd className="m-0 text-xl font-bold">{c.size_range}</dd></div>)}
          {c?.location && (<div><dt className="label-mono text-muted">Location</dt><dd className="m-0 text-xl font-bold">{c.location}</dd></div>)}
          {c?.website && (<div><dt className="label-mono text-muted">Website</dt><dd className="m-0 text-xl font-bold">{c.website}</dd></div>)}
        </dl>
        {c?.description && <p className="max-w-3xl text-xl leading-snug text-muted">{c.description}</p>}
        {/* The combined 0-100 score (reviews + stock trend + headline sentiment) with its breakdown. */}
        <CompanyScore companyId={account.id} ticker={c?.stock_ticker ?? null} />
        {/* Share price + recent headlines from CNBC, or a "not publicly traded" note.
            The card streams in on its own (it has a Suspense boundary inside), so a
            slow CNBC scrape never holds up the rest of this page. */}
        <CompanyStock ticker={c?.stock_ticker ?? null} companyName={c?.name ?? account.display_name} />
        {/* A short Wikipedia summary (fetched at most once a day). */}
        <CompanyWikipedia
          companyId={account.id}
          company={{ name: c?.name ?? account.display_name, website: c?.website ?? null, ticker: c?.stock_ticker ?? null }}
        />
        {/* Average ratings + the most recent anonymous reviews, and a "Write a review" button for people. */}
        <CompanyReviews
          companyId={account.id}
          companyHandle={account.handle}
          companyName={c?.name ?? account.display_name}
          justReviewed={reviewed === "1"}
        />
        {/* The company's own list of benefits and perks (nothing is drawn when it has none). */}
        <CompanyPerks companyId={account.id} companyName={c?.name ?? account.display_name} />
        {listings && listings.length > 0 && (
          <section aria-labelledby="open-heading" className="my-8">
            <h2 id="open-heading" className="section-heading">Open positions</h2>
            {/* Each job is a big clickable row; yellow on hover, like a track on a record sleeve. */}
            <ul className="m-0 list-none border-t-4 border-bone p-0">
              {listings.map((l) => (
                <li key={l.id} className="border-b-4 border-bone">
                  <Link
                    href={`/jobs/${l.id}`}
                    className="block px-2 py-5 font-display text-4xl uppercase leading-none text-bone no-underline transition hover:bg-acid hover:text-ink"
                  >
                    {l.title} <span aria-hidden>→</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </>
    );
  }

  // NOTE: never select people.is_job_seeking here — it is private to the owner.
  const [{ data: p }, { data: experiences }, { data: skills }, { data: prefs }, { data: resume }, { data: schools }] = await Promise.all([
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
    // The resume is PRIVATE: row level security (migration 0025) only returns a row to the person
    // it belongs to, so this is null for every other visitor, whatever profile they are looking at.
    // We need no "is this my profile?" check here: the database is the check.
    supabase.from("person_resumes").select("file_name").eq("person_id", account.id).maybeSingle(),
    // Education is public to signed-in users, like work experience (migration 0026). Open-ended entries
    // (no end year, still studying) first, then newest end year.
    supabase
      .from("education")
      .select("id, school_name, degree, field_of_study, start_year, end_year")
      .eq("person_id", account.id)
      .order("end_year", { ascending: false, nullsFirst: true })
      .order("start_year", { ascending: false, nullsFirst: false }),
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
            <h1 className="m-0 text-[clamp(3rem,9vw,7rem)]">{account.display_name}</h1>
            <p className="label-mono m-0 mt-3 text-acid">
              @{account.handle}
              {p?.headline && <> / {p.headline}</>}
              {p?.industry && <> / {p.industry}</>}
              {p?.location && <> / {p.location}</>}
            </p>
          </div>
        </div>
      </IndustryBanner>

      {p?.bio && (<><h2>About</h2><p className="max-w-3xl text-xl leading-snug text-muted">{p.bio}</p></>)}
      {p?.looking_for && (<><h2>Working toward</h2><p className="max-w-3xl text-xl leading-snug text-muted">{p.looking_for}</p></>)}

      {/* Only drawn for the owner (see the query above). Visitors never learn a resume exists. */}
      {resume && (
        <>
          <h2>Your resume</h2>
          <p className="text-muted">
            <a href="/resume" target="_blank" rel="noopener">{resume.file_name}</a>{" "}
            <span className="label-mono">Only you can see this</span>
          </p>
        </>
      )}

      <h2>Experience</h2>
      {experiences?.length ? (
        // Each job is a panel with the title in the display font and dates in the mono label style.
        <ul className="m-0 grid list-none gap-6 p-0 md:grid-cols-2">
          {experiences.map((e) => (
            <li key={e.id} className="panel p-5">
              <p className="m-0 font-display text-3xl uppercase leading-none">{e.title}</p>
              <p className="label-mono mb-0 mt-2 text-muted">
                {e.company_name} / {e.start_date} – {e.end_date ?? "present"}
              </p>
              {e.description && <p className="mb-0 mt-3 text-muted">{e.description}</p>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted">None listed.</p>
      )}

      {/* Education: only drawn when the person has entries (an empty "None listed" would just be noise). */}
      {schools && schools.length > 0 && (
        <>
          <h2>Education</h2>
          <ul className="m-0 grid list-none gap-6 p-0 md:grid-cols-2">
            {schools.map((e) => (
              <li key={e.id} className="panel p-5">
                <p className="m-0 font-display text-3xl uppercase leading-none">{e.school_name}</p>
                {/* Degree and field on one line, then the years, in the mono label style like experience dates. */}
                {describeStudy(e) && <p className="mb-0 mt-2 text-muted">{describeStudy(e)}</p>}
                {describeYears(e) && <p className="label-mono mb-0 mt-2 text-muted">{describeYears(e)}</p>}
              </li>
            ))}
          </ul>
        </>
      )}

      <h2>Skills</h2>
      {skills?.length ? (
        <ul className="m-0 flex list-none flex-wrap gap-2.5 p-0">
          {skills.map((s) => {
            const sk = s.skills as unknown as { id: string; name: string } | null;
            return sk && <li key={sk.id} className="chip chip-on">{sk.name}</li>;
          })}
        </ul>
      ) : (
        <p className="text-muted">None listed.</p>
      )}

      <h2>Work preferences</h2>
      {/* Likes are solid yellow chips with a "+", dislikes dashed outlines with a "−": a symbol as well
          as a style, so the difference never depends on colour alone. */}
      <h3 className="label-mono mb-3 mt-0 text-base text-muted">Likes</h3>
      <ul className="m-0 mb-6 flex list-none flex-wrap gap-2.5 p-0">
        {likes.map((x) => <li key={x.id} className="chip chip-on">+ {x.label}</li>)}
      </ul>
      <h3 className="label-mono mb-3 mt-0 text-base text-muted">Dislikes</h3>
      <ul className="m-0 flex list-none flex-wrap gap-2.5 p-0">
        {dislikes.map((x) => <li key={x.id} className="chip chip-off">− {x.label}</li>)}
      </ul>
    </>
  );
}
