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
import Link from "next/link";
import { Suspense } from "react";
import { discussLinkLabel, indexStoryThreads, storyDiscussHref, threadHref, type StoryThreadRow } from "@/lib/board";
import { cnbcQuoteUrl, type NewsItem, type StockQuote } from "@/lib/cnbc";
import { getCompanyStockSnapshot } from "@/lib/stock-snapshot";
import { createClient } from "@/lib/supabase/server";
import NewsCarousel from "./NewsCarousel";
import StoryPicture from "./StoryPicture";

// Shared look for the card, so the empty, loading and filled states line up.
// No `.card` class on purpose: the stock & news block is meant to sit on the page without a frame.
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
        <div className="h-10 w-48 bg-fg/5" />
        <div className="h-4 w-full bg-fg/5" />
        <div className="h-4 w-2/3 bg-fg/5" />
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

  const { quote, news, scrapedAt, error, storyIds } = data;

  // Which of these stories already have a Happy Hour thread, and how many replies. One call for
  // the whole card, using the VIEWER's own session (the board's functions only answer signed-in
  // callers). If it fails the cards just say "Start the discussion", which still works.
  const storyIdList = Object.values(storyIds ?? {});
  let threads: ReturnType<typeof indexStoryThreads> = indexStoryThreads([]);
  if (storyIdList.length > 0) {
    const supabase = await createClient();
    const { data: rows } = await supabase.rpc("get_board_story_threads", { p_story_ids: storyIdList });
    threads = indexStoryThreads((rows ?? []) as StoryThreadRow[]);
  }
  return (
    <div className={`${CARD} space-y-6`}>
      <QuoteSummary quote={quote} />
      <QuoteStats quote={quote} />
      <NewsList news={news} storyIds={storyIds ?? {}} threads={threads} />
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
  // Main text colour for up, the danger red for down, soft grey for unchanged. The arrow below carries the direction too.
  const changeColor =
    quote.direction === "UP" ? "text-fg" : quote.direction === "DOWN" ? "text-danger" : "text-muted";
  // An arrow as well as colour, so the direction is clear to colour-blind readers too.
  const arrow = quote.direction === "UP" ? "▲" : quote.direction === "DOWN" ? "▼" : "";
  return (
    <div>
      <p className="eyebrow m-0 text-muted">
        {quote.name} · {quote.symbol}
        {quote.exchange && <> · {quote.exchange}</>}
      </p>
      <div className="flex flex-wrap items-baseline gap-x-4">
        <span className="font-heading text-6xl leading-none">
          {quote.last ?? "—"}
          {quote.currency && <span className="eyebrow ml-2 text-muted">{quote.currency}</span>}
        </span>
        {quote.change && (
          <span className={`font-heading text-2xl ${changeColor}`}>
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
    // On phones (owner, Dec 18 2026) the numbers STACK, one per line: a single column where each pair is a row
    // with the name at the left and the value at the right (`flex justify-between`; `text-right` lets a long
    // value such as a range wrap neatly). Same look as the review categories in CompanyReviews.tsx. From `sm`
    // up it is the four-across grid again, each pair a small block (`sm:block`).
    <dl className="m-0 grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-4 sm:gap-y-4">
      {shown.map(([label, value]) => (
        <div key={label} className="flex items-baseline justify-between gap-4 border-b border-line/20 pb-2 sm:block sm:border-0 sm:pb-0">
          <dt className="eyebrow text-muted">{label}</dt>
          <dd className="m-0 text-right font-semibold sm:text-left">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

// Recent headlines as story cards in a sideways-scrolling carousel (NewsCarousel.tsx draws the
// row and its arrows; the cards below are plain server-rendered HTML passed to it). Each card ends
// with a "Discuss" link to the story's Happy Hour thread (see "Happy Hour board" in CLAUDE.md): the
// first comment on a story creates its thread, so a story with no thread yet says "Start the
// discussion" and leads to a page with the comment form. (The old comment accordion is gone.)
// `storyIds` maps a headline's link to its stored story id; `threads` maps a story id to its thread.
function NewsList({
  news,
  storyIds,
  threads,
}: {
  news: NewsItem[];
  storyIds: Record<string, string>;
  threads: ReturnType<typeof indexStoryThreads>;
}) {
  if (news.length === 0) return <p className="m-0 text-muted">No recent stories.</p>;
  return (
    <div>
      {/* `mt-10`: space above, so the heading doesn't sit tight under the stock numbers. */}
      <h3 className="mb-4 mt-10 text-2xl">Recent stories</h3>
      <NewsCarousel label="Recent stories">
        {news.map((n) => (
          // A card with no border: the raised surface, set apart by its fill and the gap. Every
          // card is the same size (500px wide, or the row's width minus a sliver of the next card on
          // a narrow screen, so there is always a hint that more is to the right), `shrink-0` stops the
          // row squeezing it, and `snap-start` makes it stop at the left edge when scrolling.
          // On phones the cards are not in a row at all: they stack (see NewsCarousel.tsx), each one the full
          // width and as tall as its own text (`w-full`, no fixed height); the fixed 500px size is `sm:` and up.
          <li key={n.url} className="flex w-full shrink-0 snap-start flex-col overflow-hidden bg-raised rounded-2xl sm:h-[500px] sm:w-[min(500px,calc(100%-2rem))]">
            <StoryPicture image={n.image} source={n.source} />
            <div className="flex flex-1 flex-col px-5 pb-5 pt-4">
              {/* target="_blank" opens the article in a new tab; rel="noopener noreferrer"
                  stops that outside page from controlling or seeing our tab. The URL is
                  always https (checked by the scraper), so it can't run script. */}
              <a href={n.url} target="_blank" rel="noopener noreferrer" className="line-clamp-3 font-heading text-xl leading-snug">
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
              {/* The bottom row: the source and date on the left, the discussion link on the right. They share
                  ONE row (a second row would push the tightest cards past their fixed 500px height). `mt-auto`
                  pins the row to the card's bottom edge; the source text is cut with an ellipsis (`truncate`)
                  instead of wrapping, so a long source name can never make the row two lines tall.
                  That is for the fixed-height cards from `sm` up. On phones the cards are as tall as their text,
                  so the row may wrap (`flex-wrap`) and the source line is not cut: if the source and the discuss
                  link do not fit side by side, the link drops to its own line. */}
              <div className="mt-auto flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 pt-3 text-base sm:flex-nowrap">
                <p className="m-0 min-w-0 text-muted sm:truncate">
                  {n.source}
                  {n.publishedAt && <> · {formatWith(newsDate, n.publishedAt)}</>}
                </p>
                <DiscussLink storyId={storyIds[n.url]} thread={storyIds[n.url] ? threads[storyIds[n.url]] : undefined} />
              </div>
            </div>
          </li>
        ))}
      </NewsCarousel>
    </div>
  );
}

// The link at the right of a story card's bottom row. With no stored story id (no service key, or
// migration 0022 not applied) there is nothing to discuss, so no link is drawn. A story WITH a thread
// links straight to it, with the reply count; one without links to the page that starts the discussion.
function DiscussLink({ storyId, thread }: { storyId: string | undefined; thread: { threadId: string; replyCount: number } | undefined }) {
  if (!storyId) return null;
  return (
    <Link
      href={thread ? threadHref(thread.threadId) : storyDiscussHref(storyId)}
      className="shrink-0 whitespace-nowrap font-mono text-base font-bold"
    >
      {discussLinkLabel(thread?.replyCount ?? null)} →
    </Link>
  );
}
