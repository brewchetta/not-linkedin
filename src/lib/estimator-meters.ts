// The "meters" of the cost estimator: the shared usage units each category is priced in.
//
// A meter is the shared currency between vendors in a category: "database storage GB" means the
// same thing for Supabase, Neon and Turso, so ONE usage number prices every plan.
//
// Automatic usage = fixed + perUser x monthly active users. Any meter can be overridden with a
// fixed number by the visitor. The per-user numbers are rough rules of thumb for a typical small
// web app, not measurements.
import type { CategoryId } from "./estimator-schema.ts";

export interface Meter {
  id: string;
  label: string;
  unit: string;
  category: CategoryId;
  perUser: number;
  fixed: number;
}

export const METERS: Meter[] = [
  // Hosting
  { id: "seats", label: "Paid developer seats", unit: "seats", category: "hosting", perUser: 0, fixed: 1 },
  { id: "requests", label: "CDN requests", unit: "requests", category: "hosting", perUser: 120, fixed: 0 },
  { id: "invocations", label: "Function invocations", unit: "invocations", category: "hosting", perUser: 40, fixed: 0 },
  { id: "cpu_hours", label: "Active CPU time", unit: "hours", category: "hosting", perUser: 0.0006, fixed: 0 },
  { id: "mem_gb_hours", label: "Function memory", unit: "GB-hours", category: "hosting", perUser: 0.002, fixed: 0 },
  { id: "egress_gb", label: "Bandwidth out", unit: "GB", category: "hosting", perUser: 0.012, fixed: 0 },

  // Domains (counts of registered domains by extension; set these by hand)
  { id: "domains_com", label: ".com domains", unit: "domains", category: "domains", perUser: 0, fixed: 1 },
  { id: "domains_io", label: ".io domains", unit: "domains", category: "domains", perUser: 0, fixed: 0 },
  { id: "domains_ai", label: ".ai domains", unit: "domains", category: "domains", perUser: 0, fixed: 0 },
  { id: "domains_dev", label: ".dev domains", unit: "domains", category: "domains", perUser: 0, fixed: 0 },
  { id: "domains_app", label: ".app domains", unit: "domains", category: "domains", perUser: 0, fixed: 0 },

  // Database
  { id: "db_storage_gb", label: "Database storage", unit: "GB", category: "database", perUser: 0.004, fixed: 0.1 },
  { id: "db_egress_gb", label: "Database egress", unit: "GB", category: "database", perUser: 0.002, fixed: 0 },
  { id: "db_compute_hours", label: "Database compute", unit: "CU-hours", category: "database", perUser: 0.004, fixed: 120 },
  { id: "db_rows_read", label: "Rows read", unit: "rows", category: "database", perUser: 2000, fixed: 0 },
  { id: "db_rows_written", label: "Rows written", unit: "rows", category: "database", perUser: 200, fixed: 0 },
  { id: "kv_commands", label: "Redis commands", unit: "commands", category: "cache", perUser: 300, fixed: 0 },

  // Object storage
  { id: "obj_storage_gb", label: "Object storage", unit: "GB", category: "storage", perUser: 0.02, fixed: 0.5 },
  { id: "obj_class_a", label: "Write / list operations", unit: "ops", category: "storage", perUser: 4, fixed: 0 },
  { id: "obj_class_b", label: "Read operations", unit: "ops", category: "storage", perUser: 40, fixed: 0 },
  { id: "obj_egress_gb", label: "Storage egress", unit: "GB", category: "storage", perUser: 0.01, fixed: 0 },

  // Auth
  { id: "auth_mau", label: "Monthly active users", unit: "users", category: "auth", perUser: 1, fixed: 0 },

  // Email
  { id: "emails", label: "Transactional emails", unit: "emails", category: "email", perUser: 5, fixed: 0 },

  // SMS
  { id: "sms_segments", label: "SMS segments sent", unit: "segments", category: "sms", perUser: 0.15, fixed: 0 },

  // Payments
  { id: "payment_volume", label: "Payment volume", unit: "USD", category: "payments", perUser: 2.5, fixed: 0 },
  { id: "payment_txns", label: "Payment transactions", unit: "txns", category: "payments", perUser: 0.08, fixed: 0 },

  // Monitoring
  { id: "error_events", label: "Error events", unit: "events", category: "errors", perUser: 1.5, fixed: 100 },
  { id: "analytics_events", label: "Analytics events", unit: "events", category: "analytics", perUser: 40, fixed: 0 },
  { id: "session_replays", label: "Session replays", unit: "replays", category: "analytics", perUser: 0.2, fixed: 0 },

  // Search
  { id: "searches", label: "Search queries", unit: "searches", category: "search", perUser: 4, fixed: 0 },
  { id: "search_records", label: "Indexed records", unit: "records", category: "search", perUser: 0.2, fixed: 5000 },

  // Maps
  { id: "map_loads", label: "Map loads", unit: "loads", category: "maps", perUser: 0.6, fixed: 0 },
  { id: "geocodes", label: "Geocoding requests", unit: "requests", category: "maps", perUser: 0.3, fixed: 0 },
];

/** Look a meter up by id. */
export const METER_BY_ID = new Map(METERS.map((m) => [m.id, m]));

/** What each category is called on the page, and whether a new estimate starts with it switched on. */
export const CATEGORY_META: Record<
  CategoryId,
  { label: string; blurb: string; defaultOn: boolean }
> = {
  hosting: { label: "Hosting", blurb: "Compute, bandwidth and CDN", defaultOn: true },
  domains: { label: "Domains", blurb: "Registration and annual renewal, billed monthly here", defaultOn: true },
  database: { label: "Database", blurb: "Primary relational data store", defaultOn: true },
  cache: { label: "Cache", blurb: "Redis and key-value caching", defaultOn: false },
  storage: { label: "File storage", blurb: "Uploads and object storage", defaultOn: true },
  auth: { label: "Authentication", blurb: "Sign-in and user management", defaultOn: true },
  email: { label: "Email", blurb: "Transactional email delivery", defaultOn: true },
  sms: { label: "SMS", blurb: "Text messages and phone numbers", defaultOn: false },
  payments: { label: "Payments", blurb: "Card processing fees, which scale with revenue", defaultOn: false },
  errors: { label: "Error tracking", blurb: "Crash and exception monitoring", defaultOn: true },
  analytics: { label: "Product analytics", blurb: "Events, funnels and session replay", defaultOn: true },
  search: { label: "Search", blurb: "Hosted full-text search", defaultOn: false },
  maps: { label: "Maps", blurb: "Map tiles and geocoding", defaultOn: false },
};
