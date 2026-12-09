import { signUp } from "../actions";

// Sign-up page. Same form as before (it posts to the `signUp` Server Action); only the look
// changed: a big poster-style headline and a bone-bordered card, matching the login page.
export default async function SignupPage({ searchParams }: PageProps<"/signup">) {
  const { error } = await searchParams;

  // The text-field class repeated four times below, kept in one place. `normal-case` and
  // `tracking-normal` stop the mono label's capitals from leaking into what the person types.
  const field = "mt-2 w-full text-base normal-case tracking-normal";

  return (
    <section className="mx-auto max-w-xl py-6">
      <p className="label-mono mb-4 text-acid">Side B / Members entrance</p>
      <h1 className="mb-8">Join the crew</h1>

      <div className="border-4 border-bone bg-ink p-8 shadow-[10px_10px_0_var(--color-signal)]">
        {error && (
          <p role="alert" className="mb-6 border-4 border-ink bg-signal px-4 py-3 text-sm font-bold text-ink">
            {error}
          </p>
        )}
        <form action={signUp} className="space-y-6">
          {/* A fieldset + legend groups the two radio buttons for screen readers ("I am a… Person / Company"). */}
          <fieldset className="border-0 p-0">
            <legend className="label-mono mb-3 px-0">I am a…</legend>
            <div className="flex flex-wrap gap-x-8 gap-y-2 text-lg font-semibold">
              <label className="flex items-center gap-2">
                <input type="radio" name="account_type" value="person" defaultChecked className="size-5" /> Person
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="account_type" value="company" className="size-5" /> Company
              </label>
            </div>
          </fieldset>
          <label className="label-mono block">
            Name (your name or company name)
            <input name="display_name" required className={field} />
          </label>
          <label className="label-mono block">
            Handle (used in your profile URL)
            <input name="handle" required pattern="[a-zA-Z0-9][a-zA-Z0-9\-]{1,38}" className={field} />
          </label>
          <label className="label-mono block">
            Email
            <input name="email" type="email" required autoComplete="email" className={field} />
          </label>
          <label className="label-mono block">
            Password
            <input name="password" type="password" minLength={8} required autoComplete="new-password" className={field} />
          </label>
          <button type="submit" className="btn-punk min-h-14 w-full text-2xl [--shadow:var(--color-signal)]">
            Create account
          </button>
        </form>
      </div>

      <p className="mt-8 font-mono text-sm font-bold uppercase tracking-wide text-muted">
        Have an account?{" "}
        <a href="/login" className="text-acid">
          Log in
        </a>
      </p>
    </section>
  );
}
