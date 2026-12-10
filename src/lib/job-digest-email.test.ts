// Tests for src/lib/job-digest-email.ts: the job-match email's content and its safety rules.
// Run with `npm test`. (The LOOK of the email, colours and spacing, is checked by eye in a mail
// client; these tests pin what it SAYS and that outside text can't inject markup or bad links.)
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DIGEST_SUBJECT_PREFIX,
  MAX_SKILLS_SHOWN,
  buildJobDigestEmail,
  escapeHtml,
  safeHttpsUrl,
  scoreColors,
  type DigestJob,
} from "./job-digest-email.ts";

function job(overrides: Partial<DigestJob> = {}): DigestJob {
  return {
    title: "Frontend Engineer",
    company: "Acme",
    locations: ["Remote", "Denver, US"],
    salary: "$100,000 - $120,000",
    url: "https://jobs.example/1",
    applyUrl: "https://jobs.example/1/apply",
    score: 82,
    covered: [{ name: "TypeScript", tier: "required" }],
    missing: [
      { name: "GraphQL", tier: "preferred" },
      { name: "Docker", tier: "normal" },
    ],
    ...overrides,
  };
}

describe("escapeHtml", () => {
  it("escapes the five characters that matter in HTML text and attributes", () => {
    assert.equal(escapeHtml(`<a href="x">Tom & 'Jerry'</a>`), "&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;");
  });
  it("escapes & first so existing entities are not double-broken", () => {
    assert.equal(escapeHtml("&lt;"), "&amp;lt;");
  });
});

describe("safeHttpsUrl", () => {
  it("accepts https URLs (normalised) and nothing else", () => {
    assert.equal(safeHttpsUrl("https://jobs.example/a b"), "https://jobs.example/a%20b");
    assert.equal(safeHttpsUrl("  https://jobs.example/  "), "https://jobs.example/");
    for (const bad of ["http://jobs.example", "javascript:alert(1)", "data:text/html,hi", "//jobs.example", "jobs.example", "", "   ", "not a url"]) {
      assert.equal(safeHttpsUrl(bad), null, bad);
    }
    assert.equal(safeHttpsUrl(null), null);
    assert.equal(safeHttpsUrl(undefined), null);
  });
});

describe("scoreColors", () => {
  // The thresholds mirror scoreBlock() on the /matches page: 70 yellow, 40 bone, below that outlined.
  it("uses yellow at 70 and above, bone from 40, outlined below (both sides of each boundary)", () => {
    assert.equal(scoreColors(70).background, "#FFE500");
    assert.equal(scoreColors(69).background, "#F1EBDD");
    assert.equal(scoreColors(40).background, "#F1EBDD");
    assert.equal(scoreColors(39).background, "#0B0B0B");
    assert.equal(scoreColors(0).color, "#F1EBDD", "bone text on the black block");
    assert.equal(scoreColors(99).color, "#0B0B0B", "ink text on yellow");
    assert.equal(scoreColors(50).color, "#0B0B0B", "ink text on bone");
  });
});

describe("buildJobDigestEmail", () => {
  it("builds a subject with the number of picks and the best score", () => {
    const two = buildJobDigestEmail({ displayName: "Ada", jobs: [job({ score: 55 }), job({ score: 91 })] });
    assert.equal(two.subject, `${DIGEST_SUBJECT_PREFIX}: 2 picks, best 91%`);
    const one = buildJobDigestEmail({ displayName: "Ada", jobs: [job({ score: 12 })] });
    assert.equal(one.subject, `${DIGEST_SUBJECT_PREFIX}: 1 pick, best 12%`);
  });

  it("shows each job's title, company, score, rank, salary, locations and skills in both versions", () => {
    const { html, text } = buildJobDigestEmail({ displayName: "Ada", jobs: [job(), job({ title: "Backend Engineer", score: 45 })] });
    for (const part of [html, text]) {
      assert.ok(part.includes("Frontend Engineer"));
      assert.ok(part.includes("Backend Engineer"));
      assert.ok(part.includes("Acme"));
      assert.ok(part.includes("$100,000 - $120,000"));
      assert.ok(part.includes("Remote, Denver, US"));
      assert.ok(part.includes("TypeScript (required)"), "required is spelled out in words");
      assert.ok(part.includes("GraphQL (nice to have)"), "nice to have is spelled out in words");
      assert.ok(part.includes("Docker") && !part.includes("Docker ("), "a normal skill has no tier suffix");
    }
    assert.ok(html.includes("#1 match") && html.includes("#2 match"));
    assert.ok(html.includes(">82<span"), "the big percentage");
    assert.ok(text.includes("#1  82%") && text.includes("#2  45%"));
  });

  it("has Apply and job-page links only for usable https URLs", () => {
    const ok = buildJobDigestEmail({ displayName: "Ada", jobs: [job()] });
    assert.ok(ok.html.includes('href="https://jobs.example/1/apply"'));
    assert.ok(ok.html.includes('href="https://jobs.example/1"'));
    assert.ok(ok.text.includes("Apply: https://jobs.example/1/apply"));

    const bad = buildJobDigestEmail({ displayName: "Ada", jobs: [job({ url: "javascript:alert(1)", applyUrl: "http://insecure.example" })] });
    assert.ok(!bad.html.includes("javascript:"), "no javascript: link");
    assert.ok(!bad.html.includes("insecure.example"), "no plain-http link");
    assert.ok(!bad.html.includes("Apply"), "no Apply button without a usable link");
    assert.ok(!bad.text.includes("Apply:") && !bad.text.includes("Job page:"));
    assert.ok(bad.html.includes("Frontend Engineer"), "the title is still shown as plain text");
  });

  it("escapes everything that comes from outside the app (job text, skill names, display name)", () => {
    const evil = `<script>alert(1)</script>`;
    const { html, subject } = buildJobDigestEmail({
      displayName: evil,
      jobs: [
        job({
          title: evil,
          company: evil,
          locations: [evil],
          salary: evil,
          covered: [{ name: evil, tier: "normal" }],
          missing: [{ name: `"><img src=x onerror=alert(1)>`, tier: "required" }],
        }),
      ],
    });
    assert.ok(!html.includes("<script>"), "no script tag");
    assert.ok(!html.includes("<img"), "no injected image tag");
    assert.ok(html.includes("&lt;script&gt;"), "shown as harmless text instead");
    assert.ok(!subject.includes("<"), "job text is not in the subject at all");
  });

  it("greets by name, falling back to 'there' for a missing or blank name", () => {
    assert.ok(buildJobDigestEmail({ displayName: "Ada", jobs: [job()] }).html.includes("Hi Ada."));
    for (const displayName of [null, "", "   "]) {
      assert.ok(buildJobDigestEmail({ displayName, jobs: [job()] }).html.includes("Hi there."), JSON.stringify(displayName));
    }
  });

  it("adds a 'See all your matches' button only when SITE_URL is a usable https address", () => {
    const withSite = buildJobDigestEmail({ displayName: "Ada", jobs: [job()], siteUrl: "https://notlinkedin.example/ignored/path" });
    assert.ok(withSite.html.includes('href="https://notlinkedin.example/matches"'), "points at /matches on the site");
    assert.ok(withSite.text.includes("See all your matches: https://notlinkedin.example/matches"));
    for (const siteUrl of [undefined, null, "", "http://insecure.example", "javascript:alert(1)"]) {
      const without = buildJobDigestEmail({ displayName: "Ada", jobs: [job()], siteUrl });
      assert.ok(!without.html.includes("See all your matches"), String(siteUrl));
      assert.ok(!without.text.includes("See all your matches"), String(siteUrl));
    }
  });

  it("caps each skill list and says how many more there are (both sides of the cap)", () => {
    const names = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Skill${i}`, tier: "normal" as const }));
    const exactly = buildJobDigestEmail({ displayName: "Ada", jobs: [job({ covered: names(MAX_SKILLS_SHOWN), missing: [] })] });
    assert.ok(!exactly.html.includes("more</span>"), "no '+N more' at exactly the cap");
    const over = buildJobDigestEmail({ displayName: "Ada", jobs: [job({ covered: names(MAX_SKILLS_SHOWN + 3), missing: [] })] });
    assert.ok(over.html.includes("+3 more"));
    const justOver = buildJobDigestEmail({ displayName: "Ada", jobs: [job({ covered: names(MAX_SKILLS_SHOWN + 1), missing: [] })] });
    assert.ok(justOver.html.includes("+1 more"), "one past the cap already says '+1 more'");
    assert.ok(over.html.includes(`Skill${MAX_SKILLS_SHOWN - 1}`) && !over.html.includes(`Skill${MAX_SKILLS_SHOWN}<`), "the extra skills are not listed");
    assert.equal(MAX_SKILLS_SHOWN, 8, "pinned");
  });

  it("credits JobYap and states why the email arrives", () => {
    const { html, text } = buildJobDigestEmail({ displayName: "Ada", jobs: [job()] });
    for (const part of [html, text]) {
      assert.ok(part.includes("JobYap"));
      assert.ok(part.includes("early-access list"));
    }
  });

  it("refuses to build an email with no jobs (the caller must skip those people)", () => {
    assert.throws(() => buildJobDigestEmail({ displayName: "Ada", jobs: [] }), /at least one job/);
  });
});
