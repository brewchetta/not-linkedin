// Where the integration tests connect, and the SAFETY GUARD that keeps them away from real data.
//
// WHY A GUARD
// The integration tests create users, write rows and delete rows with the service-role key, which
// bypasses every security rule. Pointed at the hosted project (the one in `.env.local`) they could
// change or delete real data, and the project's own notes say tests must never touch it (audit F21).
// So there are two rules, both enforced in code:
//   1. The keys come ONLY from the environment variables set by `scripts/run-integration.ts`, which
//      reads them from `supabase status` (the local Docker stack). Nothing here ever reads `.env.local`.
//   2. The URL must be a local address (127.0.0.1, localhost or ::1). Anything else makes the tests
//      refuse to start, whatever the variables say.

// Is this URL on the developer's own machine? Compares the HOSTNAME exactly, because looser checks
// are easy to fool: "http://127.0.0.1.evil.test" and "http://localhost@evil.test" both CONTAIN a local
// name but point somewhere else (the second one's real host is evil.test).
export function isLocalUrl(url: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(url).hostname;
  } catch {
    return false; // not a URL at all
  }
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
}

export type IntegrationEnv = {
  url: string; // e.g. http://127.0.0.1:54321
  anonKey: string; // the public key: what a browser has
  serviceRoleKey: string; // the secret key: bypasses RLS (fixtures and read-back only)
};

// Reads the connection settings, or throws a message that says what to do. Called by every helper that
// opens a connection, so no test can reach the database without passing the guard.
export function integrationEnv(env: Record<string, string | undefined> = process.env): IntegrationEnv {
  const url = env.SUPABASE_URL;
  const anonKey = env.SUPABASE_ANON_KEY;
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anonKey || !serviceRoleKey) {
    // Name only what is actually missing, so the message points at the real problem.
    const missing = [!url && "SUPABASE_URL", !anonKey && "SUPABASE_ANON_KEY", !serviceRoleKey && "SUPABASE_SERVICE_ROLE_KEY"].filter(Boolean);
    throw new Error(
      `The integration tests are missing ${missing.join(", ")}. ` +
        "Run them with `npm run test:integration` (it reads the settings from the local stack: start it with `npm run db:start`).",
    );
  }
  if (!isLocalUrl(url)) {
    throw new Error(
      `Refusing to run: SUPABASE_URL is "${url}", which is not a local address. ` +
        "The integration tests change and delete data, so they only run against the local Docker stack.",
    );
  }
  return { url, anonKey, serviceRoleKey };
}
