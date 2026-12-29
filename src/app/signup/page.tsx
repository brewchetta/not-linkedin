import { signUp } from "../actions";
import { signupErrorMessage } from "@/lib/auth-messages";
import ShowToast from "../_components/ShowToast";
import { feeLabel } from "@/lib/signup-fee";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Create an account" };

// Sign-up page. Same form as before (it posts to the `signUp` Server Action); only the look
// changed: a big poster-style headline and a card, matching the login page.
export default async function SignupPage({ searchParams }: PageProps<"/signup">) {
  // `error` is a short CODE from signUp, turned into a sentence only through the fixed table in
  // src/lib/auth-messages.ts (null for anything unknown, so a crafted link shows nothing).
  const { error } = await searchParams;
  const signupError = signupErrorMessage(error);

  // The text-field class repeated four times below, kept in one place. `normal-case` and
  // `tracking-normal` stop the mono label's capitals from leaking into what the person types.
  const field = "mt-2 w-full text-base normal-case tracking-normal";

  return (
    <section className="mx-auto max-w-xl py-6">
      <p className="eyebrow mb-4 text-emphasis">Side B / Members entrance</p>
      <h1 className="mb-8">Join the crew</h1>

      <div className="card p-8">
        {/* A refused sign-up pops up as an error toast (Toaster.tsx), then the code leaves the address. */}
        <ShowToast kind="error" text={signupError} clear={["error"]} />
        <form action={signUp} className="space-y-6">
          {/* Every field below is required, so one sentence says so up front (WCAG 3.3.2 Labels or Instructions). */}
          <p className="m-0 text-lg">All fields are required.</p>
          {/* A fieldset + legend groups the two radio buttons for screen readers ("I am a… Person / Company"). */}
          <fieldset className="border-0 p-0">
            <legend className="eyebrow mb-3 px-0">I am a…</legend>
            <div className="flex flex-wrap gap-x-8 gap-y-2 text-lg font-semibold">
              <label className="flex items-center gap-2">
                <input type="radio" name="account_type" value="person" defaultChecked className="size-5" /> Person
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="account_type" value="company" className="size-5" aria-describedby="company-fee-hint" /> Company
              </label>
            </div>
            {/* Said BEFORE the form is sent, so no company is surprised by the payment step (migration 0068). Tied to the
                Company radio with aria-describedby so a screen reader reads it when that option is focused. */}
            <p id="company-fee-hint" className="mt-2 mb-0 text-sm text-fg-soft">
              Company accounts pay a one-time {feeLabel()} signup fee through Stripe (sandbox: no real money is charged).
            </p>
          </fieldset>
          <label className="eyebrow block">
            Name (your name or company name)
            <input name="display_name" required autoComplete="name" className={field} />
          </label>
          <label className="eyebrow block">
            Handle (used in your profile URL)
            {/* The rules are written out and tied to the field with aria-describedby: the `pattern` alone only gets the
                browser's vague "match the requested format" message (WCAG 3.3.2, 3.3.3). `title` is what that message
                quotes. `autoComplete="nickname"` is the closest standard token (1.3.5) and keeps password managers from
                mistaking the handle for the sign-in username. */}
            <input name="handle" required pattern="[a-zA-Z0-9][a-zA-Z0-9\-]{1,38}" title="2 to 39 letters, digits or hyphens, starting with a letter or digit" autoComplete="nickname" aria-describedby="handle-hint" className={field} />
            <span id="handle-hint" className="mt-1 block text-sm normal-case tracking-normal text-fg-soft">
              2 to 39 letters, digits or hyphens, starting with a letter or digit.
            </span>
          </label>
          <label className="eyebrow block">
            Email
            <input name="email" type="email" required autoComplete="email" className={field} />
          </label>
          <label className="eyebrow block">
            Password
            <input name="password" type="password" minLength={8} required autoComplete="new-password" aria-describedby="password-hint" className={field} />
            <span id="password-hint" className="mt-1 block text-sm normal-case tracking-normal text-fg-soft">
              At least 8 characters.
            </span>
          </label>
          <button type="submit" className="btn min-h-14 w-full text-2xl">
            Create account
          </button>
        </form>
      </div>

      <p className="mt-8 font-mono text-sm font-bold uppercase tracking-wide text-muted">
        Have an account?{" "}
        <a href="/login" className="text-emphasis">
          Clock in
        </a>
      </p>
    </section>
  );
}
