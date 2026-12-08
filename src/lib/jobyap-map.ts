// The PURE half of the JobYap integration: types and small functions that turn JobYap's JSON
// into our own flat shapes. Nothing here touches the network, the database or the environment.
//
// WHY A SEPARATE FILE
// src/lib/jobyap.ts starts with `import "server-only"` and imports through the `@/` alias, so
// plain Node (which runs our unit tests) can't load it. Everything that does not need the
// network lives here instead, with no framework imports at all, so jobyap-map.test.ts can test
// it directly. jobyap.ts imports these functions and re-exports the types, so the rest of the
// app still imports `Job` from "@/lib/jobyap" as before.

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
export type ApiLocation = { country_code?: string | null; work_mode?: string | null; display?: string | null };
export type ApiSalary = { min?: number | null; max?: number | null; currency?: string | null };
export type ApiJob = {
  id: number;
  title: string;
  company: string;
  url: string;
  posted_at?: string | null;
  locations?: ApiLocation[] | null;
  salary?: ApiSalary | null; // the list endpoint has one salary...
  salaries?: ApiSalary[] | null; // ...the detail endpoint has a list
};
export type ApiJobDetail = ApiJob & { apply_url?: string | null; description_markdown?: string | null };

// ---------- Small formatting helpers ----------

// "US · remote", "PL", ... Shows the readable place name when JobYap gives one.
export function formatLocation(l: ApiLocation): string {
  const place = l.display || l.country_code || "";
  return [place, l.work_mode].filter(Boolean).join(" · ");
}

// "USD 150,000 – 220,000". Returns null if there is no usable salary.
export function formatSalary(s?: ApiSalary | null): string | null {
  if (!s || (s.min == null && s.max == null)) return null;
  const nf = new Intl.NumberFormat("en-US");
  const range = [s.min, s.max]
    .filter((n): n is number => typeof n === "number")
    .map((n) => nf.format(n))
    .join(" – ");
  return `${s.currency ?? ""} ${range}`.trim();
}

// JobYap's list/detail JSON -> our Job.
export function toJob(j: ApiJob): Job {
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

// ---------- Requests and caching rules ----------

// The path (and query string) for a title search. The text comes from a form a user typed
// into, so it is trimmed, capped at 80 characters and URL-encoded: it can't add parameters
// or change which endpoint is called. An empty search lists the newest postings.
export function jobSearchPath(q: string): string {
  const query = q.trim().slice(0, 80);
  return `/jobs${query ? `?q=${encodeURIComponent(query)}` : ""}`;
}

// A job id goes straight into a URL path (`/jobs/<id>`), so only plain positive integers are
// allowed, even though the id originally came from JobYap's own list response.
export function isUsableJobId(id: number): boolean {
  return Number.isInteger(id) && id > 0;
}

// How long a cached description is trusted before we ask JobYap again.
export const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// Is a cached copy (fetched at this ISO time) still fresh? An unreadable date counts as stale,
// so a corrupt cache row triggers a refresh instead of being trusted forever.
export function isCacheFresh(fetchedAt: string, now: number = Date.now()): boolean {
  return now - new Date(fetchedAt).getTime() < CACHE_MAX_AGE_MS;
}

// A job plus JobYap's detail response -> the version we match skills against.
// A missing description becomes "" (never undefined) so callers can always read `.description`.
export function withDescription(job: Job, detail: ApiJobDetail): JobWithDescription {
  return {
    ...job,
    applyUrl: detail.apply_url ?? null,
    description: detail.description_markdown ?? "",
  };
}
