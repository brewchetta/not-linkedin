// The "Company score" card on a company's public profile: one number from 0 to 100
// built from employee reviews, the share price trend and the tone of recent headlines
// (see src/lib/company-score.ts for the maths and weights).
//
// An async Server Component inside <Suspense>, for the same reason as CompanyStock:
// the stock part may need to scrape CNBC (at most once a day), and we don't want a
// slow scrape to hold up the rest of the page. getCompanyStockSnapshot is wrapped in
// React's cache(), so this card and the stock card share a single call per page view.
import { Suspense } from "react";
import { createClient } from "@/lib/supabase/server";
import { computeCompanyScore, type CompanyScore as Score } from "@/lib/company-score";
// The "gather the inputs" steps and the colour bands live in one shared file so this card and
// the front-page scoreboard (Scoreboard.tsx) always show the same number for the same data.
import { buildScoreInputs, reviewAverage, scoreBand as band, type SummaryRow } from "@/lib/company-score-inputs";
import { getCompanyStockSnapshot } from "@/lib/stock-snapshot";

// The look shared by every panel on this card: the side's `.card` (torn paper or glass).
const CARD = "card p-6";

export default function CompanyScore({ companyId, ticker }: { companyId: string; ticker: string | null }) {
  return (
    // More room around the whole score block (`my-14`, plus side margins from tablet width up).
    <section aria-labelledby="score-heading" className="my-14 sm:mx-6">
      <h2 id="score-heading" className="section-heading">Company score</h2>
      <Suspense
        fallback={
          <div className={CARD} role="status">
            <p className="m-0 text-muted">Working out the score…</p>
          </div>
        }
      >
        <ScoreDetails companyId={companyId} ticker={ticker} />
      </Suspense>
    </section>
  );
}

async function ScoreDetails({ companyId, ticker }: { companyId: string; ticker: string | null }) {
  const supabase = await createClient();

  // Reviews summary (count + averages) and, for listed companies, the stock data.
  const [{ data: summaryRows }, stock] = await Promise.all([
    supabase.rpc("get_company_review_summary", { p_company_id: companyId }),
    ticker ? getCompanyStockSnapshot(ticker) : Promise.resolve(null),
  ]);

  // The six averages (overall + five categories) -> one average on the 1-5 scale.
  const summary = (summaryRows as SummaryRow[] | null)?.[0];
  const count = Number((summary as { review_count?: number | string } | undefined)?.review_count ?? 0);

  const score = computeCompanyScore(
    buildScoreInputs({
      reviewCount: count,
      reviewAverage: reviewAverage(summary),
      ticker,
      market: stock ? { quote: stock.quote, news: stock.news, sentiment: stock.sentiment, history: stock.history } : null,
    }),
  );

  if (!score) {
    return (
      <div className={`${CARD} flex min-h-32 items-center justify-center text-center`}>
        <p className="m-0 text-muted">
          There aren&apos;t any reviews yet, so there&apos;s no score. It appears once someone who worked here reviews the
          company.
        </p>
      </div>
    );
  }
  return <ScoreCard score={score} />;
}

// The big number sits on a sticker coloured by band (`band` = scoreBand in company-score-inputs.ts:
// the `band-*` classes set a fill AND a readable text colour for each side). The number is always
// printed too, so the colour is never the only signal.
function ScoreCard({ score }: { score: Score }) {
  return (
    <div className={`${CARD} space-y-6`}>
      <div className="flex flex-col items-center gap-8 sm:flex-row">
        {/* The score sticker: `.starburst` (a starburst on the worker side, a circle on the corporate
            side), slightly tilted on the worker side. clip-path cuts away any shadow, so the worker's
            dark grey "shadow" is a second starburst underneath, shifted down and right (`worker-only`: the corporate look has its own palette and no hard shadow). */}
        <div className="relative size-60 shrink-0 tilt-right">
          <div aria-hidden className="worker-only starburst absolute inset-0 translate-x-2.5 translate-y-2.5 bg-score-shadow" />
          <div
            className={`starburst absolute inset-0 flex flex-col items-center justify-center text-center ${band(score.score).burst}`}
          >
            <span className="eyebrow">The score</span>
            <span className="font-display text-[6.5rem] leading-[0.95] tracking-[0.08em]">{score.score}</span>
            <span className="eyebrow">out of 100</span>
          </div>
        </div>
        <div className="w-full flex-1">
          <p className="eyebrow mb-4 text-muted">Combined from {score.parts.length} of 3 signals</p>
        {/* One row per part: label + share of the score, a bar, and a plain explanation. */}
        <ul className="m-0 list-none space-y-5 p-0">
          {score.parts.map((p) => (
            <li key={p.key}>
              <div className="flex items-baseline justify-between gap-4">
                <span className="font-heading text-xl uppercase">
                  {p.label} <span className="eyebrow text-muted">/ {Math.round(p.weight * 100)}% of score</span>
                </span>
                <span className="font-heading text-xl tracking-[0.12em]">{Math.round(p.value)}</span>
              </div>
              {/* role="img" + aria-label: the bar is decorative, the number says it all. */}
              <div className="my-1.5 h-5 border-2 border-line" role="img" aria-label={`${Math.round(p.value)} out of 100`}>
                <div className={`h-full ${band(p.value).bar}`} style={{ width: `${Math.round(p.value)}%` }} />
              </div>
              <p className="m-0 text-sm text-muted">{p.detail}</p>
            </li>
          ))}
          {score.missing.map((m) => (
            <li key={m.key} className="text-sm text-muted">
              <span className="font-semibold">{m.label}:</span> not included. {m.reason}
            </li>
          ))}
        </ul>
        </div>
      </div>
      <p className="m-0 text-xs text-muted">
        An experimental summary, not advice. Share price and news don&apos;t tell you what a company is like to work at,
        and reviews are anonymous and self-reported. When a signal is missing, the others are re-weighted to fill the gap.
      </p>
    </div>
  );
}
