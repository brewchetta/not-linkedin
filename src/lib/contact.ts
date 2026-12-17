// Rules for the "Contact us" form on the login page and the admin tab that shows what was sent
// (table `contact_messages`, migration 0046).
//
// WHO USES THIS: the Server Action `sendContactMessage` and `updateContactMessage`
// (src/app/contact-actions.ts, src/app/admin-actions.ts), the login page's form, the admin page
// /admin/contact, and the unit tests. No framework imports (no `server-only`, no `@/`), so Node's test
// runner can load it.
//
// WHY A FORM FOR STRANGERS NEEDS EXTRA CARE: the visitor is signed OUT, so there is no account to blame and
// nobody to rate-limit by id. The defences are (1) strict length limits and cleaning here, (2) a hidden
// "honeypot" field that only a robot fills in, (3) budgets per IP, per email and for the whole app
// (src/lib/login-limits.ts, api-limits.ts), and (4) the message is stored where only staff can read it
// and is shown as PLAIN TEXT, never as links or markup.
import { cleanLine, cleanParagraphs } from "./clean-text.ts";
import { MAX_EMAIL_LENGTH, normalizeOtpEmail } from "./otp.ts";
import { isUuid } from "./security-log.ts";

// ---------- The limits ----------
// Migration 0046 repeats every one of them as a CHECK (a drift test reads that file).
export const MAX_NAME_LENGTH = 100;
export const MAX_MESSAGE_LENGTH = 3000;
// The email limit is the one the sign-in code form already uses (RFC 5321: 254 characters).
export { MAX_EMAIL_LENGTH };

// The name of the hidden "honeypot" input. A real person never sees or fills it (it is hidden with CSS and
// kept out of the tab order); a robot that fills in every field does, and gives itself away.
export const HONEYPOT_FIELD = "website";

// ---------- Topics ----------
// A small fixed list, so staff can sort messages at a glance. The keys are what is stored (migration 0046
// has the same list in a CHECK, drift-tested); the values are what people read.
export const CONTACT_TOPICS = {
  question: "A question",
  feedback: "Feedback",
  account_help: "Account help",
  other: "Something else",
} as const;
export type ContactTopic = keyof typeof CONTACT_TOPICS;

// `Object.hasOwn`, not `in`: a topic of "constructor" or "toString" must not count as valid.
export function isContactTopic(value: unknown): value is ContactTopic {
  return typeof value === "string" && Object.hasOwn(CONTACT_TOPICS, value);
}

// The label of a stored topic, or the raw word if it is one we don't know (an old or hand-made row).
export function contactTopicLabel(topic: string): string {
  return isContactTopic(topic) ? CONTACT_TOPICS[topic] : topic;
}

// ---------- Reading the form ----------
type FormGetter = (name: string) => FormDataEntryValue | null;

export type ContactInput = {
  name: string | null;
  email: string; // trimmed and lower-case
  topic: ContactTopic;
  message: string;
};

export type ContactErrorCode = keyof typeof CONTACT_ERRORS;
export type ContactResult = { ok: true; value: ContactInput } | { ok: false; error: ContactErrorCode };

// True when the hidden honeypot input has anything in it. The action then pretends everything worked
// (so the robot learns nothing) and stores nothing.
export function honeypotFilled(get: FormGetter): boolean {
  const value = get(HONEYPOT_FIELD);
  return typeof value === "string" && value.trim() !== "";
}

// Checks the contact form. Text is cleaned first (control and direction-override characters removed, spaces
// collapsed; the message keeps its line breaks), then the FIRST problem is returned as a fixed code, in the
// order the fields appear on the page. Over-long text is REFUSED, not cut: the person typed it, so they
// should see the problem. Lengths count whole characters (an emoji is one), like Postgres' char_length.
export function parseContactForm(get: FormGetter): ContactResult {
  // Name (optional).
  const name = cleanLine(get("name"));
  if (Array.from(name).length > MAX_NAME_LENGTH) return { ok: false, error: "name_long" };

  // Email (required: it is the only way staff can answer).
  const rawEmail = cleanLine(get("email"));
  if (rawEmail === "") return { ok: false, error: "email_missing" };
  if (Array.from(rawEmail).length > MAX_EMAIL_LENGTH) return { ok: false, error: "email_long" };
  const email = normalizeOtpEmail(rawEmail);
  if (email === null) return { ok: false, error: "email_invalid" };

  // Topic: one of the fixed words.
  const topic = cleanLine(get("topic"));
  if (!isContactTopic(topic)) return { ok: false, error: "topic_invalid" };

  // Message.
  const message = cleanParagraphs(get("message"));
  if (message === "") return { ok: false, error: "message_missing" };
  if (Array.from(message).length > MAX_MESSAGE_LENGTH) return { ok: false, error: "message_long" };

  return { ok: true, value: { name: name === "" ? null : name, email, topic, message } };
}

// ---------- Messages shown on the login page ----------
// Fixed codes travel in the address (`?contact_error=<code>`); the words are looked up HERE, so a crafted
// link can't make the page show arbitrary text. Looked up with Object.hasOwn.
export const CONTACT_ERRORS = {
  name_long: `Your name can be at most ${MAX_NAME_LENGTH} characters.`,
  email_missing: "Please enter your email address so we can answer you.",
  email_long: `That email address is too long. It can be at most ${MAX_EMAIL_LENGTH} characters.`,
  email_invalid: "That doesn't look like an email address. Please check it.",
  topic_invalid: "Please pick what your message is about.",
  message_missing: "Please write a message.",
  message_long: `Your message can be at most ${MAX_MESSAGE_LENGTH} characters. Please shorten it.`,
  // Same wording as the sign-in form (it says nothing about why: one address or the whole site).
  rate_limited: "Too many messages right now. Please wait a while and try again.",
  // The form is not set up on this server (no service key), or saving failed.
  unavailable: "Sorry, we can't take messages right now. Please try again later.",
  failed: "Sorry, we couldn't save your message. Please try again.",
} as const;

export function contactErrorMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(CONTACT_ERRORS, code) ? CONTACT_ERRORS[code as ContactErrorCode] : null;
}

export const CONTACT_NOTICES = {
  sent: "Thanks! Your message was sent. We'll reply by email.",
} as const;
export type ContactNotice = keyof typeof CONTACT_NOTICES;

export function contactNoticeMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(CONTACT_NOTICES, code) ? CONTACT_NOTICES[code as ContactNotice] : null;
}

// The id of the form's section on the login page: the link back ends with `#contact` so the visitor lands
// on the message ("Thanks!" or the error) instead of at the top of the page.
export const CONTACT_ANCHOR = "contact";

// Where the form sends the visitor back to. Only one of error / notice is ever given.
export function contactHref(opts: { error?: ContactErrorCode; notice?: ContactNotice } = {}): string {
  const params = new URLSearchParams();
  if (opts.error) params.set("contact_error", opts.error);
  if (opts.notice) params.set("contact_notice", opts.notice);
  const qs = params.toString();
  return `/login${qs ? `?${qs}` : ""}#${CONTACT_ANCHOR}`;
}

// ---------- The admin tab ----------
export const ADMIN_CONTACT_HREF = "/admin/contact";

// The row returned by `admin_get_contact_messages` (migration 0046).
export type ContactRow = {
  id: string;
  created_at: string;
  name: string | null;
  email: string;
  topic: string;
  message: string;
  status: string;
  status_changed_at: string | null;
  total_count: number | string;
};

// What a staff member can do with a message. "new" lets them mark one unread again.
export const CONTACT_ACTIONS = ["read", "new", "archived"] as const;
export type ContactAction = (typeof CONTACT_ACTIONS)[number];

export function isContactAction(value: unknown): value is ContactAction {
  return typeof value === "string" && (CONTACT_ACTIONS as readonly string[]).includes(value);
}

export type ContactAdminErrorCode = keyof typeof CONTACT_ADMIN_ERRORS;
export type ContactUpdateInput = { id: string; status: ContactAction };
export type ContactUpdateResult = { ok: true; value: ContactUpdateInput } | { ok: false; error: ContactAdminErrorCode };

// Checks the Mark read / Archive form: which message (a uuid) and the state WANTED. Sending the wanted
// state, not "toggle", makes a double click harmless.
export function parseContactUpdateForm(get: FormGetter): ContactUpdateResult {
  const id = cleanLine(get("message_id"));
  if (!isUuid(id)) return { ok: false, error: "gone" };
  const status = cleanLine(get("status"));
  if (!isContactAction(status)) return { ok: false, error: "bad_status" };
  return { ok: true, value: { id: id.toLowerCase(), status } };
}

export const CONTACT_ADMIN_ERRORS = {
  gone: "That message no longer exists.",
  bad_status: "Pick what to do with the message.",
  not_allowed: "You can't do that.",
  rate_limited: "You're doing that too often. Please wait a moment and try again.",
  failed: "Sorry, something went wrong. Please try again.",
} as const;

export function contactAdminErrorMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(CONTACT_ADMIN_ERRORS, code)
    ? CONTACT_ADMIN_ERRORS[code as ContactAdminErrorCode]
    : null;
}

// Turns a database error code from an admin_* contact function into one of our codes.
//   P0002 = no such message; 22P02 = not a uuid; 22023 = not one of the three states; 42501 = not staff.
export function contactAdminErrorFromDb(dbCode: string | undefined): ContactAdminErrorCode {
  switch (dbCode) {
    case "P0002":
    case "22P02":
      return "gone";
    case "22023":
      return "bad_status";
    case "42501":
      return "not_allowed";
    default:
      return "failed";
  }
}

export const CONTACT_ADMIN_NOTICES = {
  read: "Marked as read.",
  new: "Marked as new again.",
  archived: "Archived. We keep a copy.",
} as const;

export function contactAdminNoticeMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(CONTACT_ADMIN_NOTICES, code)
    ? CONTACT_ADMIN_NOTICES[code as ContactAction]
    : null;
}
