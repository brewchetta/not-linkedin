// Rules for "Email me a code" (email one-time-password) logins.
//
// THE FEATURE IN ONE PARAGRAPH
// Besides email + password, an EXISTING account can sign in by asking for a one-time code: we
// email an 8-digit code (Supabase Auth makes and checks it, our server emails it through
// Resend, see src/lib/login-email.ts) and the person types it on our page. Nobody can CREATE an
// account this way (the action first asks whether the email has one, migration 0019), and the page says the same
// thing whether or not the email has an account, so it can't be used to find out who is
// registered. The Server Actions are in src/app/otp-actions.ts; this file holds the small pure
// rules they share.
//
// This file is plain TypeScript with no framework imports (no `server-only`, no `@/`), like
// src/lib/login-limits.ts, so `npm test` can run src/lib/otp.test.ts against it.

// ---------- The typed email ----------

// The longest email address that can exist (RFC 5321). Anything longer is junk, and it stops a
// huge "email" from reaching our hashing, our database keys or Supabase.
export const MAX_EMAIL_LENGTH = 254;

// Cleans the email typed into the "Email me a code" form: trimmed and lower-cased (Supabase
// stores emails lower-case, and a budget must not be dodgeable by changing capitals). Returns
// null if it can't be an email address.
//
// Deliberately simple: one "@", a name without spaces or the characters that separate or quote
// addresses (, ; < > ( ) [ ] \ "), and a domain of letters, digits and dashes with at least one
// dot. Whether the address is real is Supabase's job (it simply sends nothing for an unknown
// one); this only stops obvious junk before we spend a budget on it.
const EMAIL_SHAPE = /^[^\s@,;<>()[\]\\"]+@[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+$/u;
export function normalizeOtpEmail(input: string): string | null {
  const email = (input ?? "").trim().toLowerCase();
  if (email.length === 0 || email.length > MAX_EMAIL_LENGTH) return null;
  return EMAIL_SHAPE.test(email) ? email : null;
}

// What we show back on the code page: the first letter and the domain, "a•••@example.com".
// The person typed the address a moment ago, so this only confirms which one we used.
export function maskEmail(email: string | null | undefined): string {
  const at = (email ?? "").lastIndexOf("@");
  if (!email || at < 1) return "•••";
  return `${email[0]}•••${email.slice(at)}`;
}

// ---------- The code ----------

// Supabase's `auth.email.otp_length` (supabase/config.jsonc) and the hosted project's setting
// decide how long codes are; ours are 8 digits (the hosted project's default, and 100 million values are
// much harder to guess than a million). If it is changed there, change it here too (it
// only decides what we accept before asking Supabase, so a mistyped code doesn't cost a verify
// attempt). src/lib/otp.test.ts checks this against the config file.
export const OTP_CODE_LENGTH = 8;

// Cleans a typed code ("1234 5678" -> "12345678"). Returns null unless it is exactly
// OTP_CODE_LENGTH digits.
export function normalizeOtpCode(input: string): string | null {
  const code = (input ?? "").replace(/\s+/g, "");
  return new RegExp(`^\\d{${OTP_CODE_LENGTH}}$`).test(code) ? code : null;
}

// ---------- Carrying the email from step 1 to step 2 ----------

// After "Email me a code", the code page needs to know WHICH email to check the code against.
// It is kept in a short-lived httpOnly cookie (JavaScript on the page can't read it), never in
// the URL: personal data in a query string ends up in server logs and browser history.
// The lifetime matches how long a code is valid (`otp_expiry` = 600 seconds in the config).
export const OTP_EMAIL_COOKIE = "otp_email";
export const OTP_EMAIL_COOKIE_SECONDS = 10 * 60;
// A cookie's `path` limits which pages the browser sends it to. A Server Action posts to the
// page it is on, so this is the code page: nothing else ever receives the cookie.
export const OTP_EMAIL_COOKIE_PATH = "/login/verify";
