// The "Stock & news" card on a company's public profile (src/app/p/[handle]/page.tsx).
//
// Three situations:
//   1. The company has no stock ticker  -> no scrape at all, just a "not publicly
//      traded" message in an empty card.
//   2. It has a ticker -> we ask getCompanyStockSnapshot() (src/lib/stock-snapshot.ts)
//      for the data. That function decides whether CNBC needs to be scraped again
//      (at most once every 24 hours per ticker) or whether the saved copy is used.
//   3. The scrape failed -> we still show the last good data if we have it, or a
//      friendly explanation if we don't.
//
// Why <Suspense>? A scrape can take several seconds. Without Suspense the WHOLE
// profile page would wait for CNBC. With it, Next.js sends the rest of the page
// immediately, shows the `fallback` placeholder here, and streams in the real card
// as soon as the data is ready. This only works because StockDetails is an async
// Server Component: it runs on the server, so the database and CNBC are never
// called from the visitor's browser.
import { Suspense } from "react";
import { cnbcQuoteUrl, type NewsItem, type StockQuote } from "@/lib/cnbc";
import { getCompanyStockSnapshot } from "@/lib/stock-snapshot";

// Shared look for the card, so the empty, loading and filled states line up.
const CARD = "rounded-2xl border border-white/10 bg-ink-soft p-6";

// The part the profile page uses. `ticker` is companies.stock_ticker (null if unset).
export default function CompanyStock({ ticker, companyName }: { ticker: string | null; companyName: string }) {
  return (
    // aria-labelledby ties the section to its heading for screen readers.
    <section aria-labelledby="stock-heading" className="my-8">
      <h2 id="stock-heading">Stock &amp; news</h2>
      {ticker ? (
        <Suspense fallback={<LoadingCard ticker={ticker} />}>
          <StockDetails ticker={ticker} />
        </Suspense>
      ) : (
        // Situation 1: nothing to scrape, so we never call CNBC for this company.
        <div className={`${CARD} flex min-h-40 items-center justify-center text-center`}>
          <p className="m-0 text-white/60">
            {companyName} isn&apos;t publicly traded, so there&apos;s no stock data or market news to show.
          </p>
        </div>
      )}
    </section>
  );
}

// Shown while the data loads. `animate-pulse` gently fades the grey bars so it
// reads as "loading" rather than "empty". role="status" announces it politely.
function LoadingCard({ ticker }: { ticker: string }) {
  return (
    <div className={CARD} role="status">
      <p className="text-white/60">Loading {ticker} stock data…</p>
      <div className="animate-pulse space-y-3">
        <div className="h-10 w-48 rounded-lg bg-white/10" />
        <div className="h-4 w-full rounded bg-white/10" />
        <div className="h-4 w-2/3 rounded bg-white/10" />
      </div>
    </div>
  );
}

// ---------- Formatting helpers ----------

// Market times are shown in US Eastern time, the way CNBC shows them ("10:45 AM EST").
// We pass the time zone explicitly because this runs on the SERVER, whose own clock
// could be set to any time zone.
const quoteTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});
const newsDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "short",
  day: "numeric",
  year: "numeric",
});
const formatWith = (fmt: Intl.DateTimeFormat, iso: string | null) => (iso ? fmt.format(new Date(iso)) : null);

// Translates the scraper's short error codes into sentences for visitors.
function explainError(error: string | null, ticker: string): string {
  if (error === "unknown ticker") return `CNBC doesn't recognise the ticker ${ticker}.`;
  return `We couldn't load stock data for ${ticker} right now. Please try again later.`;
}

// ---------- The filled card ----------

// Async Server Component: React waits for the data here, inside the Suspense
// boundary above, while the rest of the page is already on screen.
async function StockDetails({ ticker }: { ticker: string }) {
  // Scrapes CNBC only if our saved copy is more than 24 hours old (see stock-snapshot.ts).
  const data = await getCompanyStockSnapshot(ticker);

  // No usable data at all: either the ticker is wrong, CNBC failed on our one daily
  // try, or (rarely) another visitor's first-ever scrape is still running.
  if (!data?.quote) {
    return (
      <div className={`${CARD} flex min-h-40 items-center justify-center text-center`}>
        <p className="m-0 text-white/60">
          {data?.error
            ? explainError(data.error, ticker)
            : `Stock data for ${ticker} is being fetched. Refresh in a moment.`}
        </p>
      </div>
    );
  }

  const { quote, news, scrapedAt, error } = data;
  return (
    <div className={`${CARD} space-y-6`}>
      <QuoteSummary quote={quote} />
      <QuoteStats quote={quote} />
      <NewsList news={news} />
      {/* Credit the source, and say how fresh the numbers are. We cache for up to a
          day, so visitors should know this isn't a live price. Linking with
          quote.symbol (CNBC's own spelling, e.g. BRK.B) means the link always works. */}
      <p className="m-0 text-sm text-white/50">
        Market data and headlines from{" "}
        <a href={cnbcQuoteUrl(quote.symbol)} target="_blank" rel="noopener noreferrer">
          CNBC
        </a>
        {scrapedAt && <> · checked {formatWith(quoteTime, scrapedAt)}</>} · refreshed at most once a day.
        {/* The latest daily attempt failed, but we still have yesterday's data. */}
        {error && <> The latest update failed, so this may be out of date.</>}
      </p>
    </div>
  );
}

// Big price, coloured daily change, and what/where the stock is.
function QuoteSummary({ quote }: { quote: StockQuote }) {
  // Lime for up, red for down, grey for unchanged: the usual market colours.
  const changeColor =
    quote.direction === "UP" ? "text-lime-pop" : quote.direction === "DOWN" ? "text-red-400" : "text-white/60";
  // An arrow as well as colour, so the direction is clear to colour-blind readers too.
  const arrow = quote.direction === "UP" ? "▲" : quote.direction === "DOWN" ? "▼" : "";
  return (
    <div>
      <p className="m-0 text-sm uppercase tracking-wide text-white/60">
        {quote.name} · {quote.symbol}
        {quote.exchange && <> · {quote.exchange}</>}
      </p>
      <div className="flex flex-wrap items-baseline gap-x-4">
        <span className="text-5xl font-extrabold tracking-tight">
          {quote.last ?? "—"}
          {quote.currency && <span className="ml-2 text-xl font-semibold text-white/60">{quote.currency}</span>}
        </span>
        {quote.change && (
          <span className={`text-xl font-bold ${changeColor}`}>
            {arrow} {quote.change}
            {quote.changePct && <> ({quote.changePct})</>}
          </span>
        )}
      </div>
      {quote.lastTime && <p className="m-0 text-sm text-white/50">As of {formatWith(quoteTime, quote.lastTime)}</p>}
    </div>
  );
}

// A grid of the key numbers. Each one is optional (CNBC leaves some out, e.g. no
// dividend), so we build a list and drop the empty ones instead of showing blanks.
function QuoteStats({ quote }: { quote: StockQuote }) {
  const range = (low: string | null, high: string | null) => (low && high ? `${low} – ${high}` : null);
  const stats: [label: string, value: string | null][] = [
    ["Market cap", quote.marketCap],
    ["P/E ratio", quote.peRatio],
    ["EPS", quote.eps],
    ["Dividend yield", quote.dividendYield],
    ["Day range", range(quote.low, quote.high)],
    ["52-week range", range(quote.yearLow, quote.yearHigh)],
    ["Volume", quote.volume],
    ["Industry", quote.industry],
  ];
  const shown = stats.filter(([, value]) => value);
  if (shown.length === 0) return null;
  return (
    // <dl> (description list) is the right HTML for label/value pairs.
    <dl className="m-0 grid grid-cols-2 gap-4 sm:grid-cols-4">
      {shown.map(([label, value]) => (
        <div key={label}>
          <dt className="text-xs uppercase tracking-wide text-white/50">{label}</dt>
          <dd className="m-0 font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

// Recent headlines, each linking to the full article on its own site.
function NewsList({ news }: { news: NewsItem[] }) {
  if (news.length === 0) return <p className="m-0 text-white/60">No recent stories.</p>;
  return (
    <div>
      <h3 className="mb-3 text-lg font-bold">Recent stories</h3>
      <ul className="m-0 list-none space-y-3 p-0">
        {news.map((n) => (
          <li key={n.url}>
            {/* target="_blank" opens the article in a new tab; rel="noopener noreferrer"
                stops that outside page from controlling or seeing our tab. The URL is
                always https (checked by the scraper), so it can't run script. */}
            <a href={n.url} target="_blank" rel="noopener noreferrer" className="font-semibold">
              {n.title}
            </a>
            <p className="m-0 text-sm text-white/50">
              {n.source}
              {n.publishedAt && <> · {formatWith(newsDate, n.publishedAt)}</>}
              {/* CNBC Pro stories need a paid subscription to read in full. */}
              {n.premium && (
                <span className="ml-2 rounded-full bg-electric px-2 py-0.5 text-xs font-bold text-white">Pro</span>
              )}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}
