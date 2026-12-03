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
};

export default nextConfig;
