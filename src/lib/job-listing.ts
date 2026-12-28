// The rules for the form a company fills in to post a job (title + rich-text description).
//
// Pure (no database, no React) so the Server Action and the tests share it. The description rules
// themselves live in rich-text.ts; this file adds the title and puts both under one error list.

import { cleanLine } from "./clean-text.ts";
import { DESCRIPTION_ERRORS, validateDescription, type DescriptionError } from "./rich-text.ts";
import { PAY_ERRORS, type PayError } from "./job-pay.ts";

// The longest title, in whole characters. Same number as the CHECK in migration 0006
// (`char_length(title) between 1 and 120`); a drift test reads the migration.
export const MAX_LISTING_TITLE = 120;

// Pay problems (src/lib/job-pay.ts) share the same list, so the form shows them in the same alert.
export type ListingError = DescriptionError | PayError | "title_too_long" | "company_only";

// One message per problem. Looked up with Object.hasOwn so a made-up code never reaches the page.
export const LISTING_ERRORS: Record<ListingError, string> = {
  ...DESCRIPTION_ERRORS,
  ...PAY_ERRORS,
  title_too_long: `The title can be at most ${MAX_LISTING_TITLE} characters.`,
  company_only: "Only company accounts can post jobs.",
};

export function listingErrorMessage(code: string): string {
  return Object.hasOwn(LISTING_ERRORS, code)
    ? LISTING_ERRORS[code as ListingError]
    : "That job posting couldn't be saved.";
}

// What the "Post job" form keeps between attempts (React's useActionState). `error` is a fixed code or
// null; the other fields are the text as typed, sent back so a refused posting isn't lost.
export type ListingFormState = {
  error: ListingError | null;
  title: string;
  description: string;
  payMin: string;
  payMax: string;
  // "hour", "year" or "" (none picked yet). Only ever one of those: the action sends nothing else back.
  payPeriod: "hour" | "year" | "";
};
export const EMPTY_LISTING_FORM: ListingFormState = { error: null, title: "", description: "", payMin: "", payMax: "", payPeriod: "" };

export type ListingResult =
  | { ok: true; value: { title: string; description: string } }
  | { ok: false; error: ListingError };

// Checks both fields and returns the cleaned values to store, or the FIRST problem as a fixed code.
// Order: a missing title (or description), a too-long title, then the description's own rules.
export function parseListing(rawTitle: unknown, rawDescription: unknown): ListingResult {
  // A title is ONE line: line breaks and control characters are cleaned away (cleanLine).
  const title = cleanLine(rawTitle);
  if (title === "") return { ok: false, error: "empty" };
  if (Array.from(title).length > MAX_LISTING_TITLE) return { ok: false, error: "title_too_long" };
  const description = validateDescription(rawDescription);
  if (!description.ok) return { ok: false, error: description.error };
  return { ok: true, value: { title, description: description.value } };
}
