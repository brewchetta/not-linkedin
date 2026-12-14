// `npm run ngrok`: starts an ngrok tunnel to the dev server AND copies the tunnel's new public
// address into the GitHub Actions variable APP_URL.
//
// WHY THIS EXISTS
// NOTE (Dec 2026): the job-match email now runs on Vercel Schedules, which can only call the Vercel
// deployment itself, so nothing reads APP_URL any more (the GitHub workflow that did was deleted).
// This script is kept only for trying the local app from outside; the APP_URL step is harmless.
//
// It was written for the scheduled job-match email, which used to call our app at the address stored
// in the repository variable APP_URL. A free ngrok address changes every time ngrok starts, so
// without this you had to copy it into GitHub's settings by hand before each test.
//
// WHY A WRAPPER SCRIPT AND NOT A CLAUDE CODE HOOK
// A Claude Code hook only fires when Claude itself runs a command. This script runs the same way
// whether you type `npm run ngrok` in a terminal or Claude does, so the variable is always updated.
//
// Usage:  npm run ngrok                 start ngrok (plain log output), wait for the address, update APP_URL
//         npm run ngrok:sync            ngrok is ALREADY running (started another way): just update APP_URL
//         PORT=3001 npm run ngrok       tunnel to another local port (default 3000)
//         NGROK_SYNC_GITHUB=0 npm run ngrok     start ngrok but do not touch GitHub
//         GITHUB_REPO=owner/name npm run ngrok  update another repo's variable (default: this checkout's)
//
// Needs the `ngrok` program (with its authtoken) and, for the update, the GitHub CLI `gh`, logged
// in (`gh auth login`) with permission to edit the repo's Actions variables. If `gh` is missing or
// refuses, the tunnel still starts; you just get a warning and the address to paste in yourself.
//
// IMPORTANT: APP_URL is ONE variable for the whole repository, not per person. Anyone starting
// ngrok through this script overwrites it, and the scheduled workflow will then call YOUR tunnel.
import { spawn, execFile } from "node:child_process";
import { pickTunnelUrl } from "../src/lib/ngrok-url.ts";

const PORT = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(`PORT must be a whole number from 1 to 65535 (got "${process.env.PORT}").`);
  process.exit(1);
}
const SYNC_ONLY = process.argv.includes("--sync-only");
const SYNC_GITHUB = process.env.NGROK_SYNC_GITHUB !== "0";
// ngrok serves a small local API on this port; it tells us the public address it picked.
const NGROK_API = "http://127.0.0.1:4040/api/tunnels";
const WAIT_FOR_ADDRESS_SECONDS = 30;

// Asks ngrok's local API for our tunnel's address. null = ngrok isn't running or isn't ready yet.
async function currentAddress(): Promise<string | null> {
  try {
    const res = await fetch(NGROK_API, { signal: AbortSignal.timeout(2000) });
    return res.ok ? pickTunnelUrl(await res.json(), PORT) : null;
  } catch {
    return null; // nothing is listening on 4040 yet
  }
}

// Polls until the address shows up (ngrok needs a second or two to connect) or time runs out.
async function waitForAddress(): Promise<string | null> {
  for (let i = 0; i < WAIT_FOR_ADDRESS_SECONDS * 2; i++) {
    const address = await currentAddress();
    if (address) return address;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return null;
}

// Runs `gh variable set APP_URL`. `address` already passed isNgrokAppUrl (inside pickTunnelUrl),
// and it is handed to gh as an argument (never through a shell), so it can't inject a command.
function updateGithubVariable(address: string): Promise<boolean> {
  return new Promise((resolve) => {
    const args = ["variable", "set", "APP_URL", "--body", address];
    if (process.env.GITHUB_REPO) args.push("--repo", process.env.GITHUB_REPO);
    execFile("gh", args, { timeout: 30_000 }, (error, _stdout, stderr) => {
      if (error) {
        const why = (error as NodeJS.ErrnoException).code === "ENOENT" ? "the GitHub CLI (gh) is not installed" : stderr.trim() || error.message;
        console.warn(`\n[ngrok] WARNING: could not update the GitHub variable APP_URL: ${why}`);
        console.warn(`[ngrok] Set it by hand to ${address}`);
        resolve(false);
      } else {
        console.log(`\n[ngrok] GitHub variable APP_URL is now ${address}`);
        resolve(true);
      }
    });
  });
}

async function announce(address: string): Promise<void> {
  console.log(`\n[ngrok] Public address: ${address}  (forwards to http://localhost:${PORT})`);
  if (SYNC_GITHUB) await updateGithubVariable(address);
  else console.log("[ngrok] NGROK_SYNC_GITHUB=0: leaving the GitHub variable alone.");
}

async function main(): Promise<void> {
  // ngrok's free plan allows only one running tunnel agent, so a second `ngrok http` would fail.
  // If one is already up for our port, reuse it instead of starting another.
  const existing = await currentAddress();
  if (existing) {
    console.log(`[ngrok] ngrok is already running for port ${PORT}; not starting another.`);
    await announce(existing);
    return;
  }
  if (SYNC_ONLY) {
    console.error(`[ngrok] No ngrok tunnel for port ${PORT} found at ${NGROK_API}. Start one with: npm run ngrok`);
    process.exit(1);
  }

  // `--log=stdout` prints plain log lines instead of ngrok's full-screen display, which would
  // paint over the messages from this script.
  const child = spawn("ngrok", ["http", String(PORT), "--log=stdout"], { stdio: "inherit" });
  child.on("error", (error: NodeJS.ErrnoException) => {
    console.error(error.code === "ENOENT" ? "[ngrok] The `ngrok` program was not found. Install it from https://ngrok.com/download" : `[ngrok] ${error.message}`);
    process.exit(1);
  });
  // Ctrl-C (or a stop from the app) must stop ngrok too, otherwise it keeps the tunnel open.
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
  child.on("exit", (code) => process.exit(code ?? 0));

  const address = await waitForAddress();
  if (address) await announce(address);
  else console.warn(`\n[ngrok] WARNING: no tunnel address after ${WAIT_FOR_ADDRESS_SECONDS} seconds; APP_URL was NOT updated. Check the ngrok output above.`);
}

await main();
