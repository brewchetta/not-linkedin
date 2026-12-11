// Shared rules for comments on the news stories of a company's profile.
//
// Why a separate file with no `@/` or `server-only` imports? Like src/lib/reviews.ts:
//   1. The Server Actions (validation), the accordion component (labels) and the stock
//      snapshot code (matching headlines to stories) all need the SAME rules; one source of
//      truth means the wording and the limits can't drift apart.
//   2. Plain TypeScript can be unit-tested with Node's built-in runner (`npm test`), see
//      news-comments.test.ts. A drift test there also reads migration 0022 to check the
//      limits below equal the database's own CHECKs.
//
// The database (migration 0022) is the real gatekeeper: who may comment, the alias rule,
// bans, one report per person. This file only gives friendly early answers.

// ---------- Limits (each equals a number in migration 0022) ----------
export const MAX_COMMENT_LENGTH = 2000; // news_comments.body check
export const MAX_REPORT_DETAILS_LENGTH = 500; // news_comment_reports.details check
// get_news_comments returns at most this many comments per story (the newest ones), and the
// page says so when a story has more.
export const MAX_COMMENTS_SHOWN = 100;
// get_news_comments looks at no more than this many stories per call.
export const MAX_STORIES_PER_LOOKUP = 50;

// ---------- Reporting ----------
// The two reasons the product asked for ("spam and offensive content"). `label` is what the
// form shows; the value is what the database stores (and its CHECK allows).
export const REPORT_REASONS = [
  { value: "spam", label: "Spam or advertising" },
  { value: "offensive", label: "Offensive or abusive" },
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number]["value"];

// ---------- Reading what a form sent ----------
// A form field read as a trimmed string ("" when missing).
type FormGetter = (name: string) => FormDataEntryValue | null;
const text = (get: FormGetter, name: string) => String(get(name) ?? "").trim();

export type CommentInput = { body: string; anonymous: boolean };
export type Parsed<T> = { ok: true; value: T } | { ok: false; error: CommentErrorCode };

// Checks the "write a comment" form. `anonymous` is true only when the checkbox was ticked
// (a browser sends "on"). Whether the caller MAY be anonymous (companies may not) is decided
// by the database; the form simply doesn't offer the box to companies.
export function parseCommentForm(get: FormGetter): Parsed<CommentInput> {
  const body = text(get, "body");
  if (body.length === 0) return { ok: false, error: "empty" };
  if (body.length > MAX_COMMENT_LENGTH) return { ok: false, error: "too_long" };
  return { ok: true, value: { body, anonymous: get("anonymous") === "on" } };
}

export type ReportInput = { reason: ReportReason; details: string | null };

// Checks the "report" form: a known reason, and optional details of at most 500 characters.
export function parseReportForm(get: FormGetter): Parsed<ReportInput> {
  const reason = REPORT_REASONS.find((r) => r.value === text(get, "reason"));
  if (!reason) return { ok: false, error: "bad_reason" };
  const details = text(get, "details");
  if (details.length > MAX_REPORT_DETAILS_LENGTH) return { ok: false, error: "details_too_long" };
  return { ok: true, value: { reason: reason.value, details: details || null } };
}

// ---------- Messages ----------
// The Server Actions send people back to the profile with `?comment_error=<code>`. A fixed
// code (not message text) goes in the URL, and the page looks the words up here, so a crafted
// link can't make our page show arbitrary text.
export const COMMENT_ERRORS = {
  empty: "Write something before posting.",
  too_long: `Comments can be at most ${MAX_COMMENT_LENGTH} characters.`,
  bad_reason: "Please choose why you are reporting this comment.",
  details_too_long: `The details can be at most ${MAX_REPORT_DETAILS_LENGTH} characters.`,
  rate_limited: "You're doing that too often. Please wait a while and try again.",
  banned: "Your account can't take part in comments right now.",
  gone: "That story or comment is no longer available.",
  own_comment: "You can't do that to your own comment.",
  already_reported: "You've already reported that comment. Thank you.",
  failed: "Sorry, something went wrong. Please try again.",
} as const;
export type CommentErrorCode = keyof typeof COMMENT_ERRORS;

// Words for a code from the URL, or null for anything that isn't one of ours. `Object.hasOwn`
// matters: `COMMENT_ERRORS["constructor"]` would be truthy on a plain object (the same trap
// as AVATAR_TYPES in avatar.ts).
export function commentErrorMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(COMMENT_ERRORS, code)
    ? COMMENT_ERRORS[code as CommentErrorCode]
    : null;
}

// Turns a database error code (see the functions in migration 0022) into one of our codes.
export function commentErrorFromDb(dbCode: string | undefined): CommentErrorCode {
  switch (dbCode) {
    case "NL001":
      return "banned";
    case "P0002":
    case "22P02": // the id sent was not a valid uuid
      return "gone";
    case "23505":
      return "already_reported"; // the only unique rule a user can hit is one report each
    case "23514":
      return "too_long"; // a length CHECK; our own checks run first, so this is a backstop
    case "42501":
      return "own_comment"; // signed-in checks happen before; this is "your own comment"
    default:
      return "failed";
  }
}

// ---------- Labels ----------
// "No comments yet" / "1 comment" / "12 comments": what the collapsed accordion shows.
export function commentCountLabel(count: number): string {
  if (count <= 0) return "No comments yet";
  return count === 1 ? "1 comment" : `${count} comments`;
}

// ---------- Which headline is which story? ----------
// A headline is identified by its link. `rows` are the stored stories (id + url) for the
// ticker. Returns the ids of the headlines we know (url -> story id) and whether any
// headline is still missing a story, in which case the caller asks the database to sync.
// Rows for links that are NOT in the current list are ignored (they are archived stories).
export function matchStories(
  news: { url: string }[],
  rows: { id: string; url: string }[],
): { ids: Record<string, string>; missing: boolean } {
  // A prototype-free object: a headline link is outside text, and `ids["__proto__"]` /
  // `ids["constructor"]` must not find anything on a plain object.
  const byUrl = new Map(rows.map((r) => [r.url, r.id]));
  const ids: Record<string, string> = Object.create(null);
  let missing = false;
  for (const n of news) {
    const id = byUrl.get(n.url);
    if (id) ids[n.url] = id;
    else missing = true;
  }
  return { ids, missing };
}

// ---------- The comments of a story, as the page uses them ----------
// One row of get_news_comments(). `author_*` are null when the author chose an alias.
export type CommentRow = {
  story_id: string;
  total_count: number | string; // a bigint: PostgREST sends it as a number, but be safe
  id: string;
  body: string;
  created_at: string;
  is_anonymous: boolean;
  alias: string | null;
  author_handle: string | null;
  author_name: string | null;
  author_avatar_url: string | null;
  author_type: string | null;
  like_count: number | string;
  liked_by_me: boolean;
  is_mine: boolean;
};

export type StoryComments = { total: number; comments: CommentRow[] };

// Groups the rows by story. The database returns each story's comments oldest first and the
// same `total_count` on every one of its rows (which can exceed what was returned when a story
// has more than MAX_COMMENTS_SHOWN); a story with no rows has no entry, so callers use
// `grouped.get(id) ?? EMPTY`.
export function groupComments(rows: CommentRow[]): Map<string, StoryComments> {
  const grouped = new Map<string, StoryComments>();
  for (const row of rows) {
    const entry = grouped.get(row.story_id) ?? { total: Number(row.total_count), comments: [] };
    entry.comments.push(row);
    grouped.set(row.story_id, entry);
  }
  return grouped;
}

export const NO_COMMENTS: StoryComments = { total: 0, comments: [] };

// What is shown above a comment: the real name for an attributed comment, the generated alias
// otherwise. `named` says whether it links to a profile (an alias never does).
export function commentAuthorLabel(c: Pick<CommentRow, "is_anonymous" | "alias" | "author_name" | "author_handle">): {
  name: string;
  handle: string | null;
} {
  if (c.is_anonymous) return { name: c.alias ?? "Anonymous", handle: null };
  return { name: c.author_name ?? c.author_handle ?? "Unknown", handle: c.author_handle };
}

// ---------- Where the actions send people ----------
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The `?open=<story id>` on the profile URL keeps that story's accordion open after a
// comment, like or report (the page re-renders, and a plain <details> would close). Only a
// well-formed id counts, so nothing else can ride along.
export function parseOpenStory(value: unknown): string | null {
  return typeof value === "string" && UUID.test(value) ? value.toLowerCase() : null;
}

// The address to go back to after an action: the company's profile, with that story open,
// optionally an error code (`comment_error`) or a one-off confirmation (`comment_notice`),
// and the anchor that scrolls to the story. `handle` comes from our own database
// (accounts.handle, already restricted to letters, digits and dashes).
export function storyHref(handle: string, storyId: string, opts: { error?: CommentErrorCode; notice?: CommentNotice } = {}): string {
  const params = new URLSearchParams({ open: storyId });
  if (opts.error) params.set("comment_error", opts.error);
  if (opts.notice) params.set("comment_notice", opts.notice);
  return `/p/${handle}?${params.toString()}#story-${storyId}`;
}

// One-off confirmations shown after an action. Like the error codes, only these fixed codes
// are accepted from the URL.
export const COMMENT_NOTICES = {
  reported: "Thanks. We'll review that comment.",
} as const;
export type CommentNotice = keyof typeof COMMENT_NOTICES;

export function commentNoticeMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(COMMENT_NOTICES, code) ? COMMENT_NOTICES[code as CommentNotice] : null;
}
