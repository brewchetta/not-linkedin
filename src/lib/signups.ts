// Rules for one-click event signups (migration 0033). Pure functions only: no database, no
// network, no `server-only`, so Node's test runner can import this file (see signups.test.ts).
//
// The DATABASE decides who may sign up (capacity, closed, over, banned...). This file holds what
// the database can't: the fixed error/notice codes shown to people, the button wording per event
// type, and the small decision "which button do I draw?" for the page.
import { isUuid } from "./security-log.ts";

// Event types that take signups. The database repeats this list in `event_type_takes_signups`
// (migration 0033); a drift test reads the SQL and compares. 'career' postings are left out:
// you apply to a job, you don't "join" it.
export const SIGNUP_EVENT_TYPES = ["workshop", "volunteering", "office_hours", "collab"] as const;
export type SignupEventType = (typeof SIGNUP_EVENT_TYPES)[number];

export function takesSignups(eventType: unknown): eventType is SignupEventType {
  return typeof eventType === "string" && (SIGNUP_EVENT_TYPES as readonly string[]).includes(eventType);
}

// The most events asked about in one call (also clamped inside the SQL function) and the most
// upcoming signups one account may hold (NL005 in SQL). Written out here so tests pin both.
export const MAX_EVENTS_PER_LOOKUP = 50;
export const MAX_UPCOMING_SIGNUPS = 50;

// A uuid from a form field or URL: checked and lower-cased, or null. Nothing else may reach a query.
export function parseEventId(value: unknown): string | null {
  return typeof value === "string" && isUuid(value) ? value.toLowerCase() : null;
}

// ---------- Fixed messages ----------
// Problems travel in the address as a short code and are looked up here, so free text can never be
// planted in a page through the URL. (Same pattern as BOARD_ERRORS in board.ts.)
export const SIGNUP_ERRORS = {
  rate_limited: "You're changing signups too often. Please wait a while and try again.",
  closed: "The organizer has closed signups for this event.",
  full: "Sorry, this event is full.",
  ended: "This event is over.",
  too_many: `You already have ${MAX_UPCOMING_SIGNUPS} upcoming signups. Cancel one to sign up for another.`,
  own_event: "You organize this event, so you're already in.",
  banned: "Your account can't sign up for events right now.",
  gone: "That event is no longer available.",
  not_allowed: "You can't do that here.",
  failed: "Sorry, something went wrong. Please try again.",
} as const;
export type SignupErrorCode = keyof typeof SIGNUP_ERRORS;

// `Object.hasOwn` matters: `SIGNUP_ERRORS["constructor"]` would be truthy on a plain object.
export function signupErrorMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(SIGNUP_ERRORS, code) ? SIGNUP_ERRORS[code as SignupErrorCode] : null;
}

// Turns a database error code (see the functions in migration 0033) into one of our codes.
export function signupErrorFromDb(dbCode: string | undefined): SignupErrorCode {
  switch (dbCode) {
    case "NL001":
      return "banned";
    case "NL002":
      return "closed";
    case "NL003":
      return "full";
    case "NL004":
      return "ended";
    case "NL005":
      return "too_many";
    case "P0002":
    case "22P02": // the id sent was not a valid uuid
      return "gone";
    case "42501":
      return "not_allowed";
    default:
      return "failed";
  }
}

export const SIGNUP_NOTICES = {
  signed_up: "You're signed up.",
  already: "You were already signed up.",
  cancelled: "Your signup was cancelled.",
  closed: "Signups are closed. People already signed up keep their place.",
  reopened: "Signups are open again.",
} as const;
export type SignupNotice = keyof typeof SIGNUP_NOTICES;

export function signupNoticeMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(SIGNUP_NOTICES, code) ? SIGNUP_NOTICES[code as SignupNotice] : null;
}

// ---------- Wording per event type ----------
// The same mechanism reads differently: you SIGN UP for a workshop, say you're INTERESTED in a
// volunteer shift, JOIN a collab and RESERVE a spot at office hours.
const WORDS: Record<SignupEventType, { join: string; leave: string; going: string; people: string }> = {
  workshop: { join: "Sign up", leave: "Cancel my signup", going: "You're signed up", people: "signed up" },
  volunteering: { join: "I'm interested", leave: "Withdraw my interest", going: "You've said you're interested", people: "interested" },
  office_hours: { join: "Reserve a spot", leave: "Cancel my spot", going: "You have a spot", people: "reserved" },
  collab: { join: "Join this collab", leave: "Leave this collab", going: "You've joined", people: "joined" },
};

export function signupWords(eventType: SignupEventType) {
  return WORDS[eventType];
}

// ---------- Spots ----------
// "No limit" is `capacity === null`. A count above capacity can't happen through the functions,
// but if it ever did (capacity lowered later) we show 0 spots left, never a negative number.
export function spotsLeft(capacity: number | null, taken: number): number | null {
  if (capacity === null) return null;
  return Math.max(0, capacity - taken);
}

// The line under the button: "12 signed up", "3 of 10 spots left", "Full (10 of 10)".
export function describeSpots(eventType: SignupEventType, capacity: number | null, taken: number): string {
  const word = signupWords(eventType).people;
  if (capacity === null) return `${taken} ${word}`;
  const left = spotsLeft(capacity, taken) as number;
  if (left === 0) return `Full (${taken} of ${capacity} ${word})`;
  return `${left} of ${capacity} spots left`;
}

// Is the event over? Over once its end (or, with no end time, its start) is strictly BEFORE `now`
// (the database says `coalesce(ends_at, starts_at) < now()`). `now` is a parameter so tests need no clock.
export function hasEnded(startsAt: string, endsAt: string | null, now: Date): boolean {
  return new Date(endsAt ?? startsAt).getTime() < now.getTime();
}

// ---------- Which button? ----------
export type SignupInfo = {
  capacity: number | null;
  signupCount: number;
  closed: boolean; // the organizer closed signups
  signedUp: boolean; // the viewer is in
  isOrganizer: boolean; // the viewer organizes the event
  ended: boolean; // the event is over (computed by the page from the event's times)
};

export type SignupAction =
  | { kind: "signup" } // draw the one-click button
  | { kind: "cancel" } // draw "cancel my signup"
  | { kind: "none"; reason: "organizer" | "ended" | "closed" | "full" }; // draw only a note

// Mirrors the database's order of checks so the page never offers a click the database will refuse
// (the database stays the real judge; this only makes the page honest):
//   a person already in can always cancel; otherwise organizer > over > closed > full.
export function signupAction(info: SignupInfo): SignupAction {
  if (info.isOrganizer) return { kind: "none", reason: "organizer" };
  if (info.signedUp) return { kind: "cancel" };
  if (info.ended) return { kind: "none", reason: "ended" };
  if (info.closed) return { kind: "none", reason: "closed" };
  if (info.capacity !== null && info.signupCount >= info.capacity) return { kind: "none", reason: "full" };
  return { kind: "signup" };
}

export const NOTE_FOR_REASON = {
  organizer: "You organize this event.",
  ended: "This event is over.",
  closed: "Signups are closed.",
  full: "This event is full.",
} as const;

// ---------- Addresses ----------
// Where a form goes back to. Only our own simple paths are accepted from the hidden `back` field,
// so a form can't be turned into an open redirect. A path must start with a single "/" and contain
// no "//", backslash, control character or scheme.
export function safeBackPath(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  if (value.length === 0 || value.length > 300) return fallback;
  if (!value.startsWith("/") || value.startsWith("//")) return fallback;
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return fallback;
  if (value.includes("://")) return fallback;
  return value;
}

// Adds ?signup_error= / ?signup_notice= to a path (replacing older ones) and keeps any #hash.
export function withSignupResult(path: string, result: { error?: SignupErrorCode; notice?: SignupNotice }): string {
  const hashAt = path.indexOf("#");
  const hash = hashAt >= 0 ? path.slice(hashAt) : "";
  const noHash = hashAt >= 0 ? path.slice(0, hashAt) : path;
  const qAt = noHash.indexOf("?");
  const base = qAt >= 0 ? noHash.slice(0, qAt) : noHash;
  const params = new URLSearchParams(qAt >= 0 ? noHash.slice(qAt + 1) : "");
  params.delete("signup_error");
  params.delete("signup_notice");
  if (result.error) params.set("signup_error", result.error);
  if (result.notice) params.set("signup_notice", result.notice);
  const qs = params.toString();
  return `${base}${qs ? `?${qs}` : ""}${hash}`;
}

export const MY_SIGNUPS_HREF = "/happy-hour/signups";
export const HOSTED_HREF = "/happy-hour/hosted"; // all the events I organize
export const rosterHref = (eventId: string) => `/happy-hour/signups/${eventId}`;
