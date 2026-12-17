// Shared rules for the admin panel (migration 0028): resolving reports and disabling accounts.
//
// Same idea as board.ts: no `server-only` or `@/` imports, so the Server Actions, the pages and the
// unit tests (moderation.test.ts, which also reads the migration to check the limits below) all use
// ONE definition. The database is the real gatekeeper (every admin_* function checks `site_admins`
// itself); this file only gives friendly early answers and builds addresses.
import { parseBoardId } from "./board.ts";
import { MAX_SEARCH_TERM_LENGTH } from "./search-terms.ts";

// ---------- Limits (each equals a number in migration 0028) ----------
export const MAX_NOTE_LENGTH = 1000; // board_post_reports.resolution_note and account_disables.reason
// Rows per page. The database clamps its page sizes to 1-50, so these sit inside what it allows.
export const QUEUE_PER_PAGE = 10;
export const DISABLED_PER_PAGE = 20;
export const ACCOUNT_POSTS_PER_PAGE = 20;

// ---------- Reading what a form sent ----------
type FormGetter = (name: string) => FormDataEntryValue | null;
const text = (get: FormGetter, name: string) => String(get(name) ?? "").trim();

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: AdminErrorCode };

// What an admin can do with the open reports on one post (the `p_action` of admin_resolve_post_reports).
export const RESOLVE_ACTIONS = {
  dismiss: "Dismiss the reports (keep the post)",
  hide_post: "Hide the post from everyone",
} as const;
export type ResolveAction = keyof typeof RESOLVE_ACTIONS;

export function isResolveAction(value: unknown): value is ResolveAction {
  return typeof value === "string" && Object.hasOwn(RESOLVE_ACTIONS, value);
}

export type ResolveInput = { postId: string; action: ResolveAction; note: string | null };

// Checks the form under a report: which post, what to do, and an optional note for the record.
export function parseResolveForm(get: FormGetter): Parsed<ResolveInput> {
  const postId = parseBoardId(text(get, "post_id"));
  if (!postId) return { ok: false, error: "gone" };
  const action = text(get, "action");
  if (!isResolveAction(action)) return { ok: false, error: "bad_action" };
  const note = text(get, "note");
  if (note.length > MAX_NOTE_LENGTH) return { ok: false, error: "note_too_long" };
  return { ok: true, value: { postId, action, note: note === "" ? null : note } };
}

// What an admin can do with an automatic language flag (the `p_action` of admin_resolve_language_flag).
export const FLAG_ACTIONS = {
  dismiss: "Dismiss (nothing to do)",
  handled: "Handled (I dealt with it)",
} as const;
export type FlagAction = keyof typeof FLAG_ACTIONS;

export function isFlagAction(value: unknown): value is FlagAction {
  return typeof value === "string" && Object.hasOwn(FLAG_ACTIONS, value);
}

// A flag id is a bigint: digits only, no leading zero, at most 16 digits (safely inside JavaScript's
// exact integers). Kept as a string so it never passes through a lossy number.
const FLAG_ID = /^[1-9][0-9]{0,15}$/;
export function parseFlagId(value: unknown): string | null {
  return typeof value === "string" && FLAG_ID.test(value) ? value : null;
}

export type FlagResolveInput = { flagId: string; action: FlagAction; note: string | null };

// Checks the form under a language flag: which flag, what to do, an optional note.
export function parseFlagResolveForm(get: FormGetter): Parsed<FlagResolveInput> {
  const flagId = parseFlagId(text(get, "flag_id"));
  if (!flagId) return { ok: false, error: "gone" };
  const action = text(get, "action");
  if (!isFlagAction(action)) return { ok: false, error: "bad_action" };
  const note = text(get, "note");
  if (note.length > MAX_NOTE_LENGTH) return { ok: false, error: "note_too_long" };
  return { ok: true, value: { flagId, action, note: note === "" ? null : note } };
}

export type DisableInput = { accountId: string; reason: string };

// Checks the "disable this account" form. A reason is REQUIRED: it is the record of why.
export function parseDisableForm(get: FormGetter): Parsed<DisableInput> {
  const accountId = parseBoardId(text(get, "account_id"));
  if (!accountId) return { ok: false, error: "gone" };
  const reason = text(get, "reason");
  if (reason.length === 0) return { ok: false, error: "reason_required" };
  if (reason.length > MAX_NOTE_LENGTH) return { ok: false, error: "note_too_long" };
  return { ok: true, value: { accountId, reason } };
}

// The id on the "enable this account" form.
export function parseAccountId(get: FormGetter): string | null {
  return parseBoardId(text(get, "account_id"));
}

// ---------- Messages ----------
// Fixed codes in the address, words looked up here (a crafted link can't make the page show
// arbitrary text), same pattern as BOARD_ERRORS.
export const ADMIN_ERRORS = {
  gone: "That post or account no longer exists, or has nothing left to resolve.",
  bad_action: "Pick what to do with the reports.",
  note_too_long: `Notes can be at most ${MAX_NOTE_LENGTH} characters.`,
  reason_required: "Write the reason for disabling this account. It is kept as a record.",
  protected: "Staff accounts can't be disabled from the panel.",
  not_allowed: "You can't do that.",
  rate_limited: "You're doing that too often. Please wait a moment and try again.",
  auth_failed:
    "The account was marked disabled and can no longer post, but the sign-in block did not go through. Try again in a moment.",
  failed: "Sorry, something went wrong. Please try again.",
} as const;
export type AdminErrorCode = keyof typeof ADMIN_ERRORS;

export function adminErrorMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(ADMIN_ERRORS, code) ? ADMIN_ERRORS[code as AdminErrorCode] : null;
}

// Turns a database error code from an admin_* function into one of our codes. 42501 is both "not
// staff" and "staff accounts can't be disabled"; the Server Action says which by what it was doing.
export function adminErrorFromDb(dbCode: string | undefined, whenForbidden: AdminErrorCode = "not_allowed"): AdminErrorCode {
  switch (dbCode) {
    case "P0002":
    case "22P02":
      return "gone";
    case "22023":
      return "bad_action";
    case "23514":
      return "note_too_long"; // a length CHECK; our own checks run first, so this is a backstop
    case "42501":
      return whenForbidden;
    default:
      return "failed";
  }
}

export const ADMIN_NOTICES = {
  dismissed: "Reports dismissed. The post stays up.",
  flag_dismissed: "Flag dismissed.",
  flag_handled: "Flag closed as handled.",
  hidden: "Post hidden from everyone (we keep a copy) and its reports closed.",
  hidden_emailed: "Post hidden from everyone (we keep a copy) and its reports closed. The author was emailed (while testing, the email went to the test inbox).",
  hidden_email_failed: "Post hidden from everyone (we keep a copy) and its reports closed, but the email to the author could not be sent.",
  disabled: "Account disabled. It can't sign in or post.",
  disabled_emailed: "Account disabled. It can't sign in or post. The person was emailed (while testing, the email went to the test inbox).",
  disabled_email_failed: "Account disabled. It can't sign in or post, but the email to the person could not be sent.",
  enabled: "Account enabled again.",
} as const;
export type AdminNotice = keyof typeof ADMIN_NOTICES;

export function adminNoticeMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(ADMIN_NOTICES, code) ? ADMIN_NOTICES[code as AdminNotice] : null;
}

// ---------- Addresses ----------
export const ADMIN_HOME = "/admin"; // the Overview dashboard
// The reports queue (open reports, language flags, resolved, disabled accounts) moved here when the dashboard became the panel's front page.
export const ADMIN_REPORTS = "/admin/reports";

// The three lists on the main panel page.
export const ADMIN_TABS = {
  open: "Open reports",
  flags: "Language flags",
  resolved: "Resolved",
  disabled: "Disabled accounts",
} as const;
export type AdminTab = keyof typeof ADMIN_TABS;

// A tab from the address (`?tab=`), falling back to the open reports.
export function parseAdminTab(value: unknown): AdminTab {
  return typeof value === "string" && Object.hasOwn(ADMIN_TABS, value) ? (value as AdminTab) : "open";
}

const withQuery = (path: string, params: URLSearchParams) => {
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
};

export function adminHref(opts: { tab?: AdminTab; page?: number; error?: AdminErrorCode; notice?: AdminNotice } = {}): string {
  const params = new URLSearchParams();
  if (opts.tab && opts.tab !== "open") params.set("tab", opts.tab);
  if (opts.page && opts.page > 1) params.set("page", String(opts.page));
  if (opts.error) params.set("error", opts.error);
  if (opts.notice) params.set("notice", opts.notice);
  return withQuery(ADMIN_REPORTS, params);
}

// The account look-up page (a search box, results below).
export function adminUsersHref(query?: string): string {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  return withQuery(`${ADMIN_HOME}/users`, params);
}

// One account's page. The id comes from our own database, never from a form.
export function adminAccountHref(
  id: string,
  opts: { page?: number; error?: AdminErrorCode; notice?: AdminNotice } = {},
): string {
  const params = new URLSearchParams();
  if (opts.page && opts.page > 1) params.set("page", String(opts.page));
  if (opts.error) params.set("error", opts.error);
  if (opts.notice) params.set("notice", opts.notice);
  return withQuery(`${ADMIN_HOME}/users/${id}`, params);
}

// The look-up text, cut to the same length the site-wide search uses. The database matches it with
// position() (not LIKE), so there are no wildcards to neutralise; this only keeps it short.
export function parseAdminSearch(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, MAX_SEARCH_TERM_LENGTH).trim() : "";
}

// ---------- Rows returned by the database functions ----------
export type ReportEntry = {
  id: number;
  reason: string;
  details: string | null;
  status: "open" | "dismissed" | "actioned";
  created_at: string;
  resolution_note: string | null;
  reporter_handle: string;
  reporter_name: string;
};

export type QueueRow = {
  post_id: string;
  total_count: number | string;
  thread_id: string;
  thread_title: string;
  category_name: string;
  body: string;
  post_created_at: string;
  post_hidden: boolean;
  post_hidden_reason: string | null;
  is_anonymous: boolean;
  alias: string | null;
  author_id: string;
  author_handle: string;
  author_name: string;
  author_type: string;
  author_disabled: boolean;
  report_count: number | string;
  open_count: number | string;
  latest_report_at: string;
  reports: ReportEntry[] | null;
};

// One blocked attempt shown under a language flag.
export type FlagAttempt = { kind: string; category: string; body: string; created_at: string };

export type FlagRow = {
  flag_id: number | string;
  total_count: number | string;
  account_id: string;
  handle: string;
  display_name: string;
  account_type: string;
  account_disabled: boolean;
  attempt_count: number | string;
  first_attempt_at: string;
  last_attempt_at: string;
  attempts: FlagAttempt[] | null;
};

export type AccountRow = {
  account_id: string;
  handle: string;
  display_name: string;
  account_type: string;
  avatar_url: string | null;
  joined_at: string;
  post_count: number | string;
  moderated_post_count: number | string;
  reports_against: number | string;
  open_reports_against: number | string;
  reports_filed: number | string;
  is_admin: boolean;
  is_disabled: boolean;
  disabled_at: string | null;
  disabled_reason: string | null;
};

export type AccountPostRow = {
  post_id: string;
  total_count: number | string;
  thread_id: string;
  thread_title: string;
  body: string;
  created_at: string;
  is_anonymous: boolean;
  alias: string | null;
  hidden_at: string | null;
  hidden_reason: string | null;
  report_count: number | string;
};

export type SearchRow = {
  account_id: string;
  handle: string;
  display_name: string;
  account_type: string;
  avatar_url: string | null;
  is_disabled: boolean;
};

export type DisabledRow = {
  account_id: string;
  total_count: number | string;
  handle: string;
  display_name: string;
  account_type: string;
  avatar_url: string | null;
  disabled_at: string;
  disabled_reason: string;
  disabled_by_handle: string | null;
};

// "Hidden by the author" / "Removed by an admin" / "Visible", for the post lists.
export function postStateLabel(hiddenReason: string | null): string {
  if (hiddenReason === "removed_by_moderator") return "Removed by an admin";
  if (hiddenReason === "archived_by_author") return "Archived by the author";
  return hiddenReason ? "Hidden" : "Visible";
}
