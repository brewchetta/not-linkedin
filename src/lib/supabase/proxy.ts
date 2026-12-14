import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// Pages a signed-out visitor may open ("/login/verify" is where the emailed sign-in code is typed,
// see src/app/login/verify/page.tsx). Signed-in visitors are sent to "/" from these.
const PUBLIC_PATHS = ["/login", "/login/verify", "/signup"];

// Pages that must work for EVERYONE, signed in or not, and are never redirected: the unsubscribe
// link in our emails (the person may or may not be logged in on the device that opens it).
const ALWAYS_OPEN_PATHS = ["/unsubscribe", "/api/unsubscribe"];

// Refreshes the Supabase session cookie and redirects signed-out users to /login.
export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  const { data } = await supabase.auth.getClaims();
  const signedIn = !!data?.claims;
  const path = request.nextUrl.pathname;
  const isPublic = PUBLIC_PATHS.includes(path);
  if (ALWAYS_OPEN_PATHS.includes(path)) return response;

  if (!signedIn && !isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  if (signedIn && isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = "/";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return response;
}
