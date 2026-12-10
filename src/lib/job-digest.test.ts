// Tests for src/lib/job-digest.ts: who may receive the job-match email, who may start the run,
// and which jobs go in. Run with `npm test`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DIGEST_RECIPIENT_ALLOWLIST,
  MAX_DIGEST_JOBS,
  MIN_CRON_SECRET_LENGTH,
  isAllowedDigestRecipient,
  isCronAuthorized,
  pickDigestJobs,
} from "./job-digest.ts";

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
