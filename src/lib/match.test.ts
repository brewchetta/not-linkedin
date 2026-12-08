// Tests for the Match program's scoring (src/lib/match.ts).
//
// Run them with:  npm test
// They use Node's built-in test runner, so there's nothing extra to install.
// match.ts has no database or network code, so these run instantly.
import test from "node:test";
import assert from "node:assert/strict";
import { analyzeJob, matchSkills, rankCandidates } from "./match.ts";

// A small "skills table" shared by most tests.
const vocabulary = ["Python", "SQL", "Kubernetes", "Go", "C", "C++", "C#", "Java", "JavaScript", "Node.js", "React"];

// Shorthand so each test only states what it cares about.
const run = (mySkills: string[], description: string, jobTitle = "Engineer") =>
  matchSkills({ mySkills, vocabulary, jobTitle, description });

test("a skill under Requirements outweighs one under Nice to have", () => {
  const description = `## Requirements
- Python

## Nice to have
- Kubernetes`;
  // The job's total is 3 + 0.5 points, plus 1 for requirements we can't see = 4.5.
  // Having only the required skill covers 3 of 4.5 (67%)...
  const withRequired = run(["Python"], description);
  // ...having only the nice-to-have covers 0.5 of 4.5 (11%).
  const withPreferred = run(["Kubernetes"], description);
  assert.equal(withRequired.score, 67);
  assert.equal(withPreferred.score, 11);
  assert.equal(withRequired.missing[0].name, "Kubernetes");
  assert.equal(withRequired.missing[0].tier, "preferred");
});

test("'Preferred qualifications' is preferred, not required", () => {
  const result = run([], "## Preferred qualifications\n- Python");
  assert.equal(result.missing[0].tier, "preferred");
});

test("an inline cue overrides the section, and the closest cue wins", () => {
  const result = run([], "## Requirements\n- Python required, Go preferred");
  const tiers = Object.fromEntries(result.missing.map((s) => [s.name, s.tier]));
  assert.equal(tiers.Python, "required");
  assert.equal(tiers.Go, "preferred");
});

test("a skill in the job title counts as required", () => {
  const result = run([], "We build things with Python.", "Senior Python Developer");
  assert.equal(result.missing[0].tier, "required");
});

test("repeat mentions add weight, with a cap", () => {
  const once = run([], "Python.").missing[0].weight;
  const twice = run([], "Python.\nMore Python.").missing[0].weight;
  const many = run([], Array(20).fill("Python.").join("\n")).missing[0].weight;
  assert.equal(once, 1);
  assert.equal(twice, 1.25);
  assert.equal(many, 2); // 1 + the 1.0 cap
});

test("skills with symbols are matched exactly", () => {
  const description = "We use C++, JavaScript and Node.js. C# is a plus.";
  const result = run(["C++", "Node.js"], description);
  const names = [...result.covered, ...result.missing].map((s) => s.name).sort();
  // "C" must not match inside "C++"/"C#", and "Java" must not match inside "JavaScript".
  assert.deepEqual(names, ["C#", "C++", "JavaScript", "Node.js"]);
  assert.deepEqual(result.covered.map((s) => s.name).sort(), ["C++", "Node.js"]);
});

test("short skill names are case-sensitive ('go' the word is not Go the language)", () => {
  assert.equal(run([], "Ready to go above and beyond.").score, null);
  assert.equal(run([], "Experience with Go.").missing[0].name, "Go");
});

test("a description with no known skills can't be scored (null, not 0)", () => {
  assert.equal(run(["Python"], "Great culture and free lunch.").score, null);
});

test("no overlap scores 0 and full overlap scores high but not 100", () => {
  assert.equal(run(["React"], "Python and SQL.").score, 0);
  // Covering both skills we spotted gives 2 of (2 + 1 unseen) = 67%, never 100%.
  assert.equal(run(["Python", "SQL"], "Python and SQL.").score, 67);
});

test("covering everything we spotted still isn't a perfect score", () => {
  const score = run(["Python"], "## Requirements\n- Python").score;
  assert.notEqual(score, null, "a job with a recognised skill must get a score");
  assert.ok(score! < 100, `expected less than 100, got ${score}`);
  assert.equal(score, 75); // Python required = 3 of (3 + 1 unseen) = 75%
});

test("more recognised skills means more confidence than just one", () => {
  const one = run(["Python"], "Python.").score!;
  const five = run(["Python", "SQL", "React", "Java", "Kubernetes"], "Python, SQL, React, Java, Kubernetes.").score!;
  assert.ok(five > one, `${five} should beat ${one}`);
});

test("common skills are recognised even when no user has entered them", () => {
  const result = matchSkills({ mySkills: [], vocabulary: [], jobTitle: "x", description: "Docker and Terraform." });
  assert.deepEqual(result.missing.map((s) => s.name).sort(), ["Docker", "Terraform"]);
});

test("the person's own skills count even if missing from the vocabulary list", () => {
  const result = matchSkills({ mySkills: ["Zig"], vocabulary: [], jobTitle: "x", description: "Zig experience." });
  assert.equal(result.score, 50); // 1 of (1 skill + 1 unseen)
});

test("matching ignores case and blank or repeated skill names", () => {
  const result = run(["python", "PYTHON", "  "], "Python and SQL.");
  assert.equal(result.covered.length, 1);
  assert.equal(result.score, 33); // 1 of (2 skills + 1 unseen)
});

// ---------- Ranking candidates for a company ----------

// Shorthand: a candidate is just a name plus a skill list.
const person = (name: string, skills: string[]) => ({ name, skills });
const job = analyzeJob({
  vocabulary,
  jobTitle: "Backend Engineer",
  description: `## Requirements
- Python
- SQL

## Nice to have
- Kubernetes`,
});

test("rankCandidates puts the best match first", () => {
  const ranked = rankCandidates(job, [
    person("Some", ["Python"]),
    person("Best", ["Python", "SQL", "Kubernetes"]),
    person("Most", ["Python", "SQL"]),
  ]);
  assert.deepEqual(ranked.map((r) => r.candidate.name), ["Best", "Most", "Some"]);
  assert.ok(ranked[0].score > ranked[1].score, `Best (${ranked[0].score}) should beat Most (${ranked[1].score})`);
  assert.ok(ranked[1].score > ranked[2].score, `Most (${ranked[1].score}) should beat Some (${ranked[2].score})`);
});

test("rankCandidates returns at most 5 by default, and honours a custom limit", () => {
  const many = Array.from({ length: 12 }, (_, i) => person(`P${i}`, ["Python"]));
  assert.equal(rankCandidates(job, many).length, 5);
  assert.equal(rankCandidates(job, many, 2).length, 2);
});

test("rankCandidates leaves out people who cover none of the job's skills", () => {
  const ranked = rankCandidates(job, [person("Match", ["SQL"]), person("None", ["React"]), person("Empty", [])]);
  assert.deepEqual(ranked.map((r) => r.candidate.name), ["Match"]);
});

test("rankCandidates keeps input order for an exact tie", () => {
  // Two candidates with identical coverage get identical scores, so neither beats
  // the other and they stay in the order they were given.
  const ranked = rankCandidates(job, [person("First", ["Python"]), person("Second", ["Python"])]);
  assert.deepEqual(ranked.map((r) => r.candidate.name), ["First", "Second"]);
});

test("rankCandidates returns nobody when the job lists no recognised skills", () => {
  const empty = analyzeJob({ vocabulary, jobTitle: "Friendly role", description: "Great culture." });
  assert.deepEqual(rankCandidates(empty, [person("A", ["Python"])]), []);
});

test("a neutral heading (Responsibilities, Benefits:) counts as a normal mention and ends the previous section", () => {
  // Each heading REPLACES the section we are in. So after "Requirements" (required), a
  // "Responsibilities" heading must switch back to "normal", otherwise every skill in the whole
  // rest of the posting would count triple. Both heading styles are used: markdown "##" and a "Name:" line.
  const description = `## Requirements
- Python

## Responsibilities
- Kubernetes

Benefits:
- SQL`;
  const skills = analyzeJob({ vocabulary, jobTitle: "Engineer", description });
  const byName = Object.fromEntries(skills.map((s) => [s.name, { tier: s.tier, weight: s.weight }]));
  assert.deepEqual(byName, {
    Python: { tier: "required", weight: 3 },
    Kubernetes: { tier: "normal", weight: 1 },
    SQL: { tier: "normal", weight: 1 },
  });
});

test("a heading after 'Nice to have' ends that section too (About us is not preferred)", () => {
  const description = `## Nice to have
- Go

## About us
- Java`;
  const tiers = Object.fromEntries(analyzeJob({ vocabulary, jobTitle: "Engineer", description }).map((s) => [s.name, s.tier]));
  assert.deepEqual(tiers, { Go: "preferred", Java: "normal" });
});

test("lines before any heading are normal mentions", () => {
  const skills = analyzeJob({ vocabulary, jobTitle: "Engineer", description: "We use Python every day." });
  assert.deepEqual(skills.map((s) => [s.name, s.tier, s.weight]), [["Python", "normal", 1]]);
});
