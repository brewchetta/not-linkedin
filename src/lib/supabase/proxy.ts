import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { AUTHORIZE_PATH, RETURN_COOKIE, RETURN_COOKIE_SECONDS, safeReturnPath } from "@/lib/workboard-oauth";
import { isJobSharePath } from "@/lib/job-share";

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
  // A SHARED JOB (migration 0067): /jobs/<uuid>/share is the link members post on Facebook or X, and
  // /jobs/<uuid>/share/image the picture on its preview card. Whoever clicks the link, and the sites' preview bots,
  // are usually signed out, so these two paths stay open. They read the job only through get_public_job (the advert's
  // fields), never the tables; a signed-in visitor is sent on to the full job page by the page itself.
  // isJobSharePath matches exactly those shapes: /jobs/<id> itself stays sign-in only.
  if (isJobSharePath(path)) return response;

  // COMING BACK TO THE OAUTH CONSENT PAGE (migration 0063): an AI app sends a signed-out member to
  // /oauth/authorize?... . Sign-in always lands on "/", so the page's full address is kept in a short-lived,
  // http-only cookie, and the first page a signed-in member opens sends them back to it (once). Only an
  // address that safeReturnPath accepts (our own consent page) is ever stored or followed: no open redirect.
  const returnTo = safeReturnPath(request.cookies.get(RETURN_COOKIE)?.value);
  if (signedIn && returnTo && path !== AUTHORIZE_PATH) {
    const back = NextResponse.redirect(new URL(returnTo, request.url));
    back.cookies.delete(RETURN_COOKIE);
    return back;
  }
  if (signedIn && path === AUTHORIZE_PATH && request.cookies.has(RETURN_COOKIE)) response.cookies.delete(RETURN_COOKIE);

  if (!signedIn && !isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    const login = NextResponse.redirect(url);
    const consent = path === AUTHORIZE_PATH ? safeReturnPath(`${path}${request.nextUrl.search}`) : null;
    if (consent) {
      login.cookies.set(RETURN_COOKIE, consent, {
        httpOnly: true,
        sameSite: "lax",
        secure: request.nextUrl.protocol === "https:",
        path: "/",
        maxAge: RETURN_COOKIE_SECONDS,
      });
    }
    return login;
  }
  if (signedIn && isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = "/";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return response;
}
