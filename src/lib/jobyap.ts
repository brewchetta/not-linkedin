// Everything that talks to the JobYap API lives in this one file.
//
// JobYap (https://jobyap.com) collects job postings from company career pages
// and offers them through a free, public JSON API: https://jobyap.com/api/v1.
// It needs NO API key, so unlike Unsplash there is no secret to protect. We still
// keep the calls on the server because:
//   - we cache results in our own database (service-role key, server only), and
//   - we control how often JobYap is called, so we stay polite. JobYap asks API
//     users to keep page sizes at or below 50 and to avoid bulk downloading.
//
// This file follows the same shape as src/lib/unsplash.ts: one small helper that
// makes the request (with a timeout and a back-off when rate limited), a few
// functions built on it, and a cache table for the expensive part.
import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { takeBudget } from "@/lib/api-budget";
import { SHARED_BUDGETS } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
// The pure parts (types, formatting, request paths, cache-freshness rules) live in
// jobyap-map.ts so Node can unit-test them; this file keeps only what touches the network,
// the budget counters and the database.
import {
  isCacheFresh,
  isUsableJobId,
  jobSearchPath,
  toJob,
  withDescription,
  type ApiJob,
  type ApiJobDetail,
  type Job,
  type JobWithDescription,
} from "@/lib/jobyap-map";

// Re-exported so other files can keep importing these types from "@/lib/jobyap".
export type { Job, JobWithDescription };

const API = "https://jobyap.com/api/v1";

// ---------- The request helper ----------

// If JobYap says "too many requests", stop calling it for a few minutes. A
// module-level variable lives as long as the server process: a simple safety
// valve so a rate limit doesn't make every page view fire more doomed requests.
let pausedUntil = 0;

// One place that makes a GET request to JobYap. Returns parsed JSON, or null on
// any failure (so callers can show "couldn't load jobs" instead of crashing).
async function jobyapGet<T>(path: string): Promise<T | null> {
  if (Date.now() < pausedUntil) return null;
  // A shared hourly cap on our total traffic to JobYap (a free service with no published
  // limit, so we stay polite). Each user is also limited separately on the Match page.
  if (!(await takeBudget(SHARED_BUDGETS.jobyapRequests))) return null;
  try {
    const res = await fetch(`${API}${path}`, {
      headers: { Accept: "application/json" },
      // We cache in OUR database, so don't let Next.js add its own cache layer.
      cache: "no-store",
      // Never let a slow third-party API hang our page.
      signal: AbortSignal.timeout(6000),
    });
    if (res.status === 429) {
      pausedUntil = Date.now() + 5 * 60 * 1000; // rate limited: back off 5 minutes
      // A security event (audit F8) rather than a plain console.warn, so repeated rate
      // limits raise the `outside_api_failures` alert (migration 0015).
      await logSecurityEvent({ type: "external.failed", subject: "jobyap", details: { status: 429, paused: true } });
      return null;
    }
    // A 404 is normal (a job that was taken down); other failures are worth recording.
    if (!res.ok) {
      if (res.status !== 404) await logSecurityEvent({ type: "external.failed", subject: "jobyap", details: { status: res.status } });
      return null;
    }
    return (await res.json()) as T;
  } catch {
    // network error / timeout
    await logSecurityEvent({ type: "external.failed", subject: "jobyap", details: { status: "network" } });
    return null;
  }
}

// ---------- Public functions ----------

// Search current postings. `q` matches job titles; leave it empty for the
// newest postings. Returns null when the request FAILED (so the page can say
// so), versus [] when JobYap simply had no matches.
export async function searchJobs(q: string, max = 12): Promise<Job[] | null> {
  // jobSearchPath trims, caps and URL-encodes the text: it comes from a form the user typed into.
  const data = await jobyapGet<{ jobs: ApiJob[] }>(jobSearchPath(q));
  return data ? data.jobs.slice(0, max).map(toJob) : null;
}

// Gets ONE job with its full description. Checks our cache table first and only
// calls JobYap when the job is new or the cached copy is old.
export async function getJobWithDescription(job: Job): Promise<JobWithDescription | null> {
  // The cache is written with the service-role key (see migration 0005). Without
  // that key we just skip caching and fetch live.
  const admin = createAdminClient();

  if (admin) {
    const { data: cached } = await admin
      .from("job_postings")
      .select("title, company, url, apply_url, description, fetched_at")
      .eq("jobyap_id", job.id)
      .maybeSingle();
    if (cached && isCacheFresh(cached.fetched_at)) {
      return { ...job, applyUrl: cached.apply_url, description: cached.description };
    }
  }

  // `job.id` came from JobYap's own list response, but check it's a plain
  // integer anyway so it can never change which URL we request.
  if (!isUsableJobId(job.id)) return null;
  const detail = await jobyapGet<ApiJobDetail>(`/jobs/${job.id}`);
  if (!detail) return null;

  const full = withDescription(job, detail);

  if (admin) {
    // If the table doesn't exist yet (migration not applied) this just returns an
    // error object, which we ignore: the page still works, only without caching.
    await admin.from("job_postings").upsert({
      jobyap_id: job.id,
      title: job.title,
      company: job.company,
      url: job.url,
      apply_url: full.applyUrl,
      description: full.description,
      fetched_at: new Date().toISOString(),
    });
  }
  return full;
}
