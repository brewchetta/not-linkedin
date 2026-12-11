import { signIn } from "../actions";
import { sendLoginCode } from "../otp-actions";
import AlbumCover from "../_components/AlbumCover";
import ShipIntro from "../_components/ShipIntro";
import Scoreboard from "../_components/Scoreboard";

// Login page. This is also the de facto front page: the proxy
// (src/lib/supabase/proxy.ts) redirects every signed-out visitor here, so it
// carries the welcome message and the album-cover artwork.
// It's a Server Component: it renders on the server, and the form below posts
// straight to the `signIn` Server Action, so no client-side JavaScript is needed.
export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  // In Next 16, `searchParams` is a Promise, so we `await` it. We use it to
  // read the `?error=...` message that signIn adds when a login fails.
  const { error } = await searchParams;
  return (
    // ShipIntro plays the full-screen pirate-ship intro and then fades into everything inside it
    // (the login page). It skips itself when the page was reloaded with an error (a failed
    // password), so the visitor goes straight back to the form.
    <ShipIntro skipFirstPlay={Boolean(error)}>
      {/* Two columns on large screens (text + form on the left, the album cover on the right);
          a single column on phones. `items-start` keeps the left column at the top while the
          cover sits beside it. `gap-y` only matters when the columns stack. */}
      <section className="grid items-center gap-x-16 gap-y-14 py-6 lg:grid-cols-2 lg:py-10">
        {/* ---------- Left column: headline + login form ---------- */}
        <div>
          <p className="label-mono mb-5 text-acid">Vol. 1 / The worker-owned job network</p>

          {/* The headline. Two lines: "Own the" in bone, then "work." on a tilted yellow block
              (display: inline-block lets the block be rotated, and the ink text on yellow
              keeps good contrast). Sizes use clamp(): never smaller than the first number,
              never bigger than the last, and scaling with the screen width in between. */}
          <h1 className="m-0 font-display leading-[0.88]">
            <span className="block text-[clamp(3.5rem,10vw,7.5rem)]">Own the</span>
            <span className="mt-1 inline-block -rotate-2 bg-acid px-3 text-[clamp(4.5rem,13vw,9.5rem)] leading-[0.95] text-ink">
              work.
            </span>
          </h1>

          <p className="mt-10 mb-10 max-w-lg text-xl font-semibold leading-snug text-muted">
            A job network that belongs to the people who do the work. Anonymous company reviews. Skill-based
            matches. No feed.
          </p>

          {/* The login "card": a bone-bordered black panel with a hard yellow shadow. */}
          <div className="max-w-md border-4 border-bone bg-ink p-8 shadow-[10px_10px_0_var(--color-acid)]">
            <h2 className="mb-6 mt-0 text-4xl">Log in</h2>

            {/* `role="alert"` makes screen readers announce the error right away. Red block with
                ink text: red-on-black is fine for big text, but ink-on-red also passes for small text. */}
            {error && (
              <p role="alert" className="mb-5 border-4 border-ink bg-signal px-4 py-3 text-sm font-bold text-ink">
                {error}
              </p>
            )}

            {/* `action={signIn}` hands the form to the Server Action: the browser sends the
                fields to the server, which checks the password with Supabase. */}
            <form action={signIn} className="space-y-5">
              <label className="label-mono block">
                Email
                {/* `w-full` stretches the input to the card's width; the colors,
                    border and padding come from the base styles in globals.css. */}
                <input name="email" type="email" required autoComplete="email" className="mt-2 w-full text-base normal-case tracking-normal" />
              </label>
              <label className="label-mono block">
                Password
                <input
                  name="password"
                  type="password"
                  required
                  autoComplete="current-password"
                  className="mt-2 w-full text-base normal-case tracking-normal"
                />
              </label>
              {/* The primary action: yellow block, red hard shadow, presses in on hover. */}
              <button type="submit" className="btn-punk w-full min-h-14 text-2xl [--shadow:var(--color-signal)]">
                Log in
              </button>
            </form>

            {/* The alternative login: a one-time code by email. Only works for accounts that already
                exist (sendLoginCode never creates one), and the next page says the same thing whether
                or not the email has an account. The password form above is unchanged. */}
            <div className="mt-8 border-t-4 border-bone pt-6">
              <h3 className="mb-1 mt-0 text-2xl">Or get a one-time code</h3>
              <p className="mb-4 mt-0 text-sm font-semibold text-muted">We&apos;ll email you a code instead of using your password.</p>
              <form action={sendLoginCode} className="space-y-4">
                <label className="label-mono block">
                  Email
                  <input name="email" type="email" required autoComplete="email" className="mt-2 w-full text-base normal-case tracking-normal" />
                </label>
                {/* The quiet option: an outlined (ghost) button, so "Log in" stays the loud one. */}
                <button type="submit" className="btn-punk btn-ghost w-full min-h-12 text-xl [--shadow:var(--color-acid)]">
                  Email me a code
                </button>
              </form>
            </div>

            <p className="mb-0 mt-6 font-mono text-sm font-bold uppercase tracking-wide text-muted">
              No account?{" "}
              <a href="/signup" className="text-acid">
                Join the crew
              </a>
            </p>
          </div>
        </div>

        {/* ---------- Right column: the album cover ---------- */}
        {/* `order-first` shows the cover ABOVE the text on phones; `lg:order-last` moves it to the
            right on desktops. The wrapper is tilted a couple of degrees, with a bone border, a hard
            yellow shadow and two strips of "tape" holding it to the wall (the tape is decoration,
            so `aria-hidden` hides it from screen readers). */}
        <div className="relative order-first mx-auto w-full max-w-sm rotate-2 sm:max-w-md lg:order-last lg:max-w-none">
          <div aria-hidden className="absolute -left-8 -top-5 z-10 h-11 w-36 -rotate-[32deg] bg-acid/90" />
          <div aria-hidden className="absolute -bottom-3 -right-10 z-10 h-11 w-36 -rotate-[28deg] bg-bone/90" />
          <AlbumCover className="block h-auto w-full border-[5px] border-bone shadow-[20px_20px_0_var(--color-acid)]" />
        </div>
      </section>

      {/* The scoreboard: the top 10 companies by company score. It is inside ShipIntro, so it stays
          hidden (and inert) while the intro plays and fades in with the rest of the page. It reads
          only stored data and is cached for an hour (see Scoreboard.tsx), so it never scrapes anything. */}
      <Scoreboard />

      {/* A banner strip across the page, slightly tilted. It holds the text twice and slides
          left by half its width (see `.animate-marquee` in globals.css), so it loops
          seamlessly. The second copy is aria-hidden so screen readers don't read it twice.
          `left-1/2 w-[110vw] -translate-x-1/2` makes it wider than the page column so the
          tilted ends never show. */}
      <div className="relative left-1/2 my-14 w-[110vw] -translate-x-1/2 -rotate-1 overflow-hidden border-y-4 border-ink bg-signal">
        <div className="animate-marquee flex w-max whitespace-nowrap font-display text-4xl uppercase leading-none text-ink">
          <span className="py-3.5">
            Worker-owned /// No feed /// Real reviews /// Skill matches /// Nobody here is the product ///
            Worker-owned /// No feed /// Real reviews /// Skill matches /// Nobody here is the product ///&nbsp;
          </span>
          <span aria-hidden className="py-3.5">
            Worker-owned /// No feed /// Real reviews /// Skill matches /// Nobody here is the product ///
            Worker-owned /// No feed /// Real reviews /// Skill matches /// Nobody here is the product ///&nbsp;
          </span>
        </div>
      </div>
    </ShipIntro>
  );
}
