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
import CompanySocialLinks from "../../_components/CompanySocialLinks";
import WatchButton from "../../_components/WatchButton";
import { describeStudy, describeYears } from "@/lib/education";
import RichText from "../../_components/RichText";
import { PROFILE_PARSE } from "@/lib/profile-text";

// The two profile texts are formatted (bold, italic, lists, links; src/lib/profile-text.ts) and drawn by
// the shared safe renderer, which never reads HTML from the text. The section is centred, so a list is
// shrunk to its own width and centred as a block (`inline-block`), with its items still left-aligned:
// centred bullet lines are hard to read. Written out in full because Tailwind only sees whole strings.
const PROFILE_TEXT_CLASS =
  "mx-auto max-w-[800px] text-[19px] leading-[30px] [&_ol]:inline-block [&_ol]:text-left [&_ul]:inline-block [&_ul]:text-left";
import WorkboardSection from "./WorkboardSection";

// Classes for the company facts under the banner (Industry, Size, Location, Website): a row with the name left and
// the value right on phones, a small stacked block from `sm` up. Shared so the four facts always match.
const FACT_ROW = "flex items-baseline justify-between gap-4 border-b border-line/20 pb-3 sm:block sm:border-0 sm:pb-0";
const FACT_VALUE = "m-0 min-w-0 break-words text-right text-xl font-bold sm:text-left";

// The two-column card grids on a person's profile (Experience, Education). The headings above them are centred,
// so a card left alone in the last row (an odd number of cards) is centred too instead of hanging on the left
// (owner, Dec 23 2026). `last-child:nth-child(odd)` finds that lone card; it then spans both columns but keeps
// the width of ONE card (half the row minus half of the 1.5rem gap) and sits in the middle. Phones show one
// column, so this only applies from `md` up.
const CARD_GRID =
  "m-0 grid list-none gap-6 p-0 md:grid-cols-2 md:[&>li:last-child:nth-child(odd)]:col-span-2 md:[&>li:last-child:nth-child(odd)]:w-[calc(50%-0.75rem)] md:[&>li:last-child:nth-child(odd)]:justify-self-center";

// The tab title is the profile's display name (WCAG 2.4.2), so many open profile tabs can be told apart.
// Only the display name is read, which every signed-in visitor can already see on the page.
export async function generateMetadata({ params }: PageProps<"/p/[handle]">) {
  const { handle } = await params;
  const supabase = await createClient();
  const { data } = await supabase.from("accounts").select("display_name").eq("handle", handle.toLowerCase()).maybeSingle();
  return { title: data?.display_name ?? "Profile" };
}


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

  // Is the visitor looking at their OWN profile? Only then do we draw the "Edit profile" button under the
  // name. This only decides what to SHOW: /profile/edit and every save action check the session themselves
  // (and row level security stops writes to someone else's rows), so the button is never the protection.
  const { data: viewer } = await supabase.auth.getUser();
  const isOwnProfile = viewer.user?.id === account.id;
  // No `inline-block` here on purpose: `.btn-secondary` is `inline-flex` with `align-items: center`, which is
  // what centres the label vertically, and a Tailwind `display` utility would override it.
  const editButton = isOwnProfile ? (
    <Link href="/profile/edit" className="btn-secondary sm:mt-4">
      Edit profile
    </Link>
  ) : null;
  // "My board" (migration 0059) is private: it is drawn, and its data loaded, ONLY on your own profile.
  // Other visitors get nothing, not even an empty section.
  const workboard = isOwnProfile ? <WorkboardSection /> : null;

  if (account.account_type === "company") {
    const { data: c } = await supabase
      .from("companies")
      // stock_ticker: e.g. "XEL", or null when the company isn't publicly traded.
      // The five social links (migration 0067): null for a site the company doesn't use, which isn't shown.
      .select("name, industry, size_range, website, description, location, stock_ticker, facebook_url, youtube_url, instagram_url, tiktok_url, x_url")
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
        {/* "Watch this company" (and the photo credit) sit in the banner's lower right corner (`actions`). It shows only
            for a signed-in account that isn't this company. */}
        <IndustryBanner
          photo={photo}
          actions={
            <WatchButton
              companyId={account.id}
              companyHandle={account.handle}
              error={typeof error === "string" ? error : undefined}
              notice={typeof notice === "string" ? notice : undefined}
            />
          }
        >
          {/* Big round logo/photo on the left, name and handle beside it. `items-start` lines the top of the photo up with the top of the name, however many lines a long name wraps to.
              On phones (owner, Dec 18 2026) it is CENTRED instead: a column with the photo on top, then the name and handle, all centred (`flex-col items-center text-center`); the row layout is `sm:` and up. */}
          <div className="flex flex-col items-center gap-5 text-center sm:flex-row sm:flex-wrap sm:items-start sm:gap-6 sm:text-left">
            <Avatar url={account.avatar_url} name={c?.name ?? account.display_name} size="lg" />
            <div className="flex flex-col items-center gap-5 sm:block">
              <h1 className="m-0 text-[clamp(2.25rem,6vw,4.5rem)] leading-[1.02]">{c?.name ?? account.display_name}</h1>
              <p className="eyebrow m-0 text-emphasis sm:mt-3">Company / @{account.handle}</p>
              {editButton}
            </div>
          </div>
        </IndustryBanner>
        {/* Key facts as a row of labelled blocks. <dl> is the right HTML for label/value pairs; the
            `div` around each pair is allowed inside it and lets us style them as a unit. */}
        {/* On phones (owner, Dec 18 2026) the facts STACK, one per line: a single column where each pair is a row with the
            name at the left and the value at the right (`flex justify-between`), the same look as the review
            categories and the stock numbers. `break-words` lets a long website address wrap instead of pushing the
            page sideways. From `sm` up they are a wrapping row of small blocks again. */}
        <dl className="my-8 grid grid-cols-1 gap-y-3 sm:flex sm:flex-wrap sm:gap-x-10 sm:gap-y-5">
          {c?.industry && (<div className={FACT_ROW}><dt className="eyebrow text-muted">Industry</dt><dd className={FACT_VALUE}>{c.industry}</dd></div>)}
          {c?.size_range && (<div className={FACT_ROW}><dt className="eyebrow text-muted">Size</dt><dd className={FACT_VALUE}>{c.size_range}</dd></div>)}
          {c?.location && (<div className={FACT_ROW}><dt className="eyebrow text-muted">Location</dt><dd className={FACT_VALUE}>{c.location}</dd></div>)}
          {c?.website && (<div className={FACT_ROW}><dt className="eyebrow text-muted">Website</dt><dd className={FACT_VALUE}>{c.website}</dd></div>)}
        </dl>
        {/* Links to the company's pages on Facebook, YouTube, Instagram, TikTok and X: only the ones it filled in. */}
        {c && <CompanySocialLinks links={c} companyName={c.name ?? account.display_name} />}
        {workboard}
        {c?.description && <p className="max-w-3xl text-[19px] leading-[30px]">{c.description}</p>}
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
            {/* Each job is a big clickable row with a marker swipe on hover, like a track on a record sleeve. */}
            <ul className="m-0 list-none border-t-2 border-line p-0">
              {listings.map((l) => (
                <li key={l.id} className="border-b border-line">
                  <Link
                    href={`/jobs/${l.id}`}
                    className="block px-2 py-5 font-heading text-2xl uppercase leading-none text-fg no-underline transition hover:bg-highlight hover:text-fg"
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
        {/* Same layout as the company banner: round photo, then the text, top-aligned; centred and stacked on phones. */}
        <div className="flex flex-col items-center gap-5 text-center sm:flex-row sm:flex-wrap sm:items-start sm:gap-6 sm:text-left">
          <Avatar url={account.avatar_url} name={account.display_name} size="lg" />
          <div className="flex flex-col items-center gap-5 sm:block">
            <h1 className="m-0 text-[clamp(2.25rem,6vw,4.5rem)] leading-[1.02]">{account.display_name}</h1>
            <p className="eyebrow m-0 text-emphasis sm:mt-3">
              @{account.handle}
              {p?.headline && <> / {p.headline}</>}
              {p?.industry && <> / {p.industry}</>}
              {p?.location && <> / {p.location}</>}
            </p>
            {editButton}
          </div>
        </div>
      </IndustryBanner>

      {workboard}

      {/* The person's sections, from About to Work preferences, are CENTRED and span the full width of the page
          (owner, Dec 23 2026): headings and text centre through `text-center`, and the chip lists through
          `justify-center` (a flex row ignores text alignment). The board above keeps its own left-aligned layout.
          From tablet width up (`md`, 768px) the sections get more room between them: `md:[&>h2]:mt-16` raises the
          top margin of each section heading (every `h2` here is a direct child of this div), which is what
          separates one section from the next. Phones keep the tighter default spacing.
          The two text sections (About, Working toward) are capped at 800px and centred (`mx-auto`): a line of
          text much wider than that is hard to read. The card grids and chip rows still use the full width. */}
      <div className="text-center md:[&>h2]:mt-16">
      {/* PROFILE_PARSE: the "basic" flavor, so an older bio's "## " or "> " lines show as typed. */}
      {p?.bio && (<><h2>About</h2><RichText markdown={p.bio} options={PROFILE_PARSE} className={PROFILE_TEXT_CLASS} /></>)}
      {p?.looking_for && (<><h2>Working toward</h2><RichText markdown={p.looking_for} options={PROFILE_PARSE} className={PROFILE_TEXT_CLASS} /></>)}

      {/* Only drawn for the owner (see the query above). Visitors never learn a resume exists. */}
      {resume && (
        <>
          <h2>Your resume</h2>
          <p className="text-muted">
            <a href="/resume" target="_blank" rel="noopener">{resume.file_name}</a>{" "}
            <span className="eyebrow">Only you can see this</span>
          </p>
        </>
      )}

      <h2>Experience</h2>
      {experiences?.length ? (
        // Each job is a panel with the title in the display font and dates in the mono label style.
        <ul className={CARD_GRID}>
          {experiences.map((e) => (
            <li key={e.id} className="card p-5">
              <p className="m-0 font-heading text-2xl uppercase leading-none">{e.title}</p>
              <p className="eyebrow mb-0 mt-2 text-muted">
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
          <ul className={CARD_GRID}>
            {schools.map((e) => (
              <li key={e.id} className="card p-5">
                <p className="m-0 font-heading text-2xl uppercase leading-none">{e.school_name}</p>
                {/* Degree and field on one line, then the years, in the mono label style like experience dates. */}
                {describeStudy(e) && <p className="mb-0 mt-2 text-muted">{describeStudy(e)}</p>}
                {describeYears(e) && <p className="eyebrow mb-0 mt-2 text-muted">{describeYears(e)}</p>}
              </li>
            ))}
          </ul>
        </>
      )}

      <h2>Skills</h2>
      {skills?.length ? (
        <ul className="m-0 flex list-none flex-wrap justify-center gap-2.5 p-0">
          {skills.map((s) => {
            const sk = s.skills as unknown as { id: string; name: string } | null;
            return sk && <li key={sk.id} className="chip chip-on">{sk.name}</li>;
          })}
        </ul>
      ) : (
        <p className="text-muted">None listed.</p>
      )}

      <h2>Work preferences</h2>
      {/* Likes are solid chips with a "+", dislikes dashed outlines with a "−": a symbol as well
          as a style, so the difference never depends on colour alone. */}
      <h3 className="eyebrow mb-3 mt-0 text-base text-muted">Likes</h3>
      <ul className="m-0 mb-6 flex list-none flex-wrap justify-center gap-2.5 p-0">
        {likes.map((x) => <li key={x.id} className="chip chip-on">+ {x.label}</li>)}
      </ul>
      <h3 className="eyebrow mb-3 mt-0 text-base text-muted">Dislikes</h3>
      <ul className="m-0 flex list-none flex-wrap justify-center gap-2.5 p-0">
        {dislikes.map((x) => <li key={x.id} className="chip chip-off">− {x.label}</li>)}
      </ul>
      </div>
    </>
  );
}
