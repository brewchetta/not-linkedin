// Builds and sends the "here is your sign-in code" email through Resend (https://resend.com).
//
// WHY OUR SERVER SENDS THE EMAIL (and not Supabase)
// Supabase Auth can email a sign-in code itself, but on a hosted project it only lets you change
// that email's template (to show the CODE instead of a link) after you configure your own SMTP
// server, and its built-in sender is limited to a couple of emails an hour. Resend is a simple
// HTTPS API, so we ask Supabase for the code (admin API, no email sent, see
// src/app/otp-actions.ts) and mail it ourselves. Supabase still CHECKS the code
// (`verifyOtp`), so nothing about how codes are stored or expire changes.
//
// This file is plain TypeScript with no framework imports (no `server-only`, no `@/`), like
// sentiment.ts and claude-chat.ts, so `npm test` can run src/lib/login-email.test.ts against it
// with a stubbed `fetch`. It never reads environment variables: the caller passes the API key in,
// and only the Server Action (server-only) ever has it.
import { OTP_CODE_LENGTH, OTP_EMAIL_COOKIE_SECONDS } from "./otp.ts";

// Resend's "send an email" endpoint.
export const RESEND_API_URL = "https://api.resend.com/emails";

// Used when RESEND_FROM_EMAIL isn't set. Resend lets ANY account send from this address, but only
// to the email address the Resend account itself was created with: fine for trying it out. For
// real users, verify a domain in Resend and set RESEND_FROM_EMAIL (see .env.local.example).
export const DEFAULT_FROM_ADDRESS = "NotLinkedIn <onboarding@resend.dev>";

export const LOGIN_CODE_SUBJECT = "Your NotLinkedIn sign-in code";

// Never let a slow third-party API hang the request that is waiting for it.
export const SEND_TIMEOUT_MS = 8000;

// How long the email says the code lasts. It must equal what Supabase really enforces
// (`auth.email.otp_expiry`, 600 seconds), which is also how long our cookie lives; the unit
// tests check both against the config file.
export const CODE_VALID_MINUTES = OTP_EMAIL_COOKIE_SECONDS / 60;

// True only for a code of exactly OTP_CODE_LENGTH digits.
function isLoginCode(code: string): boolean {
  return new RegExp(`^\\d{${OTP_CODE_LENGTH}}$`).test(code);
}

// The email's content. `code` goes into HTML, so it must be exactly the digits we expect: that
// way nothing a caller passes (even by mistake) can inject markup into the message. Throws on
// anything else (a programming error, not user input: the code always comes from Supabase).
export function buildLoginCodeEmail(code: string): { subject: string; html: string; text: string } {
  if (!isLoginCode(code)) {
    throw new Error(`a sign-in code must be exactly ${OTP_CODE_LENGTH} digits`);
  }
  // Deliberately NO sign-in link: the code is typed into OUR page, and an email scanner that
  // "clicks" every link in a message could otherwise use the code up before the person does.
  const html =
    `<h2>Your NotLinkedIn sign-in code</h2>` +
    `<p>Enter this code on the sign-in page:</p>` +
    `<p style="font-size:28px;font-weight:bold;letter-spacing:6px;">${code}</p>` +
    `<p>It expires in ${CODE_VALID_MINUTES} minutes and works once. If you didn't ask for it, you can ignore ` +
    `this email: nobody can sign in without it.</p>`;
  const text =
    `Your NotLinkedIn sign-in code: ${code}\n\n` +
    `Enter it on the sign-in page. It expires in ${CODE_VALID_MINUTES} minutes and works once. ` +
    `If you didn't ask for it, you can ignore this email: nobody can sign in without it.\n`;
  return { subject: LOGIN_CODE_SUBJECT, html, text };
}

// What came of a send. `reason` is a short fixed word for the security log ("status_401",
// "network", "no_key"), never text copied from the response.
export type SendResult = { ok: true } | { ok: false; reason: string };

// Emails `code` to `to` through Resend. NEVER throws (a wrong-looking code is a "bad_code" result) and never reads the response body (Resend's
// error text can repeat the recipient's address, and nothing here needs it): the HTTP status is
// enough to tell "bad key" (401/403) from "bad request" (4xx), "slow down" (429) or "Resend is
// down" (5xx). The API key goes in a header only, never in the URL or body.
export async function sendLoginCodeEmail(args: {
  apiKey: string | undefined;
  from: string | undefined;
  to: string;
  code: string;
}): Promise<SendResult> {
  const apiKey = (args.apiKey ?? "").trim();
  if (!apiKey) return { ok: false, reason: "no_key" };
  const from = (args.from ?? "").trim() || DEFAULT_FROM_ADDRESS;
  // A code that isn't what we expect (say, the Supabase project issues longer codes than
  // OTP_CODE_LENGTH) must not become an error page, and must not be sent: report it instead.
  if (!isLoginCode(args.code)) return { ok: false, reason: "bad_code" };
  const { subject, html, text } = buildLoginCodeEmail(args.code);
  try {
    const res = await fetch(RESEND_API_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [args.to], subject, html, text }),
      // A sign-in code must never be stored by an HTTP cache.
      cache: "no-store",
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    return res.ok ? { ok: true } : { ok: false, reason: `status_${res.status}` };
  } catch {
    // Network error or timeout.
    return { ok: false, reason: "network" };
  }
}
