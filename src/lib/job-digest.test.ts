// Tests for src/lib/job-digest.ts: who may receive the job-match email, who may start the run,
// and which jobs go in. Run with `npm test`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DIGEST_KINDS,
  DIGEST_RECIPIENT_ALLOWLIST,
  DIGEST_TIME_ZONE,
  MAX_DIGEST_JOBS,
  MIN_CRON_SECRET_LENGTH,
  TEST_SUBJECT_PREFIX,
  digestDay,
  digestSubject,
  isAllowedDigestRecipient,
  isCronAuthorized,
  pickDigestJobs,
} from "./job-digest.ts";

const readProjectFile = (relativePath: string) => readFileSync(new URL(`../../${relativePath}`, import.meta.url), "utf8");

describe("digestDay (the New York calendar day that 'once a day' counts)", () => {
  it("is pinned to New York time", () => {
    assert.equal(DIGEST_TIME_ZONE, "America/New_York");
  });

  it("formats as YYYY-MM-DD, the text a Postgres date column takes", () => {
    // 2026-12-14 18:00 UTC = 13:00 EST (UTC-5) on the 14th.
    assert.equal(digestDay(new Date("2026-12-14T18:00:00Z")), "2026-12-14");
  });

  it("winter (EST, UTC-5): the day turns over at 05:00 UTC, not at 00:00 UTC", () => {
    // 04:59:59 UTC on the 15th = 23:59:59 EST on the 14th. 05:00:00 UTC = 00:00:00 EST on the 15th.
    assert.equal(digestDay(new Date("2026-12-15T04:59:59Z")), "2026-12-14");
    assert.equal(digestDay(new Date("2026-12-15T05:00:00Z")), "2026-12-15");
    // 02:00 UTC on the 15th = 21:00 EST on the 14th, so New York is still on the 14th although UTC says the 15th.
    assert.equal(digestDay(new Date("2026-12-15T02:00:00Z")), "2026-12-14");
  });

  it("summer (EDT, UTC-4): the day turns over at 04:00 UTC", () => {
    // 03:59:59 UTC on 1 July = 23:59:59 EDT on 30 June. 04:00:00 UTC = 00:00:00 EDT on 1 July.
    assert.equal(digestDay(new Date("2026-07-01T03:59:59Z")), "2026-06-30");
    assert.equal(digestDay(new Date("2026-07-01T04:00:00Z")), "2026-07-01");
  });

  it("follows the clock change in March (second Sunday: 8 March 2026, 02:00 EST jumps to 03:00 EDT at 07:00 UTC)", () => {
    // Midnight EST on 8 March = 05:00 UTC; one second earlier is still the 7th.
    assert.equal(digestDay(new Date("2026-03-08T04:59:59Z")), "2026-03-07");
    assert.equal(digestDay(new Date("2026-03-08T05:00:00Z")), "2026-03-08");
    // Across the jump the date does not change: 06:59:59 UTC = 01:59:59 EST, 07:00:00 UTC = 03:00:00 EDT.
    assert.equal(digestDay(new Date("2026-03-08T06:59:59Z")), "2026-03-08");
    assert.equal(digestDay(new Date("2026-03-08T07:00:00Z")), "2026-03-08");
  });

  it("follows the clock change in November (first Sunday: 1 November 2026, 02:00 EDT falls back to 01:00 EST at 06:00 UTC): that day is 25 hours long", () => {
    // Midnight EDT on 1 November = 04:00 UTC; one second earlier is still 31 October.
    assert.equal(digestDay(new Date("2026-11-01T03:59:59Z")), "2026-10-31");
    assert.equal(digestDay(new Date("2026-11-01T04:00:00Z")), "2026-11-01");
    // After falling back the offset is -5: midnight EST on 2 November = 05:00 UTC (not 04:00).
    assert.equal(digestDay(new Date("2026-11-02T04:59:59Z")), "2026-11-01");
    assert.equal(digestDay(new Date("2026-11-02T05:00:00Z")), "2026-11-02");
  });

  it("the two scheduled times (1:00 PM and 1:30 PM New York) are the same day, in winter and in summer", () => {
    // Winter 13:00 EST = 18:00 UTC, 13:30 EST = 18:30 UTC. Summer 13:00 EDT = 17:00 UTC, 13:30 EDT = 17:30 UTC.
    assert.equal(digestDay(new Date("2026-12-14T18:00:00Z")), digestDay(new Date("2026-12-14T18:30:00Z")));
    assert.equal(digestDay(new Date("2026-07-14T17:00:00Z")), digestDay(new Date("2026-07-14T17:30:00Z")));
  });
});

describe("digest kinds and the test subject", () => {
  it("there are exactly two kinds: the real daily run and the test run", () => {
    assert.deepEqual([...DIGEST_KINDS], ["daily", "test"]);
  });

  it("the test subject prefix is pinned", () => {
    assert.equal(TEST_SUBJECT_PREFIX, "[TEST] ");
  });

  it("the daily subject is unchanged and the test subject starts with [TEST] ", () => {
    const subject = "Your job matches: 3 picks, best 80%";
    assert.equal(digestSubject("daily", subject), subject);
    assert.equal(digestSubject("test", subject), "[TEST] Your job matches: 3 picks, best 80%");
  });

  it("drift: migration 0030 allows exactly these kinds and keys the table by (person, day, kind)", () => {
    const sql = readProjectFile("supabase/migrations/0030_job_digest_sends.sql");
    const match = sql.match(/kind text not null check \(kind in \(([^)]*)\)\)/);
    assert.ok(match, "the kind CHECK constraint was not found in migration 0030");
    const kinds = match[1].split(",").map((k) => k.trim().replace(/^'|'$/g, ""));
    assert.deepEqual(kinds, [...DIGEST_KINDS], "the CHECK list and DIGEST_KINDS must be the same, in the same order");
    assert.match(sql, /primary key \(person_id, digest_day, kind\)/, "the claim is atomic only because of this primary key");
    assert.match(sql, /alter table job_digest_sends enable row level security/);
    assert.match(sql, /revoke all on job_digest_sends from anon, authenticated/);
    assert.match(sql, /person_id uuid not null references accounts\(id\) on delete cascade/);
  });
});

describe("isAllowedDigestRecipient", () => {
  it("the allowlist holds exactly one address for now (pinned: every other address in the project is seed data)", () => {
    assert.deepEqual([...DIGEST_RECIPIENT_ALLOWLIST], ["chett@nobledesktop.com"]);
  });

  it("accepts the allowlisted address, ignoring capitals and surrounding spaces", () => {
    for (const email of ["chett@nobledesktop.com", "Chett@NobleDesktop.com", "  chett@nobledesktop.com  "]) {
      assert.equal(isAllowedDigestRecipient(email), true, email);
    }
  });

  it("refuses look-alikes, other addresses and non-strings", () => {
    const refused = [
      "xchett@nobledesktop.com", // longer local part
      "chett@nobledesktop.com.evil.test", // longer domain
      "chett@nobledesktop.co",
      "chett+tag@nobledesktop.com", // a different mailbox as far as we can tell
      "ada@example.com",
      "chett@nobledesktop.com, ada@example.com", // two addresses in one string
      "",
      "   ",
    ];
    for (const email of refused) assert.equal(isAllowedDigestRecipient(email), false, JSON.stringify(email));
    assert.equal(isAllowedDigestRecipient(null), false);
    assert.equal(isAllowedDigestRecipient(undefined), false);
    assert.equal(isAllowedDigestRecipient(42 as unknown as string), false);
  });
});

describe("isCronAuthorized", () => {
  const SECRET = "0123456789abcdef0123456789abcdef";

  it("accepts exactly 'Bearer <secret>'", () => {
    assert.equal(isCronAuthorized(`Bearer ${SECRET}`, SECRET), true);
  });

  it("refuses a missing header, a wrong secret, a near miss and a wrong scheme", () => {
    assert.equal(isCronAuthorized(null, SECRET), false, "no header");
    assert.equal(isCronAuthorized("", SECRET), false, "empty header");
    assert.equal(isCronAuthorized(`Bearer ${SECRET}x`, SECRET), false, "one character too long");
    assert.equal(isCronAuthorized(`Bearer ${SECRET.slice(0, -1)}`, SECRET), false, "one character too short");
    assert.equal(isCronAuthorized(`Bearer ${SECRET.slice(0, -1)}z`, SECRET), false, "last character wrong");
    assert.equal(isCronAuthorized(`bearer ${SECRET}`, SECRET), false, "scheme is case-sensitive here");
    assert.equal(isCronAuthorized(SECRET, SECRET), false, "no scheme");
    assert.equal(isCronAuthorized(`Basic ${SECRET}`, SECRET), false, "wrong scheme");
    assert.equal(isCronAuthorized(`Bearer  ${SECRET}`, SECRET), false, "extra space");
  });

  it("refuses everything when no secret is configured or it is too short (both sides of the minimum)", () => {
    assert.equal(MIN_CRON_SECRET_LENGTH, 16, "pinned");
    assert.equal(isCronAuthorized("Bearer ", undefined), false, "undefined secret");
    assert.equal(isCronAuthorized("Bearer ", ""), false, "empty secret and empty token");
    const fifteen = "a".repeat(15);
    const sixteen = "a".repeat(16);
    assert.equal(isCronAuthorized(`Bearer ${fifteen}`, fifteen), false, "15 characters is too short");
    assert.equal(isCronAuthorized(`Bearer ${sixteen}`, sixteen), true, "16 characters is accepted");
  });
});

describe("pickDigestJobs", () => {
  it("keeps 5 jobs by default (pinned)", () => {
    assert.equal(MAX_DIGEST_JOBS, 5);
    const jobs = Array.from({ length: 8 }, (_, i) => ({ score: i * 10 }));
    assert.equal(pickDigestJobs(jobs).length, 5);
  });

  it("returns the highest scores first and drops the rest", () => {
    const jobs = [{ score: 30 }, { score: 90 }, { score: 10 }, { score: 70 }];
    assert.deepEqual(pickDigestJobs(jobs, 2), [{ score: 90 }, { score: 70 }]);
  });

  it("ties keep their original order", () => {
    const jobs = [
      { score: 50, id: "a" },
      { score: 50, id: "b" },
      { score: 80, id: "c" },
      { score: 50, id: "d" },
    ];
    assert.deepEqual(pickDigestJobs(jobs, 3).map((j) => j.id), ["c", "a", "b"]);
  });

  it("does not change the input, and handles empty input and a limit of zero or less", () => {
    const jobs = [{ score: 1 }, { score: 2 }];
    pickDigestJobs(jobs, 1);
    assert.deepEqual(jobs, [{ score: 1 }, { score: 2 }]);
    assert.deepEqual(pickDigestJobs([]), []);
    assert.deepEqual(pickDigestJobs(jobs, 0), []);
    assert.deepEqual(pickDigestJobs(jobs, -3), []);
  });

  it("returns everything when there are fewer jobs than the limit", () => {
    assert.deepEqual(pickDigestJobs([{ score: 5 }], 5), [{ score: 5 }]);
  });
});
