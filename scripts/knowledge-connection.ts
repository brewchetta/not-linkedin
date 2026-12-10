// Which database the knowledge scripts (sync-knowledge.ts, eval-knowledge.ts) talk to.
//
//   default   the project in .env.local (NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY), which is
//             the HOSTED one
//   --local   the local Docker stack: the URL and service key come from `supabase status`
//
// Exits with a clear message when the settings are missing. Never prints a key.
import { execFileSync } from "node:child_process";
import { connectionFromStatus, parseStatusEnv } from "../tests/integration/helpers/status.ts";

export function connectionFor(useLocal: boolean): { url: string; serviceKey: string } {
  if (useLocal) {
    try {
      const status = execFileSync("npx", ["supabase", "status", "-o", "env"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      const connection = connectionFromStatus(parseStatusEnv(status));
      return { url: connection.url, serviceKey: connection.serviceRoleKey };
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Could not read the local stack's settings. Is it running? (npm run db:start)");
      process.exit(1);
    }
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    console.error("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local (or use --local).");
    process.exit(1);
  }
  return { url, serviceKey };
}
