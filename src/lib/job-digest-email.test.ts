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
  DIGEST_UPDATES_SUBJECT_PREFIX,
  type DigestJob,
} from "./job-digest-email.ts";
import type { DigestSection } from "./job-digest-sections.ts";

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
      assert.ok(part.includes("you turned on the daily job-match email"));
    }
  });

  it("refuses to build an email with no jobs (the caller must skip those people)", () => {
    assert.throws(() => buildJobDigestEmail({ displayName: "Ada", jobs: [] }), /at least one job or one section/);
    // A section with no items counts as no section.
    assert.throws(
      () => buildJobDigestEmail({ displayName: "Ada", jobs: [], sections: [{ id: "x", heading: "H", items: [], moreNote: null }] }),
      /at least one job or one section/,
    );
  });
});

describe("buildJobDigestEmail extra sections", () => {
  const section = (overrides: Partial<DigestSection> = {}): DigestSection => ({
    id: "watched_listings",
    heading: "New at companies you watch",
    items: [
      { title: "Welder", meta: "Acme", url: "https://site.example/jobs/1" },
      { title: "Cook", meta: "", url: null },
    ],
    moreNote: "+2 more new listings",
    ...overrides,
  });

  it("draws each section's heading, items, links and more-note in both versions, after the jobs", () => {
    const email = buildJobDigestEmail({ displayName: "Ada", jobs: [job()], sections: [section()] });
    assert.ok(email.html.includes("New at companies you watch"));
    assert.ok(email.html.includes('href="https://site.example/jobs/1"'));
    assert.ok(email.html.includes("Welder") && email.html.includes("Cook"));
    assert.ok(email.html.includes("+2 more new listings"));
    assert.ok(email.html.indexOf("Frontend Engineer") < email.html.indexOf("New at companies you watch"), "jobs first");
    assert.ok(email.text.includes("NEW AT COMPANIES YOU WATCH"));
    assert.ok(email.text.includes("  - Welder (Acme)"));
    assert.ok(email.text.includes("    https://site.example/jobs/1"));
    assert.ok(email.text.includes("  - Cook\n"), "an item with no meta has no empty brackets");
    assert.ok(email.text.includes("  +2 more new listings"));
  });

  it("leaves the more-note out when there is none, and keeps the job subject when jobs exist", () => {
    const email = buildJobDigestEmail({ displayName: "Ada", jobs: [job()], sections: [section({ moreNote: null })] });
    assert.ok(!email.html.includes("more new listings"));
    assert.ok(email.subject.startsWith(DIGEST_SUBJECT_PREFIX));
  });

  it("sends an updates-only email when there are sections but no jobs", () => {
    const email = buildJobDigestEmail({ displayName: "Ada", jobs: [], sections: [section()], siteUrl: "https://site.example" });
    // 2 items in the section -> "2 items" (singular check below).
    assert.equal(email.subject, `${DIGEST_UPDATES_SUBJECT_PREFIX}: 2 items`);
    assert.ok(email.html.includes("Daily<br>updates"));
    assert.ok(email.html.includes("No new job matches today"));
    assert.ok(!email.html.includes("Job<br>matches"));
    assert.ok(!email.html.includes("See all your matches"), "no matches button without matches");
    assert.ok(!email.text.includes("See all your matches"));
    assert.ok(email.text.startsWith("DAILY UPDATES"));
    const one = buildJobDigestEmail({ displayName: "Ada", jobs: [], sections: [section({ items: [section().items[0]] })] });
    assert.equal(one.subject, `${DIGEST_UPDATES_SUBJECT_PREFIX}: 1 item`);
  });

  it("counts items across all sections in the updates-only subject", () => {
    const email = buildJobDigestEmail({
      displayName: null,
      jobs: [],
      sections: [section(), section({ id: "b", items: [{ title: "S", meta: "1 new comment", url: null }] })],
    });
    assert.equal(email.subject, `${DIGEST_UPDATES_SUBJECT_PREFIX}: 3 items`);
  });

  it("escapes hostile section text and refuses non-https links", () => {
    const hostile = section({
      heading: "<script>h</script>",
      items: [{ title: `<img src=x onerror="a">`, meta: "<b>m</b>", url: "javascript:alert(1)" }],
      moreNote: "<i>more</i>",
    });
    const email = buildJobDigestEmail({ displayName: "Ada", jobs: [job()], sections: [hostile] });
    for (const raw of ["<script>h", "<img src=x", "<b>m</b>", "<i>more</i>", "javascript:"]) {
      assert.ok(!email.html.includes(raw), `raw ${raw} must not appear in the HTML`);
    }
    assert.ok(email.html.includes("&lt;script&gt;h&lt;/script&gt;"));
    assert.ok(!email.text.includes("javascript:"));
  });
});

describe("buildJobDigestEmail unsubscribe footer and postal address", () => {
  const base = { displayName: "Ada", jobs: [job()] };
  it("shows the unsubscribe link and the postal address in both versions", () => {
    const e = buildJobDigestEmail({ ...base, unsubscribeUrl: "https://site.example/unsubscribe?u=1&k=daily_digest", postalAddress: "  Acme, 1 Main St, Denver, CO 80202  " });
    assert.ok(e.html.includes('href="https://site.example/unsubscribe?u=1&amp;k=daily_digest"'), "escaped in the attribute");
    assert.ok(e.html.includes(">Unsubscribe</a>"));
    assert.ok(e.html.includes("Acme, 1 Main St, Denver, CO 80202"));
    assert.ok(e.text.includes("Unsubscribe: https://site.example/unsubscribe?u=1&k=daily_digest"));
    assert.ok(e.text.includes("\nAcme, 1 Main St, Denver, CO 80202\n"), "trimmed");
  });
  it("leaves both out when not given, blank, or not https", () => {
    for (const extra of [{}, { unsubscribeUrl: null, postalAddress: "  " }, { unsubscribeUrl: "http://site.example/u" }, { unsubscribeUrl: "javascript:x" }]) {
      const e = buildJobDigestEmail({ ...base, ...extra });
      assert.ok(!e.html.includes("Unsubscribe</a>"), JSON.stringify(extra));
      assert.ok(!e.text.includes("Unsubscribe:"), JSON.stringify(extra));
    }
  });
  it("escapes a hostile postal address", () => {
    const e = buildJobDigestEmail({ ...base, postalAddress: "<script>x</script>" });
    assert.ok(!e.html.includes("<script>x"));
    assert.ok(e.html.includes("&lt;script&gt;x&lt;/script&gt;"));
  });
});
