// The rules for WHAT goes into the security log, and in what shape (security audit F8).
//
// The log has two jobs: notice attacks while they happen (src/lib/security-events.ts writes
// the events; the database function detect_security_alerts in migration 0015 looks for
// suspicious patterns), and let us reconstruct what happened afterwards.
//
// A security log is ALSO a privacy risk: it collects who did what, from where. So every event
// passes through `buildEventRecord` below, which is where the privacy rules are enforced in
// code (not just written down as advice):
//   - email and IP addresses are never stored, only keyed fingerprints ("hashes");
//   - `details` keeps only a few short plain values, and drops anything that looks secret
//     (passwords, tokens, keys, cookies) or private (job-seeking flags, emails, IPs);
//   - review events never say WHICH company or review (see "Company reviews" in CLAUDE.md:
//     "user X reviewed company Y" in a log would undo the reviews' anonymity).
//
// This file is plain TypeScript with no framework imports (no `server-only`, no `@/`), like
// src/lib/api-limits.ts, so `npm test` can run src/lib/security-log.test.ts against it.
import { createHmac } from "node:crypto";

// ---------- The kinds of events ----------
// Each type is "area.what" (the database CHECK in 0015 enforces that shape) with a default
// severity:
//   info  = normal activity, kept so we can reconstruct what happened later
//   warn  = something was refused or failed; harmless once, suspicious in bulk
//   error = the app itself broke
export const SECURITY_EVENT_TYPES = {
  "auth.signin_succeeded": "info",
  "auth.signin_failed": "warn",
  "auth.signin_rate_limited": "warn",
  "auth.signup": "info",
  "auth.signup_failed": "info",
  "auth.signup_rate_limited": "warn",
  "auth.signout": "info",
  // "Email me a code" (email one-time password) login. Only the email's fingerprint
  // (email_hash) is ever logged, never the address or the code. A successful code login is
  // logged as `auth.signin_succeeded` with details.method = "email_code".
  "auth.otp_sent": "info",
  "auth.otp_failed": "warn",
  "auth.otp_rate_limited": "warn",
  // A signed-in user tried something they aren't allowed to do (or that affected nothing).
  "access.denied": "warn",
  // A whole-app budget for an outside service is used up (see src/lib/api-limits.ts).
  "budget.shared_exhausted": "warn",
  // One account hit its own limit (normal now and then; a pattern is interesting).
  "budget.account_limited": "info",
  "upload.rejected": "warn",
  "company.settings_changed": "info",
  // The company signup fee (migration 0068, Stripe sandbox). The actor and a fixed reason code only: never a card
  // detail, an email or the Stripe session id. checkout_started = we sent them to Stripe; fee_paid = we confirmed a
  // paid session with Stripe and marked the fee paid; fee_rejected = a return from Stripe that did NOT pass our
  // checks (unpaid, wrong amount, someone else's session...). A run of rejections is worth a look, hence warn.
  "billing.checkout_started": "info",
  "billing.fee_paid": "info",
  "billing.fee_rejected": "warn",
  // A person uploaded or removed their resume (see "Resumes" in CLAUDE.md). The actor only:
  // NEVER the file name, its contents or its size.
  "resume.uploaded": "info",
  "resume.deleted": "info",
  // "Import details from my resume" (see "Resume import" in CLAUDE.md): the resume was read by Claude
  // (details: how many jobs / skills / schools were found) and the person added the chosen rows
  // (details: how many of each). NEVER the resume text or any of the rows' contents.
  "resume.import_read": "info",
  "resume.import_applied": "info",
  // Education entries added or removed by hand (see "Education" in CLAUDE.md). The actor only: NEVER the
  // school, degree or years.
  // "Brand identity starter kit" (see that section of CLAUDE.md): a kit was generated, or Claude's draft was
  // refused by our own output check. The actor only: NEVER the brief the person typed or any generated text.
  "creative.generated": "info",
  "creative.blocked": "info",
  // "Social ad generator" (see that section of CLAUDE.md): ad copy was written, or Claude's draft was refused by
  // our own output check. The actor only (and a count of variants): NEVER the brief or any generated text.
  "ad.generated": "info",
  "ad.blocked": "info",
  // "Pitch deck designer" (see that section of CLAUDE.md): a deck was written, or Claude's draft was refused by our own output
  // check. The actor only (and a count of slides): NEVER the brief or any generated text.
  "pitch.generated": "info",
  "pitch.blocked": "info",
  // One slide written again (regenerate). The actor only: NEVER the brief or any slide text.
  "pitch.regenerated": "info",
  // "Social media calendar" (Resources, companies only): a 90-day plan was made from an uploaded trend report, or Claude's
  // draft was refused by our own output check. The actor and COUNTS only (posts, trends): NEVER the brief, the report or
  // any generated text. A refused upload is logged as upload.rejected with subject "social_calendar".
  "social_calendar.generated": "info",
  "social_calendar.blocked": "info",
  // Design tools "Import from Figma" (Resources, companies only): styles were read from a Figma file with the company's
  // own token. The actor and COUNTS only (tokens, skipped, calls): NEVER the token, the file link or key, or style names.
  // A failed Figma call is logged as external.failed with subject "figma" (the existing alert rule counts those).
  "design_tools.figma_imported": "info",
  // "Check this name" on the brand kit (see that section of CLAUDE.md): a check was run. The actor and COUNTS only
  // (how many checks were incomplete, how many web findings were kept): NEVER the name, an industry or any finding.
  "namecheck.run": "info",
  // Saved brand kits (migration 0048). The actor only: NEVER the kit's name, tagline, notes or colours.
  "brand_kit.saved": "info",
  "brand_kit.deleted": "info",
  // "My board" (migration 0059) was set up. The actor only: NEVER a column, card or note. Later edits and moves
  // are not logged (they would only be noise); refusals are logged as access.denied with a fixed subject.
  "workboard.created": "info",
  // An AI-assistant token for "My board" was made or revoked (migration 0061, /workboard/connect). The actor
  // and whether it can write only: NEVER the token, its hint or its label.
  "workboard.token_created": "info",
  "workboard.token_revoked": "info",
  // An AI app was allowed onto "My board" through OAuth sign-in, or disconnected (migration 0063). The actor and
  // whether it can write only: NEVER the app's name, client id, code or tokens.
  "workboard.oauth_granted": "info",
  "workboard.oauth_revoked": "info",
  "education.added": "info",
  "education.deleted": "info",
  // Company benefits and perks (see "Company perks" in CLAUDE.md). The actor only: NEVER which perk or its detail text.
  "perk.added": "info",
  "perk.removed": "info",
  // Company watchlist (see "Company watchlist" in CLAUDE.md). The actor only: NEVER the company watched or
  // the note text (a watchlist is private to its owner).
  "watchlist.added": "info",
  "watchlist.removed": "info",
  "watchlist.note_saved": "info",
  // Event signups (see "Event signups" in CLAUDE.md). The actor only: NEVER the event, its organizer or who
  // else signed up (a signup list is private to the person, the organizer and admins).
  "signup.created": "info",
  "signup.cancelled": "info",
  "signup.closed_changed": "info",
  "job_listing.created": "info",
  "job_listing.deleted": "info",
  "review.created": "info",
  "review.updated": "info",
  "review.deleted": "info",
  // A company opened the "top candidate matches" for one of its jobs.
  "candidates.viewed": "info",
  // Employer screening assistant (see "Employer screening chatbot" in CLAUDE.md). Details are
  // counts and ids only: NEVER the conversation text, the candidate's skills or the ratings.
  "screening.started": "info",
  "screening.completed": "info",
  "screening.flagged": "info",
  "screening.withdrawn": "info",
  // A company moved a flagged candidate to shortlisted / dismissed.
  "shortlist.updated": "info",
  // Site chatbot (see "Site chatbot" in CLAUDE.md). Details are counts and tool NAMES only:
  // NEVER the message text, the replies or what the tools returned.
  "chat.message": "info",
  "chat.cleared": "info",
  // The daily job-match email (see "Job-match email" in CLAUDE.md): one event per email sent.
  // Details are counts only (how many jobs), never the address, job text or skills.
  "digest.sent": "info",
  // Someone turned a kind of email off with the link in the email (see "Digest unsubscribe" in
  // CLAUDE.md). The actor is the person; details hold only the topic word.
  "email.unsubscribed": "info",
  // Comments on news stories (see "News comments" in CLAUDE.md). The actor is logged (this log
  // is for admins, who are allowed to know who is behind an alias) but NEVER the comment text,
  // the alias, the story or the comment id. `comment.created` has details.anonymous (true/false).
  "comment.created": "info",
  "comment.deleted": "info",
  "comment.reported": "info",
  // Happy Hour board (see "Happy Hour board" in CLAUDE.md). The actor is logged; the details
  // are only `anonymous` (true/false) and the category slug, NEVER a title, text, alias, thread or
  // post id. "Archived" = hidden from other users but kept in the database.
  "board.thread_created": "info",
  "board.post_created": "info",
  "board.post_archived": "info",
  // A user reported a board post (details: the reason word only, never the post, its text or author).
  "board.post_reported": "info",
  // The language screen refused a post (migration 0029). Details: the KIND only (thread / post /
  // story_post), never the text, the matched word or its category.
  "board.post_blocked": "info",
  // Happy Hour live chat (migration 0039). Actor + the room word and `anonymous` only, NEVER the
  // message text, alias or message id. `chat_rate_limited` is a warning: a person (or script) hit
  // the 10-a-minute / 200-an-hour limit the database enforces.
  "board.chat_sent": "info",
  "board.chat_reported": "info",
  "board.chat_rate_limited": "warn",
  // Barter / Trade (migration 0051). Written INSIDE the database by the barter_* functions, so a script
  // calling them straight through the API is logged too. The actor and, at most, a count, the radius or
  // the word yes / pass: NEVER a location, ZIP, skill name or who was swiped on. Too many requests
  // are caught by the budgets (`budget.account_limited`).
  "barter.opted_in": "info",
  "barter.opted_out": "info",
  "barter.searched": "info",
  "barter.swiped": "info",
  "barter.matched": "info",
  "barter.message_sent": "info",
  // Collab projects (migration 0055). Written INSIDE the database by the collab functions, so a script
  // calling them straight through the API is logged too. The actor and, at most, a count, a number of
  // skills or a fixed word (open / closed, true / false): NEVER a title, description, invite note, skill
  // name or who was invited. A refused text is logged by the Server Action as `collab.blocked` (no text).
  "collab.created": "info",
  "collab.updated": "info",
  "collab.status_changed": "info",
  "collab.scouted": "info",
  "collab.invited": "info",
  "collab.invite_accepted": "info",
  "collab.invite_declined": "info",
  "collab.invite_withdrawn": "info",
  "collab.left": "info",
  "collab.member_removed": "info",
  "collab.invites_setting": "info",
  "collab.blocked": "info",
  // The collab calendar (migration 0056), written inside the database: the actor only, never an event's text.
  "collab.event_added": "info",
  "collab.event_updated": "info",
  "collab.event_deleted": "info",
  // The hourly reminder run (src/lib/collab-reminders-run.ts): the person emailed and how many events, never
  // the address, a title or a place.
  "collab.reminder_sent": "info",
  // Same-day jobs (migration 0058). Written INSIDE the database by the same_day_* functions, so a script
  // calling them straight through the API is logged too. The actor and, at most, a count or true / false:
  // NEVER a title, a rate, a skill name or who was bid on. A refused text is logged by the Server Action as
  // `same_day.blocked` (no text).
  "same_day.settings": "info",
  "same_day.posted": "info",
  "same_day.closed": "info",
  "same_day.scouted": "info",
  "same_day.bid_placed": "info",
  "same_day.bid_raised": "info",
  "same_day.bid_withdrawn": "info",
  "same_day.bid_accepted": "info",
  "same_day.bid_declined": "info",
  "same_day.blocked": "info",
  // Travel time estimates: the opt-in switch (written in the database) and each successful Mapbox call
  // (written by the Server Action): the actor and the travel mode. NEVER a point, a ZIP, a duration or which
  // job. A FAILED call is logged as `external.failed` (subject "mapbox"), like every other outside service.
  "same_day.travel_setting": "info",
  "same_day.travel_estimated": "info",
  // The "New members" spotlight opt-in (migration 0065), written in the database by set_my_spotlight():
  // the actor and the new on / off value only. Refusals (a company or a visitor) are `access.denied`.
  "spotlight.setting": "info",
  // An admin closed the reports on a chat message (details: the action word only).
  "admin.chat_reports_resolved": "info",
  // The "Contact us" form on the login page (migration 0046, see "Contact messages" in CLAUDE.md). The visitor
  // is signed out, so there is no actor; the details are EMPTY or a fixed word. NEVER the name, email address
  // (only the fingerprint column), topic or message text. `contact.rate_limited` is a warning: a visitor hit
  // the per-email, per-IP or whole-app limit.
  "contact.received": "info",
  "contact.rate_limited": "warn",
  // Staff moved a contact message to another state (details: the new state word only, never the message).
  "admin.contact_updated": "info",
  // Community calendar (migration 0032): actor only, never the title, text or who subscribed.
  "calendar.event_created": "info",
  "calendar.event_archived": "info",
  // Admin panel (see "Admin panel" in CLAUDE.md). The ADMIN is the actor. Details are fixed words
  // and counts (the action taken), never post text, notes or reasons; `subject` is empty because a
  // target id would identify one person's account in the log.
  "admin.reports_resolved": "info",
  "admin.account_disabled": "info",
  "admin.account_enabled": "info",
  // An admin closed an automatic language flag (details: the action word only).
  "admin.language_flag_resolved": "info",
  // An admin added a term to the blocked list, switched one on/off (older entries, before 0050) or deleted one
  // (/admin/words). Details: the category word (added), `enabled` true/false (switched) or nothing (deleted),
  // NEVER the term itself or its id: the list is secret from members.
  "admin.blocked_term_added": "info",
  "admin.blocked_term_switched": "info",
  "admin.blocked_term_deleted": "info",
  // "Report a bug" (migration 0045, see "Bug reports" in CLAUDE.md). The actor is logged; details are only the
  // severity word and `security` true/false, NEVER the title, text, page or report number's contents.
  // `security_flagged` is a warning on purpose: a member says it may be a security or privacy problem.
  "bug_report.created": "info",
  "bug_report.security_flagged": "warn",
  "bug_report.rate_limited": "warn",
  // Staff changed a report (details: the new status word only).
  "admin.bug_report_updated": "info",
  // A moderation email (post removed / account disabled) was handed to Resend. Details: `kind` and
  // `rerouted` only, never the address, the text or who it was about.
  "moderation.email_sent": "info",
  // A call to an outside service (FEC, CNBC, Unsplash, JobYap, Claude, Mapbox) failed.
  "external.failed": "warn",
  // An unexpected server error (reported by src/instrumentation.ts).
  "app.error": "error",
} as const;

export type SecurityEventType = keyof typeof SECURITY_EVENT_TYPES;
export type Severity = "info" | "warn" | "error";
export type Environment = "development" | "production" | "test";

// What calling code passes in. `email` and `ip` are RAW here; they are turned into
// fingerprints by buildEventRecord and never stored as they are.
export type SecurityEvent = {
  type: SecurityEventType;
  actorId?: string | null;
  email?: string | null;
  ip?: string | null;
  subject?: string | null;
  details?: Record<string, unknown>;
  severity?: Severity; // overrides the default severity above
};

// One row of the `security_events` table (snake_case, like the columns).
export type SecurityEventRecord = {
  created_at: string;
  environment: Environment;
  event_type: SecurityEventType;
  severity: Severity;
  actor_id: string | null;
  ip_hash: string | null;
  email_hash: string | null;
  subject: string | null;
  details: Record<string, string | number | boolean | null>;
};

// ---------- Limits ----------
export const MAX_SUBJECT_LENGTH = 200; // same as the CHECK in migration 0015
export const MAX_DETAIL_STRING = 200;
export const MAX_DETAIL_KEYS = 12;

// ---------- Fingerprints ----------

// Turns an email or IP address into a fingerprint: the same input always gives the same
// output (so we can count "10 failures for the same account"), but the output doesn't
// reveal the input.
//
// Why HMAC with a secret, not a plain SHA-256? Emails and especially IP addresses are
// GUESSABLE: there are only ~4 billion IPv4 addresses, so anyone who can read the log could
// hash them all and look the answers up. With a secret key mixed in (HMAC), that only works
// for someone who also has the key (`SECURITY_LOG_SECRET`, server-only).
//
// Emails are lower-cased and trimmed first so "Ana@X.com " and "ana@x.com" match.
// Returns null for an empty value or a missing secret.
export function hashIdentifier(value: string | null | undefined, secret: string | null | undefined): string | null {
  const clean = (value ?? "").trim().toLowerCase();
  if (!clean || !secret) return null;
  // 32 hex characters (128 bits) is plenty to tell values apart and keeps rows small.
  return createHmac("sha256", secret).update(clean).digest("hex").slice(0, 32);
}

// ---------- Details ----------

// Keys we never store, even if a caller passes them by mistake. Matched case-insensitively
// against the whole key and against the key's words (so `user_password` and `apiKey` match).
const FORBIDDEN_KEY_WORDS = [
  "password",
  "passwd",
  "token",
  "secret",
  "cookie",
  "authorization",
  "apikey",
  "key",
  "email",
  "ip",
  "otp", // one-time passwords / sign-in codes (a key like "otp_code" or "otpToken")
  "seeking", // people.is_job_seeking (privacy rule in CLAUDE.md)
  "matches", // people.open_to_matches
  "reviewer",
  "review",
  "company",
];

function isForbiddenKey(key: string): boolean {
  const lower = key.toLowerCase();
  // Split "userPassword" / "user_password" / "user-password" into words.
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return FORBIDDEN_KEY_WORDS.some((w) => lower === w || words.includes(w) || lower.replace(/[^a-z]/g, "") === w);
}

// Keeps only short, plain values (text, numbers, true/false, null) under allowed keys. Nested
// objects and arrays are dropped: they are where whole request bodies or user records would
// sneak in. Text is cut to MAX_DETAIL_STRING characters.
export function sanitizeDetails(details: Record<string, unknown> | null | undefined): SecurityEventRecord["details"] {
  const out: SecurityEventRecord["details"] = {};
  if (!details || typeof details !== "object") return out;
  for (const [key, value] of Object.entries(details)) {
    if (Object.keys(out).length >= MAX_DETAIL_KEYS) break;
    if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key) || isForbiddenKey(key)) continue;
    if (value === null || typeof value === "boolean") out[key] = value;
    else if (typeof value === "number") out[key] = Number.isFinite(value) ? value : null;
    else if (typeof value === "string") out[key] = value.slice(0, MAX_DETAIL_STRING);
    // anything else (objects, arrays, functions...) is skipped on purpose
  }
  return out;
}

// ---------- Building one record ----------

// Which environment wrote the event. `SECURITY_LOG_ENVIRONMENT` can override it (e.g. a
// staging server running in production mode); otherwise NODE_ENV decides.
export function currentEnvironment(nodeEnv: string | undefined, override?: string | undefined): Environment {
  const value = (override || nodeEnv || "").toLowerCase();
  if (value === "production" || value === "test") return value;
  return "development";
}

// Applies every privacy rule and returns the row to store. Pure: the time, environment and
// secret are passed in, so tests can check the result exactly.
export function buildEventRecord(
  event: SecurityEvent,
  opts: { environment: Environment; secret: string | null | undefined; now?: Date },
): SecurityEventRecord {
  const isReview = event.type.startsWith("review.");
  return {
    created_at: (opts.now ?? new Date()).toISOString(),
    environment: opts.environment,
    event_type: event.type,
    severity: event.severity ?? SECURITY_EVENT_TYPES[event.type],
    actor_id: isUuid(event.actorId) ? event.actorId!.toLowerCase() : null,
    ip_hash: hashIdentifier(event.ip, opts.secret),
    email_hash: hashIdentifier(event.email, opts.secret),
    // Review events: no subject and no details AT ALL, whatever the caller passed. Knowing
    // only "this account wrote a review at this time" doesn't point at a review; adding the
    // company would.
    subject: isReview ? null : (event.subject?.slice(0, MAX_SUBJECT_LENGTH) ?? null),
    details: isReview ? {} : sanitizeDetails(event.details),
  };
}

// One JSON object per line ("structured logging"): log tools can search and count fields
// instead of guessing from free text. `msg` makes the lines easy to find with grep.
export function formatLogLine(record: SecurityEventRecord): string {
  return JSON.stringify({ msg: "security_event", ...record });
}

// ---------- Helpers for specific call sites ----------

// What a budget key (src/lib/api-limits.ts, src/lib/login-limits.ts) tells us, WITHOUT the
// private parts. Keys look like "fec-requests" (shared), "unsplash:<user id>" (per account) or
// "signin:ip:<ip address>" (sign-in limits). We keep only the first part ("family"), so the
// log never copies an IP address or email fingerprint out of a key.
const ACCOUNT_BUDGET_FAMILIES = new Set(["unsplash", "job-search", "company-settings", "signup-checkout", "screening", "chat", "news-comment", "news-like", "news-report", "resume-upload", "resume-import", "board-thread", "board-post", "board-report", "admin-action", "watch-change", "watch-note", "signup-change", "signup-organizer", "event-create", "event-reminder", "perk-change", "creative-generate", "ad-generate", "pitch-generate", "pitch-regenerate", "name-check", "social-calendar", "figma-import", "brand-kit-write", "bug-report", "barter-search", "barter-swipe", "barter-profile", "barter-message", "collab-write", "collab-scout", "collab-invite", "collab-event", "same-day-post", "same-day-scout", "same-day-bid", "same-day-respond", "same-day-travel", "workboard-write", "workboard-mcp", "workboard-token"]);

// Budget families whose refusals src/app/actions.ts logs ITSELF (as `auth.*_rate_limited`
// events, with proper fingerprints), so the generic logging in src/lib/api-budget.ts skips
// them. Their keys contain an email fingerprint or an IP address.
export const AUTH_BUDGET_FAMILIES = new Set(["signin", "signup", "otp-send", "otp-verify", "contact-send"]);
export function describeBudgetKey(key: string): { family: string; shared: boolean; accountId: string | null } {
  const [family, ...rest] = key.split(":");
  const remainder = rest.join(":");
  return {
    family: family.slice(0, 60),
    shared: rest.length === 0,
    accountId: ACCOUNT_BUDGET_FAMILIES.has(family) && isUuid(remainder) ? remainder.toLowerCase() : null,
  };
}

// The path of a URL without the query string or #fragment: those can carry search terms,
// error text or tokens, and the path is enough to know which page failed.
export function pathOnly(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url, "http://localhost").pathname.slice(0, MAX_SUBJECT_LENGTH);
  } catch {
    return null;
  }
}

// Exported so other pure modules (src/lib/board.ts) share this one definition of "is a uuid".
export function isUuid(value: string | null | undefined): boolean {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
