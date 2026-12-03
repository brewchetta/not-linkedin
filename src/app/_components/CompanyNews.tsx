// The "In the news" card on a company's profile page.
//
// This is an async Server Component: it calls getCompanyNews() on the server
// and renders plain HTML, so no news-fetching code or data-loading JavaScript
// is sent to the browser.
//
// Because GDELT is rate limited (a first, uncached lookup can take 10+ seconds),
// the profile page wraps this component in <Suspense>. React then sends the rest
// of the page immediately and streams this card in when it is ready, instead of
// making the whole profile wait.
import { getCompanyNews } from "@/lib/gdelt";
import { hasEnoughCoverage, MIN_DAYS_COVERED } from "@/lib/news-tone";
import type { ToneLabel, Trend } from "@/lib/news-tone";

// Plain-language wording. We describe the *coverage*, never the company itself.
const LABEL_TEXT: Record<ToneLabel, string> = {
  positive: "Mostly positive",
  mixed: "Mixed",
  negative: "Mostly negative",
};
const TREND_TEXT: Record<Trend, string> = {
  improving: "↑ Coverage has become more positive over the last 60 days",
  declining: "↓ Coverage has become more negative over the last 60 days",
  steady: "→ About the same as earlier in the period",
};

export default async function CompanyNews({ name }: { name: string }) {
  const news = await getCompanyNews(name);
  // null = we couldn't reach GDELT (rate limited or down). Show nothing at all
  // rather than an error box: this card is a bonus, not essential content.
  if (!news) return null;

  const { summary, articles } = news;

  return (
    <section>
      <h2>In the news</h2>

      {hasEnoughCoverage(summary) ? (
        <>
          <p>
            <strong>{LABEL_TEXT[summary.label]}</strong> tone of news coverage over the last 6 months
            <small> (average {summary.avgTone.toFixed(1)}; scale runs from about -10 to +10)</small>
          </p>
          {summary.trend && <p>{TREND_TEXT[summary.trend]}</p>}
          <p>
            <small>
              Based on coverage on {summary.daysCovered} different days. This measures the wording of news
              articles, not how the company is actually doing, so treat it as one signal among many.
            </small>
          </p>
        </>
      ) : (
        // Too little (or no) coverage: say so plainly. A made-up "neutral"
        // would be misleading, since silence is not the same as good news.
        <p>
          Not enough news coverage to show a tone (we need coverage on at least {MIN_DAYS_COVERED} different
          days in the last 6 months).
        </p>
      )}

      {articles.length > 0 && (
        <>
          <h3>Recent headlines</h3>
          <ul>
            {articles.map((a) => (
              <li key={a.url}>
                {/* Third-party links: open in a new tab, and rel keeps that
                    page from getting a handle on ours (window.opener). */}
                <a href={a.url} target="_blank" rel="noopener noreferrer">{a.title}</a>
                <small>
                  {[a.domain, a.date].filter(Boolean).join(" · ") && ` — ${[a.domain, a.date].filter(Boolean).join(" · ")}`}
                </small>
              </li>
            ))}
          </ul>
        </>
      )}

      <p>
        <small>
          News data from <a href="https://www.gdeltproject.org" target="_blank" rel="noopener noreferrer">GDELT</a>
        </small>
      </p>
    </section>
  );
}
