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

const CARD = "rounded-2xl border border-white/10 bg-ink-soft p-6";

export default function CompanyScore({ companyId, ticker }: { companyId: string; ticker: string | null }) {
  return (
    <section aria-labelledby="score-heading" className="my-8">
      <h2 id="score-heading">Company score</h2>
      <Suspense
        fallback={
          <div className={CARD} role="status">
            <p className="m-0 text-white/60">Working out the score…</p>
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
        <p className="m-0 text-white/60">
          There aren&apos;t any reviews yet, so there&apos;s no score. It appears once someone who worked here reviews the
          company.
        </p>
      </div>
    );
  }
  return <ScoreCard score={score} />;
}

// Colour the big number by band: lime = good, yellow = middling, red = poor.
const bandColor = (n: number) => (n >= 65 ? "text-lime-pop" : n >= 45 ? "text-yellow-300" : "text-red-400");
const barColor = (n: number) => (n >= 65 ? "bg-lime-pop" : n >= 45 ? "bg-yellow-300" : "bg-red-400");

function ScoreCard({ score }: { score: Score }) {
  return (
    <div className={`${CARD} space-y-6`}>
      <div className="flex flex-col gap-6 sm:flex-row sm:items-center">
        <div>
          <p className={`m-0 text-6xl font-extrabold tracking-tight ${bandColor(score.score)}`}>
            {score.score}
            <span className="ml-1 text-xl font-semibold text-white/60">/ 100</span>
          </p>
          <p className="m-0 text-sm text-white/60">Combined from {score.parts.length} of 3 signals</p>
        </div>
        {/* One row per part: label + share of the score, a bar, and a plain explanation. */}
        <ul className="m-0 flex-1 list-none space-y-4 p-0">
          {score.parts.map((p) => (
            <li key={p.key}>
              <div className="flex items-baseline justify-between gap-4">
                <span className="font-semibold">
                  {p.label} <span className="text-sm font-normal text-white/50">· {Math.round(p.weight * 100)}% of score</span>
                </span>
                <span className="font-bold">{Math.round(p.value)}</span>
              </div>
              {/* role="img" + aria-label: the bar is decorative, the number says it all. */}
              <div className="my-1 h-2 overflow-hidden rounded-full bg-white/10" role="img" aria-label={`${Math.round(p.value)} out of 100`}>
                <div className={`h-full rounded-full ${barColor(p.value)}`} style={{ width: `${Math.round(p.value)}%` }} />
              </div>
              <p className="m-0 text-sm text-white/60">{p.detail}</p>
            </li>
          ))}
          {score.missing.map((m) => (
            <li key={m.key} className="text-sm text-white/50">
              <span className="font-semibold">{m.label}:</span> not included. {m.reason}
            </li>
          ))}
        </ul>
      </div>
      <p className="m-0 text-xs text-white/50">
        An experimental summary, not advice. Share price and news don&apos;t tell you what a company is like to work at,
        and reviews are anonymous and self-reported. When a signal is missing, the others are re-weighted to fill the gap.
      </p>
    </div>
  );
}
