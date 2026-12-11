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
import NewsCarousel from "./NewsCarousel";
import StoryPicture from "./StoryPicture";

// Shared look for the card, so the empty, loading and filled states line up.
// No `.panel` class on purpose: that class draws the bone border and the hard yellow offset
// shadow, and the stock & news block is meant to sit on the page without a frame.
const CARD = "p-6";

// The part the profile page uses. `ticker` is companies.stock_ticker (null if unset).
export default function CompanyStock({ ticker, companyName }: { ticker: string | null; companyName: string }) {
  return (
    // aria-labelledby ties the section to its heading for screen readers.
    <section aria-labelledby="stock-heading" className="my-8">
      <h2 id="stock-heading" className="section-heading">Stock &amp; news</h2>
      {ticker ? (
        <Suspense fallback={<LoadingCard ticker={ticker} />}>
          <StockDetails ticker={ticker} />
        </Suspense>
      ) : (
        // Situation 1: nothing to scrape, so we never call CNBC for this company.
        <div className={`${CARD} flex min-h-40 items-center justify-center text-center`}>
          <p className="m-0 text-muted">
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
      <p className="text-muted">Loading {ticker} stock data…</p>
      <div className="animate-pulse space-y-3">
        <div className="h-10 w-48 bg-bone/15" />
        <div className="h-4 w-full bg-bone/15" />
        <div className="h-4 w-2/3 bg-bone/15" />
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
        <p className="m-0 text-muted">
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
      <p className="m-0 text-sm text-muted">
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
  // Yellow for up, red for down, grey for unchanged (yellow and red both read on the black card). The arrow below carries the direction too.
  const changeColor =
    quote.direction === "UP" ? "text-lime-pop" : quote.direction === "DOWN" ? "text-signal" : "text-muted";
  // An arrow as well as colour, so the direction is clear to colour-blind readers too.
  const arrow = quote.direction === "UP" ? "▲" : quote.direction === "DOWN" ? "▼" : "";
  return (
    <div>
      <p className="label-mono m-0 text-muted">
        {quote.name} · {quote.symbol}
        {quote.exchange && <> · {quote.exchange}</>}
      </p>
      <div className="flex flex-wrap items-baseline gap-x-4">
        <span className="font-display text-7xl leading-none">
          {quote.last ?? "—"}
          {quote.currency && <span className="label-mono ml-2 text-muted">{quote.currency}</span>}
        </span>
        {quote.change && (
          <span className={`font-display text-3xl ${changeColor}`}>
            {arrow} {quote.change}
            {quote.changePct && <> ({quote.changePct})</>}
          </span>
        )}
      </div>
      {quote.lastTime && <p className="m-0 text-sm text-muted">As of {formatWith(quoteTime, quote.lastTime)}</p>}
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
          <dt className="label-mono text-muted">{label}</dt>
          <dd className="m-0 font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

// Recent headlines as story cards in a sideways-scrolling carousel (NewsCarousel.tsx draws the
// row and its arrows; the cards below are plain server-rendered HTML passed to it). Comments used
// to live in an accordion on each card; they were taken off the cards for now. A forum with a
// thread per story is planned, and each card will link to its thread. The stored stories and
// comment tables behind that are still in the database, see "News comments" in CLAUDE.md.
function NewsList({ news }: { news: NewsItem[] }) {
  if (news.length === 0) return <p className="m-0 text-muted">No recent stories.</p>;
  return (
    <div>
      {/* `mt-10`: space above, so the heading doesn't sit tight under the stock numbers. */}
      <h3 className="mb-4 mt-10 text-4xl">Recent stories</h3>
      <NewsCarousel label="Recent stories">
        {news.map((n) => (
          // A card with no border: a slightly lighter block set apart by its fill and the gap. Every
          // card is the same size (500px wide, or the row's width minus a sliver of the next card on
          // a narrow screen, so there is always a hint that more is to the right), `shrink-0` stops the
          // row squeezing it, and `snap-start` makes it stop at the left edge when scrolling.
          <li key={n.url} className="flex h-[500px] w-[min(500px,calc(100%-2rem))] shrink-0 snap-start flex-col overflow-hidden bg-ink-soft">
            <StoryPicture image={n.image} source={n.source} />
            <div className="flex flex-1 flex-col px-5 pb-5 pt-4">
              {/* target="_blank" opens the article in a new tab; rel="noopener noreferrer"
                  stops that outside page from controlling or seeing our tab. The URL is
                  always https (checked by the scraper), so it can't run script. */}
              <a href={n.url} target="_blank" rel="noopener noreferrer" className="line-clamp-3 text-2xl font-bold leading-snug">
                {n.title}
              </a>
              {/* A paywalled story says so right above its summary, in words (not only a colour), so
                  nobody clicks through and hits a login wall by surprise. CNBC marks its own Pro
                  stories with `premium`; it does NOT mark paywalls on partner sites, so those can't
                  be flagged (the text only claims what the data says). */}
              {n.premium && (
                <p className="tag m-0 mt-3 w-fit">
                  {n.source === "CNBC" ? "CNBC Pro: subscription needed" : "Subscription needed"} to read the full story
                </p>
              )}
              {/* CNBC's own short summary (plain text; React escapes it). Four lines at most,
                  so every card keeps the same shape. It is not the article. */}
              {n.summary && (
                // Three lines instead of four when the card also carries the paywall notice, so the
                // longest case (three-line headline + notice + summary + source line) still fits
                // the card's fixed 500px height. (A headline is cut at three lines for the same reason.)
                <p className={`m-0 mt-3 text-base leading-normal ${n.premium ? "line-clamp-3" : "line-clamp-4"}`}>{n.summary}</p>
              )}
              <p className="m-0 mt-3 text-base text-muted">
                {n.source}
                {n.publishedAt && <> · {formatWith(newsDate, n.publishedAt)}</>}
              </p>
            </div>
          </li>
        ))}
      </NewsCarousel>
    </div>
  );
}
