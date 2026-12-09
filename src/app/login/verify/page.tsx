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
      {/* The same bone-bordered black card with a hard yellow shadow as the login page. */}
      <div className="panel p-8">
        <p className="label-mono mb-3 text-acid">Step 2 of 2</p>
        <h1 className="mb-3 mt-0 text-5xl">Enter your code</h1>
        {/* Deliberately NOT "we sent a code to your email": we say the same thing whether or not
            the email has an account, so this page can't be used to find out who is registered. */}
        <p className="mb-6 text-base font-semibold text-muted">
          If {maskEmail(email)} has an account, we just emailed it a code of {OTP_CODE_LENGTH} digits. It expires in
          10 minutes and works once.
        </p>

        {/* `role="alert"` makes screen readers announce the error right away. */}
        {typeof error === "string" && (
          <p role="alert" className="alert-punk mb-5 text-sm">
            {error}
          </p>
        )}

        <form action={verifyLoginCode} className="space-y-5">
          <label className="label-mono block">
            Code
            {/* inputMode="numeric" opens the number pad on phones; autoComplete="one-time-code"
                lets phones offer the code from the message with one tap. */}
            <input
              name="code"
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={OTP_CODE_LENGTH + 2}
              className="mt-2 w-full text-center text-3xl tracking-[0.4em]"
            />
          </label>
          <button type="submit" className="btn-punk min-h-14 w-full text-2xl [--shadow:var(--color-signal)]">
            Log in
          </button>
        </form>

        {/* Its own tiny form so "different email" is a button that clears the cookie. */}
        <form action={startOverLoginCode} className="mt-4">
          <button type="submit" className="border-0 bg-transparent p-0 font-mono text-sm font-bold uppercase text-acid underline shadow-none">
            Use a different email
          </button>
        </form>
      </div>
    </section>
  );
}
