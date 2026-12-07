// Writes security events (security audit F8). Call `logSecurityEvent({ type: ..., ... })`
// from Server Actions, Server Components and server-only library code whenever something
// security-relevant happens: a failed sign-in, a refused action, a used-up budget, a failing
// outside service...
//
// Every event goes to TWO places:
//   1. stdout, as one JSON line (see formatLogLine). Whatever host we deploy to collects
//      stdout, so this copy survives even if the database is down or someone with the
//      service-role key deletes rows. Locally you see it in the `npm run dev` terminal.
//   2. the `security_events` table (migration 0015), where the database's alert rules can
//      count events and raise alerts (see detect_security_alerts).
//
// Three promises this file keeps:
//   - It NEVER throws and never blocks the user's request. Logging is a side job; a broken
//     log must not break sign-in. The database write runs inside Next's `after()`, which
//     means "after the response has been sent".
//   - It applies the privacy rules in src/lib/security-log.ts (fingerprints instead of
//     emails/IPs, filtered details, nothing about which review).
//   - Without the service-role key or migration 0015 it still prints to stdout.
//
// `server-only`: it uses the service-role key (via createAdminClient).
import "server-only";
import { randomBytes } from "node:crypto";
import { after } from "next/server";
import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIp } from "@/lib/login-limits";
import {
  buildEventRecord,
  currentEnvironment,
  formatLogLine,
  type SecurityEvent,
  type SecurityEventRecord,
} from "@/lib/security-log";

const environment = currentEnvironment(process.env.NODE_ENV, process.env.SECURITY_LOG_ENVIRONMENT);

// The key for the email/IP fingerprints (see hashIdentifier). It must be the SAME on every
// server and across restarts, or "10 failures for the same account" can't be counted, so in
// production it comes from the server-only env var SECURITY_LOG_SECRET.
// For easy local setup we make up a random one when it's missing in development: fingerprints
// then only match within one run of `npm run dev`, which is fine for testing. In production
// we refuse to guess and store no fingerprints at all (and say so once).
let warnedNoSecret = false;
const fallbackSecret = randomBytes(32).toString("hex");
function fingerprintSecret(): string | null {
  const secret = process.env.SECURITY_LOG_SECRET;
  if (secret) return secret;
  if (environment !== "production") return fallbackSecret;
  if (!warnedNoSecret) {
    warnedNoSecret = true;
    console.warn(
      JSON.stringify({ msg: "security_log_config", problem: "SECURITY_LOG_SECRET is not set; no email/IP fingerprints are stored" }),
    );
  }
  return null;
}

// The visitor's IP address from the request headers, or null when we can't tell (outside a
// request, or a plain local dev server). Uses the same rules as the sign-in limits
// (clientIp in src/lib/login-limits.ts), including its warning: X-Forwarded-For can be faked
// unless a proxy we trust sets it, so IP-based alerts are only as good as that proxy.
async function requestIp(): Promise<string | null> {
  try {
    const h = await headers();
    return clientIp(h.get("x-forwarded-for"), h.get("x-real-ip"));
  } catch {
    return null; // not inside a request (e.g. a background job): no IP
  }
}

// Saves one record to the database. Errors are printed, never thrown.
async function insertRecord(record: SecurityEventRecord): Promise<void> {
  try {
    const admin = createAdminClient();
    if (!admin) return; // no service-role key: the stdout line is all we can do
    const { error } = await admin.from("security_events").insert(record);
    // 42P01 / PGRST205 = the table doesn't exist (migration 0015 not applied): stay quiet,
    // the stdout copy exists. Anything else is worth a line of its own.
    if (error && error.code !== "42P01" && error.code !== "PGRST205") {
      console.error(JSON.stringify({ msg: "security_log_write_failed", code: error.code ?? null }));
    }
  } catch {
    console.error(JSON.stringify({ msg: "security_log_write_failed", code: "exception" }));
  }
}

// Records a security event. `await` it (it only reads the request headers; the database
// write happens after the response). Pass `ip` only when you already have it (e.g. in
// src/instrumentation.ts, where there is no `headers()`); otherwise it is read from the request.
//
// IMPORTANT for Server Actions: call this BEFORE `redirect()`. redirect() works by throwing,
// so any line after it never runs.
export async function logSecurityEvent(event: SecurityEvent): Promise<void> {
  try {
    const ip = event.ip !== undefined ? event.ip : await requestIp();
    const record = buildEventRecord({ ...event, ip }, { environment, secret: fingerprintSecret() });
    // Copy 1: stdout, right away. console.error for warnings/errors so hosts that colour or
    // filter stderr show them as problems.
    (record.severity === "info" ? console.log : console.error)(formatLogLine(record));
    // Copy 2: the database, after the response. `after()` only works inside a request; if
    // we're outside one it throws, and we simply write straight away instead.
    try {
      after(() => insertRecord(record));
    } catch {
      await insertRecord(record);
    }
  } catch {
    // Never let logging break the feature that called it.
  }
}

// For src/instrumentation.ts: there, `after()` and `headers()` aren't available, so this
// version takes the IP directly and waits for the database write.
export async function logSecurityEventNow(event: SecurityEvent): Promise<void> {
  try {
    const record = buildEventRecord(event, { environment, secret: fingerprintSecret() });
    console.error(formatLogLine(record));
    await insertRecord(record);
  } catch {
    // same promise: never throw
  }
}
