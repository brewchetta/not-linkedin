"use server";

// Server Actions for "Email me a code" (email one-time-password) sign-in, in their own file like
// screening-actions.ts because actions.ts is already long.
//
//   sendLoginCode   -> emails an 8-digit code, if the email has an account
//   verifyLoginCode -> checks the code and signs the visitor in
//   startOverLoginCode -> forgets the email so the visitor can type a different one
//
// Supabase Auth generates and CHECKS the codes (its built-in email OTP: `generateLink` makes one,
// `verifyOtp` checks it), but OUR server emails them, through Resend (src/lib/login-email.ts).
// Why: on a hosted Supabase project, a code-only email template needs your own SMTP server, and
// Supabase's built-in sender is limited to a couple of emails an hour. The code exists only
// between Supabase, this function and the email; it is never stored, logged or put in a URL.
// Password login (signIn in actions.ts) stays exactly as it was; this is an ALTERNATIVE way in,
// and only for accounts that already exist.
//
// THE RULES EVERY ACTION FOLLOWS
//   1. Ask for BUDGET before doing anything (src/lib/login-limits.ts, api-limits.ts). Every email
//      costs sending quota and can be abused, and a code has only a million values, so guessing
//      must be capped. The answer never depends on whether the account exists.
//   2. No account-existence oracle: whether or not the email has an account, the visitor sees the
//      exact same next screen (see sendLoginCode).
//   3. Log a security event BEFORE redirect() (redirect works by throwing), with only
//      fingerprints of the email, never the address or the code.
//   4. The email travels between the two steps in an httpOnly cookie, never in the URL (personal
//      data must not be in query strings, which end up in logs and browser history).
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { takeAllBudgets } from "@/lib/api-budget";
import { SHARED_BUDGETS } from "@/lib/api-limits";
import { sendLoginCodeEmail } from "@/lib/login-email";
import { clientIp, otpSendBudgets, otpVerifyBudgets } from "@/lib/login-limits";
import {
  OTP_EMAIL_COOKIE,
  OTP_EMAIL_COOKIE_PATH,
  OTP_EMAIL_COOKIE_SECONDS,
  normalizeOtpCode,
  normalizeOtpEmail,
} from "@/lib/otp";
import { logSecurityEvent } from "@/lib/security-events";
import type { LoginErrorCode, VerifyErrorCode } from "@/lib/auth-messages";

// Every failure redirects with a SHORT CODE, never a sentence: /login and /login/verify look the code up in the
// fixed tables in src/lib/auth-messages.ts and show it as a toast, so nobody can craft a link that makes those pages
// say something else. What each code means, and why it is worded so vaguely:
//   rate_limited       same wording as the password login: says nothing about who has an account.
//   code_failed        shown for EVERY failed code, whatever the reason (wrong, expired, no such account...): a
//                      more specific message would tell a guesser which emails are registered.
//   codes_unavailable  the feature itself is not set up or broken (no Resend key, no service key, the account
//                      lookup failed). It does not depend on the email typed, so it reveals nothing about accounts.
//                      (Failures AFTER we know the account exists are NOT shown, see sendLoginCode.)
// The `satisfies` checks make TypeScript refuse a code that isn't in the table.
const LOGIN = {
  enterEmail: "enter_email",
  rateLimited: "rate_limited",
  unavailable: "codes_unavailable",
} as const satisfies Record<string, LoginErrorCode>;
const VERIFY = {
  enterCode: "enter_code",
  rateLimited: "rate_limited",
  failed: "code_failed",
} as const satisfies Record<string, VerifyErrorCode>;

const str = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim();

// The visitor's IP from the proxy headers (null on a plain local dev server), see clientIp.
async function visitorIp(): Promise<string | null> {
  const h = await headers();
  return clientIp(h.get("x-forwarded-for"), h.get("x-real-ip"));
}

// Step 1: the visitor typed their email. Email them a code IF it belongs to an account.
//
// THE ORACLE PROBLEM: if this said "no account with that email" for unknown emails, anyone could
// test which emails are registered. So the screen after this step is the same whether or not the
// email has an account. Anything that goes wrong AFTER we know the account exists (Supabase can't
// make a code, Resend refuses the email) is therefore logged but never shown either: an error
// that only appears for real accounts would be the same leak. Only things that don't depend on
// the typed email show an error: a badly typed email, asking too often, or the feature not being
// set up at all. (Known limit: sending takes longer than refusing, so timing could still hint.)
export async function sendLoginCode(formData: FormData) {
  const email = normalizeOtpEmail(str(formData, "email"));
  if (!email) redirect(`/login?error=${LOGIN.enterEmail}`);

  // Budgets: this email, this visitor's IP, and the whole app's email cap. Checked BEFORE calling
  // anyone, so the answer can't depend on whether the account exists.
  const allowed = await takeAllBudgets([...otpSendBudgets(email, await visitorIp()), SHARED_BUDGETS.emailsSent]);
  if (!allowed) {
    await logSecurityEvent({ type: "auth.otp_rate_limited", email, details: { step: "send" } });
    redirect(`/login?error=${LOGIN.rateLimited}`);
  }

  // The admin client (service-role key) is needed to ask for a code and to look an account up;
  // the Resend key is needed to mail it. Missing either = the feature isn't set up. No budget is
  // wasted on it: this check is the same for every email.
  const admin = createAdminClient();
  const resendKey = process.env.RESEND_API_KEY;
  if (!admin || !resendKey) {
    await logSecurityEvent({ type: "external.failed", subject: "otp.not_configured" });
    redirect(`/login?error=${LOGIN.unavailable}`);
  }

  // Does the email have an account? `generateLink` below would CREATE one for an unknown email,
  // so ask first (migration 0019; callable only with the service-role key).
  const { data: exists, error: lookupError } = await admin.rpc("login_account_exists", { p_email: email });
  if (lookupError) {
    // The lookup itself failed (not "no"). Fail closed, and say so: this doesn't depend on the email.
    await logSecurityEvent({ type: "external.failed", subject: "supabase.otp_lookup", details: { code: lookupError.code ?? null } });
    redirect(`/login?error=${LOGIN.unavailable}`);
  }

  if (exists !== true) {
    // No account: send nothing, create nothing. Counted by the `otp_brute_force_*` alerts
    // (migration 0018), which is what makes probing for registered emails visible.
    await logSecurityEvent({ type: "auth.otp_failed", email, details: { step: "send", reason: "no_account" } });
  } else {
    // An existing account: have Supabase make a code WITHOUT emailing it (the admin API returns it
    // to us instead). Supabase keeps the code's hash and expiry, and checks it later in
    // verifyLoginCode. We email it ourselves; it is never stored or logged here.
    const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
    const code = data?.properties?.email_otp;
    if (error || !code) {
      await logSecurityEvent({ type: "external.failed", subject: "supabase.otp_generate", details: { code: error?.code ?? null } });
    } else {
      const sent = await sendLoginCodeEmail({ apiKey: resendKey, from: process.env.RESEND_FROM_EMAIL, to: email, code });
      if (sent.ok) {
        await logSecurityEvent({ type: "auth.otp_sent", email });
      } else {
        // Counted by the `outside_api_failures` alert (5 per service per hour, migration 0015).
        await logSecurityEvent({ type: "external.failed", subject: "resend", details: { reason: sent.reason } });
      }
    }
  }

  // Same next screen in every case: "if that email has an account, we sent a code".
  // httpOnly = JavaScript on the page can't read the cookie; sameSite "lax" = other sites can't
  // make the browser send it; "secure" = HTTPS only in production (local dev uses plain http).
  (await cookies()).set(OTP_EMAIL_COOKIE, email, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: OTP_EMAIL_COOKIE_PATH,
    maxAge: OTP_EMAIL_COOKIE_SECONDS,
  });
  redirect("/login/verify");
}

// Step 2: the visitor typed the code. Check it and, if it is right, sign them in.
export async function verifyLoginCode(formData: FormData) {
  // Which email are we checking? The one remembered from step 1. The cookie is user-controlled
  // data like any form field, so it is cleaned again. Nothing remembered (or it expired after
  // 10 minutes) = start over.
  const email = normalizeOtpEmail((await cookies()).get(OTP_EMAIL_COOKIE)?.value ?? "");
  if (!email) redirect("/login");

  // A malformed code can't be right, so don't spend a verify attempt (or Supabase's time) on it.
  const code = normalizeOtpCode(str(formData, "code"));
  if (!code) redirect(`/login/verify?error=${VERIFY.enterCode}`);

  // Guessing protection: a code has only a million values, so each email gets very few tries
  // (see otpVerifyBudgets). Supabase's own limit can't do this: it sees our server's one IP.
  if (!(await takeAllBudgets(otpVerifyBudgets(email, await visitorIp())))) {
    await logSecurityEvent({ type: "auth.otp_rate_limited", email, details: { step: "verify" } });
    redirect(`/login/verify?error=${VERIFY.rateLimited}`);
  }

  const supabase = await createClient();
  // type "email" = "this is the code from an email". On success this also sets the session
  // cookies (the server client does that for us).
  const { data, error } = await supabase.auth.verifyOtp({ email, token: code, type: "email" });
  if (error || !data.user) {
    await logSecurityEvent({ type: "auth.otp_failed", email, details: { step: "verify", code: error?.code ?? null } });
    redirect(`/login/verify?error=${VERIFY.failed}`);
  }

  // A code works once: forget the email, and log the sign-in like a password one (`method`
  // tells them apart).
  (await cookies()).delete({ name: OTP_EMAIL_COOKIE, path: OTP_EMAIL_COOKIE_PATH });
  await logSecurityEvent({ type: "auth.signin_succeeded", actorId: data.user.id, email, details: { method: "email_code" } });
  redirect("/");
}

// "Use a different email": forget the remembered email and go back to the login page.
export async function startOverLoginCode() {
  (await cookies()).delete({ name: OTP_EMAIL_COOKIE, path: OTP_EMAIL_COOKIE_PATH });
  redirect("/login");
}
