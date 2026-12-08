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
import { fileURLToPath } from "node:url";
import { integrationEnv } from "../tests/integration/helpers/env.ts";
import { connectionFromStatus, parseStatusEnv } from "../tests/integration/helpers/status.ts";

const testDir = new URL("../tests/integration/", import.meta.url);

// 1. Ask the stack for its settings.
const status = spawnSync("npx", ["supabase", "status", "-o", "env"], { encoding: "utf8" });
if (status.error) {
  // The command could not even START (for example `npx` is not installed or not on the PATH): not a stack problem.
  console.error(`Could not run \`npx supabase\`: ${status.error.message}`);
  process.exit(1);
}
if (status.status !== 0) {
  console.error("Could not read the local Supabase stack's settings. Is it running?");
  console.error("Start it with:  npm run db:start   (Docker must be running and you must be allowed to use it)");
  console.error((status.stderr ?? "").trim());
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

// 2. Pick the test files. Anything after `--` is a name filter. `fileURLToPath` (not `URL.pathname`) turns each URL
// into a real file path: `pathname` keeps percent-encoding, so a project folder with a space in its name
// ("My%20Code") would not be found.
const filters = process.argv.slice(2);
const files = readdirSync(testDir)
  .filter((name) => name.endsWith(".test.ts"))
  .filter((name) => filters.length === 0 || filters.some((f) => name.includes(f)))
  .sort()
  .map((name) => fileURLToPath(new URL(name, testDir)));
if (files.length === 0) {
  console.error(`No integration test files match ${JSON.stringify(filters)}.`);
  process.exit(1);
}

// 3. Pause the background alert detector while the tests run.
// Migration 0015 schedules `detect_security_alerts()` to run every 5 minutes (pg_cron). On this test database it
// would fire at random moments in the middle of a test and open or update alerts the test is about to count, so a
// test that checks "this run opened exactly one alert" could fail now and then. The tests that need the detector
// call it themselves, at a moment they control. We therefore unschedule the job for the run and schedule it again
// afterwards, exactly as migration 0015 does. (`supabase db query` talks to the LOCAL database unless `--remote` is
// passed, which this script never does.) If pg_cron isn't installed there is nothing to pause: we just say so.
const DETECTOR_JOB = "detect-security-alerts";
function localSql(sql: string): { ok: boolean; output: string } {
  const result = spawnSync("npx", ["supabase", "db", "query", sql], { encoding: "utf8" });
  return { ok: !result.error && result.status === 0, output: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() };
}
const paused = localSql(`select cron.unschedule(jobid) from cron.job where jobname = '${DETECTOR_JOB}'`);
if (paused.ok) {
  console.error(`(Paused the background alert detector "${DETECTOR_JOB}" for this run.)`);
} else {
  console.error(`(Could not pause the background alert detector, so alert tests may be flaky: ${paused.output.split("\n")[0]})`);
}

// 4. Run the tests. One file at a time (--test-concurrency=1): they share one database, and some tests read tables
// that every test writes to (the security log), so running files in parallel could make them see each other's rows.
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

// 5. Put the detector back the way migration 0015 left it, so the development database is unchanged by a test run.
// (If this script is killed before reaching here, `npm run db:reset` or the next run restores it.)
if (paused.ok) {
  const restored = localSql(`select cron.schedule('${DETECTOR_JOB}', '*/5 * * * *', 'select public.detect_security_alerts()')`);
  if (!restored.ok) console.error(`(Could not schedule "${DETECTOR_JOB}" again: ${restored.output.split("\n")[0]}. Run \`npm run db:reset\` to restore it.)`);
}
process.exit(run.status ?? 1);
