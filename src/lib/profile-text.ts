// The rules for the two formatted texts on a person's profile: "About me" (`people.bio`) and
// "What I'm working toward" (`people.looking_for`).
//
// WHAT IS ALLOWED: the "basic" rich-text flavor (src/lib/rich-text.ts): **bold**, *italic*, bullet
// and numbered lists, and https links. No headings, callouts, dividers or highlights (the owner's
// choice, Dec 2026: a bio is a few lines about a person, not a document). Those characters are not
// refused, they just show as typed, so an old plain-text bio such as "#1 at chess > 2000 rating"
// still saves and looks exactly as before.
//
// WHERE THE LIMITS LIVE: here, in a pure file, checked by the `savePersonProfile` Server Action and
// shown live by the editor. There is deliberately NO database CHECK for these lengths yet (the owner
// asked for no migration), so a hand-made request straight to the database API could still store a
// longer text. That is harmless for safety (the profile page parses whatever is stored with the
// same safe renderer, which never draws HTML), it only skips the length tidiness. If that ever
// matters, add `char_length(bio) <= 2000` etc. in a migration and a drift test like rich-text.test.ts has.
//
// Both texts are OPTIONAL: an empty box means "no bio" and is stored as NULL (as before).
//
// PURE (no React, no database, no `@/` imports), so the Server Action, the browser editor and Node's
// test runner can all use it (profile-text.test.ts).
import { charCount, markupError, normalizeDescription, type MarkupError, type ParseOptions } from "./rich-text.ts";

export type ProfileTextField = "bio" | "looking_for";

// The longest text we accept for each field, in whole characters (an emoji counts as one).
// 2,000 characters is about 300 words: room for a real introduction, short enough to read on a
// profile. "Working toward" is a goal, so half that.
export const PROFILE_TEXT_LIMITS: Record<ProfileTextField, number> = { bio: 2000, looking_for: 1000 };

// At most this many links in ONE profile text (a job posting may have 20). A bio full of links reads
// like an advert and each link is a place a reader can be sent away from the site.
export const MAX_PROFILE_LINKS = 5;

// The parser settings for profile texts. Shared by validation (here), the editor's live preview and
// the profile page, so all three agree on what a bio looks like.
export const PROFILE_PARSE: ParseOptions = { flavor: "basic", maxLinks: MAX_PROFILE_LINKS };

// The words used for each field inside an error message.
const FIELD_NAMES: Record<ProfileTextField, string> = {
  bio: "“About me”",
  looking_for: "“What I’m working toward”",
};

// Every problem a profile text can have: too long, or one of the shared markup problems.
export type ProfileTextProblem = "too_long" | MarkupError;
// The code that travels in the URL (`?profile_error=bio_too_long`): field plus problem, so the
// message can name the box to fix. It is only ever looked up in PROFILE_TEXT_ERRORS (never shown as it is).
export type ProfileTextError = `${ProfileTextField}_${ProfileTextProblem}`;

// The sentence for each problem, with the field's name filled in.
function messageFor(field: ProfileTextField, problem: ProfileTextProblem): string {
  const name = FIELD_NAMES[field];
  switch (problem) {
    case "too_long":
      return `${name} can be at most ${PROFILE_TEXT_LIMITS[field].toLocaleString("en-US")} characters.`;
    case "html":
      return `${name} can't contain HTML tags. Use the formatting buttons instead (for example **bold**).`;
    case "image":
      return `Images aren't supported in ${name}. Link to the page that has the picture instead.`;
    case "bad_link":
      return `A link in ${name} isn't allowed: links must start with https:// and have no spaces.`;
    case "too_many_links":
      return `${name} can have at most ${MAX_PROFILE_LINKS} links.`;
    case "misleading_link":
      return `A link's text in ${name} looks like a different web address than the one it goes to. Use words like "My portfolio" as the link text.`;
  }
}

const FIELDS: ProfileTextField[] = ["bio", "looking_for"];
const PROBLEMS: ProfileTextProblem[] = ["too_long", "html", "image", "bad_link", "too_many_links", "misleading_link"];

// The fixed list of messages, built once from the two lists above (12 entries). Looked up with
// `Object.hasOwn` in `profileTextErrorMessage`, so a made-up code in the URL never reaches the page.
export const PROFILE_TEXT_ERRORS = Object.fromEntries(
  FIELDS.flatMap((field) => PROBLEMS.map((problem) => [`${field}_${problem}`, messageFor(field, problem)])),
) as Record<ProfileTextError, string>;

// The text for a `profile_error` URL code, or null when there is none or it isn't one of ours.
export function profileTextErrorMessage(code: string | undefined): string | null {
  if (code === undefined || !Object.hasOwn(PROFILE_TEXT_ERRORS, code)) return null;
  return PROFILE_TEXT_ERRORS[code as ProfileTextError];
}

export type ProfileTextResult = { ok: true; value: string | null } | { ok: false; error: ProfileTextError };

// "May this text be saved in this field?" Returns the cleaned text to store (null for an empty box)
// or the FIRST problem as a fixed code. Same cleaning as a job description (line endings, invisible
// direction-override characters, extra blank lines), then the length, then the markup rules.
export function validateProfileText(field: ProfileTextField, raw: unknown): ProfileTextResult {
  const value = normalizeDescription(raw);
  if (value === "") return { ok: true, value: null };
  if (charCount(value) > PROFILE_TEXT_LIMITS[field]) return { ok: false, error: `${field}_too_long` };
  const problem = markupError(value, PROFILE_PARSE);
  if (problem) return { ok: false, error: `${field}_${problem}` };
  return { ok: true, value };
}

export type ProfileTextsResult = { ok: true; bio: string | null; looking_for: string | null } | { ok: false; error: ProfileTextError };

// Both fields of the profile form at once, in the order they appear on the page (so the problem
// reported is the one nearer the top). `get` reads one form field, e.g. `(k) => formData.get(k)`.
export function validateProfileTexts(get: (key: ProfileTextField) => unknown): ProfileTextsResult {
  const bio = validateProfileText("bio", get("bio"));
  if (!bio.ok) return bio;
  const lookingFor = validateProfileText("looking_for", get("looking_for"));
  if (!lookingFor.ok) return lookingFor;
  return { ok: true, bio: bio.value, looking_for: lookingFor.value };
}
