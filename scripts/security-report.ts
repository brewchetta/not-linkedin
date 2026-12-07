// Prints the security "dashboard" in the terminal (audit F8): the open alerts raised by the
// rules in migration 0015, plus how many events of each type happened recently.
//
// Usage:  npm run security:report              (last 24 hours)
//         npm run security:report -- 72        (last 72 hours)
//         npm run security:report -- 24 --detect   (run the alert rules first, instead of
//                                                   waiting for the 5-minute pg_cron job)
//
// Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local (the script reads
// it for you). The security tables have no user access at all, so only the service-role key
// can read them; that's also why this is a local script and not a page in the app (the app
// has no "admin" role, and adding one would be a security decision of its own).
//
// To mark an alert as handled, set acknowledged_at in the Supabase dashboard (Table editor ->
// security_alerts) or with SQL:
//   update security_alerts set acknowledged_at = now(), notes = 'real: blocked' where id = 3;
import { createClient } from "@supabase/supabase-js";

const args = process.argv.slice(2);
const hours = Number(args.find((a) => /^\d+$/.test(a)) ?? 24);
const runDetector = args.includes("--detect");

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local first.");
  process.exit(1);
}
const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

if (runDetector) {
  const { data, error } = await db.rpc("detect_security_alerts");
  if (error) {
    console.error(`Couldn't run detect_security_alerts: ${error.message}`);
    process.exit(1);
  }
  console.log(`Ran the alert rules: ${data} new alert(s).\n`);
}

// ---------- Open alerts ----------
const { data: alerts, error: alertError } = await db
  .from("security_alerts")
  .select("id, rule, environment, group_value, severity, peak_count, first_seen, last_seen")
  .is("acknowledged_at", null)
  .order("last_seen", { ascending: false })
  .limit(50);
if (alertError) {
  console.error(`Couldn't read security_alerts (is migration 0015 applied?): ${alertError.message}`);
  process.exit(1);
}

console.log(`OPEN ALERTS (${alerts.length})`);
if (alerts.length === 0) console.log("  none");
for (const a of alerts) {
  // group_value can be a fingerprint, an account id or a subject; shorten long ones.
  const who = a.group_value ? ` [${String(a.group_value).slice(0, 16)}]` : "";
  console.log(
    `  #${a.id} ${a.severity.toUpperCase()} ${a.rule}${who} (${a.environment}): ` +
      `peak ${a.peak_count} events, ${fmt(a.first_seen)} -> ${fmt(a.last_seen)}`,
  );
}

// ---------- Recent events by type ----------
// Counted here rather than in SQL to keep the migration small; capped so a flood can't make
// the script slow. (The cap is printed if it's hit, so the numbers are never silently wrong.)
const CAP = 10_000;
const since = new Date(Date.now() - hours * 3600_000).toISOString();
const { data: events, error: eventError } = await db
  .from("security_events")
  .select("event_type, severity, environment")
  .gte("created_at", since)
  .limit(CAP);
if (eventError) {
  console.error(`Couldn't read security_events: ${eventError.message}`);
  process.exit(1);
}

const counts = new Map<string, number>();
for (const e of events) {
  const label = `${e.event_type} (${e.environment})`;
  counts.set(label, (counts.get(label) ?? 0) + 1);
}
console.log(`\nEVENTS IN THE LAST ${hours} HOURS (${events.length}${events.length === CAP ? "+, capped" : ""})`);
if (counts.size === 0) console.log("  none");
for (const [label, n] of [...counts].sort((x, y) => y[1] - x[1])) {
  console.log(`  ${String(n).padStart(6)}  ${label}`);
}

function fmt(iso: string): string {
  return new Date(iso).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}
