// Limits on sign-in and sign-up attempts (security audit finding F7: no brute-force
// protection).
//
// THE PROBLEM
// Passwords are checked by OUR server, which calls Supabase Auth on the visitor's behalf.
// Supabase's own sign-in rate limits are per client IP, but the IP it sees is OUR SERVER's,
// the same for every visitor. So (a) it can't tell one guesser from another, (b) one guesser
// can use up the limit and lock every real user out, and (c) the app itself added no limit,
// so anyone could keep guessing passwords for any account.
//
// THE FIX: count attempts ourselves, with the same budget counters as the outside-call
// limits (src/lib/api-limits.ts, src/lib/api-budget.ts; no new database table needed). Each
// attempt must fit several budgets at once, each answering a different attack:
//   - per account + visitor IP: one visitor guessing one account's password
//   - per account (any IP):     guessing spread over many IPs. This one does NOT depend on
//                               the IP, because the IP header can be faked unless a trusted
//                               proxy sets it (see clientIp below)
//   - per visitor IP:           "credential stuffing": trying many accounts from one place
//
// TRADE-OFF (worth knowing): the per-account budget also lets someone deliberately burn a
// victim's attempts to block them for a while. We keep it generous (20 an hour) so a real
// person never notices, while still capping online guessing at 20 tries an hour per account.
//
// This file is plain TypeScript with no framework imports (no `server-only`, no `@/`), so
// it can be unit-tested with `npm test`. The Server Actions that use it are in
// src/app/actions.ts.
import { createHash } from "node:crypto";
import type { BudgetSpec } from "./api-limits.ts";

const MINUTE = 60;
const HOUR = 3600;

// ---------- Who is knocking? ----------

// Works out the visitor's IP address from the request headers, or null if we can't tell.
//
// IMPORTANT: `X-Forwarded-For` is set by whatever proxy or host sits in front of the app
// (e.g. Vercel). Behind such a proxy the FIRST entry is the real visitor. With NO trusted
// proxy in front (or one that appends instead of overwriting), a visitor can send any value
// they like, which only lets them dodge the two IP-based limits. The per-account limit
// still holds, and that is why it doesn't use the IP at all.
//
// A value that doesn't look like an IP address is ignored: it ends up inside a database key,
// so it must not be able to carry arbitrary text.
export function clientIp(forwardedFor: string | null | undefined, realIp: string | null | undefined): string | null {
  const first = (forwardedFor ?? "").split(",")[0]?.trim() || (realIp ?? "").trim();
  return looksLikeIp(first) ? first.toLowerCase() : null;
}

function looksLikeIp(value: string): boolean {
  if (!value || value.length > 45) return false;
  // IPv4: four numbers, each 0-255.
  const v4 = value.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) return v4.slice(1).every((part) => Number(part) <= 255);
  // IPv6 (including "::ffff:1.2.3.4"): only hex digits, colons and dots, with at least two colons.
  return /^[0-9a-f:.]+$/i.test(value) && (value.match(/:/g) ?? []).length >= 2;
}

// ---------- Which account? ----------

// A short fingerprint of an email address, used inside database keys. Two reasons not to
// store the email itself: the keys don't hold personal data, and a very long "email" can't
// make a very long key. Case and surrounding spaces are ignored, so "A@x.com " and "a@x.com"
// share one budget (otherwise a guesser could dodge the limit by changing the capitals).
export function emailKey(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 32);
}

// ---------- The budgets for one attempt ----------

// An attempt may go ahead only if EVERY budget in the list has room (see takeAllBudgets in
// src/lib/api-budget.ts). A budget that needs the IP is left out when the IP is unknown, and
// one that needs the email is left out when none was typed (that attempt fails anyway).
export function signInBudgets(email: string, ip: string | null): BudgetSpec[] {
  const specs: BudgetSpec[] = [];
  const who = email.trim() ? emailKey(email) : null;
  if (who && ip) specs.push({ key: `signin:ip-email:${who}:${ip}`, limit: 8, windowSeconds: 15 * MINUTE });
  if (who) specs.push({ key: `signin:email:${who}`, limit: 20, windowSeconds: HOUR });
  if (ip) specs.push({ key: `signin:ip:${ip}`, limit: 40, windowSeconds: 15 * MINUTE });
  return specs;
}

// Sign-ups are limited harder: each one can send an email, and creating many accounts is how
// someone fakes reviews or multiplies their other allowances.
export function signUpBudgets(email: string, ip: string | null): BudgetSpec[] {
  const specs: BudgetSpec[] = [];
  const who = email.trim() ? emailKey(email) : null;
  if (who) specs.push({ key: `signup:email:${who}`, limit: 3, windowSeconds: HOUR });
  if (ip) specs.push({ key: `signup:ip:${ip}`, limit: 10, windowSeconds: HOUR });
  return specs;
}

// ---------- "Email me a code" (email one-time password) logins ----------
// Two different attacks need two different families of budgets:
//   SENDING a code costs us an email (our email provider has a sending quota, and a bad actor
//   could also flood one person's inbox), so the limits are low, and the caller ALSO takes a
//   whole-app cap (SHARED_BUDGETS.emailsSent in api-limits.ts).
//   CHECKING a code is where guessing happens: a code has only 100 million possible values, so
//   we allow just a handful of tries per email. Supabase's own limits can't do this job for us:
//   they see our server's single IP (the same reason as the sign-in limits above).
//
// `email` is what normalizeOtpEmail returned (trimmed, lower-case); only its fingerprint goes
// into a key (emailKey above). As with sign-in, a budget that needs the IP is left out when the
// IP is unknown, but the per-email one always applies, because it must not depend on a header
// anyone can fake.
// The families are "otp-send" and "otp-verify" (the part before the first ":"). They are
// listed in AUTH_BUDGET_FAMILIES (src/lib/security-log.ts) so refusals are logged by the action,
// with fingerprints, instead of by the generic budget code.
export function otpSendBudgets(email: string, ip: string | null): BudgetSpec[] {
  const specs: BudgetSpec[] = [{ key: `otp-send:email:${emailKey(email)}`, limit: 5, windowSeconds: HOUR }];
  if (ip) specs.push({ key: `otp-send:ip:${ip}`, limit: 10, windowSeconds: HOUR });
  return specs;
}

export function otpVerifyBudgets(email: string, ip: string | null): BudgetSpec[] {
  const specs: BudgetSpec[] = [{ key: `otp-verify:email:${emailKey(email)}`, limit: 10, windowSeconds: 15 * MINUTE }];
  if (ip) specs.push({ key: `otp-verify:ip:${ip}`, limit: 40, windowSeconds: 15 * MINUTE });
  return specs;
}

// ---------- The "Contact us" form on the login page ----------
// A PUBLIC form (the visitor is signed out), so there is no account to count: the limits are per email
// fingerprint and per visitor IP, and the caller ALSO takes the whole-app cap SHARED_BUDGETS.contactMessages.
// Messages are rare, so the limits are low: 3 an hour per email (a person who got an error can retry a
// couple of times) and 5 an hour per IP (an office or a school shares one address).
//
// As with sign-in, the per-email budget does NOT use the IP (the IP header can be faked unless a trusted
// proxy sets it, see clientIp), and a budget that needs the IP is left out when it is unknown.
// The family "contact-send" is listed in AUTH_BUDGET_FAMILIES (src/lib/security-log.ts), so the action logs
// refusals itself as `contact.rate_limited`, with fingerprints, instead of the generic budget code.
export function contactBudgets(email: string, ip: string | null): BudgetSpec[] {
  const specs: BudgetSpec[] = [{ key: `contact-send:email:${emailKey(email)}`, limit: 3, windowSeconds: HOUR }];
  if (ip) specs.push({ key: `contact-send:ip:${ip}`, limit: 5, windowSeconds: HOUR });
  return specs;
}
