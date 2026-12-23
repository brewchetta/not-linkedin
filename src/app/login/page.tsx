import { signIn } from "../actions";
import LoginHero from "./LoginHero";
import { sendLoginCode } from "../otp-actions";
import AlbumCover from "../_components/AlbumCover";
import LoginHelp from "../_components/LoginHelp";
import Scoreboard from "../_components/Scoreboard";
import { contactErrorMessage, contactNoticeMessage } from "@/lib/contact";
import { firstParam } from "../happy-hour/shared";
import { loginErrorMessage } from "@/lib/auth-messages";
import ShowToast from "../_components/ShowToast";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Sign in" };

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
  // read the `?error=<code>` that signIn / sendLoginCode add when a login fails. The code is looked up in the
  // fixed table in src/lib/auth-messages.ts (null for anything unknown) and shown as a toast.
  const { error, contact_error, contact_notice } = await searchParams;
  const loginError = loginErrorMessage(firstParam(error));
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
      {/* ---------- The hero: everything BEFORE the Clock in form, one screen tall ----------
          `.login-hero` (globals.css) makes it as tall as the visible screen under the nav bar, so a visitor first
          sees only the welcome. The headline block is centred in the free space (`my-auto`) and the scroll cue
          sits at the bottom. */}
      {/* After a failed sign-in or a contact-form redirect the visitor needs to SEE the message, which is
          in the card below. So then the hero is not stretched to a full screen (`login-hero-short`). */}
      <LoginHero className={`login-hero${error || contact_error || contact_notice ? " login-hero-short" : ""}`}>
        <div className="my-auto">
          <p className="eyebrow mb-3 text-center text-emphasis sm:mb-5">Vol. 1 / The worker-owned job network</p>

          {/* `w-min` makes this box exactly as wide as its widest unbreakable piece, which is the one-line headline, so the
              intro paragraph below wraps to the SAME width as the headline. */}
          <div className="mx-auto w-min">
          {/* The headline, all on ONE line (`whitespace-nowrap`): "Own the" and then "work." on a tilted red
              block (`.highlight-block`: ink on big red is 4.05:1, allowed only because the text is huge).
              Sizes use clamp(): never smaller than the first number, never bigger than the last, and
              scaling with the screen width in between. */}
          <h1 className="m-0 whitespace-nowrap text-center font-display text-[clamp(2.25rem,9vw,6.5rem)] leading-[1]">
            Own the <span className="highlight-block px-[0.2em]">work.</span>
          </h1>

          {/* The intro, with a marker swipe (`.highlight`) behind the key phrase. */}
          <p className="mb-0 mt-6 text-center text-[19px] leading-[30px] sm:mt-10">
            A job network that <span className="highlight">belongs to the people who do the work</span>. Anonymous
            company reviews. Skill-based matches. No feed.
          </p>
          </div>
          {/* One hand-written note (worker: Permanent Marker in red-ink). Decoration that repeats the
              intro, so screen readers skip it. */}
          <p aria-hidden="true" className="scribble tilt-sm mb-4 mt-3 text-center sm:mb-10">no feed. we mean it.</p>
        </div>
        {/* The scroll cue: a plain link to the form's section (`#clock-in`), so it works without JavaScript and
            keyboard users can use it. The smooth scrolling is CSS (`html:has(.login-hero)` in globals.css) and
            is switched off for people who ask for reduced motion. The arrow is decoration, hidden from
            screen readers; the words are the link's name. */}
        <a href="#clock-in" className="scroll-cue">
          <span className="eyebrow">Clock in</span>
          <svg aria-hidden="true" className="scroll-cue-arrow" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="square">
            <path d="M4 8 L12 17 L20 8" />
          </svg>
        </a>
      </LoginHero>

      {/* Two columns on large screens (the login card on the left, the top-ten list on the right);
          a single column on phones. `items-start` keeps the card at the top while the list sits beside
          it. `gap-y` only matters when the columns stack. `scroll-mt-0` (no scroll margin) and no top padding
          below `lg` make the cue scroll the section's top edge exactly to the top of the screen, so none of the
          hero (or the cue itself) peeks out above it. */}
      <section id="clock-in" className={`grid scroll-mt-0 gap-x-8 gap-y-14 py-0 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] lg:py-10 ${SHOW_ALBUM_COVER ? "items-center" : "items-start"}`}>
        {/* ---------- Left column: the login form ----------
            Below `lg` (when the columns stack) this column is exactly one screen tall (`min-h-svh`, owner Dec 18
            2026) with the card centred in it, so the form fills the screen the cue scrolls to; the top-ten
            list follows underneath. From `lg` up it is just the card, beside the list. */}
        <div className="flex min-h-svh flex-col justify-center py-6 lg:block lg:min-h-0 lg:py-0">
          {/* The login card: torn paper on the worker side, glass on the corporate side (`.card`). It is centred in its
              grid cell (`mx-auto`), and its buttons are only as wide as their labels.
              On phones the whole card must fit on ONE screen (owner, Dec 18 2026), so the padding, heading,
              gaps and button are smaller below `sm` (640px); the unprefixed classes are the phone sizes and
              the `sm:` ones are the original sizes. */}
          <div className="card mx-auto w-full max-w-4xl p-5 sm:p-10">
            <h2 className="mb-3 mt-0 text-3xl sm:mb-6 sm:text-4xl">Clock in</h2>

            {/* A failed sign-in pops up as an error toast (role="alert", see Toaster.tsx), and the code is then
                removed from the address. Only the looked-up sentence is passed on, never text from the URL. */}
            <ShowToast kind="error" text={loginError} clear={["error"]} />

            {/* `action={signIn}` hands the form to the Server Action: the browser sends the
                fields to the server, which checks the password with Supabase. */}
            <form action={signIn} className="space-y-3 sm:space-y-5">
              <label className="eyebrow block">
                Email
                {/* `w-full` stretches the input to the card's width; the colors,
                    border and padding come from the base styles in globals.css. */}
                <input name="email" type="email" required autoComplete="email" className="mt-1 w-full text-base normal-case tracking-normal sm:mt-2" />
              </label>
              <label className="eyebrow block">
                Password
                <input
                  name="password"
                  type="password"
                  required
                  autoComplete="current-password"
                  className="mt-1 w-full text-base normal-case tracking-normal sm:mt-2"
                />
              </label>
              {/* The primary action (`.btn`: the tilted red-ink block on the worker side). */}
              <button type="submit" className="btn min-h-12 px-10 text-lg sm:min-h-14 sm:text-xl">
                Clock in
              </button>
            </form>

            {/* The alternative login: a one-time code by email. Only works for accounts that already
                exist (sendLoginCode never creates one), and the next page says the same thing whether
                or not the email has an account. The password form above is unchanged. */}
            <div className="mt-5 border-t-2 border-line pt-4 sm:mt-8 sm:pt-6">
              <h3 className="mb-1 mt-0 text-xl sm:text-2xl">Or get a one-time code</h3>
              <p className="mb-2 mt-0 text-sm font-semibold text-muted sm:mb-4">We&apos;ll email you a code instead of using your password.</p>
              <form action={sendLoginCode} className="space-y-3 sm:space-y-4">
                <label className="eyebrow block">
                  Email
                  <input name="email" type="email" required autoComplete="email" className="mt-1 w-full text-base normal-case tracking-normal sm:mt-2" />
                </label>
                {/* The quieter option: the secondary pill, so "Clock in" stays the loud one. */}
                <button type="submit" className="btn-secondary">
                  Email me a code
                </button>
              </form>
            </div>

            <p className="eyebrow mb-0 mt-4 text-fg-soft sm:mt-6">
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
