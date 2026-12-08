// Runs the integration tests (tests/integration) against the LOCAL Supabase stack.
//
//   npm run db:start           (once: starts Postgres, Auth, the REST API and Storage in Docker)
//   npm run test:integration   (runs every tests/integration/*.test.ts)
//   npm run test:integration -- privacy   (only files whose name contains "privacy")
//
// WHAT THIS SCRIPT DOES, AND WHY IT EXISTS
// The tests need three settings (the API address and two API keys). We do not copy them into a file: we ask the
// running stack (`supabase status -o env`) and pass them to the tests as environment variables for this run only.
// That has two advantages: nothing secret is saved anywhere, and the keys can only come from the local stack.
// This script never reads `.env.local` (which holds the hosted project's keys) and refuses to continue unless the
// address is local, so the tests can't be pointed at real data by accident (see tests/integration/helpers/env.ts).
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { integrationEnv } from "../tests/integration/helpers/env.ts";
import { connectionFromStatus, parseStatusEnv } from "../tests/integration/helpers/status.ts";

const testDir = new URL("../tests/integration/", import.meta.url);

// 1. Ask the stack for its settings.
const status = spawnSync("npx", ["supabase", "status", "-o", "env"], { encoding: "utf8" });
if (status.status !== 0) {
  console.error("Could not read the local Supabase stack's settings. Is it running?");
  console.error("Start it with:  npm run db:start   (Docker must be running and you must be allowed to use it)");
  console.error(status.stderr.trim());
  process.exit(1);
}

let settings;
try {
  settings = connectionFromStatus(parseStatusEnv(status.stdout));
  // The safety guard: throws unless the address is local. Same check every test helper makes.
  integrationEnv({
    SUPABASE_URL: settings.url,
    SUPABASE_ANON_KEY: settings.anonKey,
    SUPABASE_SERVICE_ROLE_KEY: settings.serviceRoleKey,
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

// 2. Pick the test files. Anything after `--` is a name filter.
const filters = process.argv.slice(2);
const files = readdirSync(testDir)
  .filter((name) => name.endsWith(".test.ts"))
  .filter((name) => filters.length === 0 || filters.some((f) => name.includes(f)))
  .sort()
  .map((name) => new URL(name, testDir).pathname);
if (files.length === 0) {
  console.error(`No integration test files match ${JSON.stringify(filters)}.`);
  process.exit(1);
}

// 3. Run them. One at a time (--test-concurrency=1): they share one database, and some tests read tables that
// every test writes to (the security log), so running files in parallel could make them see each other's rows.
const run = spawnSync(
  process.execPath,
  ["--experimental-strip-types", "--test", "--test-concurrency=1", "--test-timeout=60000", ...files],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      SUPABASE_URL: settings.url,
      SUPABASE_ANON_KEY: settings.anonKey,
      SUPABASE_SERVICE_ROLE_KEY: settings.serviceRoleKey,
    },
  },
);
process.exit(run.status ?? 1);
