import Image from "next/image";
import { signIn } from "../actions";
import { sendLoginCode } from "../otp-actions";

// Login page. This is also the de facto front page: the proxy
// (src/lib/supabase/proxy.ts) redirects every signed-out visitor here, so it
// carries the welcome message and the globe artwork.
// It's a Server Component: it renders on the server, and the form below posts
// straight to the `signIn` Server Action, so no client-side JavaScript is needed.
export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  // In Next 16, `searchParams` is a Promise, so we `await` it. We use it to
  // read the `?error=...` message that signIn adds when a login fails.
  const { error } = await searchParams;
  return (
    // Two columns on large screens (text + form on the left, globe on the right);
    // a single column on phones. `items-center` vertically centers both sides.
    <section className="grid items-center gap-12 py-6 lg:grid-cols-2 lg:gap-8 lg:py-12">
      {/* ---------- Left column: welcome message + login form ---------- */}
      <div className="order-2 lg:order-1">
        {/* Huge, heavy headline. `clamp`-style sizing: text-5xl on phones, text-7xl on desktops.
            The gradient text trick: paint a gradient as the background, then clip it
            to the letters (`bg-clip-text`) and make the letter color transparent. */}
        <h1 className="mb-6 text-5xl leading-[0.95] font-black tracking-tight sm:text-6xl lg:text-7xl">
          Welcome to{" "}
          <span className="bg-gradient-to-r from-cyan-glow via-white to-lime-pop bg-clip-text text-transparent">
            NotLinkedIn
          </span>
        </h1>

        {/* The welcome blurb. Together with the headline above it reads:
            "Welcome to NotLinkedIn, where you can find networking opportunities
            for multiple industries across the world." */}
        <p className="mb-10 max-w-xl text-xl leading-relaxed text-white/75 sm:text-2xl">
          Where you can find networking opportunities for multiple industries across the world.
        </p>

        {/* The login "card": a translucent panel with a soft border. `backdrop-blur`
            blurs whatever is behind it, a popular modern "frosted glass" look. */}
        <div className="max-w-md rounded-3xl border border-white/10 bg-white/5 p-8 shadow-2xl shadow-electric/20 backdrop-blur">
          <h2 className="mb-6 mt-0 text-2xl font-extrabold">Log in</h2>

          {/* `role="alert"` makes screen readers announce the error right away. */}
          {error && (
            <p role="alert" className="mb-5 rounded-xl border border-red-400/40 bg-red-500/10 px-4 py-3 text-sm font-medium text-red-200">
              {error}
            </p>
          )}

          {/* `action={signIn}` hands the form to the Server Action: the browser sends the
              fields to the server, which checks the password with Supabase. */}
          <form action={signIn} className="space-y-5">
            <label className="block text-sm font-semibold text-white/80">
              Email
              {/* `w-full` stretches the input to the card's width; the colors,
                  border and padding come from the base styles in globals.css. */}
              <input name="email" type="email" required autoComplete="email" className="mt-2 w-full" />
            </label>
            <label className="block text-sm font-semibold text-white/80">
              Password
              <input name="password" type="password" required autoComplete="current-password" className="mt-2 w-full" />
            </label>
            {/* The primary action: big, bright, and it lifts slightly on hover. */}
            <button
              type="submit"
              className="w-full rounded-full bg-lime-pop py-3.5 text-base font-extrabold text-ink transition hover:-translate-y-0.5 hover:bg-white"
            >
              Log in
            </button>
          </form>

          {/* The alternative login: a one-time code by email. Only works for accounts that already
              exist (sendLoginCode never creates one) and the next page says the same thing whether
              or not the email has an account. The password form above is unchanged. */}
          <div className="mt-8 border-t border-white/10 pt-6">
            <h3 className="mb-1 mt-0 text-lg font-extrabold">Or get a one-time code</h3>
            <p className="mb-4 mt-0 text-sm text-white/70">We&apos;ll email you a code instead of using your password.</p>
            <form action={sendLoginCode} className="space-y-4">
              <label className="block text-sm font-semibold text-white/80">
                Email
                <input name="email" type="email" required autoComplete="email" className="mt-2 w-full" />
              </label>
              <button
                type="submit"
                className="w-full rounded-full border border-white/30 py-3 text-base font-extrabold text-white transition hover:-translate-y-0.5 hover:border-lime-pop hover:text-lime-pop"
              >
                Email me a code
              </button>
            </form>
          </div>

          <p className="mb-0 mt-6 text-sm text-white/70">
            No account?{" "}
            <a href="/signup" className="font-bold">
              Sign up
            </a>
          </p>
        </div>
      </div>

      {/* ---------- Right column: the world globe ---------- */}
      {/* `order-1` shows the globe ABOVE the text on phones; `lg:order-2` moves it to
          the right on desktops. `aria-hidden` on the decoration tells screen readers
          to skip the glow and ring (the <Image> below has its own alt text). */}
      <div className="relative order-1 mx-auto w-full max-w-xs sm:max-w-sm lg:order-2 lg:max-w-none">
        {/* Soft colored glow behind the globe: a blurred circle in our accent colors. */}
        <div aria-hidden className="absolute inset-[8%] rounded-full bg-electric/50 blur-3xl" />
        <div aria-hidden className="absolute inset-[22%] rounded-full bg-cyan-glow/20 blur-3xl" />

        {/* A dashed "orbit" ring that slowly spins (animate-orbit is defined in
            globals.css). The small lime dot on its edge rides around with it. */}
        <div aria-hidden className="animate-orbit absolute -inset-[2%] rounded-full border border-dashed border-cyan-glow/30">
          <span className="absolute left-1/2 top-0 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-lime-pop shadow-[0_0_20px_4px_var(--color-lime-pop)]" />
        </div>

        {/* The globe itself (public/world-globe.svg, a dot-matrix world map with
            connecting arcs). `animate-float` bobs it gently up and down.
            `priority` loads it immediately since it's the main visual on the page.
            `unoptimized` serves the SVG as-is: SVGs are already vector, so Next's
            image optimizer has nothing to improve (and it refuses SVGs by default). */}
        <Image
          src="/world-globe.svg"
          alt="A glowing world globe with connections linking cities across the continents"
          width={600}
          height={600}
          priority
          unoptimized
          className="animate-float relative w-full drop-shadow-[0_0_60px_rgba(79,70,229,0.55)]"
        />
      </div>
    </section>
  );
}
