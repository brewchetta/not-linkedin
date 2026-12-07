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

const API = "https://jobyap.com/api/v1";

// The small, flat shape the rest of our app uses.
export type Job = {
  id: number;
  title: string;
  company: string;
  url: string; // the posting's page on JobYap
  postedAt: string | null;
  // e.g. "US · remote". Already formatted for display.
  locations: string[];
  // e.g. "USD 150,000 – 220,000", or null when the posting doesn't say.
  salary: string | null;
};

// A job plus its full text, which is what we match skills against.
export type JobWithDescription = Job & {
  applyUrl: string | null;
  description: string;
};

// The parts of JobYap's JSON that we read. (Their responses have more fields;
// we only declare the ones we use.)
type ApiLocation = { country_code?: string | null; work_mode?: string | null; display?: string | null };
type ApiSalary = { min?: number | null; max?: number | null; currency?: string | null };
type ApiJob = {
  id: number;
  title: string;
  company: string;
  url: string;
  posted_at?: string | null;
  locations?: ApiLocation[] | null;
  salary?: ApiSalary | null; // the list endpoint has one salary...
  salaries?: ApiSalary[] | null; // ...the detail endpoint has a list
};
type ApiJobDetail = ApiJob & { apply_url?: string | null; description_markdown?: string | null };

// ---------- Small formatting helpers ----------

// "US · remote", "PL", ... Shows the readable place name when JobYap gives one.
function formatLocation(l: ApiLocation): string {
  const place = l.display || l.country_code || "";
  return [place, l.work_mode].filter(Boolean).join(" · ");
}

// "USD 150,000 – 220,000". Returns null if there is no usable salary.
function formatSalary(s?: ApiSalary | null): string | null {
  if (!s || (s.min == null && s.max == null)) return null;
  const nf = new Intl.NumberFormat("en-US");
  const range = [s.min, s.max]
    .filter((n): n is number => typeof n === "number")
    .map((n) => nf.format(n))
    .join(" – ");
  return `${s.currency ?? ""} ${range}`.trim();
}

function toJob(j: ApiJob): Job {
  return {
    id: j.id,
    title: j.title,
    company: j.company,
    url: j.url,
    postedAt: j.posted_at ?? null,
    locations: (j.locations ?? []).map(formatLocation).filter(Boolean),
    salary: formatSalary(j.salary ?? j.salaries?.[0]),
  };
}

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
  // Trim and cap length: this text comes from a form the user typed into.
  const query = q.trim().slice(0, 80);
  const data = await jobyapGet<{ jobs: ApiJob[] }>(`/jobs${query ? `?q=${encodeURIComponent(query)}` : ""}`);
  return data ? data.jobs.slice(0, max).map(toJob) : null;
}

// How long a cached description is trusted before we ask JobYap again.
const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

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
    if (cached && Date.now() - new Date(cached.fetched_at).getTime() < CACHE_MAX_AGE_MS) {
      return { ...job, applyUrl: cached.apply_url, description: cached.description };
    }
  }

  // `job.id` came from JobYap's own list response, but check it's a plain
  // integer anyway so it can never change which URL we request.
  if (!Number.isInteger(job.id) || job.id <= 0) return null;
  const detail = await jobyapGet<ApiJobDetail>(`/jobs/${job.id}`);
  if (!detail) return null;

  const full: JobWithDescription = {
    ...job,
    applyUrl: detail.apply_url ?? null,
    description: detail.description_markdown ?? "",
  };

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
