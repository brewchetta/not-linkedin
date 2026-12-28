// Shared rules for company reviews: what the rating categories mean, the length
// limits, and a pure function that checks a submitted form.
//
// Why a separate file with no `@/` or `server-only` imports? Two reasons:
//   1. The SAME definitions are used by the review form (to explain each category
//      next to its input), by the reviews card on the company page (to label the
//      averages), and by the Server Action (to validate). One source of truth means
//      the wording and the limits can never drift apart.
//   2. Plain TypeScript with no framework imports can be unit-tested with Node's
//      built-in runner (`npm test`), see reviews.test.ts.

// ---------- What each rating means ----------

// The six ratings, in the order they appear on the form. `key` is the database
// column prefix (e.g. "culture" -> culture_rating / culture_comment), and `field`
// is the name of the matching form input. `description` is the explanation shown
// next to the input, so every reviewer means the same thing by "work-life balance"
// and readers can interpret the averages. (These match the comments in migration
// 0009 and the list in CLAUDE.md; keep them in sync.)
export const RATING_CATEGORIES = [
  {
    key: "overall",
    label: "Overall",
    description: "Your overall experience working at the company.",
    hasComment: false, // the headline, pros and cons already explain the overall score
  },
  {
    key: "culture",
    label: "Culture",
    description:
      "Values, how colleagues treat each other, collaboration, inclusion, trust, and how openly the company communicates.",
    hasComment: true,
  },
  {
    key: "compensation",
    label: "Compensation",
    description: "Salary, bonuses, equity, benefits (health, retirement, paid leave), and how fair pay and raises are.",
    hasComment: true,
  },
  {
    key: "work_life_balance",
    label: "Work-life balance",
    description:
      "Working hours, overtime and on-call, breaks, time off, schedule and remote flexibility, being able to switch off.",
    hasComment: true,
  },
  {
    key: "management",
    label: "Management",
    description: "Your direct manager and senior leadership: support, feedback, fairness, communication, clear direction.",
    hasComment: true,
  },
  {
    key: "career_growth",
    label: "Career growth",
    description:
      "Promotions, learning and training, mentoring, chances to build new skills or move to other teams.",
    hasComment: true,
  },
] as const;

export type RatingKey = (typeof RATING_CATEGORIES)[number]["key"];

// The five categories that have an optional comment (everything except "overall").
export const COMMENT_CATEGORIES = RATING_CATEGORIES.filter((c) => c.hasComment);

// Column / form-field names are derived from the key so they can't be mistyped.
export const ratingField = (key: RatingKey) => `${key}_rating`;
export const commentField = (key: RatingKey) => `${key}_comment`;

// Words for the 1-5 stars, shown beside the radio buttons.
export const RATING_WORDS = ["Poor", "Fair", "Okay", "Good", "Great"] as const;

// ---------- Limits (mirror the CHECK constraints in migration 0009) ----------
// The database enforces these too. Checking here first lets us show a friendly
// message instead of a raw database error.
export const MAX_HEADLINE = 120;
export const MAX_PROS_CONS = 5000;
export const MAX_COMMENT = 2000;

// ---------- Validating a submitted form ----------

// What a valid review looks like once parsed: ratings as numbers, optional text as
// string-or-null (null = left blank).
export type ReviewInput = {
  ratings: Record<RatingKey, number>;
  comments: Record<Exclude<RatingKey, "overall">, string | null>;
  headline: string;
  pros: string | null;
  cons: string | null;
};

// ---------- Error codes (what travels in the URL) ----------
//
// A refused review sends the person back to the form with `?error=<code>`. The page looks the code up in this
// table and shows the sentence as a toast; an unknown code shows nothing. The sentence itself never travels in the
// address: the page used to print `?error=<text>` as it was, so a crafted link could put any words on it.
// The per-category entries are built from RATING_CATEGORIES, so adding a category adds its messages too.
export const REVIEW_ERRORS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(RATING_CATEGORIES.map((c) => [`rating_${c.key}`, `Please give a rating from 1 to 5 for ${c.label.toLowerCase()}.`])),
  headline_missing: "Please add a headline that sums up your experience.",
  headline_long: `The headline can be at most ${MAX_HEADLINE} characters.`,
  pros_cons_missing: "Please write at least one pro or one con.",
  pros_cons_long: `Pros and cons can each be at most ${MAX_PROS_CONS.toLocaleString("en-US")} characters.`,
  ...Object.fromEntries(
    COMMENT_CATEGORIES.map((c) => [`comment_long_${c.key}`, `The ${c.label.toLowerCase()} comment can be at most ${MAX_COMMENT} characters.`]),
  ),
  // Set by the Server Action (src/app/actions.ts) after the form itself was fine.
  choose_job: "Please choose the job you held at this company.",
  already_reviewed: "You've already reviewed this company.",
  job_not_here: "That job isn't listed at this company.",
  people_only: "Only people who have worked at a company can review it.",
  save_failed: "Sorry, we couldn't save your review. Please try again.",
  update_failed: "Sorry, we couldn't save your changes. Please try again.",
};

/** The sentence for a review error code from the URL, or null for anything else (Object.hasOwn: no prototype keys). */
export function reviewErrorMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(REVIEW_ERRORS, code) ? REVIEW_ERRORS[code] : null;
}

// A refusal carries both the CODE (for the redirect) and its sentence (handy in tests and logs).
export type ReviewParseResult = { ok: true; value: ReviewInput } | { ok: false; code: string; error: string };
const refuse = (code: string): ReviewParseResult => ({ ok: false, code, error: REVIEW_ERRORS[code] });

// `get` reads one form value (the Server Action passes `fd => fd.get(name)`).
// Anything from a form is untrusted: it may be missing, or not even text.
export function parseReviewForm(get: (name: string) => unknown): ReviewParseResult {
  const text = (name: string) => (typeof get(name) === "string" ? (get(name) as string).trim() : "");

  // Ratings: whole numbers 1-5. A star group left untouched submits nothing at all.
  const ratings = {} as Record<RatingKey, number>;
  for (const c of RATING_CATEGORIES) {
    const raw = text(ratingField(c.key));
    const n = Number(raw);
    if (!raw || !Number.isInteger(n) || n < 1 || n > 5) {
      return refuse(`rating_${c.key}`);
    }
    ratings[c.key] = n;
  }

  const headline = text("headline");
  if (!headline) return refuse("headline_missing");
  if (headline.length > MAX_HEADLINE) {
    return refuse("headline_long");
  }

  // Pros and cons are each optional (blank -> null), but a review needs at least one
  // of them, otherwise it would only be numbers.
  const pros = text("pros") || null;
  const cons = text("cons") || null;
  if (!pros && !cons) return refuse("pros_cons_missing");
  if ((pros?.length ?? 0) > MAX_PROS_CONS || (cons?.length ?? 0) > MAX_PROS_CONS) {
    return refuse("pros_cons_long");
  }

  // Optional comment per category: blank -> null (the database rejects empty strings).
  const comments = {} as ReviewInput["comments"];
  for (const c of COMMENT_CATEGORIES) {
    const value = text(commentField(c.key)) || null;
    if (value && value.length > MAX_COMMENT) {
      return refuse(`comment_long_${c.key}`);
    }
    comments[c.key as Exclude<RatingKey, "overall">] = value;
  }

  return { ok: true, value: { ratings, comments, headline, pros, cons } };
}

// ---------- Matching a work experience to a company ----------

// Work experiences are free text: someone types "NVIDIA Corp." or "nvidia". Whether
// an experience at `experienceCompany` counts as having worked at `companyName`
// is a simple, forgiving comparison: ignore case, spacing and punctuation.
//
// This only decides which of the person's own jobs the review form OFFERS. The real
// check happens again inside the database, in create_my_company_review() (migration
// 0013), using the same rule (normalize_company_name in SQL), so calling the database
// directly can't skip it. Keep the two in sync. (Experiences are self-reported anyway,
// see migration 0009.)
const normalizeName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export const sameCompanyName = (experienceCompany: string, companyName: string) => {
  const a = normalizeName(experienceCompany);
  // A name with no letters or digits normalizes to "" and matches nothing. (Without this
  // guard, two such names, e.g. written only in another alphabet, would count as equal.)
  return a !== "" && a === normalizeName(companyName);
};

// ---------- Keeping reviewers anonymous ----------

// Individual reviews are only shown once a company has at least this many, because with
// one or two, the details and timing point too easily at a specific person. The average
// ratings are still shown, and authors always see their own review on the edit form.
// The database enforces the same number in get_company_reviews() (migration 0013); this
// copy only lets the page explain why no reviews are listed. Keep the two in sync.
export const MIN_REVIEWS_TO_SHOW = 3;

// ---------- Display helpers ----------

// "Current employee" / "Former employee", or just "Employee" when we can't tell (an old
// review written before the status was saved with it). We deliberately do NOT show the
// reviewer's job title: together with the company's public profiles it would point at
// one specific person (see migration 0013).
export function describeReviewer(isCurrent: boolean | null): string {
  return isCurrent === null ? "Employee" : isCurrent ? "Current employee" : "Former employee";
}
