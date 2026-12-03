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
  experimental: {
    serverActions: {
      // Profile photo uploads are sent to a Server Action, and Next.js rejects
      // Server Action requests bigger than 1 MB by default. Photos are often
      // larger, so we allow 3 MB. Our own check in `uploadAvatar` (actions.ts)
      // still enforces the real, stricter 2 MB limit with a friendly message;
      // the extra headroom covers the small overhead of the form encoding.
      bodySizeLimit: "3mb",
    },
  },
};

export default nextConfig;
