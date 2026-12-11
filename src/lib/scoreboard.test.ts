// Tests for src/lib/scoreboard.ts (which companies are on the front-page scoreboard, and in what order).
// Run with `npm test`.
//
// Every expected score is worked out by hand. The review part of a score shrinks the average toward a
// neutral 3 with 3 imaginary 3-star reviews:
//     shrunk = (count * average + 3 * 3) / (count + 3)          score = (shrunk - 1) / 4 * 100
// With NO market data a company's score is just that (the other parts are left out and the weights
// re-normalised, so reviews count 100%), rounded to a whole number with Math.round.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MIN_SCOREBOARD_REVIEWS, SCOREBOARD_SIZE, rankScoreboard, type ScoreboardInputRow } from "./scoreboard.ts";
import { AVERAGE_KEYS } from "./company-score-inputs.ts";

const NOW = new Date("2026-12-01T12:00:00Z");

// A row as get_scoreboard_inputs() returns it, with the same average in all six columns.
function row(name: string, count: number | string, average: number, extra: Partial<ScoreboardInputRow> = {}): ScoreboardInputRow {
  return {
    company_id: `id-${name}`,
    handle: name.toLowerCase().replace(/\s+/g, "-"),
    display_name: name,
    avatar_url: null,
    industry: "Testing",
    stock_ticker: null,
    review_count: count,
    avg_overall: average,
    avg_culture: average,
    avg_compensation: average,
    avg_work_life_balance: average,
    avg_management: average,
    avg_career_growth: average,
    ...extra,
  };
}

describe("the policy numbers", () => {
  // Pinned with literals so a change to the constants has to change this test too.
  it("needs 3 reviews and lists 10 companies", () => {
    assert.equal(MIN_SCOREBOARD_REVIEWS, 3);
    assert.equal(SCOREBOARD_SIZE, 10);
  });
});

describe("rankScoreboard: who qualifies", () => {
  it("includes a company with exactly 3 reviews and leaves out one with 2", () => {
    // 3 reviews at 4.0: shrunk = (12 + 9) / 6 = 3.5, score = 2.5 / 4 * 100 = 62.5 -> 63.
    // 2 reviews at 5.0 would be (10 + 9) / 5 = 3.8 -> 70, which would win if the floor were missing.
    const board = rankScoreboard([row("Three", 3, 4), row("Two", 2, 5)], {}, NOW);
    assert.deepEqual(board.map((e) => e.name), ["Three"]);
    assert.equal(board[0].score, 63);
  });

  it("leaves out a company with no reviews, and one whose count is not a number", () => {
    const board = rankScoreboard([row("None", 0, 0), row("Garbage", "lots", 5), row("Ok", 3, 4)], {}, NOW);
    assert.deepEqual(board.map((e) => e.name), ["Ok"]);
  });

  it("accepts the review count as a numeric string (Postgres bigint)", () => {
    const board = rankScoreboard([row("Text", "3", 4)], {}, NOW);
    assert.equal(board.length, 1);
    assert.equal(board[0].reviewCount, 3);
  });

  it("is empty when nobody qualifies", () => {
    assert.deepEqual(rankScoreboard([], {}, NOW), []);
    assert.deepEqual(rankScoreboard([row("Two", 2, 5)], {}, NOW), []);
  });
});

describe("rankScoreboard: scores and order", () => {
  it("scores each company by hand-computed numbers and sorts highest first", () => {
    const rows = [
      row("A four", 3, 4), //   (12 + 9) / 6 = 3.5      -> 62.5   -> 63
      row("B five", 3, 5), //   (15 + 9) / 6 = 4        -> 75     -> 75
      row("C three", 5, 3), //  (15 + 9) / 8 = 3        -> 50     -> 50
      row("D big", 10, 4.5), // (45 + 9) / 13 = 4.1538  -> 78.846 -> 79
      row("E two", 3, 2), //    (6 + 9) / 6 = 2.5       -> 37.5   -> 38
    ];
    const board = rankScoreboard(rows, {}, NOW);
    assert.deepEqual(
      board.map((e) => [e.name, e.score, e.rank]),
      [
        ["D big", 79, 1],
        ["B five", 75, 2],
        ["A four", 63, 3],
        ["C three", 50, 4],
        ["E two", 38, 5],
      ],
    );
  });

  it("breaks a tie on more reviews first, then on name, and gives tied companies the same rank", () => {
    const rows = [
      row("Zed", 3, 4), //       63
      row("Acme", 3, 4), //      63
      // 4 reviews at 3.875: shrunk = (15.5 + 9) / 7 = 3.5 -> 62.5 -> 63 as well, but with MORE reviews.
      row("Many", 4, 3.875),
      row("Lower", 3, 3), //     (9 + 9) / 6 = 3 -> 50
    ];
    const board = rankScoreboard(rows, {}, NOW);
    assert.deepEqual(
      board.map((e) => [e.name, e.score, e.rank]),
      [
        ["Many", 63, 1],
        ["Acme", 63, 1],
        ["Zed", 63, 1],
        ["Lower", 50, 4], // 1, 1, 1 then 4: the three tied companies used up places 1-3
      ],
    );
  });

  it("lists at most 10, cutting the 11th (and numbers them 1 to 10)", () => {
    // Averages 5, 4.75, ... 2.5 with 3 reviews each: score = 12.5 * average + 12.5, all different:
    // 75, 72, 69, 66, 63, 59, 56, 53, 50, 47, 44 (rounded).
    const rows = Array.from({ length: 11 }, (_, i) => row(`Co ${String(i).padStart(2, "0")}`, 3, 5 - i * 0.25));
    const board = rankScoreboard([...rows].reverse(), {}, NOW);
    assert.equal(board.length, 10);
    assert.deepEqual(board.map((e) => e.name), rows.slice(0, 10).map((r) => r.display_name));
    assert.deepEqual(board.map((e) => e.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.equal(board[9].score, 47);
  });

  it("lists exactly 10 when exactly 10 qualify", () => {
    const rows = Array.from({ length: 10 }, (_, i) => row(`Co ${i}`, 3, 5 - i * 0.25));
    assert.equal(rankScoreboard(rows, {}, NOW).length, 10);
  });
});

describe("rankScoreboard: market data", () => {
  const history = [
    { day: "2026-11-01", last: 100 },
    { day: "2026-12-01", last: 120 },
  ];
  const quote = { last: "120", changePct: null, yearHigh: null, yearLow: null };

  it("adds the stored share-price trend to the score", () => {
    // Reviews: 3 reviews at 4.0 -> 62.5, weight 0.5. Stock: +20% over 30 days is the full scale
    // -> 100, a real trend so weight 0.2. No headlines. Total weight 0.7:
    //   (62.5 * 0.5 + 100 * 0.2) / 0.7 = (31.25 + 20) / 0.7 = 73.214... -> 73
    const market = { ABC: { quote, news: [], sentiment: null, history } };
    const board = rankScoreboard([row("Listed", 3, 4, { stock_ticker: "ABC" })], market, NOW);
    assert.equal(board[0].score, 73);
  });

  it("scores a listed company on reviews alone when nothing is stored for its ticker yet", () => {
    const board = rankScoreboard([row("Listed", 3, 4, { stock_ticker: "ABC" })], {}, NOW);
    assert.equal(board[0].score, 63);
  });

  it("does not mistake a ticker like 'constructor' for stored data", () => {
    const board = rankScoreboard([row("Odd", 3, 4, { stock_ticker: "constructor" })], {}, NOW);
    assert.equal(board[0].score, 63);
  });
});

describe("rankScoreboard: what leaves the function", () => {
  it("returns only public profile fields, the score and the review count", () => {
    const board = rankScoreboard(
      [row("Shown", 3, 4, { avatar_url: "https://example.test/a.png", industry: "Software", stock_ticker: "ABC" })],
      {},
      NOW,
    );
    assert.deepEqual(board[0], {
      rank: 1,
      handle: "shown",
      name: "Shown",
      avatarUrl: "https://example.test/a.png",
      industry: "Software",
      score: 63,
      reviewCount: 3,
    });
  });
});

describe("matches the database (migration 0024)", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0024_company_scoreboard.sql", import.meta.url), "utf8");
  // The SQL without its `--` comment lines, so words in the explanations can't fool the checks below.
  const code = sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");

  it("filters on the same number of reviews as MIN_SCOREBOARD_REVIEWS", () => {
    assert.match(code, /having count\(\*\) >= 3\b/);
    assert.equal(MIN_SCOREBOARD_REVIEWS, 3);
  });

  it("is a security-definer function with a pinned search_path", () => {
    assert.match(code, /security definer/);
    assert.match(code, /set search_path = public/);
  });

  it("can be run by the service role only", () => {
    assert.match(code, /revoke execute on function get_scoreboard_inputs\(\) from public, anon, authenticated;/);
    assert.match(code, /grant execute on function get_scoreboard_inputs\(\) to service_role;/);
    assert.equal((code.match(/grant execute/g) ?? []).length, 1, "only one grant, and it is the service role's");
  });

  it("returns no column that could point at a reviewer or repeat what they wrote", () => {
    const returns = code.slice(code.indexOf("returns table"), code.indexOf("language sql"));
    for (const forbidden of ["reviewer", "work_experience", "headline", "pros", "cons", "created_at", "updated_at", "comment", "is_current"]) {
      assert.ok(!returns.includes(forbidden), `the returned columns must not include ${forbidden}`);
    }
  });

  it("returns every average the score needs", () => {
    for (const key of AVERAGE_KEYS) assert.ok(code.includes(key), `${key} missing`);
  });
});
