// "What reviewers say": the AI-written summary of a company's reviews (pros, cons and an overview),
// shown inside the Reviews section of the company profile (CompanyReviews.tsx).
//
// An async Server Component, drawn inside <Suspense> by CompanyReviews: when a new summary has to be
// written (first one, or after enough new reviews) the page still appears at once and this panel streams
// in when Claude is done. Most views just read the cached report (src/lib/review-synthesis-run.ts).
//
// Honesty is part of the design: the panel says in words that it is AI-generated, how many reviews
// it is based on, that it paraphrases (never quotes) the reviews, and that it can be wrong. The colour
// is never the only signal: pros are marked "+" and cons "-" as well as by their headings.
//
// CompanyReviews only renders this at 10+ reviews. If a company has fewer, getReviewSynthesis says
// "none" and nothing is drawn at all.
import { getReviewSynthesis } from "@/lib/review-synthesis-run";
import { synthesisLabel, type Theme } from "@/lib/review-synthesis";

// Black panel, bone border and a hard RED shadow (the reviews card above uses yellow).
const PANEL = "border-4 border-bone bg-ink p-6 shadow-[8px_8px_0_var(--color-signal)]";

// "Dec 2026". UTC so the date doesn't depend on the server's time zone.
const monthYear = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", year: "numeric" });

export default async function ReviewSynthesis({ companyId, companyName }: { companyId: string; companyName: string }) {
  const result = await getReviewSynthesis(companyId, companyName);
  if (result.state === "none") return null;

  if (result.state !== "ready") {
    // Fallback: the real reviews below are the source anyway.
    return (
      <div role="note" className={`${PANEL} m-0`}>
        <p className="label-mono m-0 text-muted">AI summary</p>
        <p className="m-0 mt-2 text-muted">
          {result.state === "pending"
            ? `An AI summary of ${companyName}'s reviews is being written. Check back in a few minutes.`
            : `The AI summary of ${companyName}'s reviews isn't available right now. The individual reviews below are the full picture.`}
        </p>
      </div>
    );
  }

  const { report, reviewCount, generatedAt } = result;
  return (
    <section aria-labelledby="synthesis-heading" className={PANEL}>
      <div className="flex flex-wrap items-center gap-3">
        <span className="tag">AI summary</span>
        <h3 id="synthesis-heading" className="m-0 font-display text-3xl uppercase">
          What reviewers say
        </h3>
      </div>
      <p className="label-mono mb-0 mt-2 text-muted">
        {synthesisLabel(reviewCount)} · written {monthYear.format(new Date(generatedAt))}
      </p>

      <p className="mb-0 mt-4 max-w-3xl text-lg leading-snug">{report.overview}</p>

      <div className="mt-6 grid gap-6 md:grid-cols-2">
        <ThemeList title="Pros" symbol="+" themes={report.pros} empty="No pro was raised by enough reviewers." />
        <ThemeList title="Cons" symbol="-" themes={report.cons} empty="No con was raised by enough reviewers." />
      </div>

      <p className="m-0 mt-6 text-sm text-muted">
        Written by an AI (Claude) from the anonymous reviews of {companyName}. It paraphrases rather than quotes, only
        lists points that several reviewers raised, and can still be wrong or miss things. It is updated as new reviews
        arrive. Read the reviews themselves before you decide anything.
      </p>
    </section>
  );
}

function ThemeList({ title, symbol, themes, empty }: { title: string; symbol: string; themes: Theme[]; empty: string }) {
  return (
    <div>
      {/* The symbol sits in a ink-on-yellow block so the two lists differ by shape and word, not just colour. */}
      <h4 className="m-0 flex items-center gap-2 font-display text-2xl uppercase">
        <span aria-hidden="true" className="inline-block min-w-8 bg-acid px-2 text-center text-ink">
          {symbol}
        </span>
        {title}
      </h4>
      {themes.length === 0 ? (
        <p className="m-0 mt-3 text-muted">{empty}</p>
      ) : (
        <ul className="m-0 mt-3 list-none space-y-3 p-0">
          {themes.map((t) => (
            <li key={t.theme}>
              <strong className="block">{t.theme}</strong>
              <span className="block text-bone/90">{t.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
