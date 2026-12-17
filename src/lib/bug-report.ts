// Shared rules for "Report a bug" (migration 0045): what a report is made of, the limits, how a
// form is checked, how a page address and a browser are boiled down to harmless context, the
// words people see for each status, and the fixed error codes.
//
// Same idea as board.ts and moderation.ts: NO `server-only` and NO `@/` imports, so the Server
// Actions, the pages and the unit tests (bug-report.test.ts, which also reads the migration to
// check the numbers below) all use ONE definition. The database is the real gatekeeper (limits,
// rate limits, who may read what); this file gives friendly early answers and builds addresses.
import { cleanLine } from "./clean-text.ts";
import { cleanNote } from "./watchlist.ts";

// ---------- Limits (each equals a number in migration 0045) ----------
export const MAX_TITLE_LENGTH = 120; // bug_reports.title
export const MAX_ACTUAL_LENGTH = 2000; // bug_reports.actual ("what happened")
export const MAX_EXPECTED_LENGTH = 500; // bug_reports.expected
export const MAX_STEPS_LENGTH = 1500; // bug_reports.steps
export const MAX_ADMIN_NOTE_LENGTH = 1000; // bug_reports.admin_note
export const MAX_REPORTER_MESSAGE_LENGTH = 1000; // bug_reports.reporter_message
export const MAX_ROUTE_LENGTH = 120; // bug_reports.page_route
export const MAX_VERSION_LENGTH = 40; // bug_reports.app_version
export const MAX_CLIENT_CLASS_LENGTH = 60; // bug_reports.client_class
export const MAX_GITHUB_URL_LENGTH = 200; // bug_reports.github_issue_url

// Rows per page. The database clamps its page sizes to 1-50.
export const MY_REPORTS_PER_PAGE = 20;
export const ADMIN_REPORTS_PER_PAGE = 20;

// The rate limits live in the database (create_bug_report): these are only used to WORD the message.
export const BUG_REPORTS_PER_HOUR = 5;
export const BUG_REPORTS_PER_DAY = 15;
export const MAX_OPEN_REPORTS = 20;

// ---------- What the reporter chooses: how bad is it ----------
// Words, never colour alone. The hints sit next to each radio button.
export const REPORTER_SEVERITIES = {
  cosmetic: { label: "Looks wrong", hint: "Something looks off, but it works." },
  annoying: { label: "Works, but badly", hint: "I can do it, but it is slow, confusing or fiddly." },
  blocked: { label: "I can't do what I came to do", hint: "It is broken and I am stuck." },
} as const;
export type ReporterSeverity = keyof typeof REPORTER_SEVERITIES;

// `Object.hasOwn`, never `in`: "constructor" and "toString" are "in" every plain object.
export function isReporterSeverity(value: unknown): value is ReporterSeverity {
  return typeof value === "string" && Object.hasOwn(REPORTER_SEVERITIES, value);
}

// ---------- What staff choose ----------
export const ADMIN_SEVERITIES = { low: "Low", medium: "Medium", high: "High", critical: "Critical" } as const;
export type AdminSeverity = keyof typeof ADMIN_SEVERITIES;
export function isAdminSeverity(value: unknown): value is AdminSeverity {
  return typeof value === "string" && Object.hasOwn(ADMIN_SEVERITIES, value);
}

// The statuses as STAFF see them (the radio buttons of the update form), in workflow order.
export const BUG_STATUSES = {
  new: "New (not looked at yet)",
  triaged: "Triaged (we understand it)",
  in_progress: "In progress (someone is fixing it)",
  fixed: "Fixed",
  wont_fix: "Won't fix",
  cannot_reproduce: "Can't reproduce",
  duplicate: "Duplicate of another report",
  spam: "Spam or not a real report",
} as const;
export type BugStatus = keyof typeof BUG_STATUSES;
export function isBugStatus(value: unknown): value is BugStatus {
  return typeof value === "string" && Object.hasOwn(BUG_STATUSES, value);
}

// Open = still being worked on. The same three words as the migration's CHECK on `resolved_at`.
const OPEN_STATUSES: readonly string[] = ["new", "triaged", "in_progress"];
export function isOpenStatus(status: string): boolean {
  return OPEN_STATUSES.includes(status);
}

// What the REPORTER sees for each status: a short label (shown in a tag, so the word carries the
// meaning, not a colour) and a default sentence used when staff wrote no message of their own.
export const REPORTER_STATUS_VIEW: Record<BugStatus, { label: string; message: string }> = {
  new: { label: "Received", message: "We have your report. Someone will look at it soon." },
  triaged: { label: "Looking into it", message: "We have read your report and understand the problem." },
  in_progress: { label: "Being fixed", message: "We are working on a fix." },
  fixed: { label: "Fixed", message: "This is fixed. If you still see the problem, please send a new report." },
  wont_fix: { label: "Won't fix", message: "We decided not to change this." },
  cannot_reproduce: {
    label: "Couldn't reproduce",
    message: "We could not make this happen. If it happens again, please send a new report with more steps.",
  },
  duplicate: { label: "Merged with another report", message: "Someone else reported the same problem, so we merged the reports." },
  spam: { label: "Closed", message: "This report was closed." },
};

export type ReporterViewInput = {
  status: string;
  reporter_message: string | null;
  root_status: string | null;
  root_message: string | null;
};

// The status label and message a reporter is shown for ONE of their reports.
// - An ordinary report: its own status and the staff message (or the default sentence).
// - A duplicate: the label says it was merged, and the message is the ROOT report's message, or,
//   when staff wrote none, a sentence built from the root's status. So when the root is fixed (or
//   reopened) every duplicate's reporter sees it without any copying.
// An unknown status (a database newer than this code) is shown as "Closed" instead of crashing.
export function reporterView(row: ReporterViewInput): { label: string; message: string } {
  const own = isBugStatus(row.status) ? REPORTER_STATUS_VIEW[row.status] : REPORTER_STATUS_VIEW.spam;
  if (row.status !== "duplicate") return { label: own.label, message: row.reporter_message ?? own.message };
  const root = isBugStatus(row.root_status) ? REPORTER_STATUS_VIEW[row.root_status] : null;
  const rootLine = root ? `The report it was merged into is now: ${root.label}. ${root.message}` : own.message;
  return { label: own.label, message: row.root_message ?? row.reporter_message ?? rootLine };
}

// ---------- Where it happened: a page address boiled down to harmless context ----------
const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMBER_SEGMENT = /^[0-9]+$/;
const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

// Turns what a page sent ("/jobs/3f2a...?tab=x#top") into a route that is safe to store and group:
//   - a path only: the query string and fragment are dropped (they can hold search words);
//   - ids become `:id` (uuids and plain numbers), and the segment after `/p/` becomes `:handle`,
//     so the route says "a job page", never WHICH job or whose profile;
//   - anything that isn't a plain local path ("//evil.example", "javascript:...", backslashes, `..`,
//     odd characters, longer than 120) gives null: the report is still saved, just without a page.
// Never throws; any value that isn't a string gives null.
export function normalizeRoute(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const path = input.split(/[?#]/)[0];
  // Must be one absolute path on OUR site: a single leading slash (a second one means "another host").
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  const parts = path.split("/").slice(1);
  // A trailing slash ("/jobs/") leaves one empty last part; any other empty part ("/a//b") is odd.
  if (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === "") {
      if (parts.length === 1) continue; // the home page: "/"
      return null;
    }
    if (part === "." || part === ".." || !SAFE_SEGMENT.test(part)) return null;
    if (UUID_SEGMENT.test(part) || NUMBER_SEGMENT.test(part)) out.push(":id");
    else if (i === 1 && parts[0] === "p") out.push(":handle");
    else out.push(part.toLowerCase());
  }
  const route = "/" + out.join("/");
  return route.length <= MAX_ROUTE_LENGTH ? route : null;
}

// ---------- Which browser: a coarse class, never the raw user agent ----------
// "Chrome 131 / Windows / desktop". The raw user-agent string is a fingerprint (it can single a
// person out), so only the family, the major version, the operating-system family and the kind of
// device are kept. Returns null when nothing recognisable is in the text.
export function classifyUserAgent(ua: unknown): string | null {
  if (typeof ua !== "string" || ua.trim() === "") return null;
  const text = ua.slice(0, 500);

  // Order matters: Edge, Opera and the iOS wrappers also say "Chrome" or "Safari" in their text.
  const browsers: { name: string; pattern: RegExp }[] = [
    { name: "Edge", pattern: /\bEdgA?\/(\d+)/ },
    { name: "Opera", pattern: /\bOPR\/(\d+)/ },
    { name: "Firefox", pattern: /\b(?:Firefox|FxiOS)\/(\d+)/ },
    { name: "Chrome", pattern: /\b(?:Chrome|CriOS)\/(\d+)/ },
    { name: "Safari", pattern: /\bVersion\/(\d+)[^ ]* (?:Mobile\/\S+ )?Safari\// },
  ];
  let browser = "Other browser";
  for (const b of browsers) {
    const m = b.pattern.exec(text);
    if (m) {
      browser = `${b.name} ${m[1]}`;
      break;
    }
  }

  // iOS first: an iPhone's text also contains "Mac OS X".
  let os: string | null = null;
  if (/\b(?:iPhone|iPad|iPod)\b/.test(text)) os = "iOS";
  else if (/\bAndroid\b/.test(text)) os = "Android";
  else if (/\bWindows\b/.test(text)) os = "Windows";
  else if (/\bCrOS\b/.test(text)) os = "ChromeOS";
  else if (/\bMac OS X\b/.test(text)) os = "macOS";
  else if (/\bLinux\b|\bX11\b/.test(text)) os = "Linux";

  if (browser === "Other browser" && os === null) return null;

  let device = "desktop";
  if (/\biPad\b/.test(text) || (/\bAndroid\b/.test(text) && !/\bMobile\b/.test(text))) device = "tablet";
  else if (/\biPhone\b|\biPod\b|\bMobile\b|\bMobi\b/.test(text)) device = "mobile";

  return `${browser} / ${os ?? "Other OS"} / ${device}`.slice(0, MAX_CLIENT_CLASS_LENGTH);
}

// The site version shown in a report: the first 7 characters of the commit id the host gives us
// (Vercel sets VERCEL_GIT_COMMIT_SHA), or "dev" on a developer's machine. Only hex digits are kept.
export function shortVersion(sha: unknown): string {
  if (typeof sha !== "string") return "dev";
  const hex = sha.trim().toLowerCase();
  return /^[0-9a-f]{7,64}$/.test(hex) ? hex.slice(0, 7) : "dev";
}

// ---------- Reading the form a person sends ----------
type FormGetter = (name: string) => FormDataEntryValue | null;

export type BugErrorCode =
  | "title_required"
  | "title_too_long"
  | "actual_required"
  | "actual_too_long"
  | "expected_too_long"
  | "steps_too_long"
  | "severity_required"
  | "too_fast"
  | "too_many_open"
  | "rate_limited"
  | "not_allowed"
  | "duplicate"
  | "failed"
  | "gone";

export type BugInput = {
  title: string;
  actual: string;
  expected: string | null;
  steps: string | null;
  severity: ReporterSeverity;
  isSecurity: boolean;
  route: string | null;
};
export type Parsed<T, E> = { ok: true; value: T } | { ok: false; error: E };

// Characters in a text field are counted as whole characters (an emoji is ONE), the same way
// Postgres's char_length counts them, so a limit means the same on both sides.
const length = (text: string) => Array.from(text).length;

// Checks the report form and returns the FIRST problem as a fixed code. Too-long text is REFUSED,
// not cut: the person wrote it, so they should see the problem. The title is one line; the other
// fields keep their line breaks.
export function parseBugForm(get: FormGetter): Parsed<BugInput, BugErrorCode> {
  const title = cleanLine(get("title"));
  if (title === "") return { ok: false, error: "title_required" };
  if (length(title) > MAX_TITLE_LENGTH) return { ok: false, error: "title_too_long" };

  const severity = get("severity");
  if (!isReporterSeverity(severity)) return { ok: false, error: "severity_required" };

  const actual = cleanNote(get("actual"));
  if (actual === "") return { ok: false, error: "actual_required" };
  if (length(actual) > MAX_ACTUAL_LENGTH) return { ok: false, error: "actual_too_long" };

  const expected = cleanNote(get("expected"));
  if (length(expected) > MAX_EXPECTED_LENGTH) return { ok: false, error: "expected_too_long" };
  const steps = cleanNote(get("steps"));
  if (length(steps) > MAX_STEPS_LENGTH) return { ok: false, error: "steps_too_long" };

  return {
    ok: true,
    value: {
      title,
      actual,
      expected: expected === "" ? null : expected,
      steps: steps === "" ? null : steps,
      severity,
      // A checkbox sends "on" when ticked and nothing when not.
      isSecurity: get("is_security") === "on",
      // The route field is only context and comes from the browser, so it is re-checked here.
      route: normalizeRoute(get("page_route")),
    },
  };
}

// ---------- Messages ----------
// Looked up with `Object.hasOwn` (an address with `?error=constructor` must find nothing).
export const BUG_ERRORS: Record<BugErrorCode, string> = {
  title_required: "Please give your report a short summary.",
  title_too_long: `The summary can be at most ${MAX_TITLE_LENGTH} characters.`,
  actual_required: "Please tell us what happened.",
  actual_too_long: `"What happened" can be at most ${MAX_ACTUAL_LENGTH} characters.`,
  expected_too_long: `"What you expected" can be at most ${MAX_EXPECTED_LENGTH} characters.`,
  steps_too_long: `The steps can be at most ${MAX_STEPS_LENGTH} characters.`,
  severity_required: "Please say how bad the problem is.",
  too_fast: `You can send at most ${BUG_REPORTS_PER_HOUR} reports an hour and ${BUG_REPORTS_PER_DAY} a day. Please try again later.`,
  too_many_open: `You already have ${MAX_OPEN_REPORTS} open reports. We will get to them; please wait until some are closed.`,
  rate_limited: "You are sending reports too fast. Please try again in a while.",
  not_allowed: "Your account can't send reports right now.",
  duplicate: "You already sent this exact report.",
  failed: "We couldn't save your report. Please try again.",
  gone: "That report doesn't exist.",
};

export function bugErrorMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(BUG_ERRORS, code) ? BUG_ERRORS[code as BugErrorCode] : null;
}

export const BUG_NOTICES = {
  sent: "Thanks. We received your report. Its status will show on this page.",
} as const;
export type BugNotice = keyof typeof BUG_NOTICES;
export function bugNoticeMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(BUG_NOTICES, code) ? BUG_NOTICES[code as BugNotice] : null;
}

// Database error code -> our fixed code (see the header of migration 0045).
export function bugErrorFromDb(code: string | undefined): BugErrorCode {
  switch (code) {
    case "NL020":
      return "too_fast";
    case "NL021":
      return "too_many_open";
    case "NL001":
    case "42501":
      return "not_allowed";
    case "23505":
      return "duplicate";
    case "23514":
      // The form checks every rule first, so reaching this means a hand-made request.
      return "failed";
    default:
      return "failed";
  }
}

// ---------- Addresses ----------
export const BUGS_HOME = "/bugs";
export const BUGS_NEW = "/bugs/new";
export const ADMIN_BUGS_HOME = "/admin/bugs";

// A bug report number: digits only, no leading zero, at most 16 digits (inside JavaScript's exact
// integers). Kept as a string so it never passes through a lossy number.
const BUG_ID = /^[1-9][0-9]{0,15}$/;
export function parseBugId(value: unknown): string | null {
  return typeof value === "string" && BUG_ID.test(value) ? value : null;
}

function withQuery(path: string, params: Record<string, string | number | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}

export function bugsHref(opts: { page?: number } = {}): string {
  return withQuery(BUGS_HOME, { page: opts.page && opts.page > 1 ? opts.page : undefined });
}
export function bugsNewHref(opts: { from?: string | null; error?: BugErrorCode } = {}): string {
  // `from` is run through normalizeRoute again so a hand-built link can't smuggle anything in.
  return withQuery(BUGS_NEW, { from: normalizeRoute(opts.from) ?? undefined, error: opts.error });
}
export function bugHref(id: string, opts: { notice?: BugNotice } = {}): string {
  return withQuery(`${BUGS_HOME}/${id}`, { notice: opts.notice });
}

// ---------- The staff side ----------
export const ADMIN_BUG_TABS = {
  open: "Open",
  security: "Security",
  closed: "Closed",
  spam: "Spam",
} as const;
export type AdminBugTab = keyof typeof ADMIN_BUG_TABS;
export function parseBugTab(value: unknown): AdminBugTab {
  return typeof value === "string" && Object.hasOwn(ADMIN_BUG_TABS, value) ? (value as AdminBugTab) : "open";
}

export type AdminBugErrorCode =
  | "gone"
  | "bad_status"
  | "bad_severity"
  | "note_too_long"
  | "message_too_long"
  | "bad_github_url"
  | "needs_duplicate_of"
  | "bad_duplicate"
  | "duplicate_missing"
  | "not_allowed"
  | "rate_limited"
  | "failed";

export const ADMIN_BUG_ERRORS: Record<AdminBugErrorCode, string> = {
  gone: "That report doesn't exist.",
  bad_status: "Pick one of the statuses.",
  bad_severity: "Pick a severity from the list, or leave it empty.",
  note_too_long: `The note can be at most ${MAX_ADMIN_NOTE_LENGTH} characters.`,
  message_too_long: `The message to the reporter can be at most ${MAX_REPORTER_MESSAGE_LENGTH} characters.`,
  bad_github_url: "The GitHub link must look like https://github.com/owner/repo/issues/123.",
  needs_duplicate_of: "Say which report this duplicates (its number).",
  bad_duplicate: "A report can't be a duplicate of itself, or of spam.",
  duplicate_missing: "There is no report with that number.",
  not_allowed: "That wasn't allowed.",
  rate_limited: "You are making changes too fast. Try again in a while.",
  failed: "That didn't work. Please try again.",
};
export function adminBugErrorMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(ADMIN_BUG_ERRORS, code) ? ADMIN_BUG_ERRORS[code as AdminBugErrorCode] : null;
}

export const ADMIN_BUG_NOTICES = { saved: "Saved." } as const;
export type AdminBugNotice = keyof typeof ADMIN_BUG_NOTICES;
export function adminBugNoticeMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(ADMIN_BUG_NOTICES, code) ? ADMIN_BUG_NOTICES[code as AdminBugNotice] : null;
}

export function adminBugErrorFromDb(code: string | undefined): AdminBugErrorCode {
  switch (code) {
    case "P0002":
      return "duplicate_missing";
    case "23514":
      return "bad_duplicate";
    case "42501":
      return "not_allowed";
    default:
      return "failed";
  }
}

export function adminBugsHref(opts: { tab?: AdminBugTab; page?: number; notice?: AdminBugNotice; error?: AdminBugErrorCode } = {}): string {
  return withQuery(ADMIN_BUGS_HOME, {
    tab: opts.tab && opts.tab !== "open" ? opts.tab : undefined,
    page: opts.page && opts.page > 1 ? opts.page : undefined,
    notice: opts.notice,
    error: opts.error,
  });
}
export function adminBugHref(id: string, opts: { notice?: AdminBugNotice; error?: AdminBugErrorCode } = {}): string {
  return withQuery(`${ADMIN_BUGS_HOME}/${id}`, { notice: opts.notice, error: opts.error });
}

export type AdminBugUpdate = {
  id: string;
  status: BugStatus;
  severity: AdminSeverity | null;
  note: string | null;
  message: string | null;
  duplicateOf: string | null;
  githubUrl: string | null;
};

const GITHUB_ISSUE_URL = /^https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/issues\/[0-9]+$/;

// Checks the staff update form. The database repeats every rule; this gives early, friendly answers.
export function parseAdminBugForm(get: FormGetter): Parsed<AdminBugUpdate, AdminBugErrorCode> {
  const id = parseBugId(String(get("id") ?? "").trim());
  if (!id) return { ok: false, error: "gone" };

  const status = get("status");
  if (!isBugStatus(status)) return { ok: false, error: "bad_status" };

  const rawSeverity = String(get("severity") ?? "").trim();
  if (rawSeverity !== "" && !isAdminSeverity(rawSeverity)) return { ok: false, error: "bad_severity" };

  const note = cleanNote(get("note"));
  if (length(note) > MAX_ADMIN_NOTE_LENGTH) return { ok: false, error: "note_too_long" };
  const message = cleanNote(get("message"));
  if (length(message) > MAX_REPORTER_MESSAGE_LENGTH) return { ok: false, error: "message_too_long" };

  const url = String(get("github_url") ?? "").trim();
  if (url !== "" && (url.length > MAX_GITHUB_URL_LENGTH || !GITHUB_ISSUE_URL.test(url))) {
    return { ok: false, error: "bad_github_url" };
  }

  // "#12" or "12": staff may type either.
  const rawDup = String(get("duplicate_of") ?? "").trim().replace(/^#/, "");
  let duplicateOf: string | null = null;
  if (status === "duplicate") {
    duplicateOf = parseBugId(rawDup);
    if (!duplicateOf) return { ok: false, error: rawDup === "" ? "needs_duplicate_of" : "duplicate_missing" };
    if (duplicateOf === id) return { ok: false, error: "bad_duplicate" };
  }

  return {
    ok: true,
    value: {
      id,
      status,
      severity: rawSeverity === "" ? null : (rawSeverity as AdminSeverity),
      note: note === "" ? null : note,
      message: message === "" ? null : message,
      duplicateOf,
      githubUrl: url === "" ? null : url,
    },
  };
}

// ---------- Row shapes returned by the database functions ----------
export type MyBugRow = {
  id: number | string;
  total_count?: number | string;
  title: string;
  reporter_severity: string;
  is_security: boolean;
  page_route: string | null;
  status: string;
  reporter_message: string | null;
  root_status: string | null;
  root_message: string | null;
  created_at: string;
  updated_at: string;
};
export type MyBugDetail = MyBugRow & { actual: string; expected: string | null; steps: string | null };

export type AdminBugListRow = {
  id: number | string;
  total_count: number | string;
  title: string;
  page_route: string | null;
  status: string;
  reporter_severity: string;
  admin_severity: string | null;
  is_security: boolean;
  screen_category: string | null;
  environment: string;
  created_at: string;
  updated_at: string;
  reporter_id: string;
  reporter_handle: string;
  reporter_name: string;
  reporter_type: string;
};
export type SimilarBug = { id: number; title: string; status: string; created_at: string };
export type AdminBugDetail = Omit<AdminBugListRow, "total_count"> & {
  actual: string;
  expected: string | null;
  steps: string | null;
  app_version: string | null;
  client_class: string | null;
  site_look: string;
  admin_note: string | null;
  reporter_message: string | null;
  duplicate_of: number | string | null;
  github_issue_url: string | null;
  resolved_at: string | null;
  reporter_total: number | string;
  reporter_spam: number | string;
  duplicate_count: number | string;
  similar: SimilarBug[];
};
export type AdminBugCounts = {
  open_count: number | string;
  new_count: number | string;
  security_count: number | string;
  closed_count: number | string;
  spam_count: number | string;
};

// A label for a status string from the database, tolerant of a value this code doesn't know yet.
export function statusLabel(status: string): string {
  return isBugStatus(status) ? BUG_STATUSES[status] : status;
}
export function severityLabel(severity: string): string {
  return isReporterSeverity(severity) ? REPORTER_SEVERITIES[severity].label : severity;
}
