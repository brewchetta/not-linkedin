// Rules for education entries (the `education` table, migration 0026), in one place so the Server
// Actions, the resume import and the tests agree. No framework imports: Node's test runner can load it.
import { cleanLine } from "./clean-text.ts";

// The limits. Migration 0026 repeats every one of them as a CHECK (a drift test reads that file).
export const MAX_EDUCATION_TEXT_LENGTH = 120; // school name, degree and field of study
export const MIN_EDUCATION_YEAR = 1950;
export const MAX_EDUCATION_YEAR = 2100;

// What a valid entry looks like once checked.
export type EducationInput = {
  school_name: string;
  degree: string | null;
  field_of_study: string | null;
  start_year: number | null;
  end_year: number | null;
};

// Fixed error codes (the page turns a code into a sentence with `educationErrorMessage`, so free text
// from the URL is never shown).
export const EDUCATION_ERRORS: Record<string, string> = Object.assign(Object.create(null), {
  school_missing: "Please enter the name of the school.",
  school_long: `The school name can be at most ${MAX_EDUCATION_TEXT_LENGTH} characters.`,
  degree_long: `The degree can be at most ${MAX_EDUCATION_TEXT_LENGTH} characters.`,
  field_long: `The field of study can be at most ${MAX_EDUCATION_TEXT_LENGTH} characters.`,
  year_invalid: `Years must be whole numbers from ${MIN_EDUCATION_YEAR} to ${MAX_EDUCATION_YEAR}.`,
  years_order: "The end year can't be before the start year.",
  // Not a mistake in what was typed: the database refused or failed (shown instead of failing silently).
  save_failed: "Sorry, we couldn't save that. Please try again.",
});

export type EducationErrorCode = "school_missing" | "school_long" | "degree_long" | "field_long" | "year_invalid" | "years_order";

export function educationErrorMessage(code: string | undefined): string | undefined {
  return code !== undefined && Object.hasOwn(EDUCATION_ERRORS, code) ? EDUCATION_ERRORS[code] : undefined;
}

export type EducationResult = { ok: true; value: EducationInput } | { ok: false; error: EducationErrorCode };

// A year from a form field (a string like "2015") or from JSON (a number). "" / null / undefined mean
// "not given" (null). Anything else must be a WHOLE number inside the allowed range, or it is invalid.
// Returns undefined for "invalid", so null can keep meaning "not given".
function parseYear(raw: unknown): number | null | undefined {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (text === "") return null;
    // Digits only: rejects "2015.5", "+2015", "2e3", "0x7e0" and the like. Four digits at most keeps the
    // number small before it is converted.
    if (!/^\d{1,4}$/.test(text)) return undefined;
    raw = Number(text);
  }
  if (typeof raw !== "number" || !Number.isInteger(raw)) return undefined;
  return raw >= MIN_EDUCATION_YEAR && raw <= MAX_EDUCATION_YEAR ? raw : undefined;
}

// Checks one education entry from untrusted input (a form, or a row sent by the resume import's review
// screen). Text is cleaned (control characters removed, spaces collapsed), a blank optional field becomes
// null, and the FIRST problem found is returned as a code. Over-long text is REFUSED, not cut: the
// person typed it, so they should see the problem. (The resume import shortens model output itself,
// before it gets here.)
export function parseEducation(raw: Record<string, unknown>): EducationResult {
  const school = cleanLine(raw.school_name);
  if (!school) return { ok: false, error: "school_missing" };
  if (Array.from(school).length > MAX_EDUCATION_TEXT_LENGTH) return { ok: false, error: "school_long" };

  const degree = cleanLine(raw.degree);
  if (Array.from(degree).length > MAX_EDUCATION_TEXT_LENGTH) return { ok: false, error: "degree_long" };
  const field = cleanLine(raw.field_of_study);
  if (Array.from(field).length > MAX_EDUCATION_TEXT_LENGTH) return { ok: false, error: "field_long" };

  const start = parseYear(raw.start_year);
  const end = parseYear(raw.end_year);
  if (start === undefined || end === undefined) return { ok: false, error: "year_invalid" };
  if (start !== null && end !== null && end < start) return { ok: false, error: "years_order" };

  return { ok: true, value: { school_name: school, degree: degree || null, field_of_study: field || null, start_year: start, end_year: end } };
}

// Reads the add-education form (names match the inputs on /profile/edit).
export function parseEducationForm(formData: FormData): EducationResult {
  return parseEducation({
    school_name: formData.get("school_name"),
    degree: formData.get("degree"),
    field_of_study: formData.get("field_of_study"),
    start_year: formData.get("start_year"),
    end_year: formData.get("end_year"),
  });
}

// "B.S., Computer Science" / "B.S." / "Computer Science" / "" - the line shown under the school name.
export function describeStudy(entry: Pick<EducationInput, "degree" | "field_of_study">): string {
  return [entry.degree, entry.field_of_study].filter(Boolean).join(", ");
}

// "2011 – 2015" / "2018 – present" / "2015" / "" - the years shown next to the school.
export function describeYears(entry: Pick<EducationInput, "start_year" | "end_year">): string {
  const { start_year: start, end_year: end } = entry;
  if (start !== null && end !== null) return start === end ? String(start) : `${start} – ${end}`;
  if (start !== null) return `${start} – present`;
  if (end !== null) return String(end);
  return "";
}
