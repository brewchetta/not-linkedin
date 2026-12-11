// Tests for src/lib/stock-store.ts (the database writes after a CNBC scrape). Run with `npm test`.
//
// The Supabase client is a small recording fake: it remembers every call so a test can check WHAT was
// written and in WHAT ORDER. (The real tables are covered by the integration tests and by running the
// re-scrape against the local stack.)
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { NewsItem, StockQuote } from "./cnbc.ts";
import type { SentimentData } from "./sentiment.ts";
import { quoteDay, saveScrape, saveScrapeFailure } from "./stock-store.ts";

type Call = { kind: string; table?: string; name?: string; values?: unknown; filter?: [string, unknown]; options?: unknown };

function fakeAdmin() {
  const calls: Call[] = [];
  const client = {
    from: (table: string) => ({
      update: (values: unknown) => ({
        eq: (column: string, value: unknown) => {
          calls.push({ kind: "update", table, values, filter: [column, value] });
          return Promise.resolve({ error: null });
        },
      }),
      upsert: (values: unknown, options: unknown) => {
        calls.push({ kind: "upsert", table, values, options });
        return Promise.resolve({ error: null });
      },
    }),
    rpc: (name: string, values: unknown) => {
      calls.push({ kind: "rpc", name, values });
      return Promise.resolve({ error: null });
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}

const quote = (over: Partial<StockQuote>) => ({ name: "Acme Inc", last: "1,234.50", lastTime: "2026-12-04T21:00:00.000Z", ...over }) as StockQuote;
const news = [{ title: "t", url: "https://example.test/1" }] as unknown as NewsItem[];
const sentiment: SentimentData = { method: "word-list", scoredAt: "2026-12-05T00:00:00.000Z", scores: { "https://example.test/1": 0.25 } };

describe("quoteDay", () => {
  it("is the date CNBC says the price is from (a weekend scrape records Friday)", () => {
    assert.equal(quoteDay(quote({ lastTime: "2026-12-04T21:00:00.000Z" })), "2026-12-04");
  });
  it("falls back to today's date when the quote has no time", () => {
    assert.equal(quoteDay(quote({ lastTime: null })), new Date().toISOString().slice(0, 10));
  });
});

describe("saveScrape", () => {
  it("writes the quote and news, then the sentiment, then the stories, then today's price, in that order", async () => {
    const { client, calls } = fakeAdmin();
    const q = quote({});
    await saveScrape(client, "ACME", q, news, sentiment);
    assert.deepEqual(calls, [
      { kind: "update", table: "company_stock_snapshots", values: { quote: q, news, error: null }, filter: ["ticker", "ACME"] },
      { kind: "update", table: "company_stock_snapshots", values: { sentiment }, filter: ["ticker", "ACME"] },
      { kind: "rpc", name: "sync_news_stories", values: { p_ticker: "ACME", p_items: news } },
      // "1,234.50" is read as the number 1234.5, and the day comes from lastTime.
      { kind: "upsert", table: "company_stock_history", values: { ticker: "ACME", day: "2026-12-04", last: 1234.5 }, options: { onConflict: "ticker,day" } },
    ]);
  });

  it("clears an earlier error when the scrape worked (error: null)", async () => {
    const { client, calls } = fakeAdmin();
    await saveScrape(client, "ACME", quote({}), news, sentiment);
    assert.deepEqual((calls[0].values as { error: unknown }).error, null);
  });

  it("records no price for a quote without a usable one (missing, text, zero or negative)", async () => {
    for (const last of [null, "N/A", "0", "-5"]) {
      const { client, calls } = fakeAdmin();
      await saveScrape(client, "ACME", quote({ last }), news, sentiment);
      assert.equal(calls.some((c) => c.kind === "upsert"), false, `last = ${last}`);
      assert.equal(calls.length, 3, `the other three writes still happen when last = ${last}`);
    }
  });

  it("records a price of 0.01 (the smallest sensible one)", async () => {
    const { client, calls } = fakeAdmin();
    await saveScrape(client, "ACME", quote({ last: "0.01" }), news, sentiment);
    assert.equal(calls.some((c) => c.kind === "upsert"), true);
  });
});

describe("saveScrapeFailure", () => {
  it("saves only the reason, so the old quote and news stay", async () => {
    const { client, calls } = fakeAdmin();
    await saveScrapeFailure(client, "ACME", "CNBC responded 500");
    assert.deepEqual(calls, [
      { kind: "update", table: "company_stock_snapshots", values: { error: "CNBC responded 500" }, filter: ["ticker", "ACME"] },
    ]);
  });
});
