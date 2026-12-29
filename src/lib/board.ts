// Shared rules for the Happy Hour posting board (migration 0027): categories, threads, posts.
//
// Why a separate file with no `@/` or `server-only` imports? Like news-comments.ts and reviews.ts:
//   1. The Server Actions (validation), the pages (labels, links) and the news cards (the
//      "Discuss" link) all need the SAME rules; one source of truth means the wording and the
//      limits can't drift apart.
//   2. Plain TypeScript can be unit-tested with Node's built-in runner (`npm test`), see
//      board.test.ts. Drift tests there also read migration 0027 to check the limits below equal
//      the database's own CHECKs.
//
// The database (migration 0027) is the real gatekeeper: who may start a thread in a staff-only
// category, the alias rule for companies, bans. This file only gives friendly early answers.
import { isUuid } from "./security-log.ts";

// ---------- Limits (each equals a number in migration 0027) ----------
export const MAX_TITLE_LENGTH = 120; // board_threads.title check
export const MAX_POST_LENGTH = 3000; // board_posts.body check
export const MAX_REPORT_DETAILS_LENGTH = 500; // board_post_reports.details check (migration 0028)
// The language screen's automatic report (migration 0029, record_blocked_attempt): this many blocked
// attempts inside this many hours open a flag for the admins. A drift test reads the migration.
export const LANGUAGE_FLAG_ATTEMPTS = 3;
export const LANGUAGE_FLAG_WINDOW_HOURS = 24;
// ---------- Inactive ("Archived") threads and search (migration 0043) ----------
// A thread nobody has posted in for this many days is shown as "Archived": it leaves the normal
// category lists but stays readable, searchable and open for replies (a new post revives it). This
// is a DIFFERENT thing from an author archiving their own post (that hides it from everyone). The
// SAME number is `board_inactive_after()` in migration 0043 (a drift test reads that file).
export const INACTIVE_AFTER_DAYS = 90;
// The search turns what a person types into at most this many words, each at least
// MIN_SEARCH_WORD_LENGTH and cut to MAX_SEARCH_WORD_LENGTH characters (`board_search_query` in
// migration 0043 applies the same rule; the typed text may be at most MAX_SEARCH_LENGTH characters).
export const MAX_SEARCH_WORDS = 8;
export const MIN_SEARCH_WORD_LENGTH = 2;
export const MAX_SEARCH_WORD_LENGTH = 40;
export const MAX_SEARCH_LENGTH = 100;
// How many results one page of search shows (the database clamps the size to 1-50).
export const SEARCH_RESULTS_PER_PAGE = 20;

// How many rows one page shows. get_board_threads clamps its page size to 1-50 and
// get_board_posts to 1-100, so these are well inside what the database allows.
export const THREADS_PER_PAGE = 20;
export const POSTS_PER_PAGE = 25;
// get_board_story_threads looks at no more than this many stories per call (one company page
// lists about ten).
export const MAX_STORIES_PER_LOOKUP = 50;

// ---------- Reading what a form sent ----------
// A form field read as a trimmed string ("" when missing).
type FormGetter = (name: string) => FormDataEntryValue | null;
const text = (get: FormGetter, name: string) => String(get(name) ?? "").trim();

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: BoardErrorCode };

export type PostInput = { body: string; anonymous: boolean };
export type ThreadInput = PostInput & { title: string };

// `anonymous` is true only when the checkbox was ticked (a browser sends "on"). Whether the
// caller MAY be anonymous (companies may not) is decided by the database; the form simply doesn't
// offer the box to companies.
const isAnonymous = (get: FormGetter) => get("anonymous") === "on";

// Checks the "reply" form (and the first post on a news story).
export function parsePostForm(get: FormGetter): Parsed<PostInput> {
  const body = text(get, "body");
  if (body.length === 0) return { ok: false, error: "empty" };
  if (body.length > MAX_POST_LENGTH) return { ok: false, error: "too_long" };
  return { ok: true, value: { body, anonymous: isAnonymous(get) } };
}

// Checks the "new thread" form: a title and an opening post. The title is checked first, so a
// form with both wrong complains about the title.
export function parseThreadForm(get: FormGetter): Parsed<ThreadInput> {
  const title = text(get, "title");
  if (title.length === 0) return { ok: false, error: "empty_title" };
  if (title.length > MAX_TITLE_LENGTH) return { ok: false, error: "title_too_long" };
  const post = parsePostForm(get);
  if (!post.ok) return post;
  return { ok: true, value: { title, ...post.value } };
}

// ---------- Searching threads (migration 0043) ----------
// What the search box sent, cleaned: the text as typed (whitespace folded, so it can go back into
// the box and the address), and the words the database will look for.
export type SearchInput = { text: string; words: string[] };

// Mirrors `board_search_query` in migration 0043: only runs of letters and digits count, lower-cased,
// words of one character are dropped, at most MAX_SEARCH_WORDS words of MAX_SEARCH_WORD_LENGTH
// characters. Everything else (quotes, `%`, `_`, `&`, `|`, `!`, `\`...) is a separator, so a typed
// symbol can never become a search operator or a wildcard. The database repeats the rule, because
// anyone can call the function directly; this copy gives friendly early answers and the "words" list.
export function searchWords(raw: string): string[] {
  const runs = raw.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return runs
    .filter((w) => w.length >= MIN_SEARCH_WORD_LENGTH)
    .slice(0, MAX_SEARCH_WORDS)
    .map((w) => w.slice(0, MAX_SEARCH_WORD_LENGTH));
}

// Checks the search box. Over-long text is refused, not cut (like every other board field), and a
// query with no usable word is refused with its own message. `raw` may be anything the address held.
export function parseSearchInput(raw: unknown): Parsed<SearchInput> {
  const text = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (text.length > MAX_SEARCH_LENGTH) return { ok: false, error: "search_too_long" };
  const words = searchWords(text);
  if (words.length === 0) return { ok: false, error: "search_empty" };
  return { ok: true, value: { text, words } };
}

// ---------- Reporting a post (migration 0028) ----------
// The reasons a reporter can pick, in the order the form lists them. The database has a CHECK with
// the same four words (a drift test reads the migration). The labels are what people read.
export const REPORT_REASONS = {
  spam: "Spam or advertising",
  inappropriate: "Inappropriate or offensive",
  harassment: "Harassment or bullying",
  other: "Something else",
} as const;
export type ReportReason = keyof typeof REPORT_REASONS;

// `Object.hasOwn` again: a plain `in` check would accept "constructor" and "toString".
export function isReportReason(value: unknown): value is ReportReason {
  return typeof value === "string" && Object.hasOwn(REPORT_REASONS, value);
}

export type ReportInput = { reason: ReportReason; details: string | null };

// Checks the "report this post" form: a reason from the list and optional details.
export function parseReportForm(get: FormGetter): Parsed<ReportInput> {
  const reason = text(get, "reason");
  if (!isReportReason(reason)) return { ok: false, error: "report_reason" };
  const details = text(get, "details");
  if (details.length > MAX_REPORT_DETAILS_LENGTH) return { ok: false, error: "details_too_long" };
  return { ok: true, value: { reason, details: details === "" ? null : details } };
}

// ---------- Messages ----------
// The Server Actions send people back with `?error=<code>`. A fixed code (not message text) goes
// in the URL, and the page looks the words up here, so a crafted link can't make our page show
// arbitrary text.
export const BOARD_ERRORS = {
  empty: "Write something before posting.",
  empty_title: "Give your thread a title.",
  too_long: `Posts can be at most ${MAX_POST_LENGTH} characters.`,
  title_too_long: `Titles can be at most ${MAX_TITLE_LENGTH} characters.`,
  rate_limited: "You're posting too often. Please wait a while and try again.",
  search_empty: `Type at least one word of ${MIN_SEARCH_WORD_LENGTH} letters or more to search.`,
  search_too_long: `Searches can be at most ${MAX_SEARCH_LENGTH} characters.`,
  report_reason: "Pick a reason for your report.",
  details_too_long: `Report details can be at most ${MAX_REPORT_DETAILS_LENGTH} characters.`,
  already_reported: "You have already reported that post. Our admins will look at it.",
  blocked:
    "That wasn't published: it contains language that isn't allowed here. Please rewrite it. We keep a record of blocked posts, and repeated attempts are reported to the site admins.",
  banned: "Your account can't post on the board right now.",
  gone: "That thread, story or post is no longer available.",
  not_allowed: "You can't do that here.",
  failed: "Sorry, something went wrong. Please try again.",
} as const;
export type BoardErrorCode = keyof typeof BOARD_ERRORS;

// Words for a code from the URL, or null for anything that isn't one of ours. `Object.hasOwn`
// matters: `BOARD_ERRORS["constructor"]` would be truthy on a plain object (the same trap as
// AVATAR_TYPES in avatar.ts).
export function boardErrorMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(BOARD_ERRORS, code) ? BOARD_ERRORS[code as BoardErrorCode] : null;
}

// Turns a database error code (see the functions in migration 0027) into one of our codes.
export function boardErrorFromDb(dbCode: string | undefined): BoardErrorCode {
  switch (dbCode) {
    case "NL001":
      return "banned";
    case "P0002":
    case "22P02": // the id sent was not a valid uuid
      return "gone";
    case "23505":
      return "already_reported"; // the one-report-per-person-per-post rule (migration 0028)
    case "23514":
      return "too_long"; // a length CHECK; our own checks run first, so this is a backstop
    case "42501":
      return "not_allowed"; // a company asked for an alias, or a non-staff account tried a staff-only category
    default:
      return "failed";
  }
}

// One-off confirmations shown after an action. Like the error codes, only these fixed codes are
// accepted from the URL. The wording says "archive", never "delete": the post is hidden from other
// people, and we say plainly that we keep a copy.
export const BOARD_NOTICES = {
  archived: "Archived. Other people can no longer see it, but we keep a copy.",
  reported: "Thanks. Your report was sent to the admins. They can see who wrote the post, and they will decide what to do.",
} as const;
export type BoardNotice = keyof typeof BOARD_NOTICES;

export function boardNoticeMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(BOARD_NOTICES, code) ? BOARD_NOTICES[code as BoardNotice] : null;
}

// The note shown next to every "Archive" button, so nobody thinks it erases anything.
export const ARCHIVE_NOTE = "Archiving hides it from everyone else. We keep a copy.";
// The same, for the FIRST post of a thread: archiving it takes the whole thread with it.
export const ARCHIVE_THREAD_NOTE = "Archiving the first post archives the whole thread. It disappears for everyone else, but we keep a copy.";

// ---------- Ids from the address bar ----------
// A well-formed uuid (lower-cased), or null. Used for the thread / story ids in a URL, so
// nothing else can ride along into a database call.
export function parseBoardId(value: unknown): string | null {
  return typeof value === "string" && isUuid(value) ? value.toLowerCase() : null;
}

// The same rule as the CHECK on board_categories.slug: a lower-case letter, then letters, digits or
// dashes, at most 40 characters. The route segment is outside text, so it is checked before it is
// used (the database would just find no category, but this keeps odd text out of the logs and queries).
const CATEGORY_SLUG = /^[a-z][a-z0-9-]{0,39}$/;
export function parseCategorySlug(value: unknown): string | null {
  return typeof value === "string" && CATEGORY_SLUG.test(value) ? value : null;
}

// ---------- Addresses ----------
const pageParam = (params: URLSearchParams, page?: number) => {
  if (page && page > 1) params.set("page", String(page));
};

const withQuery = (path: string, params: URLSearchParams, hash = "") => {
  const qs = params.toString();
  return `${path}${qs ? `?${qs}` : ""}${hash}`;
};

export const BOARD_HOME = "/happy-hour";
// `?view=archived` on a category page lists its Archived (inactive) threads instead of the live ones.
export const ARCHIVED_VIEW = "archived";
export const SEARCH_PATH = `${BOARD_HOME}/search`;

// A short extra note shown above the "start a thread" form of some categories (migrations 0038, 0047).
// Venting's points people at the existing alias checkbox, and is honest that an alias hides you from
// other MEMBERS, not from admins looking at a reported post (the same promise the form itself makes).
// Barter / Swap's tells people how to word an offer and warns them that a swap is an agreement between
// the two of them, not something NotLinkedIn checks or guarantees. Looked up with Object.hasOwn so a
// made-up slug such as "constructor" can never find an inherited property.
const CATEGORY_HINTS: Record<string, string> = {
  venting:
    "Venting is for letting off steam about work. Tick the alias box if you'd rather not use your name: other members won't see who you are, but site admins can if a post is reported. Honest frustration is welcome; slurs, threats and abuse are blocked.",
  "barter-swap":
    "Barter / Swap is for trading instead of paying. Say what you offer and what you would like in return, then agree the details in the replies. NotLinkedIn doesn't check or guarantee any swap, so use your own judgment, and meet in a public place or work over video before you hand over anything valuable.",
};
export function categoryHint(slug: string): string | null {
  return Object.hasOwn(CATEGORY_HINTS, slug) ? CATEGORY_HINTS[slug] : null;
}

// A category's thread list. Page 1 has no `page` in its address (a clean URL; same convention as /search).
// `archived: true` is the same category's list of Archived (inactive) threads.
export function categoryHref(
  slug: string,
  opts: { page?: number; archived?: boolean; error?: BoardErrorCode; notice?: BoardNotice } = {},
): string {
  const params = new URLSearchParams();
  if (opts.archived) params.set("view", ARCHIVED_VIEW);
  pageParam(params, opts.page);
  if (opts.error) params.set("error", opts.error);
  if (opts.notice) params.set("notice", opts.notice);
  return withQuery(`${BOARD_HOME}/${slug}`, params);
}

// The search results page. `q` is the text typed (already cleaned by parseSearchInput); `category`
// narrows it to one category; page 1 has no `page`. An empty text gives the bare search address.
export function searchHref(q: string, opts: { category?: string | null; page?: number } = {}): string {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (opts.category) params.set("category", opts.category);
  pageParam(params, opts.page);
  return withQuery(SEARCH_PATH, params);
}

// The "start a thread" form of a category. An error code brings the person back to it.
export function newThreadHref(slug: string, error?: BoardErrorCode): string {
  const params = new URLSearchParams();
  if (error) params.set("error", error);
  return withQuery(`${BOARD_HOME}/${slug}/new`, params);
}

// One thread. `page` is which page of posts. The `#...` part scrolls somewhere useful: to the
// reply form after an error, or to the post that was just written (`post` is its id; it comes from
// our own database, never from a form).
export function threadHref(
  id: string,
  opts: { page?: number; error?: BoardErrorCode; reportError?: BoardErrorCode; notice?: BoardNotice; post?: string } = {},
): string {
  const params = new URLSearchParams();
  pageParam(params, opts.page);
  if (opts.error) params.set("error", opts.error);
  // A problem with a REPORT (not with the reply form) is shown at the top of the thread instead.
  if (opts.reportError) params.set("report_error", opts.reportError);
  if (opts.notice) params.set("notice", opts.notice);
  const hash = opts.error ? "#reply" : opts.post ? `#post-${opts.post}` : "";
  return withQuery(`${BOARD_HOME}/t/${id}`, params, hash);
}

// Where a news card's "Discuss" link goes. If the story has a thread the page there redirects to it.
export function storyDiscussHref(storyId: string, error?: BoardErrorCode): string {
  const params = new URLSearchParams();
  if (error) params.set("error", error);
  return withQuery(`${BOARD_HOME}/story/${storyId}`, params, error ? "#reply" : "");
}

// ---------- Labels ----------
// What is shown above a post or on a thread row: the real name when the author chose to be named,
// the generated alias otherwise. `handle` is non-null only when it should link to a profile (an alias never does).
export function authorLabel(a: {
  isAnonymous: boolean | null;
  alias: string | null;
  name: string | null;
  handle: string | null;
}): { name: string; handle: string | null } {
  if (a.isAnonymous) return { name: a.alias ?? "Anonymous", handle: null };
  return { name: a.name ?? a.handle ?? "Former member", handle: a.handle };
}

// "No replies yet" / "1 reply" / "12 replies".
export function replyCountLabel(count: number): string {
  if (count <= 0) return "No replies yet";
  return count === 1 ? "1 reply" : `${count} replies`;
}

// The tag drawn on an inactive thread. Always words, never only a colour.
export const ARCHIVED_TAG = "Archived";
// Said on an Archived thread's page, above the reply box.
export const ARCHIVED_THREAD_NOTE = `This thread is archived: nobody has posted in it for ${INACTIVE_AFTER_DAYS} days. You can still read it. If you reply, it comes back to the live list.`;

// "No archived threads" / "1 archived thread" / "5 archived threads" (the link from a category).
export function archivedCountLabel(count: number): string {
  if (count <= 0) return "No archived threads";
  return count === 1 ? "1 archived thread" : `${count} archived threads`;
}

// "No threads found" / "1 thread found" / "12 threads found".
export function searchResultCountLabel(count: number): string {
  if (count <= 0) return "No threads found";
  return count === 1 ? "1 thread found" : `${count} threads found`;
}

// The text on a news card's link: "Start the discussion" until someone has posted, then "Discuss (3)".
export function discussLinkLabel(replyCount: number | null): string {
  return replyCount && replyCount > 0 ? `Discuss (${replyCount})` : "Start the discussion";
}

// ---------- Rows returned by the database functions ----------
// Counts are bigints: PostgREST sends them as numbers, but be safe and accept strings too.
export type CategoryRow = {
  slug: string;
  name: string;
  description: string;
  sort_order: number;
  who_can_start: "members" | "staff";
  can_start: boolean;
  thread_count: number | string;
  last_post_at: string | null;
  // Readable but inactive threads (migration 0043); thread_count counts only the live ones.
  archived_count?: number | string;
};

export type ThreadRow = {
  thread_id: string;
  title: string;
  story_id: string | null;
  story_source: string | null;
  created_at: string;
  last_post_at: string;
  reply_count: number | string;
  total_count: number | string;
  opener_is_anonymous: boolean | null;
  opener_alias: string | null;
  opener_handle: string | null;
  opener_name: string | null;
  opener_avatar_url: string | null;
  opener_type: string | null;
  // True when the thread is Archived for inactivity (migration 0043).
  is_archived?: boolean;
};

// ---------- "Trending" threads (live-chat categories) ----------
//
// Venting, Coworking and Collabs show their live chat on the left and the TOP TRENDING threads on the
// right, with the rest of the threads below (owner, Dec 17 2026). "Trending" here is a simple, honest
// rule computed from the threads the page already loaded (the newest page of the live list, so no new
// database function): a thread counts when it has at least one reply and its latest post is within the
// last TRENDING_WINDOW_DAYS days; the most replied-to ones win (ties: the more recently active, then
// the id, so the order never flips between page loads). It is NOT "replies in the last 7 days" (that
// number is not available without a new database function): a long thread that got one new reply this
// week can outrank a short thread that is busy now. The board-wide "Trending topics" on the front page
// (migration 0069, src/lib/trending-topics.ts) DOES count posts from the last 7 days, in the database.
export const TRENDING_COUNT = 5;
export const TRENDING_WINDOW_DAYS = 7;

/**
 * Splits threads into the top trending ones and everything else (the rest keep their incoming order).
 * `now` is a parameter so tests can fix the clock. Never changes the array it is given.
 */
export function splitTrending<T extends { thread_id: string; reply_count: number | string; last_post_at: string }>(
  threads: readonly T[],
  now: Date,
): { trending: T[]; rest: T[] } {
  const cutoff = now.getTime() - TRENDING_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const eligible = threads
    .map((t) => ({ t, replies: Number(t.reply_count), at: Date.parse(t.last_post_at) }))
    // `at >= cutoff` is false for an unreadable date (NaN), which keeps such a thread out of the list.
    .filter((x) => x.replies >= 1 && x.at >= cutoff);
  eligible.sort((a, b) => b.replies - a.replies || b.at - a.at || (a.t.thread_id < b.t.thread_id ? -1 : a.t.thread_id > b.t.thread_id ? 1 : 0));
  const trending = eligible.slice(0, TRENDING_COUNT).map((x) => x.t);
  const picked = new Set(trending.map((t) => t.thread_id));
  return { trending, rest: threads.filter((t) => !picked.has(t.thread_id)) };
}

// One row of search_board_threads (migration 0043): a thread row plus where it lives and why it matched.
export type SearchRow = ThreadRow & {
  category_slug: string;
  category_name: string;
  title_match: boolean;
  snippet: string | null;
};

// One row of get_board_story (the story a thread discusses, or could discuss).
export type StoryRow = {
  story_id: string;
  title: string;
  url: string;
  source: string | null;
  summary: string | null;
  image_url: string | null;
  ticker: string | null;
  archived: boolean;
};

export type ThreadHeader = {
  thread_id: string;
  title: string;
  category_slug: string;
  category_name: string;
  created_at: string;
  last_post_at: string;
  story_id: string | null;
  story_url: string | null;
  story_source: string | null;
  story_summary: string | null;
  story_image_url: string | null;
  story_ticker: string | null;
  story_archived: boolean | null;
  // True when the thread is Archived for inactivity (migration 0043).
  is_archived?: boolean;
};

export type PostRow = {
  post_id: string;
  total_count: number | string;
  body: string;
  created_at: string;
  is_opening: boolean;
  is_anonymous: boolean;
  alias: string | null;
  author_handle: string | null;
  author_name: string | null;
  author_avatar_url: string | null;
  author_type: string | null;
  is_mine: boolean;
};

export type StoryThreadRow = { story_id: string; thread_id: string; reply_count: number | string };

// Turns the rows of get_board_story_threads into a lookup by story id. A prototype-free object, so a
// story id is never confused with `constructor` and the like.
export function indexStoryThreads(rows: StoryThreadRow[]): Record<string, { threadId: string; replyCount: number }> {
  const out: Record<string, { threadId: string; replyCount: number }> = Object.create(null);
  for (const r of rows) out[r.story_id] = { threadId: r.thread_id, replyCount: Number(r.reply_count) };
  return out;
}
