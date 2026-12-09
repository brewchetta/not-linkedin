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
import { summarizeSentiment } from "@/lib/sentiment";
import { stockTrend } from "@/lib/stock-trend";
import { getCompanyStockSnapshot } from "@/lib/stock-snapshot";

// The look shared by every panel on this card: black, a thick bone border and a hard yellow shadow.
const CARD = "border-4 border-bone bg-ink p-6 shadow-[8px_8px_0_var(--color-acid)]";

export default function CompanyScore({ companyId, ticker }: { companyId: string; ticker: string | null }) {
  return (
    <section aria-labelledby="score-heading" className="my-8">
      <h2 id="score-heading">Company score</h2>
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
  const summary = (summaryRows as Record<string, number | string | null>[] | null)?.[0];
  const count = Number(summary?.review_count ?? 0);
  const averages = summary
    ? ["avg_overall", "avg_culture", "avg_compensation", "avg_work_life_balance", "avg_management", "avg_career_growth"]
        .map((k) => summary[k])
        .filter((v): v is number | string => v !== null && v !== undefined)
        .map(Number)
    : [];
  const average = averages.length ? averages.reduce((a, b) => a + b, 0) / averages.length : 0;

  const trend = stock?.quote ? stockTrend(stock.quote, stock.history) : null;
  const sentiment = stock ? summarizeSentiment(stock.news, stock.sentiment) : null;

  const score = computeCompanyScore({
    reviews: count > 0 ? { count, average } : null,
    // Pass the trend's basis along: a proxy-based trend gets a lower weight.
    stock: trend,
    sentiment,
    stockMissingReason: ticker ? "Stock data isn't available right now." : "Not publicly traded.",
    sentimentMissingReason: ticker ? "No scored headlines right now." : "Not publicly traded, so no market news.",
  });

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

// Colour the fill by band: yellow = good (65+), bone = middling (45+), red = poor. The big
// number sits on a starburst of the same colour with ink text (ink passes contrast on all
// three). The number is always printed too, so the colour is never the only signal.
// Class names are written out in full so Tailwind can find them.
const band = (n: number) =>
  n >= 65
    ? { burst: "bg-acid", bar: "bg-acid" }
    : n >= 45
      ? { burst: "bg-bone", bar: "bg-bone" }
      : { burst: "bg-signal", bar: "bg-signal" };

function ScoreCard({ score }: { score: Score }) {
  return (
    <div className={`${CARD} space-y-6`}>
      <div className="flex flex-col items-center gap-8 sm:flex-row">
        {/* The score sticker: a starburst (shape from `.starburst` in globals.css) tilted 5 degrees.
            clip-path cuts away any shadow, so the "shadow" is a second, red starburst underneath,
            shifted down and right. */}
        <div className="relative size-60 shrink-0 rotate-[5deg]">
          <div aria-hidden className="starburst absolute inset-0 translate-x-2.5 translate-y-2.5 bg-signal" />
          <div
            className={`starburst absolute inset-0 flex flex-col items-center justify-center text-center text-ink ${band(score.score).burst}`}
          >
            <span className="label-mono">The score</span>
            <span className="font-display text-[6.5rem] leading-[0.95]">{score.score}</span>
            <span className="label-mono">out of 100</span>
          </div>
        </div>
        <div className="w-full flex-1">
          <p className="label-mono mb-4 text-muted">Combined from {score.parts.length} of 3 signals</p>
        {/* One row per part: label + share of the score, a bar, and a plain explanation. */}
        <ul className="m-0 list-none space-y-5 p-0">
          {score.parts.map((p) => (
            <li key={p.key}>
              <div className="flex items-baseline justify-between gap-4">
                <span className="font-display text-2xl uppercase">
                  {p.label} <span className="label-mono text-muted">/ {Math.round(p.weight * 100)}% of score</span>
                </span>
                <span className="font-display text-2xl">{Math.round(p.value)}</span>
              </div>
              {/* role="img" + aria-label: the bar is decorative, the number says it all. */}
              <div className="my-1.5 h-5 border-[3px] border-bone" role="img" aria-label={`${Math.round(p.value)} out of 100`}>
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
