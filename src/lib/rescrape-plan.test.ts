// Tests for src/lib/rescrape-plan.ts (the polite re-scrape's rules). Run with `npm test`.
// Expected values are written out by hand, with the arithmetic in a comment.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_MAX_DELAY_SECONDS,
  DEFAULT_MIN_DELAY_SECONDS,
  FASTEST_ALLOWED_DELAY_SECONDS,
  MAX_CONSECUTIVE_FAILURES,
  SLOWEST_ALLOWED_DELAY_SECONDS,
  delayMs,
  estimateSeconds,
  isBlockSignal,
  parseDelayRange,
  shuffle,
  stopReason,
  uniqueTickers,
  type Outcome,
} from "./rescrape-plan.ts";

const failed = (error: string): Outcome => ({ kind: "failed", error });
const ok: Outcome = { kind: "ok" };

describe("the policy numbers", () => {
  // Pinned with literals so a change has to change this test too.
  it("pauses 25 to 55 seconds by default, never under 10 or over 600, and stops after 3 failures", () => {
    assert.equal(DEFAULT_MIN_DELAY_SECONDS, 25);
    assert.equal(DEFAULT_MAX_DELAY_SECONDS, 55);
    assert.equal(FASTEST_ALLOWED_DELAY_SECONDS, 10);
    assert.equal(SLOWEST_ALLOWED_DELAY_SECONDS, 600);
    assert.equal(MAX_CONSECUTIVE_FAILURES, 3);
  });
});

describe("parseDelayRange", () => {
  it("accepts the defaults and the exact limits", () => {
    assert.deepEqual(parseDelayRange(25, 55), { ok: true, range: { minSeconds: 25, maxSeconds: 55 } });
    assert.equal(parseDelayRange(10, 10).ok, true, "10 is the fastest allowed");
    assert.equal(parseDelayRange(600, 600).ok, true, "600 is the slowest allowed");
  });
  it("refuses a shortest delay under 10 seconds", () => {
    const result = parseDelayRange(9, 30);
    assert.ok(!result.ok && /shortest delay can't be under 10/.test(result.error), JSON.stringify(result));
  });
  it("refuses a longest delay over 600 seconds", () => {
    const result = parseDelayRange(30, 601);
    assert.ok(!result.ok && /longest delay can't be over 600/.test(result.error), JSON.stringify(result));
  });
  it("refuses a longest delay shorter than the shortest", () => {
    const result = parseDelayRange(40, 39);
    assert.ok(!result.ok && /shorter than the shortest/.test(result.error), JSON.stringify(result));
  });
  it("refuses things that are not numbers", () => {
    assert.equal(parseDelayRange(Number.NaN, 30).ok, false);
    assert.equal(parseDelayRange(30, Number.POSITIVE_INFINITY).ok, false);
  });
});

describe("delayMs", () => {
  const range = { minSeconds: 25, maxSeconds: 55 };
  it("is the shortest delay when the random number is 0", () => assert.equal(delayMs(() => 0, range), 25_000));
  it("is the middle when the random number is 0.5", () => assert.equal(delayMs(() => 0.5, range), 40_000)); // 25 + 0.5 * 30 = 40 s
  it("is just under the longest when the random number is just under 1", () => {
    assert.equal(delayMs(() => 0.9999, range), 54_997); // 25 + 0.9999 * 30 = 54.997 s
  });
  it("rounds to a whole millisecond", () => assert.equal(delayMs(() => 1 / 3, range), 35_000)); // 25 + 10 = 35 s
});

describe("estimateSeconds", () => {
  const range = { minSeconds: 25, maxSeconds: 55 };
  it("has a pause between requests but not before the first or after the last", () => {
    assert.equal(estimateSeconds(28, range), 1080); // 27 pauses * 40 s average
  });
  it("is 0 for one request or none", () => {
    assert.equal(estimateSeconds(1, range), 0);
    assert.equal(estimateSeconds(0, range), 0);
  });
  it("is one pause for two requests", () => assert.equal(estimateSeconds(2, range), 40));
});

describe("uniqueTickers", () => {
  it("cleans, drops invalid and empty values, and keeps each ticker once in first-seen order", () => {
    assert.deepEqual(uniqueTickers(["nvda", "ADBE", null, "", "NVDA", "not a ticker!", undefined, "BRK-B", " msft "]), [
      "NVDA",
      "ADBE",
      "BRK-B",
      "MSFT",
    ]);
  });
  it("is empty for nothing", () => assert.deepEqual(uniqueTickers([]), []));
});

describe("shuffle", () => {
  it("returns the same items in a new array and leaves the input alone", () => {
    const input = ["a", "b", "c", "d", "e"];
    const out = shuffle(input, () => 0.3);
    assert.deepEqual([...out].sort(), ["a", "b", "c", "d", "e"]);
    assert.deepEqual(input, ["a", "b", "c", "d", "e"]);
    assert.notEqual(out, input);
  });
  it("follows the random numbers (Fisher-Yates, hand-traced)", () => {
    // [a,b,c,d], rng always 0: i=3: j=floor(0*4)=0 swap(3,0) -> [d,b,c,a]
    //                           i=2: j=floor(0*3)=0 swap(2,0) -> [c,b,d,a]
    //                           i=1: j=floor(0*2)=0 swap(1,0) -> [b,c,d,a]
    assert.deepEqual(shuffle(["a", "b", "c", "d"], () => 0), ["b", "c", "d", "a"]);
  });
  it("can leave the order alone when each swap picks the item's own place", () => {
    // rng 0.999...: j = floor(0.999 * (i+1)) = i every time, so every swap is with itself.
    assert.deepEqual(shuffle(["a", "b", "c", "d"], () => 0.999), ["a", "b", "c", "d"]);
  });
  it("handles 0 and 1 items", () => {
    assert.deepEqual(shuffle([], () => 0.5), []);
    assert.deepEqual(shuffle(["only"], () => 0.5), ["only"]);
  });
});

describe("isBlockSignal", () => {
  it("is true for 403, 429 and 503", () => {
    for (const code of [403, 429, 503]) assert.equal(isBlockSignal(`CNBC responded ${code}`), true, `${code}`);
  });
  it("is false for other failures", () => {
    for (const error of ["CNBC responded 500", "CNBC responded 404", "CNBC responded 4290", "could not reach CNBC", "could not read CNBC page", "unknown ticker", "xCNBC responded 403"]) {
      assert.equal(isBlockSignal(error), false, error);
    }
  });
});

describe("stopReason", () => {
  it("carries on when nothing has gone wrong", () => {
    assert.equal(stopReason([]), null);
    assert.equal(stopReason([ok, ok, { kind: "skipped" }]), null);
  });

  it("stops at once on a 403, 429 or 503, even after successes", () => {
    for (const code of [403, 429, 503]) {
      const reason = stopReason([ok, ok, failed(`CNBC responded ${code}`)]);
      assert.ok(reason && reason.includes(`CNBC responded ${code}`) && /refusing or rate-limiting/.test(reason), `${code}: ${reason}`);
    }
  });

  it("does not stop on one ordinary failure or two in a row", () => {
    assert.equal(stopReason([failed("could not reach CNBC")]), null);
    assert.equal(stopReason([ok, failed("could not reach CNBC"), failed("CNBC responded 500")]), null);
  });

  it("stops on exactly 3 failures in a row, and not on 2 + a success + 2", () => {
    const three = stopReason([ok, failed("a"), failed("b"), failed("c")]);
    assert.ok(three && /3 requests failed in a row/.test(three), String(three));
    assert.equal(stopReason([failed("a"), failed("b"), ok, failed("c"), failed("d")]), null, "a success breaks the streak");
  });

  it("does not count skipped tickers or unknown tickers, in either direction", () => {
    // 2 failures, a skipped one, then a third failure: the skip is ignored, so that is 3 in a row.
    const reason = stopReason([failed("a"), failed("b"), { kind: "skipped" }, failed("c")]);
    assert.ok(reason && /3 requests failed/.test(reason), String(reason));
    // An unknown ticker is our typo, not trouble: it neither adds to the streak nor breaks it.
    assert.equal(stopReason([failed("a"), { kind: "unknown_ticker" }, failed("b")]), null);
    const throughUnknown = stopReason([failed("a"), failed("b"), { kind: "unknown_ticker" }, failed("c")]);
    assert.ok(throughUnknown && /3 requests failed/.test(throughUnknown), `3 failures with an unknown ticker between: ${throughUnknown}`);
    assert.equal(stopReason([{ kind: "unknown_ticker" }, { kind: "unknown_ticker" }, { kind: "unknown_ticker" }, { kind: "unknown_ticker" }]), null);
  });

  it("only looks at the END of the list for a block signal", () => {
    // An old 429 followed by successes means CNBC recovered (or the run was started again): no stop.
    assert.equal(stopReason([failed("CNBC responded 429"), ok, ok]), null);
  });
});
