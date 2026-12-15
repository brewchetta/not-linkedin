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

// How many reviews the profile shows. (The database function returns newest first.)
const RECENT_REVIEW_COUNT = 5;

// The look of the panels (averages, "no reviews yet" notes): black with a thick bone border and
// a hard yellow shadow. Individual reviews use the paper-receipt look instead (see ReviewCard).
const CARD = "border-4 border-bone bg-ink p-6 shadow-[8px_8px_0_var(--color-acid)]";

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
          <Link href={`/p/${companyHandle}/review`} className="btn-punk [--shadow:var(--color-signal)]">
            {hasMine ? "Edit your review" : "Write a review"}
          </Link>
        )}
      </div>

      {justReviewed && (
        <p role="status" className="mt-4 border-4 border-acid p-3 font-semibold text-acid">
          Thanks! Your anonymous review is saved.
        </p>
      )}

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
          {/* Reviews are paper receipts. clip-path (which cuts the zigzag edge) also cuts off box-shadows,
              so the hard shadow is a `drop-shadow` filter on this wrapper: filters are applied AFTER the
              clip, so the shadow follows the zigzag. Each card is tilted a little the other way
              (odd/even) and gets a different shadow colour, so the pile looks hand-stuck. */}
          <ul className="m-0 grid list-none gap-10 p-0 pb-4 pt-2 md:grid-cols-2">
            {reviews.map((r, i) => (
              <li
                key={r.id}
                className={`${RECEIPT_STYLES[i % RECEIPT_STYLES.length]} ${i % 2 === 0 ? "-rotate-[0.8deg]" : "rotate-[0.7deg]"}`}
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

// The drop-shadow colour for each receipt in turn (red, yellow, cyan, then around again).
// Written in full so Tailwind finds the class names.
const RECEIPT_STYLES = [
  "drop-shadow-[9px_9px_0_var(--color-signal)]",
  "drop-shadow-[9px_9px_0_var(--color-acid)]",
  "drop-shadow-[9px_9px_0_var(--color-focus)]",
] as const;

// "★★★★☆" for a whole number. The text is hidden from screen readers (aria-hidden),
// which read the real number from the label instead. `onPaper` is for stars drawn on the
// bone-coloured receipts: yellow stars would be invisible on bone, so they are drawn in ink.
function Stars({ value, onPaper = false }: { value: number; onPaper?: boolean }) {
  const full = Math.round(value);
  return (
    <span aria-hidden="true" className={`tracking-wider ${onPaper ? "text-ink" : "text-acid"}`}>
      {"★".repeat(full)}
      <span className={onPaper ? "text-ink/25" : "text-bone/25"}>{"★".repeat(5 - full)}</span>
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
        <p className="m-0 font-display text-8xl leading-[0.9]">
          {overall?.toFixed(1) ?? "—"}
          <span className="label-mono ml-2 text-muted">/ 5</span>
        </p>
        {overall !== null && <Stars value={overall} />}
        <p className="label-mono m-0 text-muted">
          {total} {total === 1 ? "review" : "reviews"}
        </p>
      </div>
      {/* <dl>: label/value pairs. The same category names as on the review form. */}
      <dl className="m-0 grid flex-1 grid-cols-2 gap-4 sm:grid-cols-5">
        {RATING_CATEGORIES.filter((c) => c.key !== "overall").map((c) => (
          <div key={c.key}>
            <dt className="label-mono text-muted" title={c.description}>
              {c.label}
            </dt>
            <dd className="m-0 font-display text-3xl">{avg(c.key)?.toFixed(1) ?? "—"}</dd>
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
    // `.receipt` (globals.css) = bone paper, ink text, zigzag bottom edge.
    <article className="receipt space-y-3 p-6 pb-11">
      <p className="label-mono m-0 flex flex-wrap justify-between gap-2">
        <span className="bg-ink px-2 py-1 text-bone">{describeReviewer(r.is_current_employee)}</span>
        <span>
          {monthYear.format(new Date(r.created_at))}
          {r.was_edited && " (edited)"}
        </span>
      </p>
      <div className="flex flex-wrap items-center gap-x-3">
        <span aria-label={`${overall} out of 5`}>
          <Stars value={overall} onPaper />
        </span>
      </div>
      <h3 className="m-0 text-[2rem]">{r.headline}</h3>
      {/* whitespace-pre-line keeps the line breaks the reviewer typed. React escapes the text, so it can't inject HTML.
          "+ PROS" / "- CONS" use symbols as well as words, so the two sections never rely on colour. */}
      {r.pros && (
        <div>
          <p className="label-mono mb-1">+ Pros</p>
          <p className="m-0 whitespace-pre-line text-base leading-snug">{r.pros}</p>
        </div>
      )}
      {r.cons && (
        <div>
          <p className="label-mono mb-1">- Cons</p>
          <p className="m-0 whitespace-pre-line text-base leading-snug">{r.cons}</p>
        </div>
      )}
      <details className="text-sm">
        <summary className="label-mono cursor-pointer underline">Ratings by category</summary>
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3">
          {RATING_CATEGORIES.filter((c) => c.key !== "overall").map((c) => (
            <div key={c.key}>
              <dt className="label-mono text-ink/70">{c.label}</dt>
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
