import { signUp } from "../actions";

// Sign-up page. Same form as before (it posts to the `signUp` Server Action); only the look
// changed: a big poster-style headline and a card, matching the login page.
export default async function SignupPage({ searchParams }: PageProps<"/signup">) {
  const { error } = await searchParams;

  // The text-field class repeated four times below, kept in one place. `normal-case` and
  // `tracking-normal` stop the mono label's capitals from leaking into what the person types.
  const field = "mt-2 w-full text-base normal-case tracking-normal";

  return (
    <section className="mx-auto max-w-xl py-6">
      <p className="eyebrow mb-4 text-emphasis">Side B / Members entrance</p>
      <h1 className="mb-8">Join the crew</h1>

      <div className="card p-8">
        {error && (
          <p role="alert" className="alert mb-6">
            {error}
          </p>
        )}
        <form action={signUp} className="space-y-6">
          {/* A fieldset + legend groups the two radio buttons for screen readers ("I am a… Person / Company"). */}
          <fieldset className="border-0 p-0">
            <legend className="eyebrow mb-3 px-0">I am a…</legend>
            <div className="flex flex-wrap gap-x-8 gap-y-2 text-lg font-semibold">
              <label className="flex items-center gap-2">
                <input type="radio" name="account_type" value="person" defaultChecked className="size-5" /> Person
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="account_type" value="company" className="size-5" /> Company
              </label>
            </div>
          </fieldset>
          <label className="eyebrow block">
            Name (your name or company name)
            <input name="display_name" required className={field} />
          </label>
          <label className="eyebrow block">
            Handle (used in your profile URL)
            <input name="handle" required pattern="[a-zA-Z0-9][a-zA-Z0-9\-]{1,38}" className={field} />
          </label>
          <label className="eyebrow block">
            Email
            <input name="email" type="email" required autoComplete="email" className={field} />
          </label>
          <label className="eyebrow block">
            Password
            <input name="password" type="password" minLength={8} required autoComplete="new-password" className={field} />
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
