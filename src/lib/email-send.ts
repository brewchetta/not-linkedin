// Sends ONE ready-made email through Resend (https://resend.com). The job-match digest uses it.
//
// WHY NOT REUSE sendLoginCodeEmail?
// That function is built around a sign-in code (it checks the code is 8 digits and writes the
// message itself). This one takes a finished subject / html / text, so any email we design can
// use it. It follows the same safety rules, copied from login-email.ts:
//   - it NEVER throws: every failure comes back as a short fixed reason ("no_key", "status_429",
//     "network") the caller can log;
//   - it never reads Resend's reply body (error text can repeat the recipient's address);
//   - the API key goes in a header only, never in the URL or the body.
//
// Plain TypeScript with no framework imports, so `npm test` can test it with a stubbed `fetch`.
import { DEFAULT_FROM_ADDRESS, RESEND_API_URL, SEND_TIMEOUT_MS, type SendResult } from "./login-email.ts";

// `headers` = extra email headers (the `List-Unsubscribe` pair, see unsubscribe.ts). Optional.
export type OutgoingEmail = { to: string; subject: string; html: string; text: string; headers?: Record<string, string> };

export async function sendResendEmail(args: {
  apiKey: string | undefined;
  from: string | undefined;
  email: OutgoingEmail;
}): Promise<SendResult> {
  const apiKey = (args.apiKey ?? "").trim();
  if (!apiKey) return { ok: false, reason: "no_key" };
  const from = (args.from ?? "").trim() || DEFAULT_FROM_ADDRESS;
  const { to, subject, html, text, headers } = args.email;
  try {
    const res = await fetch(RESEND_API_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      // `headers` is only included when given, so emails without it are byte-for-byte unchanged.
      body: JSON.stringify({ from, to: [to], subject, html, text, ...(headers ? { headers } : {}) }),
      // Never let an HTTP cache keep a personal email.
      cache: "no-store",
      // Never let a slow third-party API hang the run.
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    return res.ok ? { ok: true } : { ok: false, reason: `status_${res.status}` };
  } catch {
    // Network error or timeout.
    return { ok: false, reason: "network" };
  }
}
