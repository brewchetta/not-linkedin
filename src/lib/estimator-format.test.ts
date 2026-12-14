// Tests for the estimator's number formatting and slider scale.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { count, fullCount, mauToPos, money, moneyPrecise, posToMau } from "./estimator-format.ts";

describe("money", () => {
  it("shows cents under $10 and whole dollars from $10", () => {
    assert.equal(money(0), "$0");
    assert.equal(money(9.5), "$9.50");
    assert.equal(money(9.999), "$10.00", "rounds in the cents format, still below the switch");
    assert.equal(money(10), "$10");
    assert.equal(money(1234.4), "$1,234");
    assert.equal(money(1234.5), "$1,235");
    assert.equal(money(-5), "-$5.00");
    assert.equal(money(-50), "-$50", "negative amounts follow the same switch");
  });
  it("shows a dash for numbers that are not real", () => {
    assert.equal(money(NaN), "—");
    assert.equal(money(Infinity), "—");
  });
});

describe("moneyPrecise", () => {
  it("uses four decimals under one cent", () => {
    assert.equal(moneyPrecise(0), "$0");
    assert.equal(moneyPrecise(0.005), "$0.0050");
    assert.equal(moneyPrecise(0.0099), "$0.0099");
    assert.equal(moneyPrecise(0.01), "$0.01");
    assert.equal(moneyPrecise(1.234), "$1.23");
  });
});

describe("count and fullCount", () => {
  it("is plain below 10,000 and compact from there", () => {
    assert.equal(count(9999), "9,999");
    assert.equal(count(10_000), "10K");
    assert.equal(count(1_234_567), "1.2M");
    assert.equal(count(12.5), "12.5");
    assert.equal(count(-10_000), "-10K", "uses the absolute size");
    assert.equal(fullCount(1234567), "1,234,567");
  });
});

describe("slider scale", () => {
  it("maps positions to users on a log scale from 10 to 10M", () => {
    assert.equal(posToMau(0), 10);
    assert.equal(posToMau(500), 10_000, "halfway = 10^4");
    assert.equal(posToMau(1000), 10_000_000);
    assert.equal(posToMau(167), 100, "10^(1 + 0.167 x 6) = 100.5, two significant digits");
    assert.equal(posToMau(-100), 10, "never below 10");
  });
  it("maps users back to positions and clamps", () => {
    assert.equal(mauToPos(10), 0);
    assert.equal(mauToPos(1000), 333, "(3 - 1) / 6 x 1000 = 333.3");
    assert.equal(mauToPos(10_000_000), 1000);
    assert.equal(mauToPos(1), 0, "below range");
    assert.equal(mauToPos(1e9), 1000, "above range");
  });
});
