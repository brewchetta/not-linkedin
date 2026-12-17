import { signIn } from "../actions";
import { sendLoginCode } from "../otp-actions";
import AlbumCover from "../_components/AlbumCover";
import LoginHelp from "../_components/LoginHelp";
import Scoreboard from "../_components/Scoreboard";
import { contactErrorMessage, contactNoticeMessage } from "@/lib/contact";
import { firstParam } from "../happy-hour/shared";

// Login page. This is also the de facto front page: the proxy
// (src/lib/supabase/proxy.ts) redirects every signed-out visitor here, so it
// carries the welcome message and the album-cover artwork.
// It's a Server Component: it renders on the server, and the form below posts
// straight to the `signIn` Server Action, so no client-side JavaScript is needed.
// TEMPORARY (owner, Dec 16 2026): the megaphone "album cover" is hidden and the top-ten scoreboard sits
// in its place, beside the headline. To bring the cover back (the scoreboard then returns to its own
// full-width section below the hero), set this to true. The cover component is untouched.
const SHOW_ALBUM_COVER = false;

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  // In Next 16, `searchParams` is a Promise, so we `await` it. We use it to
  // read the `?error=...` message that signIn adds when a login fails.
  const { error, contact_error, contact_notice } = await searchParams;
  // The "Contact us" form (LoginHelp) redirects back here with a fixed code. Turn it into one of the fixed
  // sentences (null for anything unknown), so a crafted link can never make the page show its own text.
  const contactError = contactErrorMessage(firstParam(contact_error));
  const contactNotice = contactNoticeMessage(firstParam(contact_notice));
  return (
    // The pirate-ship intro (src/app/_components/ShipIntro.tsx) is switched OFF for now: the login
    // page shows straight away. The component and its tests are kept; to turn the intro back on,
    // import it and wrap everything below in <ShipIntro skipFirstPlay={Boolean(error || contact_error || contact_notice)}>...</ShipIntro>
    // (it plays once per tab session, never for reduced motion, never after a failed password or after the
    // contact form redirects back here).
    <>
      {/* Two columns on large screens (text + form on the left, the album cover on the right);
          a single column on phones. `items-start` keeps the left column at the top while the
          cover sits beside it. `gap-y` only matters when the columns stack. */}
      <section className={`grid gap-x-8 gap-y-14 py-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] lg:py-10 ${SHOW_ALBUM_COVER ? "items-center" : "items-start"}`}>
        {/* ---------- Left column: headline + login form (the text above the card is centred, like the card) ---------- */}
        <div>
          <p className="eyebrow mb-5 text-center text-emphasis">Vol. 1 / The worker-owned job network</p>

          {/* `w-min` makes this box exactly as wide as its widest unbreakable piece, which is the one-line headline, so the
              intro paragraph below wraps to the SAME width as the headline. */}
          <div className="mx-auto w-min">
          {/* The headline, all on ONE line (`whitespace-nowrap`): "Own the" and then "work." on a tilted red
              block (`.highlight-block`: ink on big red is 4.05:1, allowed only because the text is huge).
              Sizes use clamp(): never smaller than the first number, never bigger than the last, and
              scaling with the screen width in between. The size is smaller from `lg` up, where the headline
              shares the row with the top-ten list and its column is narrower. */}
          <h1 className="m-0 whitespace-nowrap text-center font-display text-[clamp(2.25rem,9vw,6.5rem)] leading-[1] lg:text-[clamp(2.5rem,5.2vw,6.5rem)]">
            Own the <span className="highlight-block px-[0.2em]">work.</span>
          </h1>

          {/* The intro, with a marker swipe (`.highlight`) behind the key phrase. */}
          <p className="mb-0 mt-10 text-center text-[19px] leading-[30px]">
            A job network that <span className="highlight">belongs to the people who do the work</span>. Anonymous
            company reviews. Skill-based matches. No feed.
          </p>
          </div>
          {/* One hand-written note (worker: Permanent Marker in red-ink). Decoration that repeats the
              intro, so screen readers skip it. */}
          <p aria-hidden="true" className="scribble tilt-sm mb-10 mt-3 text-center">no feed. we mean it.</p>

          {/* The login card: torn paper on the worker side, glass on the corporate side (`.card`). It is centred in its
              grid cell (`mx-auto`), and its buttons are only as wide as their labels. */}
          <div className="card mx-auto w-full max-w-4xl p-8 sm:p-10">
            <h2 className="mb-6 mt-0 text-4xl">Clock in</h2>

            {/* `role="alert"` makes screen readers announce the error right away. `.alert` is the
                side's error box (worker: red-ink block with paper text, 5.1:1). */}
            {error && (
              <p role="alert" className="alert mb-5">
                {error}
              </p>
            )}

            {/* `action={signIn}` hands the form to the Server Action: the browser sends the
                fields to the server, which checks the password with Supabase. */}
            <form action={signIn} className="space-y-5">
              <label className="eyebrow block">
                Email
                {/* `w-full` stretches the input to the card's width; the colors,
                    border and padding come from the base styles in globals.css. */}
                <input name="email" type="email" required autoComplete="email" className="mt-2 w-full text-base normal-case tracking-normal" />
              </label>
              <label className="eyebrow block">
                Password
                <input
                  name="password"
                  type="password"
                  required
                  autoComplete="current-password"
                  className="mt-2 w-full text-base normal-case tracking-normal"
                />
              </label>
              {/* The primary action (`.btn`: the tilted red-ink block on the worker side). */}
              <button type="submit" className="btn min-h-14 px-10 text-xl">
                Clock in
              </button>
            </form>

            {/* The alternative login: a one-time code by email. Only works for accounts that already
                exist (sendLoginCode never creates one), and the next page says the same thing whether
                or not the email has an account. The password form above is unchanged. */}
            <div className="mt-8 border-t-2 border-line pt-6">
              <h3 className="mb-1 mt-0 text-2xl">Or get a one-time code</h3>
              <p className="mb-4 mt-0 text-sm font-semibold text-muted">We&apos;ll email you a code instead of using your password.</p>
              <form action={sendLoginCode} className="space-y-4">
                <label className="eyebrow block">
                  Email
                  <input name="email" type="email" required autoComplete="email" className="mt-2 w-full text-base normal-case tracking-normal" />
                </label>
                {/* The quieter option: the secondary pill, so "Clock in" stays the loud one. */}
                <button type="submit" className="btn-secondary">
                  Email me a code
                </button>
              </form>
            </div>

            <p className="eyebrow mb-0 mt-6 text-fg-soft">
              No account?{" "}
              <a href="/signup" className="text-fg">
                Join the crew
              </a>
            </p>
          </div>
        </div>

        {/* ---------- Right column: the album cover, or (for now) the top-ten scoreboard ---------- */}
        {SHOW_ALBUM_COVER ? (
          // `order-first` shows the cover ABOVE the text on phones; `lg:order-last` moves it to the
          // right on desktops. The wrapper is tilted a little, with a red offset shadow and two strips
          // of masking tape holding it to the wall (`.tape` is decoration, so `aria-hidden` hides it
          // from screen readers).
          <div className="relative order-first mx-auto w-full max-w-sm tilt-right sm:max-w-md lg:order-last lg:max-w-none">
            <div aria-hidden className="tape -left-6 -top-3 z-10 h-8 w-28 -rotate-[24deg]" />
            <div aria-hidden className="tape -bottom-3 -right-6 z-10 h-8 w-28 -rotate-[20deg]" />
            <AlbumCover className="block h-auto w-full offset-shadow" />
          </div>
        ) : (
          // The scoreboard fills the column the cover used to have. On phones it comes after the text
          // (the grid stacks the columns), and `min-w-0` lets long company names shrink inside the column.
          <div className="min-w-0">
            <Scoreboard className="m-0" />
          </div>
        )}
      </section>

      {/* The scoreboard: the top 10 companies by company score. It reads only stored data and is cached
          for an hour (see Scoreboard.tsx), so it never scrapes anything. While the cover is hidden the
          scoreboard is drawn beside the headline instead (above), so it is not drawn twice. */}
      {SHOW_ALBUM_COVER && <Scoreboard />}

      {/* The slogan band: red-ink with paper text (5.1:1), slightly tilted. It holds the text twice and slides
          left by half its width (see `.animate-marquee` in globals.css), so it loops
          seamlessly. The second copy is aria-hidden so screen readers don't read it twice.
          `left-1/2 w-[110vw] -translate-x-1/2` makes it wider than the page column so the
          tilted ends never show. */}
      <div className="relative left-1/2 my-14 w-[110vw] -translate-x-1/2 tilt-sm overflow-hidden bg-accent text-on-accent">
        <div className="animate-marquee flex w-max whitespace-nowrap font-heading text-2xl uppercase leading-none tracking-wide sm:text-3xl">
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

      {/* Help at the very bottom: a short FAQ and a working contact-us form (messages go to the admin
          panel, see LoginHelp.tsx and src/app/contact-actions.ts). */}
      <LoginHelp error={contactError} notice={contactNotice} />
    </>
  );
}
