"use server";

// Server Actions for "Email me a code" (email one-time-password) sign-in, in their own file like
// screening-actions.ts because actions.ts is already long.
//
//   sendLoginCode   -> emails a 6-digit code, if the email has an account
//   verifyLoginCode -> checks the code and signs the visitor in
//   startOverLoginCode -> forgets the email so the visitor can type a different one
//
// Supabase Auth generates, emails and checks the codes (its built-in email OTP), so this app never
// handles a code except to pass what the visitor typed straight to Supabase. Password login
// (signIn in actions.ts) stays exactly as it was; this is an ALTERNATIVE way in, and only for
// accounts that already exist.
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
import { takeAllBudgets } from "@/lib/api-budget";
import { SHARED_BUDGETS } from "@/lib/api-limits";
import { clientIp, otpSendBudgets, otpVerifyBudgets } from "@/lib/login-limits";
import {
  OTP_EMAIL_COOKIE,
  OTP_EMAIL_COOKIE_PATH,
  OTP_EMAIL_COOKIE_SECONDS,
  normalizeOtpCode,
  normalizeOtpEmail,
} from "@/lib/otp";
import { logSecurityEvent } from "@/lib/security-events";

// Same wording as the password login (actions.ts): says nothing about who has an account.
const TOO_MANY_ATTEMPTS = "Too many attempts. Please wait a few minutes and try again.";
// Shown for EVERY failed code, whatever the reason (wrong, expired, no such account...): a more
// specific message would tell a guesser which emails are registered.
const CODE_DIDNT_WORK = "That code didn't work. It may be wrong or expired. Request a new one and try again.";
const ENTER_CODE = "Enter the 6-digit code from the email.";
const ENTER_EMAIL = "Enter a valid email address.";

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
// email has an account, and Supabase's answer (it refuses an unknown email because we pass
// `shouldCreateUser: false`) is logged but never shown. Only a badly typed email, or a refusal
// for asking too often (both depend on the request, not on who has an account), shows an error.
// (Known limit: sending an email takes slightly longer than refusing, so timing could still hint.)
export async function sendLoginCode(formData: FormData) {
  const email = normalizeOtpEmail(str(formData, "email"));
  if (!email) redirect(`/login?error=${encodeURIComponent(ENTER_EMAIL)}`);

  // Budgets: this email, this visitor's IP, and the whole app's email cap. Checked BEFORE calling
  // Supabase, so the answer can't depend on whether the account exists.
  const allowed = await takeAllBudgets([...otpSendBudgets(email, await visitorIp()), SHARED_BUDGETS.emailsSent]);
  if (!allowed) {
    await logSecurityEvent({ type: "auth.otp_rate_limited", email, details: { step: "send" } });
    redirect(`/login?error=${encodeURIComponent(TOO_MANY_ATTEMPTS)}`);
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithOtp({
    email,
    // false = never create an account from this form. Only an existing user gets a code. (Without
    // it Supabase would create a brand-new account for any email typed here.)
    options: { shouldCreateUser: false },
  });
  if (error) {
    // Counted by the `otp_brute_force_*` alerts (migration 0018). An unknown email ends up here
    // too, which is what makes probing for registered emails visible.
    await logSecurityEvent({ type: "auth.otp_failed", email, details: { step: "send", code: error.code ?? null } });
  } else {
    await logSecurityEvent({ type: "auth.otp_sent", email });
  }

  // Same next screen either way: "if that email has an account, we sent a code".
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
  if (!code) redirect(`/login/verify?error=${encodeURIComponent(ENTER_CODE)}`);

  // Guessing protection: a code has only a million values, so each email gets very few tries
  // (see otpVerifyBudgets). Supabase's own limit can't do this: it sees our server's one IP.
  if (!(await takeAllBudgets(otpVerifyBudgets(email, await visitorIp())))) {
    await logSecurityEvent({ type: "auth.otp_rate_limited", email, details: { step: "verify" } });
    redirect(`/login/verify?error=${encodeURIComponent(TOO_MANY_ATTEMPTS)}`);
  }

  const supabase = await createClient();
  // type "email" = "this is the code from an email". On success this also sets the session
  // cookies (the server client does that for us).
  const { data, error } = await supabase.auth.verifyOtp({ email, token: code, type: "email" });
  if (error || !data.user) {
    await logSecurityEvent({ type: "auth.otp_failed", email, details: { step: "verify", code: error?.code ?? null } });
    redirect(`/login/verify?error=${encodeURIComponent(CODE_DIDNT_WORK)}`);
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
