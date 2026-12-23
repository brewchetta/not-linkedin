import type { NextConfig } from "next";

// All routes are per-user (auth-gated) and dynamic, so Cache Components /
// partial prefetching are intentionally off for now.
const nextConfig: NextConfig = {
  // Tailwind CSS setup (see https://tailwindcss.com).
  // Next.js builds CSS with Turbopack. A "loader" is a small plugin that
  // transforms a file type before it's bundled. This rule says: "run every
  // .css file through the Tailwind loader", which is what turns the
  // `@import "tailwindcss"` line in globals.css into real CSS, containing
  // only the utility classes (like `text-5xl`) that our components use.
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
      },
    },
  },
  // `npm run ngrok` (see CLAUDE.md) gives the dev server a public https address like
  // https://something.ngrok-free.dev. Next's dev server refuses requests for its dev-only files
  // (scripts, hot reload) from any hostname other than localhost, so without this the page loads
  // but never becomes interactive. Only the HOSTNAME is matched (`*` = exactly one label), and
  // this setting is ignored in production builds. These are ngrok's own domains, which anyone can
  // get an address on, so keep ngrok stopped when you aren't testing.
  allowedDevOrigins: ["*.ngrok-free.app", "*.ngrok-free.dev", "*.ngrok.app", "*.ngrok.dev"],
  // Old addresses that moved. Next.js checks these BEFORE it looks for a page, so the old address needs no
  // page file of its own. `permanent: true` sends a 308, which tells browsers and search engines to remember
  // the new address. Signing in is still checked afterwards, on the new address, by src/proxy.ts.
  //   - The Pitch deck designer left Resources when Resources became company-only (Dec 23 2026): it is for
  //     people only, so it now lives at /pitch-deck (see src/app/pitch-deck/page.tsx). A drift test in
  //     src/lib/resources.test.ts reads this entry.
  async redirects() {
    return [{ source: "/resources/pitch-deck", destination: "/pitch-deck", permanent: true }];
  },
  experimental: {
    serverActions: {
      // Profile photo and resume uploads are sent to Server Actions, and Next.js rejects
      // Server Action requests bigger than 1 MB by default. The biggest file we accept is
      // a 5 MB resume (MAX_RESUME_BYTES in src/lib/resume.ts), so we allow 6 MB: the extra
      // headroom covers the small overhead of the form encoding and lets a file just over
      // the limit reach our own check, which answers with a friendly message instead of
      // Next's generic error page. Our checks in `uploadAvatar` (2 MB for photos) and
      // `uploadResume` (5 MB) enforce the real limits. Note this cap is app-wide, so a
      // hand-made request can send up to 6 MB to ANY Server Action before it is refused.
      // The format must stay "<number>mb": two drift tests read it (avatar.test.ts, resume.test.ts).
      bodySizeLimit: "6mb",
    },
  },
};

export default nextConfig;
