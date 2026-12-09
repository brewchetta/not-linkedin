import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { startOverLoginCode, verifyLoginCode } from "../../otp-actions";
import { OTP_CODE_LENGTH, OTP_EMAIL_COOKIE, maskEmail, normalizeOtpEmail } from "@/lib/otp";

// Step 2 of "Email me a code": the visitor types the code from the email.
//
// It is public (signed-out visitors need it): listed in PUBLIC_PATHS in src/lib/supabase/proxy.ts.
// Like the login page it is a Server Component whose forms post straight to Server Actions, so it
// needs no client-side JavaScript.
//
// Which email is being checked comes from the `otp_email` cookie set by sendLoginCode, not from
// the URL (personal data must not be in query strings). No cookie, or an expired one = nothing to
// verify, so we send the visitor back to the login page to start again.
export default async function LoginVerifyPage({ searchParams }: PageProps<"/login/verify">) {
  // `error` is added by verifyLoginCode when the code is malformed, wrong, expired or refused.
  const { error } = await searchParams;

  // Re-validate the cookie: it is user-controlled data.
  const email = normalizeOtpEmail((await cookies()).get(OTP_EMAIL_COOKIE)?.value ?? "");
  if (!email) redirect("/login");

  return (
    <section className="mx-auto max-w-md py-12">
      <div className="rounded-3xl border border-white/10 bg-white/5 p-8 shadow-2xl shadow-electric/20 backdrop-blur">
        <h1 className="mb-2 mt-0 text-3xl font-extrabold">Enter your code</h1>
        {/* Deliberately NOT "we sent a code to your email": we say the same thing whether or not
            the email has an account, so this page can't be used to find out who is registered. */}
        <p className="mb-6 text-sm text-white/70">
          If {maskEmail(email)} has an account, we just emailed it a code of {OTP_CODE_LENGTH} digits. It expires in
          10 minutes and works once.
        </p>

        {/* `role="alert"` makes screen readers announce the error right away. */}
        {typeof error === "string" && (
          <p role="alert" className="mb-5 rounded-xl border border-red-400/40 bg-red-500/10 px-4 py-3 text-sm font-medium text-red-200">
            {error}
          </p>
        )}

        <form action={verifyLoginCode} className="space-y-5">
          <label className="block text-sm font-semibold text-white/80">
            Code
            {/* inputMode="numeric" opens the number pad on phones; autoComplete="one-time-code"
                lets phones offer the code from the message with one tap. */}
            <input
              name="code"
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={OTP_CODE_LENGTH + 2}
              className="mt-2 w-full tracking-widest"
            />
          </label>
          <button
            type="submit"
            className="w-full rounded-full bg-lime-pop py-3.5 text-base font-extrabold text-ink transition hover:-translate-y-0.5 hover:bg-white"
          >
            Log in
          </button>
        </form>

        {/* Its own tiny form so "different email" is a button that clears the cookie. */}
        <form action={startOverLoginCode} className="mt-4">
          <button type="submit" className="bg-transparent p-0 text-sm font-bold text-cyan-glow underline">
            Use a different email
          </button>
        </form>
      </div>
    </section>
  );
}
