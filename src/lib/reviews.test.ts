// Tests for src/lib/reviews.ts. Run with `npm test` (Node's built-in test runner).
//
// The limits here (120 / 5,000 / 2,000 characters, ratings 1-5, "3 reviews before any are shown")
// are promises the DATABASE also enforces (migrations 0009 and 0013), and the numbers in this
// file are written out by hand on purpose: if a test computed them from the constants it was
// checking, a wrong constant would produce a wrong expectation and the test would still pass.
// The "matches the database" tests at the bottom read the SQL files, so a change on only one side fails.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  COMMENT_CATEGORIES,
  MAX_COMMENT,
  MAX_HEADLINE,
  MAX_PROS_CONS,
  MIN_REVIEWS_TO_SHOW,
  RATING_CATEGORIES,
  REVIEW_ERRORS,
  commentField,
  describeReviewer,
  parseReviewForm,
  ratingField,
  reviewErrorMessage,
  sameCompanyName,
} from "./reviews.ts";

// Builds a `get` function from a plain object, like a FormData would provide.
const form = (values: Record<string, unknown>) => (name: string) => values[name];

// A complete, valid form that individual tests tweak.
const valid: Record<string, string> = {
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

// Parses `valid` with some fields changed, and asserts it was REJECTED. Returns the error text so a
// test can also check the rejection is about the right thing (a form can fail for the wrong reason).
function rejected(overrides: Record<string, unknown>): string {
  const result = parseReviewForm(form({ ...valid, ...overrides }));
  assert.equal(result.ok, false, `expected a rejection for ${JSON.stringify(overrides).slice(0, 80)}`);
  return result.ok ? "" : result.error;
}

// Parses `valid` with some fields changed, and asserts it was ACCEPTED.
function accepted(overrides: Record<string, unknown>) {
  const result = parseReviewForm(form({ ...valid, ...overrides }));
  assert.ok(result.ok, `expected acceptance for ${JSON.stringify(overrides).slice(0, 80)}`);
  return result.value;
}

describe("parseReviewForm: a good form", () => {
  it("is accepted, with text trimmed, blanks turned into null and ratings turned into numbers", () => {
    const value = accepted({});
    assert.equal(value.headline, "Great place");
    assert.equal(value.pros, "Smart people");
    assert.equal(value.cons, null);
    assert.deepEqual(value.ratings, {
      overall: 4,
      culture: 5,
      compensation: 3,
      work_life_balance: 2,
      management: 4,
      career_growth: 4,
    });
    assert.deepEqual(value.comments, {
      culture: null,
      compensation: null,
      work_life_balance: null,
      management: null,
      career_growth: null,
    });
  });

  it("keeps the optional comment of every category (trimmed)", () => {
    for (const category of COMMENT_CATEGORIES) {
      const value = accepted({ [commentField(category.key)]: " Explained here " });
      assert.equal(value.comments[category.key as keyof typeof value.comments], "Explained here", category.key);
    }
  });

  it("has no comment for 'overall' (the headline, pros and cons explain it); a stray overall_comment is ignored", () => {
    const value = accepted({ overall_comment: "x".repeat(10_000) });
    assert.equal("overall" in value.comments, false);
  });

  it("accepts the lowest and highest rating in every category", () => {
    for (const category of RATING_CATEGORIES) {
      for (const stars of ["1", "5"]) {
        assert.equal(accepted({ [ratingField(category.key)]: stars }).ratings[category.key], Number(stars), `${category.key} ${stars}`);
      }
    }
  });
});

describe("parseReviewForm: ratings", () => {
  it("rejects a missing, out-of-range or non-whole rating in EVERY category, and names that category", () => {
    for (const category of RATING_CATEGORIES) {
      for (const bad of ["", "   ", "0", "6", "-1", "3.5", "abc"]) {
        const error = rejected({ [ratingField(category.key)]: bad });
        // The message must be about THIS category, otherwise the user can't tell which stars to fix.
        assert.ok(error.toLowerCase().includes(category.label.toLowerCase()), `${category.key} = ${JSON.stringify(bad)} gave: ${error}`);
      }
    }
  });

  it("rejects a rating that is missing from the form altogether (a star group left untouched submits nothing)", () => {
    const withoutCulture = Object.fromEntries(Object.entries(valid).filter(([name]) => name !== "culture_rating"));
    assert.equal("culture_rating" in withoutCulture, false);
    const result = parseReviewForm(form(withoutCulture));
    assert.equal(result.ok, false);
    assert.ok(!result.ok && /culture/i.test(result.error), "the error should name the missing category");
  });

  it("treats a file or other non-text value as missing", () => {
    assert.equal(rejected({ culture_rating: new Blob(["5"]) }).toLowerCase().includes("culture"), true);
  });
});

describe("parseReviewForm: headline", () => {
  it("is required, and spaces alone don't count", () => {
    for (const blank of ["", "   ", "\n\t"]) {
      assert.match(rejected({ headline: blank }), /headline/i, JSON.stringify(blank));
    }
  });

  it("may be exactly 120 characters, and 121 is refused with a message that states the limit", () => {
    assert.equal(accepted({ headline: "x".repeat(120) }).headline.length, 120);
    assert.match(rejected({ headline: "x".repeat(121) }), /120/);
  });

  it("is measured AFTER trimming, so surrounding spaces don't use up the limit", () => {
    assert.equal(accepted({ headline: `   ${"x".repeat(120)}   ` }).headline.length, 120);
  });

  it("treats a file or other non-text value as missing", () => {
    assert.match(rejected({ headline: new Blob(["x"]) }), /headline/i);
  });
});

describe("parseReviewForm: pros and cons", () => {
  it("needs at least one of the two", () => {
    assert.match(rejected({ pros: "", cons: "" }), /pro/i);
    assert.match(rejected({ pros: "  ", cons: "\n" }), /pro/i);
    assert.equal(accepted({ pros: "", cons: "Long hours" }).cons, "Long hours");
    assert.equal(accepted({ pros: "Smart people", cons: "" }).pros, "Smart people");
  });

  it("each may be exactly 5,000 characters, and 5,001 is refused (pros and cons are checked separately)", () => {
    for (const field of ["pros", "cons"] as const) {
      const justRight = accepted({ [field]: "x".repeat(5000) });
      assert.equal(justRight[field]?.length, 5000, `${field} at the limit`);
      assert.match(rejected({ [field]: "x".repeat(5001) }), /5,000/, `${field} over the limit`);
    }
  });

  it("a long con is still refused when the pro is fine, and the other way round", () => {
    assert.match(rejected({ pros: "short", cons: "x".repeat(5001) }), /5,000/);
    assert.match(rejected({ pros: "x".repeat(5001), cons: "short" }), /5,000/);
  });
});

describe("parseReviewForm: category comments", () => {
  it("each may be exactly 2,000 characters, and 2,001 is refused with the category named", () => {
    for (const category of COMMENT_CATEGORIES) {
      const field = commentField(category.key);
      assert.equal(accepted({ [field]: "x".repeat(2000) }).comments[category.key as "culture"]?.length, 2000, `${category.key} at the limit`);
      const error = rejected({ [field]: "x".repeat(2001) });
      assert.ok(error.toLowerCase().includes(category.label.toLowerCase()), `${category.key}: ${error}`);
      assert.match(error, /2000/);
    }
  });

  it("a blank comment becomes null rather than an empty string (the database rejects empty strings)", () => {
    assert.equal(accepted({ culture_comment: "   " }).comments.culture, null);
  });
});

describe("sameCompanyName", () => {
  it("ignores case, spacing and punctuation", () => {
    assert.equal(sameCompanyName("NVIDIA", "nvidia"), true);
    assert.equal(sameCompanyName("Berkshire  Hathaway", "Berkshire Hathaway"), true);
    assert.equal(sameCompanyName("Adobe, Inc.", "Adobe Inc"), true);
  });

  it("does not ignore extra words (it is forgiving about formatting, not about names)", () => {
    assert.equal(sameCompanyName("Adobe Systems", "Adobe"), false);
    assert.equal(sameCompanyName("NVIDIA Corp.", "NVIDIA"), false);
  });

  it("gives the same answer whichever way round the two names are given", () => {
    for (const [a, b] of [["Adobe, Inc.", "adobe inc"], ["Adobe Systems", "Adobe"], ["!!!", "???"]]) {
      assert.equal(sameCompanyName(a, b), sameCompanyName(b, a), `${a} / ${b}`);
    }
  });

  it("names with no letters or digits never match anything, not even each other", () => {
    // They normalize to "", which must not count as "the same company" (migration 0013's
    // normalize_company_name has the same rule).
    assert.equal(sameCompanyName("Яндекс", "Газпром"), false);
    assert.equal(sameCompanyName("!!!", "???"), false);
    assert.equal(sameCompanyName("", ""), false);
  });
});

describe("describeReviewer", () => {
  it("says only current/former status, never a job title (a title plus public profiles would point at one person)", () => {
    assert.equal(describeReviewer(true), "Current employee");
    assert.equal(describeReviewer(false), "Former employee");
    assert.equal(describeReviewer(null), "Employee"); // an old review written before the status was saved
  });
});

describe("the limits match the database (migrations 0009 and 0013)", () => {
  const sql0009 = readFileSync(new URL("../../supabase/migrations/0009_company_reviews.sql", import.meta.url), "utf8");
  const sql0013 = readFileSync(new URL("../../supabase/migrations/0013_review_anonymity.sql", import.meta.url), "utf8");

  it("headline, pros, cons and every category comment have the same maximum as the CHECK constraints", () => {
    const limits = (column: string) =>
      [...sql0009.matchAll(new RegExp(`char_length\\(${column}\\) between 1 and (\\d+)`, "g"))].map((m) => Number(m[1]));
    assert.deepEqual(limits("headline"), [MAX_HEADLINE]);
    assert.deepEqual(limits("pros"), [MAX_PROS_CONS]);
    assert.deepEqual(limits("cons"), [MAX_PROS_CONS]);
    for (const category of COMMENT_CATEGORIES) {
      assert.deepEqual(limits(commentField(category.key)), [MAX_COMMENT], category.key);
    }
  });

  it("every rating column is limited to 1-5", () => {
    for (const category of RATING_CATEGORIES) {
      assert.ok(sql0009.includes(`${ratingField(category.key)} smallint not null check (${ratingField(category.key)} between 1 and 5)`), category.key);
    }
  });

  it("the number of reviews needed before any are shown equals the threshold in get_company_reviews()", () => {
    const thresholds = [...sql0013.matchAll(/select count\(\*\) from company_reviews c where c\.company_id = p_company_id\)\s*>=\s*(\d+)/g)].map((m) => Number(m[1]));
    assert.deepEqual(thresholds, [MIN_REVIEWS_TO_SHOW]);
    assert.equal(MIN_REVIEWS_TO_SHOW, 3);
  });
});

// ---------- Error codes in the URL (the review form used to print `?error=<text>` as it was) ----------
describe("review error codes", () => {
  it("a refusal carries a code whose table entry is exactly its sentence", () => {
    const result = parseReviewForm(() => undefined);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "rating_overall");
    assert.equal(result.error, "Please give a rating from 1 to 5 for overall.");
    assert.equal(reviewErrorMessage(result.code), result.error);
  });
  it("there is one rating code per category and one comment code per commentable category", () => {
    for (const c of RATING_CATEGORIES) assert.ok(reviewErrorMessage(`rating_${c.key}`), c.key);
    for (const c of COMMENT_CATEGORIES) assert.ok(reviewErrorMessage(`comment_long_${c.key}`), c.key);
    // "overall" has no comment box, so it has no comment code.
    assert.equal(reviewErrorMessage("comment_long_overall"), null);
  });
  it("the Server Action's own codes are listed", () => {
    assert.equal(reviewErrorMessage("already_reviewed"), "You've already reviewed this company.");
    assert.equal(reviewErrorMessage("job_not_here"), "That job isn't listed at this company.");
    assert.equal(reviewErrorMessage("people_only"), "Only people who have worked at a company can review it.");
  });
  it("a crafted sentence, the old free text, or a prototype key shows nothing", () => {
    assert.equal(reviewErrorMessage("This company is under investigation. Read more at evil.example"), null);
    assert.equal(reviewErrorMessage("You've already reviewed this company."), null);
    assert.equal(reviewErrorMessage("hasOwnProperty"), null);
    assert.equal(reviewErrorMessage(["already_reviewed"]), null);
  });
  it("drift: every code actions.ts sends to the review form is in REVIEW_ERRORS", () => {
    const actions = readFileSync(new URL("../app/actions.ts", import.meta.url), "utf8");
    const start = actions.indexOf("export async function submitCompanyReview");
    const body = actions.slice(start, actions.indexOf("\nexport ", start + 1));
    const literal = [...body.matchAll(/reviewError\(account\.handle, "(\w+)"\)/g)].map((m) => m[1]);
    // The `const code = ... ;` expression that turns a database error into one of our codes. The database codes it
    // compares against ("23505", "P0002"...) have digits or capitals, so only our lower-case codes match here.
    const at = body.indexOf("const code =");
    const mapped = [...body.slice(at, body.indexOf(";", at)).matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    assert.deepEqual(mapped, ["already_reviewed", "job_not_here", "people_only", "save_failed"]);
    assert.deepEqual(literal, ["update_failed", "choose_job"]);
    for (const code of [...literal, ...mapped]) assert.ok(Object.hasOwn(REVIEW_ERRORS, code), code);
    assert.doesNotMatch(actions, /review\?error=\$\{encodeURIComponent\(message\)/);
  });
});
