// Tests for src/lib/reviews.ts. Run with `npm test` (Node's built-in test runner).
import test from "node:test";
import assert from "node:assert/strict";
import { MIN_REVIEWS_TO_SHOW, describeReviewer, parseReviewForm, sameCompanyName } from "./reviews.ts";

// Builds a `get` function from a plain object, like a FormData would provide.
const form = (values: Record<string, string>) => (name: string) => values[name];

// A complete, valid form that individual tests tweak.
const valid = {
  overall_rating: "4",
  culture_rating: "5",
  compensation_rating: "3",
  work_life_balance_rating: "2",
  management_rating: "4",
  career_growth_rating: "4",
  headline: "  Great place  ",
  pros: "Smart people",
  cons: "",
};

test("accepts a valid review, trims text and turns blanks into null", () => {
  const r = parseReviewForm(form(valid));
  assert.ok(r.ok);
  assert.equal(r.value.headline, "Great place");
  assert.equal(r.value.ratings.work_life_balance, 2);
  assert.equal(r.value.pros, "Smart people");
  assert.equal(r.value.cons, null);
  assert.equal(r.value.comments.culture, null);
});

test("keeps optional category comments", () => {
  const r = parseReviewForm(form({ ...valid, work_life_balance_comment: " Weekends are free " }));
  assert.ok(r.ok);
  assert.equal(r.value.comments.work_life_balance, "Weekends are free");
});

test("rejects a missing or out-of-range rating", () => {
  assert.equal(parseReviewForm(form({ ...valid, culture_rating: "" })).ok, false);
  assert.equal(parseReviewForm(form({ ...valid, culture_rating: "6" })).ok, false);
  assert.equal(parseReviewForm(form({ ...valid, culture_rating: "0" })).ok, false);
  assert.equal(parseReviewForm(form({ ...valid, culture_rating: "3.5" })).ok, false);
  assert.equal(parseReviewForm(form({ ...valid, culture_rating: "abc" })).ok, false);
});

test("needs a headline and at least one of pros/cons", () => {
  assert.equal(parseReviewForm(form({ ...valid, headline: "   " })).ok, false);
  assert.equal(parseReviewForm(form({ ...valid, pros: "", cons: "" })).ok, false);
  assert.equal(parseReviewForm(form({ ...valid, pros: "", cons: "Long hours" })).ok, true);
});

test("enforces the length limits", () => {
  assert.equal(parseReviewForm(form({ ...valid, headline: "x".repeat(121) })).ok, false);
  assert.equal(parseReviewForm(form({ ...valid, pros: "x".repeat(5001) })).ok, false);
  assert.equal(parseReviewForm(form({ ...valid, culture_comment: "x".repeat(2001) })).ok, false);
  assert.equal(parseReviewForm(form({ ...valid, culture_comment: "x".repeat(2000) })).ok, true);
});

test("ignores non-text form values such as files", () => {
  const get = (name: string) => (name === "headline" ? new Blob(["x"]) : valid[name as keyof typeof valid]);
  assert.equal(parseReviewForm(get).ok, false);
});

test("company names match ignoring case and punctuation", () => {
  assert.ok(sameCompanyName("NVIDIA", "nvidia"));
  assert.ok(sameCompanyName("Berkshire  Hathaway", "Berkshire Hathaway"));
  assert.ok(sameCompanyName("Adobe, Inc.", "Adobe Inc"));
  assert.ok(!sameCompanyName("Adobe Systems", "Adobe"));
});

test("names with no letters or digits never match anything", () => {
  // They normalize to "", which must not count as "the same company" (migration 0013's
  // normalize_company_name has the same rule).
  assert.ok(!sameCompanyName("Яндекс", "Газпром"));
  assert.ok(!sameCompanyName("!!!", "???"));
  assert.ok(!sameCompanyName("", ""));
});

test("describes the reviewer without revealing who they are", () => {
  // Only current/former status, never a job title (the title plus public profiles
  // would point at one person; see migration 0013).
  assert.equal(describeReviewer(true), "Current employee");
  assert.equal(describeReviewer(false), "Former employee");
  assert.equal(describeReviewer(null), "Employee");
});

test("individual reviews stay hidden until there are enough of them", () => {
  // Must equal the `>= 3` in get_company_reviews() (migration 0013).
  assert.equal(MIN_REVIEWS_TO_SHOW, 3);
});
