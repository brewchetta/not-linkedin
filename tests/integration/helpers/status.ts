// Turns the output of `supabase status -o env` into the three settings the tests need.
//
// WHY A SEPARATE FILE
// This is plain text-in, object-out code with no network and no database, so it can be tested without the
// stack running (see 00-smoke.test.ts). The runner script (scripts/run-integration.ts) calls it.
//
// WHAT THE CLI PRINTS
// One `NAME="value"` line per setting, for example:
//   API_URL="http://127.0.0.1:54321"
//   ANON_KEY="eyJ..."            SERVICE_ROLE_KEY="eyJ..."          (the older style: signed JWTs)
//   PUBLISHABLE_KEY="sb_publishable_..."   SECRET_KEY="sb_secret_..."  (the newer style of API key)
// plus, on the error stream, notices that are not settings. We keep only lines that look like `NAME="value"`.
import type { IntegrationEnv } from "./env.ts";

// "NAME=value" or NAME="value" lines -> { NAME: value }. Anything else (blank lines, notices) is ignored.
export function parseStatusEnv(text: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const match = line.trim().match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
    if (!match) continue;
    let value = match[2];
    // Strip one pair of surrounding double quotes. A value may itself contain "=", so we only cut the first "=".
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    vars[match[1]] = value;
  }
  return vars;
}

// Picks the URL and the two API keys. Both key styles work against the local API, so we use the older signed
// JWTs when they are there (they carry a `role` claim, exactly what the app's own keys look like) and fall back
// to the newer sb_* keys otherwise. Throws a clear message naming what is missing.
export function connectionFromStatus(vars: Record<string, string>): IntegrationEnv {
  const url = vars.API_URL;
  const anonKey = vars.ANON_KEY || vars.PUBLISHABLE_KEY;
  const serviceRoleKey = vars.SERVICE_ROLE_KEY || vars.SECRET_KEY;
  const missing = [
    !url && "API_URL",
    !anonKey && "ANON_KEY (or PUBLISHABLE_KEY)",
    !serviceRoleKey && "SERVICE_ROLE_KEY (or SECRET_KEY)",
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new Error(`\`supabase status\` did not report: ${missing.join(", ")}. Is the local stack running? (npm run db:start)`);
  }
  return { url, anonKey, serviceRoleKey };
}
