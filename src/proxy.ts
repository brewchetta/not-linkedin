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
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
