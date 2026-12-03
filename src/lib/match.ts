// The "Match program": decides how well a person's skills fit a job posting.
//
// This is a PURE function file (no database, no network, no React), which makes
// it easy to understand and to test on its own (see match.test.ts).
//
// How it works, in plain words:
//   1. FIND the skills the job asks for: scan the description for every skill
//      name we already know (the `skills` table, i.e. every skill anyone has put
//      on a profile).
//   2. WEIGH each of those job skills by how the description treats it:
//        - "Requirements" / "must have" / "required"      -> counts a lot
//        - "Nice to have" / "preferred" / "a plus"        -> counts a little
//        - mentioned in the job title, or several times   -> counts more
//   3. SCORE = how much of the job's total weight the person covers.
//
// It's all simple text rules, no AI, so the result is predictable and you can
// see WHY a job scored the way it did. The numbers you might want to tweak are
// the named constants right below.

import { COMMON_SKILLS } from "./common-skills.ts";

// ---------- Tunable settings ----------

export type Tier = "required" | "normal" | "preferred";

// How much a skill counts in each tier. Being asked for as "required" is worth
// 3x a normal mention, and a "nice to have" is worth half.
const TIER_WEIGHT: Record<Tier, number> = { required: 3, normal: 1, preferred: 0.5 };

// An allowance for requirements we CAN'T see: a posting always asks for more than
// the skills we manage to recognise. We add this much weight to the "total"
// side of the score, so covering every skill we noticed still doesn't read as a
// perfect 100%. It also means a job where we spotted just ONE skill scores lower
// than a job where we spotted five and you cover all of them (more evidence =
// more confidence). 1 = the weight of one ordinary skill. Set to 0 to turn off.
const UNSEEN_REQUIREMENTS_WEIGHT = 1;

// Each extra time a skill is mentioned adds this much, up to the cap. (A skill
// the whole posting keeps coming back to is probably central to the job.)
const EXTRA_MENTION_BONUS = 0.25;
const MAX_MENTION_BONUS = 1;

// Section headings that tell us what the lines under them mean. We test
// PREFERRED first, because "Preferred qualifications" contains the word
// "qualifications" too and must not be treated as required.
const PREFERRED_HEADING = /nice[\s-]?to[\s-]?have|preferred|bonus|good to have|desirable|a plus|extra credit/i;
const REQUIRED_HEADING =
  /require|qualification|must[\s-]?have|what you(?:'|’)?ll need|what we(?:'|’)?re looking for|minimum|you have|you bring/i;

// Words inside a sentence that change how ONE skill counts, e.g. "Go is a plus".
const PREFERRED_CUE = /\b(preferred|ideally|nice to have|a plus|bonus|desirable)\b/gi;
const REQUIRED_CUE = /\b(required|requires?|must|essential|mandatory)\b/gi;
// A cue only applies to a skill if it's this close (in characters) to the skill.
const CUE_DISTANCE = 80;

// ---------- Types ----------

// One skill the JOB asks for, with how much it counts.
export type JobSkill = { name: string; weight: number; tier: Tier };

export type MatchResult = {
  // 0-99: the share of the job's (weighted) skills the person has, with a small
  // allowance for requirements we couldn't recognise, so it never reaches 100.
  // `null` means "can't tell": the description mentions none of the skills we know.
  score: number | null;
  // Job skills the person has.
  covered: JobSkill[];
  // Job skills the person doesn't list, most important first.
  missing: JobSkill[];
};

// For picking "the most important tier" when a skill shows up several times.
const TIER_RANK: Record<Tier, number> = { preferred: 0, normal: 1, required: 2 };

// ---------- Text helpers ----------

// Skill names are free text typed by users, e.g. "C++" or "Node.js". In a
// regular expression characters like + . ( ) have special meanings, so we put a
// backslash in front of each one. Without this, "C++" would crash the regex
// ("nothing to repeat") and "Node.js" would also match "NodeXjs".
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// A regex that finds `skill` as a whole word/phrase.
// Why not just \b (word boundary)? \b treats "+" and "#" as non-word
// characters, so it can't tell "C" from "C++" or "C#". Instead we say:
//   (?<![A-Za-z0-9])      - the character BEFORE must not be a letter/digit
//                           (so "Script" doesn't match inside "JavaScript")
//   (?![A-Za-z0-9+#])     - the character AFTER must not be a letter, digit, + or #
//                           (so "C" doesn't match inside "C++" or "C#",
//                            and "Java" doesn't match the start of "JavaScript")
// Very short names (3 letters or fewer, like "Go", "R", "C") are matched
// CASE-SENSITIVELY, otherwise "Go" would match the everyday word "go".
function skillRegex(skill: string): RegExp {
  const flags = skill.length <= 3 ? "g" : "gi";
  return new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(skill)}(?![A-Za-z0-9+#])`, flags);
}

// If this line is a section heading, returns its text; otherwise null.
// Job descriptions come as markdown, so headings look like "## Requirements",
// "**Nice to have**", or a short line ending in a colon ("What you'll need:").
function headingText(line: string): string | null {
  const hashes = line.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
  if (hashes) return hashes[1];
  const bold = line.match(/^\s*(?:\*\*|__)(.+?)(?:\*\*|__)\s*:?\s*$/);
  if (bold) return bold[1];
  const colon = line.match(/^\s*([^-*•\d\s][^.!?]{0,58}):\s*$/);
  return colon ? colon[1] : null;
}

// What kind of section is this heading?
function tierForHeading(heading: string): Tier {
  if (PREFERRED_HEADING.test(heading)) return "preferred";
  if (REQUIRED_HEADING.test(heading)) return "required";
  return "normal"; // "Responsibilities", "Benefits", "About us"...
}

// Looks for a "required"/"preferred" word close to the skill's position in the
// line. If both kinds are nearby, the closer one wins ("Python required, Go
// preferred" gives each skill its own cue). Returns null if there's no cue.
function cueTier(line: string, at: number): Tier | null {
  let best: { tier: Tier; distance: number } | null = null;
  const scan = (re: RegExp, tier: Tier) => {
    for (const m of line.matchAll(re)) {
      const distance = Math.abs((m.index ?? 0) - at);
      if (distance <= CUE_DISTANCE && (!best || distance < best.distance)) best = { tier, distance };
    }
  };
  scan(PREFERRED_CUE, "preferred");
  scan(REQUIRED_CUE, "required");
  return (best as { tier: Tier } | null)?.tier ?? null;
}

// ---------- The main functions ----------
//
// Matching is split into two steps so it can be reused:
//   analyzeJob()  - read the JOB once: which skills does it ask for, and how much
//                   does each count?  (the expensive, text-scanning part)
//   scoreJob()    - compare ONE person's skills to that list (cheap).
// Checking one person against many jobs (the /matches page) calls analyzeJob once
// per job. Ranking many people for ONE job (a company's top candidates) calls
// analyzeJob once and scoreJob once per person. matchSkills() does both steps in
// one go for the simple case.

// Clean a list of names: trim, drop blanks, drop repeats ignoring case.
function cleanNames(names: string[]): string[] {
  const seen = new Set<string>();
  return names.map((s) => s.trim()).filter((s) => s && !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase()));
}

// Step 1: which skills does this job ask for, and how much does each count?
// Returns an empty list when the description mentions no skill we know.
export function analyzeJob(input: {
  // Every skill name we know about (the `skills` table). On top of this we always
  // add the built-in COMMON_SKILLS list, so a job's skills are noticed even when
  // nobody has entered them on a profile yet.
  vocabulary: string[];
  jobTitle: string;
  // The job description (markdown).
  description: string;
}): JobSkill[] {
  const { jobTitle, description } = input;
  const vocabulary = cleanNames([...COMMON_SKILLS, ...input.vocabulary]);

  // Cheap first pass: which known skills appear in the description at all? Only
  // those need the line-by-line analysis below.
  const present = vocabulary.filter((s) => description.search(skillRegex(s)) !== -1);
  if (present.length === 0) return [];

  // Per skill: how many times it was mentioned, and the strongest tier seen.
  const found = new Map<string, { mentions: number; tier: Tier }>();
  const note = (skill: string, tier: Tier) => {
    const prev = found.get(skill);
    if (!prev) return found.set(skill, { mentions: 1, tier });
    prev.mentions += 1;
    if (TIER_RANK[tier] > TIER_RANK[prev.tier]) prev.tier = tier;
  };

  // A skill in the job TITLE is what the job is about: treat as required.
  for (const skill of present) {
    if (jobTitle.search(skillRegex(skill)) !== -1) note(skill, "required");
  }

  // Walk the description line by line, remembering which section we're in.
  let section: Tier = "normal";
  for (const line of description.split("\n")) {
    const heading = headingText(line);
    if (heading !== null) {
      section = tierForHeading(heading);
      continue; // a heading isn't content, so don't count mentions in it
    }
    for (const skill of present) {
      for (const m of line.matchAll(skillRegex(skill))) {
        // A cue right next to the skill beats the section it sits in.
        note(skill, cueTier(line, m.index ?? 0) ?? section);
      }
    }
  }

  // Turn the tallies into weighted job skills. (A skill found only inside a heading
  // line is never noted, so it correctly doesn't appear here.)
  return [...found].map(([name, { mentions, tier }]) => ({
    name,
    tier,
    weight: TIER_WEIGHT[tier] + Math.min(MAX_MENTION_BONUS, (mentions - 1) * EXTRA_MENTION_BONUS),
  }));
}

// Step 2: how well does one person's skill list cover the job's skills?
export function scoreJob(jobSkills: JobSkill[], mySkills: string[]): MatchResult {
  // No recognised skills in the job: we can't say anything meaningful.
  if (jobSkills.length === 0) return { score: null, covered: [], missing: [] };

  const mine = new Set(cleanNames(mySkills).map((s) => s.toLowerCase()));
  const byImportance = (a: JobSkill, b: JobSkill) => b.weight - a.weight || a.name.localeCompare(b.name);
  const covered = jobSkills.filter((s) => mine.has(s.name.toLowerCase())).sort(byImportance);
  const missing = jobSkills.filter((s) => !mine.has(s.name.toLowerCase())).sort(byImportance);

  // Score = weight you cover / (weight of everything we spotted + an allowance for
  // requirements we didn't recognise). See UNSEEN_REQUIREMENTS_WEIGHT above.
  const total = jobSkills.reduce((sum, s) => sum + s.weight, 0) + UNSEEN_REQUIREMENTS_WEIGHT;
  const have = covered.reduce((sum, s) => sum + s.weight, 0);
  return { score: Math.round((have / total) * 100), covered, missing };
}

// Both steps in one call: score one person against one job.
export function matchSkills(input: {
  // The person's own skills.
  mySkills: string[];
  vocabulary: string[];
  jobTitle: string;
  description: string;
}): MatchResult {
  // The person's own skills are added to the vocabulary, so they count even if the
  // vocabulary list we were given was cut short.
  const jobSkills = analyzeJob({
    vocabulary: [...input.vocabulary, ...input.mySkills],
    jobTitle: input.jobTitle,
    description: input.description,
  });
  return scoreJob(jobSkills, input.mySkills);
}

// ---------- Ranking candidates for a company ----------

// How many candidates a company sees per job listing.
export const TOP_MATCH_COUNT = 5;

// A candidate that made the list, with the details we show.
export type RankedCandidate<T> = { candidate: T; score: number; match: MatchResult };

// Finds the best-matching people for ONE job. `jobSkills` comes from analyzeJob().
// People who cover none of the job's skills are left out: they aren't matches, even
// if fewer than `limit` people remain.
export function rankCandidates<T extends { skills: string[] }>(
  jobSkills: JobSkill[],
  candidates: T[],
  limit = TOP_MATCH_COUNT,
): RankedCandidate<T>[] {
  const ranked: RankedCandidate<T>[] = [];
  for (const candidate of candidates) {
    const match = scoreJob(jobSkills, candidate.skills);
    if (match.score === null || match.covered.length === 0) continue;
    ranked.push({ candidate, score: match.score, match });
  }
  // Highest score first; on a tie, whoever covers more of the job's skills.
  // (Array.sort is stable, so remaining ties keep the order we got them in.)
  ranked.sort((a, b) => b.score - a.score || b.match.covered.length - a.match.covered.length);
  return ranked.slice(0, limit);
}
