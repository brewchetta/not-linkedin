// Live check of the CNBC scraper: downloads ONE real quote page and prints what
// our parser reads from it. Handy when CNBC changes its page and you want to see
// whether we still understand it.
//
// Usage:  npm run scrape:cnbc -- XEL
//         (the `--` passes "XEL" through npm to this script; XEL is the default)
//
// This calls CNBC directly, with no database and no 24-hour cache, so please don't
// run it in a loop. The app itself goes through src/lib/stock-snapshot.ts, which
// enforces the once-a-day limit.
import { cnbcQuoteUrl, fetchCnbcSnapshot } from "../src/lib/cnbc.ts";

const ticker = process.argv[2] ?? "XEL";
console.log(`Fetching ${cnbcQuoteUrl(ticker.toUpperCase())} ...\n`);

const result = await fetchCnbcSnapshot(ticker);
if (!result.ok) {
  console.error(`Scrape failed: ${result.error}`);
  process.exit(1); // non-zero exit code = "something went wrong", for scripts/CI
}

const { quote, news } = result.snapshot;
console.log(`${quote.name} (${quote.symbol}, ${quote.exchange ?? "?"})`);
console.log(`Last: ${quote.last} ${quote.currency ?? ""}  ${quote.change} (${quote.changePct})  as of ${quote.lastTime}`);
console.log(`Market cap ${quote.marketCap} · P/E ${quote.peRatio} · Yield ${quote.dividendYield} · 52w ${quote.yearLow}–${quote.yearHigh}`);
console.log(`Industry: ${quote.industry}\n`);
console.log(`${news.length} headlines:`);
for (const n of news) {
  console.log(`- [${n.source}${n.premium ? ", Pro" : ""}] ${n.title}\n  ${n.url}  (${n.publishedAt ?? "no date"})`);
}
console.log("\nFull parsed object:\n" + JSON.stringify(result.snapshot.quote, null, 2));
