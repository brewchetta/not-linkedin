// Next.js "instrumentation" file: Next loads it once when the server starts, and calls
// `onRequestError` whenever a request fails with an error the app didn't handle (a Server
// Component, Server Action, Route Handler or the proxy throwing). See
// node_modules/next/dist/docs/app/api-reference/file-conventions/instrumentation.md.
//
// Why log these as SECURITY events (audit F8)? A sudden burst of server errors can mean an
// attack (someone sending malformed input to find a weak spot) as well as a plain bug, and the
// alert rule `server_error_spike` (migration 0015) watches for exactly that burst.
//
// What we record: the page PATH (never the query string, which can hold search terms or
// error text), which kind of code failed, and React's error "digest" (an id that matches
// the error Next prints in the server log). The message is cut short and the stack is left
// out: both can contain user input.
import type { Instrumentation } from "next";

export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  // This file also runs in the "edge" runtime, where our Supabase admin client and
  // node:crypto aren't available, so only log from the normal Node.js server.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    // Imported here (not at the top) so the edge runtime never loads it.
    const { logSecurityEventNow } = await import("@/lib/security-events");
    const { pathOnly } = await import("@/lib/security-log");
    const { clientIp } = await import("@/lib/login-limits");

    // `request.headers` is a plain object here; a header can be a string or a list.
    const header = (name: string) => {
      const value = request.headers[name];
      return Array.isArray(value) ? value[0] : (value ?? null);
    };
    const digest = typeof err === "object" && err !== null && "digest" in err ? String(err.digest) : null;
    const message = err instanceof Error ? err.message : String(err);

    await logSecurityEventNow({
      type: "app.error",
      ip: clientIp(header("x-forwarded-for"), header("x-real-ip")),
      subject: pathOnly(request.path),
      details: {
        method: request.method,
        routerKind: context.routerKind,
        routeType: context.routeType,
        routePath: context.routePath,
        digest,
        message: message.slice(0, 120),
      },
    });
  } catch {
    // Reporting an error must never cause another one.
  }
};
