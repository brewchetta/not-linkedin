import type { NextConfig } from "next";

// All routes are per-user (auth-gated) and dynamic, so Cache Components /
// partial prefetching are intentionally off for now.
const nextConfig: NextConfig = {};

export default nextConfig;
