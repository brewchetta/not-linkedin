// Rules for the company watchlist (table `watchlist_entries`, migration 0031), in one place so the
// Server Actions, the page and the tests agree. No framework imports: Node's test runner can load it.

// The limits. Migration 0031 repeats the note length and the cap in the database (a drift test reads that
// file), so a bug here can't store more than the database allows.
export const MAX_NOTE_LENGTH = 2000;
export const MAX_WATCHED = 100;
// How many companies make the ranked "top ten" block; the rest are listed under "Also watching".
export const TOP_COUNT = 10;

// Fixed error codes. The page turns a code into a sentence with `watchlistErrorMessage`, so free text from
// the URL is never shown (a link can't make our page say something it chose).
export const WATCHLIST_ERRORS: Record<string, string> = Object.assign(Object.create(null), {
  note_long: `A note can be at most ${MAX_NOTE_LENGTH} characters.`,
  full: `Your watchlist is full (${MAX_WATCHED} companies). Stop watching one to add another.`,
  already_watched: "You are already watching that company.",
  not_a_company: "Only companies can be watched.",
  rate_limited: "You're doing that a lot. Please wait a bit and try again.",
  // Not a mistake in what was typed: the database refused or failed (shown instead of failing silently).
  save_failed: "Sorry, we couldn't save that. Please try again.",
});

// Fixed success notices, same idea.
export const WATCHLIST_NOTICES: Record<string, string> = Object.assign(Object.create(null), {
  watched: "Added to your watchlist.",
  unwatched: "Removed from your watchlist.",
  note_saved: "Note saved.",
  note_cleared: "Note removed.",
});

export function watchlistErrorMessage(code: string | undefined): string | undefined {
  return code !== undefined && Object.hasOwn(WATCHLIST_ERRORS, code) ? WATCHLIST_ERRORS[code] : undefined;
}

export function watchlistNoticeMessage(code: string | undefined): string | undefined {
  return code !== undefined && Object.hasOwn(WATCHLIST_NOTICES, code) ? WATCHLIST_NOTICES[code] : undefined;
}

// Maps a database error code to one of our fixed error codes (so the actions never show database text).
//   23505 = already watching (unique), 23503 = not a company (foreign key), 54000 = list is full (trigger),
//   23514 = a check failed (a note too long or a self-watch).
export function watchlistErrorFromDb(code: string | undefined): keyof typeof WATCHLIST_ERRORS {
  switch (code) {
    case "23505":
      return "already_watched";
    case "23503":
      return "not_a_company";
    case "54000":
      return "full";
    case "23514":
      return "note_long";
    default:
      return "save_failed";
  }
}

// Control characters EXCEPT the line feed (\n), which a multi-line note needs, plus the invisible
// "bidirectional override" characters (U+202A-202E, U+2066-2069) that can make text DISPLAY in a different
// order from how it is stored. (clean-text.ts's `cleanLine` turns every line break into a space, which is
// right for a one-line field but would flatten a note.)
const UNSAFE_NOTE_CHARS = /[\u0000-\u0009\u000b-\u001f\u007f‪-‮⁦-⁩]/g;

// Tidies a note: not a string -> "", Windows/old-Mac line breaks become "\n", unsafe characters are
// removed, spaces at the end of each line are dropped, three or more blank lines shrink to one blank
// line, and the ends are trimmed.
export function cleanNote(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/\r\n?/g, "\n")
    .replace(UNSAFE_NOTE_CHARS, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export type NoteResult = { ok: true; note: string | null } | { ok: false; error: "note_long" };

// Checks a note typed in the form. An empty (or whitespace-only) note means "remove my note" (null). A note
// over the limit is REFUSED, not cut: the person typed it, so they should see the problem.
export function parseNote(raw: unknown): NoteResult {
  const note = cleanNote(raw);
  if (note === "") return { ok: true, note: null };
  // Array.from counts whole characters (an emoji is one), the same way Postgres' char_length does.
  if (Array.from(note).length > MAX_NOTE_LENGTH) return { ok: false, error: "note_long" };
  return { ok: true, note };
}

export function parseNoteForm(formData: FormData): NoteResult {
  return parseNote(formData.get("note"));
}

// One row of `get_my_watchlist()`.
export type WatchRow = {
  entry_id: string;
  company_id: string;
  handle: string;
  company_name: string;
  avatar_url: string | null;
  industry: string | null;
  note: string | null;
  watched_at: string;
  latest_job_at: string | null;
  open_jobs: number;
};

// The list comes back already ordered (most recent job first). The first TOP_COUNT are the "top ten".
export function splitTopTen<T>(rows: T[]): { top: T[]; rest: T[] } {
  return { top: rows.slice(0, TOP_COUNT), rest: rows.slice(TOP_COUNT) };
}

// "posted today" / "posted yesterday" / "latest job posted 5 days ago" / "no open jobs". `now` is passed in
// so tests can use a fixed time. Days are whole 24-hour periods, rounded down.
export function describeLatestJob(latest: string | null, openJobs: number, now: Date): string {
  if (latest === null || openJobs === 0) return "No open jobs";
  const ms = now.getTime() - new Date(latest).getTime();
  const days = Math.max(0, Math.floor(ms / 86_400_000));
  const jobs = `${openJobs} open ${openJobs === 1 ? "job" : "jobs"}`;
  if (days === 0) return `${jobs}, newest posted today`;
  if (days === 1) return `${jobs}, newest posted yesterday`;
  return `${jobs}, newest posted ${days} days ago`;
}

// One open job of a watched company, as the watchlist page shows it (a link to /jobs/<id>).
export type WatchJob = { id: string; company_id: string; title: string; created_at: string };

// At most this many job links are shown under each watched company (the newest ones); the rest are
// reached through the company's profile.
export const MAX_JOBS_SHOWN = 5;

// Groups job listings by company and sorts each group newest first, then keeps only the first MAX_JOBS_SHOWN, so the page can print every
// company's open jobs in the order people care about. Pure (no database), so it is unit tested.
// Why a Map: company ids come from the database, and a plain object keyed by them is the kind of thing
// that breaks on a key like "__proto__". Jobs posted at exactly the same moment keep their input order
// (Array.prototype.sort is stable), so the result never shuffles between page loads.
export function groupJobsByCompany(jobs: WatchJob[]): Map<string, WatchJob[]> {
  const byCompany = new Map<string, WatchJob[]>();
  for (const job of jobs) {
    const list = byCompany.get(job.company_id);
    if (list) list.push(job);
    else byCompany.set(job.company_id, [job]);
  }
  for (const list of byCompany.values()) {
    list.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    // Cut AFTER sorting, so what is kept is the newest five.
    list.length = Math.min(list.length, MAX_JOBS_SHOWN);
  }
  return byCompany;
}

export const WATCHLIST_PATH = "/watchlist";

// Where the actions send the person afterwards, with a fixed code in the query string. `back` is only ever
// one of our own paths (a path that starts with a single "/" and is not "//..."), never a full URL, so a
// forged form field can't make us redirect somewhere else.
export function safeBackPath(back: unknown): string {
  if (typeof back !== "string") return WATCHLIST_PATH;
  if (!/^\/[A-Za-z0-9/_\-]*$/.test(back) || back.startsWith("//")) return WATCHLIST_PATH;
  return back;
}

export function withCode(path: string, kind: "error" | "notice", code: string): string {
  return `${path}?${kind}=${encodeURIComponent(code)}`;
}
