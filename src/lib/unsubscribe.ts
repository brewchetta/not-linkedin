// The rules of the unsubscribe link in our emails. Pure TypeScript (only Node's `crypto`), so
// `npm test` can test them. The database side is migration 0035 (`email_preferences`); the web
// side is src/app/unsubscribe/page.tsx and src/app/api/unsubscribe/route.ts.
//
// THE PROBLEM THIS SOLVES
// An unsubscribe link is clicked from an email: the person is usually NOT signed in, and the
// request must work without a login. So how does the server know the click is genuine and for
// whom? The link carries a SIGNED TOKEN: an HMAC (a keyed fingerprint) of "who + which topic",
// made with a secret only our server knows. Nobody can make a valid link for someone else's id
// without the secret, and the only thing a valid token allows is turning that ONE topic OFF for
// that ONE person. It reveals and unlocks nothing else, so it is safe to leave in an inbox.
//
// WHY THE TOKEN HAS NO EXPIRY
// People unsubscribe from old emails months later and that must still work (CAN-SPAM). Since the
// token can only switch emails off, a never-expiring one cannot hurt the person.
//
// HOW TO CHANGE THE SECRET: tokens in already-sent emails stop working, so only do it if the
// secret leaked (the worst case of a leak is someone unsubscribing people, not reading data).
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

// The kinds of email a person can switch on or off. Must equal the CHECK list in migration 0035, as
// widened by 0056 (a drift test reads the SQL). 'daily_digest' and 'collab_reminders' (0056, the
// collab calendar's reminder email) are sent today; 'event_reminders' and 'signup_confirmations' are
// reserved for the community calendar and sign-up features and nothing sends them yet.
export const EMAIL_TOPICS = ["daily_digest", "event_reminders", "signup_confirmations", "collab_reminders"] as const;
export type EmailTopic = (typeof EMAIL_TOPICS)[number];

// `Object.hasOwn`-style check on an array: only the exact topic words pass.
export function isEmailTopic(value: unknown): value is EmailTopic {
  return typeof value === "string" && (EMAIL_TOPICS as readonly string[]).includes(value);
}

// A secret shorter than this counts as "not set" (same rule as CRON_SECRET).
export const MIN_UNSUBSCRIBE_SECRET_LENGTH = 16;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The signature, as 64 hex characters. Returns null when the inputs are unusable (secret too
// short, id not a uuid, unknown topic), so a caller can never sign garbage.
export function signUnsubscribeToken(secret: string | undefined, personId: string, topic: string): string | null {
  if (typeof secret !== "string" || secret.length < MIN_UNSUBSCRIBE_SECRET_LENGTH) return null;
  if (!UUID.test(personId) || !isEmailTopic(topic)) return null;
  // The version prefix ("v1") lets a future change of format invalidate nothing by accident; the
  // id is lower-cased so capitals in a link can't make a second valid token.
  return createHmac("sha256", secret).update(`unsub:v1:${topic}:${personId.toLowerCase()}`).digest("hex");
}

// True only for the exact token `signUnsubscribeToken` would make. Compared in constant time
// (hashing both sides first gives timingSafeEqual equal-length buffers, it throws otherwise).
export function verifyUnsubscribeToken(secret: string | undefined, personId: string, topic: string, token: string | null | undefined): boolean {
  const expected = signUnsubscribeToken(secret, personId, topic);
  if (expected === null || typeof token !== "string") return false;
  const a = createHash("sha256").update(token).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

// The two addresses of the unsubscribe flow, built from the site's public https address.
// `page` is what the footer link opens (a confirm button, so a mail scanner that opens links
// can't unsubscribe anyone); `oneClick` is what the mail program POSTs to (RFC 8058).
export const UNSUBSCRIBE_PAGE_PATH = "/unsubscribe";
export const UNSUBSCRIBE_POST_PATH = "/api/unsubscribe";

export function buildUnsubscribeLinks(
  site: string | undefined | null,
  secret: string | undefined,
  personId: string,
  topic: EmailTopic,
): { page: string; oneClick: string } | null {
  const token = signUnsubscribeToken(secret, personId, topic);
  if (token === null || typeof site !== "string") return null;
  let base: URL;
  try {
    base = new URL(site.trim());
  } catch {
    return null;
  }
  if (base.protocol !== "https:") return null; // mail links must be https
  const query = new URLSearchParams({ u: personId.toLowerCase(), k: topic, t: token }).toString();
  return {
    page: new URL(`${UNSUBSCRIBE_PAGE_PATH}?${query}`, base).href,
    oneClick: new URL(`${UNSUBSCRIBE_POST_PATH}?${query}`, base).href,
  };
}

// The two headers that make Gmail, Yahoo and Apple Mail show their own "Unsubscribe" button
// (RFC 8058 "one-click"): the mail program POSTs `List-Unsubscribe=One-Click` to the address.
export function unsubscribeHeaders(oneClickUrl: string): Record<string, string> {
  return { "List-Unsubscribe": `<${oneClickUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
}

// What the request carries (from the address's query string), checked. Anything odd -> null.
export function parseUnsubscribeParams(params: { get(name: string): string | null }): { personId: string; topic: EmailTopic; token: string } | null {
  const personId = params.get("u");
  const topic = params.get("k");
  const token = params.get("t");
  if (!personId || !UUID.test(personId) || !isEmailTopic(topic) || !token || token.length > 128) return null;
  return { personId: personId.toLowerCase(), topic, token };
}

// The sender's postal address for the email footer: one tidy line, or null when not set.
// (A real address is required by US law in marketing email; it comes from DIGEST_POSTAL_ADDRESS.)
export const MAX_POSTAL_ADDRESS_LENGTH = 300;
export function cleanPostalAddress(value: string | undefined | null): string | null {
  if (typeof value !== "string") return null;
  const oneLine = value.replace(/\s+/g, " ").trim();
  return oneLine === "" || oneLine.length > MAX_POSTAL_ADDRESS_LENGTH ? null : oneLine;
}
