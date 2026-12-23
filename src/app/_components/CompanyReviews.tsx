// The "Reviews" section on a company's public profile (src/app/p/[handle]/page.tsx):
// average ratings, the most recent reviews, and a button to write (or edit) your own.
//
// An async Server Component: it asks the database for the data on the server, so
// the browser only ever receives finished HTML.
//
// Reviews are ANONYMOUS. Everything here comes from two database functions
// (get_company_review_summary and get_company_reviews, migrations 0009 and 0013) that
// never return who wrote a review, only whether they still work there. They also give
// no job title (it would point at one person), round dates to the month, and return no
// individual reviews until a company has at least MIN_REVIEWS_TO_SHOW of them.
import Link from "next/link";
import { Suspense } from "react";
import { createClient } from "@/lib/supabase/server";
import ReviewSynthesis from "./ReviewSynthesis";
import { MIN_REVIEWS_FOR_SYNTHESIS } from "@/lib/review-synthesis";
import {
  COMMENT_CATEGORIES,
  MIN_REVIEWS_TO_SHOW,
  RATING_CATEGORIES,
  commentField,
  describeReviewer,
  ratingField,
  type RatingKey,
} from "@/lib/reviews";
import ShowToast from "@/app/_components/ShowToast";

// How many reviews the profile shows. (The database function returns newest first.)
const RECENT_REVIEW_COUNT = 5;

// The look of the panels (averages, "no reviews yet" notes): the side's `.card`. Individual reviews
// use the receipt look instead (see ReviewCard).
const CARD = "card p-6";

// Months only ("Mar 2026"): enough to see how fresh a review is. UTC so the date
// doesn't shift depending on the server's time zone.
const monthYear = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", year: "numeric" });

// A review row as returned by get_company_reviews (the generated types are not set up,
// so we describe the parts we use). `created_at` is already rounded to the first of the
// month by the database, and `was_edited` is worked out there too, so the exact times
// never reach the page.
type Review = {
  id: string;
  headline: string;
  pros: string | null;
  cons: string | null;
  created_at: string;
  was_edited: boolean;
  is_current_employee: boolean | null;
} & Record<string, unknown>;

export default async function CompanyReviews({
  companyId,
  companyHandle,
  companyName,
  justReviewed,
}: {
  companyId: string;
  companyHandle: string;
  companyName: string;
  // True right after the visitor saved a review (the action adds ?reviewed=1).
  justReviewed: boolean;
}) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();

  // Four independent lookups, run at the same time. Types are cast because Supabase's
  // RPC results are untyped here (no generated types in this project yet).
  const [{ data: summaryRows }, { data: reviewRows }, { data: viewer }, { data: mine }] = await Promise.all([
    supabase.rpc("get_company_review_summary", { p_company_id: companyId }),
    supabase.rpc("get_company_reviews", { p_company_id: companyId }),
    auth.user
      ? supabase.from("accounts").select("account_type").eq("id", auth.user.id).single()
      : Promise.resolve({ data: null }),
    // The viewer's own review, so the button can say "Edit" instead of "Write".
    auth.user ? supabase.rpc("get_my_company_review", { p_company_id: companyId }) : Promise.resolve({ data: null }),
  ]);

  const summary = (summaryRows as Record<string, number | string | null>[] | null)?.[0];
  // count(*) comes back as a number or a numeric string depending on the driver.
  const total = Number(summary?.review_count ?? 0);
  const reviews = ((reviewRows as Review[] | null) ?? []).slice(0, RECENT_REVIEW_COUNT);
  const hasMine = Array.isArray(mine) && mine.length > 0;

  return (
    <section id="reviews" aria-labelledby="reviews-heading" className="my-8 scroll-mt-6">
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <h2 id="reviews-heading" className="section-heading m-0">Reviews</h2>
        {/* Only people can review. Companies and logged-out visitors see no button. */}
        {viewer?.account_type === "person" && (
          <Link href={`/p/${companyHandle}/review`} className="btn">
            {hasMine ? "Edit your review" : "Write a review"}
          </Link>
        )}
      </div>

      {/* After a review is saved, a notice toast pops up (Toaster.tsx) and `?reviewed` leaves the address. */}
      <ShowToast kind="notice" text={justReviewed ? "Thanks! Your anonymous review is saved." : null} clear={["reviewed"]} />

      {total === 0 ? (
        <div className={`${CARD} mt-4 flex min-h-40 items-center justify-center text-center`}>
          <p className="m-0 text-muted">
            No reviews of {companyName} yet.
            {viewer?.account_type === "person" && " If you've worked there, be the first to share your experience."}
          </p>
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          <div className={CARD}>
            <Averages summary={summary!} total={total} />
          </div>
          {/* The AI summary only exists from MIN_REVIEWS_FOR_SYNTHESIS (10) reviews; below that nothing is
              drawn and no review text is read for it. Inside <Suspense> so a freshly written summary can
              take its time without holding the rest of the page back. */}
          {total >= MIN_REVIEWS_FOR_SYNTHESIS && (
            <Suspense
              fallback={
                <p role="status" className={`${CARD} m-0 text-muted`}>
                  Writing an AI summary of the reviews…
                </p>
              }
            >
              <ReviewSynthesis companyId={companyId} companyName={companyName} />
            </Suspense>
          )}
          {reviews.length === 0 && (
            // The database returns no individual reviews until there are enough of them
            // (see MIN_REVIEWS_TO_SHOW), so a small company's reviewers can't be picked out.
            <p role="note" className={`${CARD} m-0 text-muted`}>
              Individual reviews appear once {companyName} has at least {MIN_REVIEWS_TO_SHOW} reviews, so that no one
              can work out who wrote them. The averages above already include every review.
            </p>
          )}
          {/* Reviews are receipts (`.receipt`: torn-off paper with a zigzag bottom on the worker side, a
              glass card on the corporate side). On the worker side each one is tilted a little the
              other way (odd/even), so the pile looks hand-stuck. */}
          <ul className="m-0 grid list-none gap-10 p-0 pb-4 pt-2 md:grid-cols-2">
            {reviews.map((r, i) => (
              <li
                key={r.id}
                className={i % 2 === 0 ? "tilt-sm" : "tilt-right"}
              >
                <ReviewCard review={r} />
              </li>
            ))}
          </ul>
          <p className="m-0 text-sm text-muted">
            {reviews.length > 0 && total > reviews.length
              ? `Showing the ${reviews.length} most recent of ${total} reviews. `
              : ""}
            Reviews are written anonymously by people who list a job at {companyName} on their profile; they aren&apos;t
            verified by NotLinkedIn or {companyName}.
          </p>
        </div>
      )}
    </section>
  );
}

// ---------- Pieces ----------

// "★★★★☆" for a whole number. The text is hidden from screen readers (aria-hidden),
// which read the real number from the label instead. Empty stars are OUTLINES (☆) in the same
// colour, so filled and empty differ by shape, not by a faint colour that would fail contrast.
function Stars({ value }: { value: number }) {
  const full = Math.round(value);
  return (
    <span aria-hidden="true" className="tracking-wider text-fg">
      {"★".repeat(full)}
      {"☆".repeat(5 - full)}
    </span>
  );
}

// Big overall average, plus the five category averages.
function Averages({ summary, total }: { summary: Record<string, number | string | null>; total: number }) {
  // The summary columns are named avg_overall, avg_culture, ... (the key with "avg_" in front).
  const avg = (key: RatingKey) => (summary[`avg_${key}`] === null ? null : Number(summary[`avg_${key}`]));
  const overall = avg("overall");
  return (
    <div className="flex flex-col gap-6 sm:flex-row sm:items-center">
      <div>
        {/* tracking-[0.1em]: the numerals are spaced out (owner, Dec 16 2026), so "4.2" doesn't run together. */}
        <p className="m-0 mb-2 font-display text-8xl leading-[0.9] tracking-[0.1em]">
          {overall?.toFixed(1) ?? "—"}
          <span className="eyebrow ml-4 tracking-[0.2em] text-muted">/ 5</span>
        </p>
        {overall !== null && <Stars value={overall} />}
        <p className="eyebrow m-0 mt-2 text-muted">
          {total} {total === 1 ? "review" : "reviews"}
        </p>
      </div>
      {/* <dl>: label/value pairs. The same category names as on the review form.
          On phones (owner, Dec 18 2026) the categories STACK, one per line: a single column, and each pair is a
          row with the name at the left and the score at the right (`flex justify-between`). From `sm` up it is
          the five-across grid again, each pair a small block (`sm:block`). */}
      <dl className="m-0 grid flex-1 grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-5 sm:gap-y-6">
        {RATING_CATEGORIES.filter((c) => c.key !== "overall").map((c) => (
          <div key={c.key} className="flex items-baseline justify-between gap-4 border-b border-line/20 pb-2 sm:block sm:border-0 sm:pb-0">
            <dt className="eyebrow text-muted" title={c.description}>
              {c.label}
            </dt>
            <dd className="m-0 font-heading text-2xl tracking-[0.12em] sm:mt-1">{avg(c.key)?.toFixed(1) ?? "—"}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function ReviewCard({ review: r }: { review: Review }) {
  const overall = Number(r[ratingField("overall")]);
  // Only categories whose reviewer wrote an explanation get listed under the review.
  const notes = COMMENT_CATEGORIES.filter((c) => r[commentField(c.key)]);
  return (
    // `.receipt` (globals.css): raised paper with a zigzag bottom edge (worker) or a glass card (corporate).
    <article className="receipt space-y-3 p-6 pb-11">
      <p className="eyebrow m-0 flex flex-wrap justify-between gap-2">
        <span className="tag">{describeReviewer(r.is_current_employee)}</span>
        <span>
          {monthYear.format(new Date(r.created_at))}
          {r.was_edited && " (edited)"}
        </span>
      </p>
      <div className="flex flex-wrap items-center gap-x-3">
        {/* `role="img"` is what makes the aria-label count: on a plain <span> screen readers ignore it, so the
            rating was silent (the stars themselves are aria-hidden). WCAG 1.1.1 / 4.1.2. */}
        <span role="img" aria-label={`${overall} out of 5`}>
          <Stars value={overall} />
        </span>
      </div>
      <h3 className="m-0 text-2xl">{r.headline}</h3>
      {/* whitespace-pre-line keeps the line breaks the reviewer typed. React escapes the text, so it can't inject HTML.
          "+ PROS" / "- CONS" use symbols as well as words, so the two sections never rely on colour. */}
      {r.pros && (
        <div>
          <p className="eyebrow mb-1">+ Pros</p>
          <p className="m-0 whitespace-pre-line text-base leading-snug">{r.pros}</p>
        </div>
      )}
      {r.cons && (
        <div>
          <p className="eyebrow mb-1">- Cons</p>
          <p className="m-0 whitespace-pre-line text-base leading-snug">{r.cons}</p>
        </div>
      )}
      <details className="text-sm">
        <summary className="eyebrow cursor-pointer underline">Ratings by category</summary>
        {/* Same stacking on phones as the averages above: one category per line, name left, score right. */}
        <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2 sm:gap-y-3">
          {RATING_CATEGORIES.filter((c) => c.key !== "overall").map((c) => (
            <div key={c.key} className="flex items-baseline justify-between gap-4 sm:block">
              <dt className="eyebrow text-fg-soft">{c.label}</dt>
              <dd className="m-0 font-semibold">{Number(r[ratingField(c.key)])} / 5</dd>
            </div>
          ))}
        </dl>
        {notes.length > 0 && (
          <ul className="m-0 mt-3 list-none space-y-2 p-0">
            {notes.map((c) => (
              <li key={c.key}>
                <strong>{c.label}:</strong> <span className="whitespace-pre-line">{String(r[commentField(c.key)])}</span>
              </li>
            ))}
          </ul>
        )}
      </details>
    </article>
  );
}
