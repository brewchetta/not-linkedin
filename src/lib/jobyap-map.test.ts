// Tests for src/lib/jobyap-map.ts, the pure half of the JobYap integration. Run with `npm test`.
//
// WHY THIS FILE EXISTS
// src/lib/jobyap.ts (the part that calls the API) can't be loaded by plain Node because it is
// "server-only". We moved everything that doesn't need the network into jobyap-map.ts so it can be
// tested here. What these functions do matters to users: the salary and location text on every job
// card comes from them, and the search path and job id go straight into a URL we request, so they
// must never let user-typed text change which JobYap endpoint is called.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CACHE_MAX_AGE_MS,
  formatLocation,
  formatSalary,
  isCacheFresh,
  isUsableJobId,
  jobSearchPath,
  toJob,
  withDescription,
  type ApiJob,
  type Job,
} from "./jobyap-map.ts";

const DAY = 24 * 60 * 60 * 1000;


// A typical list-endpoint item, with extra fields JobYap sends that we must not copy through.
const apiJob: ApiJob & { internal_score: number } = {
  id: 42,
  title: "Backend Engineer",
  company: "Acme",
  url: "https://jobyap.com/jobs/42",
  posted_at: "2026-11-30T09:00:00Z",
  locations: [
    { display: "Berlin, Germany", work_mode: "hybrid" },
    { country_code: "US", work_mode: "remote" },
  ],
  salary: { min: 100000, max: 140000, currency: "EUR" },
  internal_score: 0.97,
};


const job: Job = toJob(apiJob);

describe("formatLocation", () => {

  it("formatLocation: prefers the readable place name, falls back to the country code", () => {
    assert.equal(formatLocation({ display: "Berlin, Germany", country_code: "DE" }), "Berlin, Germany");
    assert.equal(formatLocation({ country_code: "PL" }), "PL");
    assert.equal(formatLocation({ display: "", country_code: "PL" }), "PL"); // blank display doesn't win
    assert.equal(formatLocation({ display: null, country_code: "US" }), "US");
  });

  it("formatLocation: joins the work mode with ' · ', and copes with having only one of the two", () => {
    assert.equal(formatLocation({ country_code: "US", work_mode: "remote" }), "US · remote");
    assert.equal(formatLocation({ display: "Berlin, Germany", work_mode: "hybrid" }), "Berlin, Germany · hybrid");
    assert.equal(formatLocation({ work_mode: "remote" }), "remote");
    assert.equal(formatLocation({}), "");
    assert.equal(formatLocation({ display: null, country_code: null, work_mode: null }), "");
  });
});

describe("formatSalary", () => {

  it("formatSalary: a full range is 'CURRENCY min – max' with thousands separators", () => {
    assert.equal(formatSalary({ min: 150000, max: 220000, currency: "USD" }), "USD 150,000 – 220,000");
    assert.equal(formatSalary({ min: 1234567, max: 2345678, currency: "EUR" }), "EUR 1,234,567 – 2,345,678");
  });

  it("formatSalary: a one-sided range shows just that number", () => {
    assert.equal(formatSalary({ min: 90000, currency: "GBP" }), "GBP 90,000");
    assert.equal(formatSalary({ max: 120000, currency: "GBP" }), "GBP 120,000");
    assert.equal(formatSalary({ min: 90000, max: null, currency: "GBP" }), "GBP 90,000");
  });

  it("formatSalary: a missing currency leaves no stray space", () => {
    assert.equal(formatSalary({ min: 50000, max: 60000 }), "50,000 – 60,000");
    assert.equal(formatSalary({ min: 50000, currency: null }), "50,000");
  });

  it("formatSalary: no usable numbers means null, however it is missing", () => {
    assert.equal(formatSalary(undefined), null);
    assert.equal(formatSalary(null), null);
    assert.equal(formatSalary({}), null);
    assert.equal(formatSalary({ min: null, max: null, currency: "USD" }), null); // a currency alone is not a salary
  });

  it("formatSalary: zero is a real number (only null and undefined mean 'not stated')", () => {
    assert.equal(formatSalary({ min: 0, max: 0, currency: "USD" }), "USD 0 – 0");
  });
});

describe("toJob", () => {
  it("toJob: maps every field to our flat shape and copies nothing else", () => {
    assert.deepEqual(toJob(apiJob), {
      id: 42,
      title: "Backend Engineer",
      company: "Acme",
      url: "https://jobyap.com/jobs/42",
      postedAt: "2026-11-30T09:00:00Z",
      locations: ["Berlin, Germany · hybrid", "US · remote"],
      salary: "EUR 100,000 – 140,000",
    });
  });

  it("toJob: missing optional fields become null or an empty list", () => {
    const job = toJob({ id: 1, title: "T", company: "C", url: "https://jobyap.com/jobs/1" });
    assert.equal(job.postedAt, null);
    assert.deepEqual(job.locations, []);
    assert.equal(job.salary, null);
    assert.deepEqual(toJob({ ...apiJob, locations: null, posted_at: null }).locations, []);
  });

  it("toJob: locations that format to nothing are dropped", () => {
    const job = toJob({ ...apiJob, locations: [{}, { country_code: "PL" }, { display: null }] });
    assert.deepEqual(job.locations, ["PL"]);
  });

  it("toJob: uses `salary` (list endpoint) first, then the first of `salaries` (detail endpoint)", () => {
    const detailOnly = toJob({ ...apiJob, salary: undefined, salaries: [{ min: 1, max: 2, currency: "USD" }, { min: 9, max: 9 }] });
    assert.equal(detailOnly.salary, "USD 1 – 2");
    const both = toJob({ ...apiJob, salaries: [{ min: 1, max: 2, currency: "USD" }] });
    assert.equal(both.salary, "EUR 100,000 – 140,000"); // `salary` wins
    assert.equal(toJob({ ...apiJob, salary: null, salaries: [{ min: 5, currency: "USD" }] }).salary, "USD 5"); // null falls through
    assert.equal(toJob({ ...apiJob, salary: undefined, salaries: [] }).salary, null);
  });
});

describe("jobSearchPath", () => {

  it("jobSearchPath: no text lists the newest postings; text becomes one encoded q parameter", () => {
    assert.equal(jobSearchPath(""), "/jobs");
    assert.equal(jobSearchPath("   "), "/jobs");
    assert.equal(jobSearchPath("react developer"), "/jobs?q=react%20developer");
    assert.equal(jobSearchPath("  react  "), "/jobs?q=react"); // trimmed
  });

  it("jobSearchPath: user text can't add parameters or change the endpoint", () => {
    const nasty = "c++ & go?x=1#frag/../admin";
    const path = jobSearchPath(nasty);
    assert.ok(path.startsWith("/jobs?q="));
    // Reading the path back as a URL must give exactly our one parameter, holding exactly the text typed.
    const url = new URL(path, "https://jobyap.test");
    assert.equal(url.pathname, "/jobs");
    assert.deepEqual([...url.searchParams.keys()], ["q"]);
    assert.equal(url.searchParams.get("q"), nasty);
    assert.equal(url.hash, "");
  });

  it("jobSearchPath: search text is cut to 80 characters", () => {
    const q = new URL(jobSearchPath("a".repeat(200)), "https://jobyap.test").searchParams.get("q")!;
    assert.equal(q.length, 80);
  });
});

describe("isUsableJobId", () => {

  it("isUsableJobId: only positive whole numbers may go into a URL path", () => {
    for (const id of [1, 42, 9_007_199_254_740_991]) assert.equal(isUsableJobId(id), true, String(id));
    for (const id of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.equal(isUsableJobId(id), false, String(id));
    }
    // The type says number, but the value ultimately comes from JSON, so a string must be refused too.
    assert.equal(isUsableJobId("42/../admin" as unknown as number), false);
  });
});

describe("isCacheFresh", () => {

  it("isCacheFresh: trusted for seven days, then stale", () => {
    assert.equal(CACHE_MAX_AGE_MS, 7 * DAY);
    const now = Date.parse("2026-12-08T12:00:00Z");
    const ago = (ms: number) => new Date(now - ms).toISOString();
    assert.equal(isCacheFresh(ago(0), now), true);
    assert.equal(isCacheFresh(ago(6 * DAY), now), true);
    assert.equal(isCacheFresh(ago(7 * DAY - 1), now), true); // one millisecond inside
    assert.equal(isCacheFresh(ago(7 * DAY), now), false); // exactly seven days is already stale
    assert.equal(isCacheFresh(ago(30 * DAY), now), false);
  });

  it("isCacheFresh: a date in the future counts as fresh, an unreadable date as stale", () => {
    const now = Date.parse("2026-12-08T12:00:00Z");
    assert.equal(isCacheFresh(new Date(now + DAY).toISOString(), now), true);
    // A corrupt row must trigger a refresh, not be trusted forever.
    assert.equal(isCacheFresh("not a date", now), false);
    assert.equal(isCacheFresh("", now), false);
  });
});

describe("withDescription", () => {
  it("withDescription: adds the apply link and the markdown description to the job", () => {
    const full = withDescription(job, { ...apiJob, apply_url: "https://acme.test/apply", description_markdown: "## Requirements\n- Python" });
    assert.equal(full.applyUrl, "https://acme.test/apply");
    assert.equal(full.description, "## Requirements\n- Python");
    assert.equal(full.title, "Backend Engineer"); // the job's own fields are kept
  });

  it("withDescription: missing fields become null and '' (never undefined), so callers can always read them", () => {
    const full = withDescription(job, apiJob);
    assert.equal(full.applyUrl, null);
    assert.equal(full.description, "");
    assert.equal(withDescription(job, { ...apiJob, apply_url: null, description_markdown: null }).description, "");
  });

  it("withDescription: returns a new object and leaves the original job alone", () => {
    const before = JSON.parse(JSON.stringify(job));
    const full = withDescription(job, { ...apiJob, description_markdown: "x" });
    assert.notEqual(full, job);
    assert.deepEqual(job, before);
    assert.equal("description" in job, false);
  });
});
