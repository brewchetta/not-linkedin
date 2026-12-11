// Re-scrapes CNBC for every company that has a stock ticker, slowly and politely, and stores the
// result exactly like the website does (so the company score, the stock card and the front-page
// scoreboard all pick it up).
//
// Usage:
//   npm run stock:rescrape -- --dry-run          show the plan; reads the database, calls nobody
//   npm run stock:rescrape -- --yes              do it against the project in .env.local (the HOSTED one)
//   npm run stock:rescrape -- --local            do it against the local Docker stack (no --yes needed)
//   Options: --limit N (only the first N tickers, e.g. --limit 1 to test), --min-delay S / --max-delay S
//   (seconds between requests, default 25 and 55, never under 10), --no-claude (score headlines with
//   the built-in word list instead of Claude).
//
// HOW IT STAYS POLITE (the rules live in src/lib/rescrape-plan.ts, which has the tests)
//   - ONE request at a time, never in parallel, with a random pause between requests.
//   - Tickers in a random order, so a run that stops early doesn't always leave the same ones stale.
//   - The honest User-Agent from src/lib/cnbc.ts ("NotLinkedIn/0.1 (educational project)"). We do not
//     pretend to be a browser and we do not try to get round a block.
//   - The database's once-a-day claim (`claim_stock_scrape`): a ticker scraped in the last 24 hours is
//     skipped, so no ticker is requested twice a day, however often this is run.
//   - It STOPS at the first HTTP 403, 429 or 503 from CNBC, or after 3 failures in a row.
//   - Ctrl-C finishes the request in progress, then stops cleanly.
//
// Headline sentiment goes through Claude when ANTHROPIC_API_KEY is set (headline titles and the
// company name are sent to Anthropic, as when the website refreshes a company); never any user data.
import { createClient } from "@supabase/supabase-js";
import { fetchCnbcSnapshot } from "../src/lib/cnbc.ts";
import { scoreHeadlines } from "../src/lib/sentiment.ts";
import { saveScrape, saveScrapeFailure } from "../src/lib/stock-store.ts";
import {
  DEFAULT_MAX_DELAY_SECONDS,
  DEFAULT_MIN_DELAY_SECONDS,
  delayMs,
  estimateSeconds,
  parseDelayRange,
  shuffle,
  stopReason,
  uniqueTickers,
  type Outcome,
} from "../src/lib/rescrape-plan.ts";
import { connectionFor } from "./knowledge-connection.ts";

// ---------- Reading the command line ----------
const args = process.argv.slice(2);
const has = (name: string) => args.includes(name);
function numberOption(name: string, fallback: number): number {
  const i = args.indexOf(name);
  return i === -1 ? fallback : Number(args[i + 1]);
}

const useLocal = has("--local");
const dryRun = has("--dry-run");
const useClaude = !has("--no-claude");
const limit = numberOption("--limit", Number.POSITIVE_INFINITY);

const delays = parseDelayRange(numberOption("--min-delay", DEFAULT_MIN_DELAY_SECONDS), numberOption("--max-delay", DEFAULT_MAX_DELAY_SECONDS));
if (!delays.ok) {
  console.error(`Stopping: ${delays.error}.`);
  process.exit(1);
}
if (!(limit >= 1)) {
  console.error("Stopping: --limit needs a whole number of 1 or more.");
  process.exit(1);
}

// ---------- Connecting ----------
const connection = connectionFor(useLocal);
const admin = createClient(connection.url, connection.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
// Show WHICH database, by host only. Never print a key.
console.log(`Database: ${new URL(connection.url).host}${useLocal ? " (local)" : " (HOSTED)"}`);

// ---------- Working out the plan ----------
const { data: companyRows, error: companyError } = await admin.from("companies").select("stock_ticker").not("stock_ticker", "is", null);
if (companyError) {
  console.error(`Could not read the companies: ${companyError.message}`);
  process.exit(1);
}
const allTickers = uniqueTickers((companyRows ?? []).map((r) => r.stock_ticker as string | null));
const tickers = shuffle(allTickers, Math.random).slice(0, limit);

// Which of them were scraped in the last 24 hours (so the claim would refuse them)? Only for the plan:
// the real decision is always the database's claim, made right before each request.
const DAY_MS = 24 * 60 * 60 * 1000;
const { data: snapshotRows } = await admin.from("company_stock_snapshots").select("ticker, scraped_at").in("ticker", tickers);
const fresh = new Set(
  (snapshotRows ?? []).filter((r) => r.scraped_at && Date.now() - Date.parse(r.scraped_at as string) < DAY_MS).map((r) => r.ticker as string),
);
const expectedRequests = tickers.filter((t) => !fresh.has(t)).length;

const minutes = (seconds: number) => `${Math.round(seconds / 60)} min`;
console.log(
  `\n${allTickers.length} tickers in the database${tickers.length < allTickers.length ? `, doing ${tickers.length} (--limit)` : ""}.\n` +
    `${fresh.size} scraped in the last 24 h (will be skipped), so about ${expectedRequests} requests to CNBC.\n` +
    `One at a time, ${delays.range.minSeconds}-${delays.range.maxSeconds} s apart, in random order: about ${minutes(estimateSeconds(expectedRequests, delays.range))} in all.\n` +
    `Headline sentiment: ${useClaude && process.env.ANTHROPIC_API_KEY ? "Claude" : "built-in word list"}.\n`,
);
console.log(`Order: ${tickers.map((t) => (fresh.has(t) ? `${t} (skip)` : t)).join(", ")}\n`);

if (dryRun) {
  console.log("Dry run: nothing was requested or written.");
  process.exit(0);
}
if (!useLocal && !has("--yes")) {
  console.error("This writes to the HOSTED database and calls CNBC. Run it again with --yes to go ahead (or --dry-run to look first).");
  process.exit(1);
}

// ---------- Ctrl-C: finish the current request, then stop ----------
let stopRequested = false;
let wake: (() => void) | null = null;
process.on("SIGINT", () => {
  if (stopRequested) process.exit(130); // a second Ctrl-C means "now"
  stopRequested = true;
  console.log("\nCtrl-C: finishing what is in progress, then stopping...");
  wake?.(); // end a pause early
});
const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    wake = () => {
      clearTimeout(timer);
      resolve();
    };
  });

// ---------- Doing it ----------
const claudeKey = useClaude ? process.env.ANTHROPIC_API_KEY : undefined;
const outcomes: Outcome[] = [];
const stamp = () => new Date().toLocaleTimeString("en-GB");
let attempted = 0;
let stoppedBecause: string | null = null;

for (const ticker of tickers) {
  if (stopRequested) {
    stoppedBecause = "stopped by you (Ctrl-C)";
    break;
  }
  attempted++;

  // The database decides whether this ticker may be requested now (once per 24 h). An error here
  // means we can't tell, so we stop rather than guess.
  const { data: claimed, error: claimError } = await admin.rpc("claim_stock_scrape", { p_ticker: ticker });
  if (claimError) {
    stoppedBecause = `could not ask the database whether ${ticker} may be scraped (${claimError.code ?? "error"})`;
    break;
  }
  if (claimed !== true) {
    outcomes.push({ kind: "skipped" });
    console.log(`${stamp()}  ${ticker.padEnd(7)} skipped (scraped in the last 24 h)`);
    continue; // no request was made, so no pause either
  }

  const result = await fetchCnbcSnapshot(ticker);
  if (!result.ok) {
    await saveScrapeFailure(admin, ticker, result.error);
    outcomes.push(result.error === "unknown ticker" ? { kind: "unknown_ticker" } : { kind: "failed", error: result.error });
    console.log(`${stamp()}  ${ticker.padEnd(7)} FAILED: ${result.error}`);
  } else {
    const { quote, news } = result.snapshot;
    const sentiment = await scoreHeadlines(quote.name, news, claudeKey);
    await saveScrape(admin, ticker, quote, news, sentiment);
    outcomes.push({ kind: "ok" });
    console.log(
      `${stamp()}  ${ticker.padEnd(7)} ok: ${quote.name}, last ${quote.last}, ${news.length} headlines (${sentiment.method})`,
    );
  }

  stoppedBecause = stopReason(outcomes);
  if (stoppedBecause) break;

  // A real request was made: wait a random while before the next one (not after the last).
  if (attempted < tickers.length && !stopRequested) {
    const wait = delayMs(Math.random, delays.range);
    console.log(`${stamp()}  waiting ${Math.round(wait / 1000)} s...`);
    await pause(wait);
  }
}

// ---------- Report ----------
const count = (kind: Outcome["kind"]) => outcomes.filter((o) => o.kind === kind).length;
console.log(
  `\nDone: ${count("ok")} refreshed, ${count("skipped")} skipped (fresh), ${count("unknown_ticker")} unknown to CNBC, ${count("failed")} failed, ` +
    `${tickers.length - attempted} not attempted.`,
);
if (stoppedBecause) {
  console.log(`Stopped early: ${stoppedBecause}.`);
  process.exit(2);
}
