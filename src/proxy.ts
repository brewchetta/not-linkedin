import type { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/proxy";

export async function proxy(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  // The proxy runs on every request that matches this pattern. The `(?!...)`
  // part is a "negative lookahead": a list of paths to SKIP. We skip Next's
  // built-in assets, the favicon, and image files (svg, png, ...) from /public.
  // Without the image rule, a signed-out visitor's request for the login
  // page's globe image would be treated like a protected page and redirected
  // to /login, so the picture would never load.
  // `api/cron/` is skipped too: a scheduler (Vercel Schedules, see vercel.json) has no login, and those routes
  // protect themselves with a secret instead (see src/app/api/cron/*/route.ts).
  // `api/mcp` (exactly) is skipped for the same reason: an AI client has no cookie session, it sends a
  // personal access token that the route checks itself (see src/app/api/mcp/route.ts).
  matcher: [
    "/((?!_next/static|_next/image|api/cron/|api/mcp$|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
