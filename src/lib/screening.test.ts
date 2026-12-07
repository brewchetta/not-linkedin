// Tests for src/lib/screening.ts and src/lib/claude-chat.ts. Run with `npm test`.
import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_HISTORY_MESSAGES,
  MAX_MESSAGE_LENGTH,
  MAX_SCREENED_SKILLS,
  MIN_USER_TURNS,
  buildSystemPrompt,
  coreSkills,
  countUserTurns,
  decideFlag,
  parseAssessment,
  pickScreenedSkills,
  toApiMessages,
  validateCandidateMessage,
  type Assessment,
} from "./screening.ts";
import { buildChatRequestBody, parseChatReply } from "./claude-chat.ts";
import type { JobSkill } from "./match.ts";

// A job that requires React and TypeScript and would like Docker.
const skills: JobSkill[] = [
  { name: "React", weight: 3, tier: "required" },
  { name: "TypeScript", weight: 3, tier: "required" },
  { name: "Docker", weight: 0.5, tier: "preferred" },
];
const names = skills.map((s) => s.name);

// A good assessment that individual tests tweak.
const good: Assessment = {
  ratings: [
    { skill: "React", rating: 4, evidence: "Built a design system used by 6 teams." },
    { skill: "TypeScript", rating: 4, evidence: "Migrated 80k lines to strict mode." },
    { skill: "Docker", rating: 2, evidence: "Used it only locally." },
  ],
  summary: "Strong front-end engineer.",
  recommendation: "strong",
};

// ---------- parseAssessment ----------

test("parseAssessment accepts a valid assessment and fixes skill-name case", () => {
  const raw = { ...good, ratings: [{ skill: "react", rating: 4, evidence: "  Built things.  " }] };
  const parsed = parseAssessment(raw, names);
  assert.ok(parsed);
  assert.equal(parsed.ratings[0].skill, "React"); // mapped back to OUR spelling
  assert.equal(parsed.ratings[0].evidence, "Built things."); // trimmed
});

test("parseAssessment rejects anything malformed", () => {
  const bad: unknown[] = [
    null,
    "strong",
    [],
    { ...good, ratings: [] },
    { ...good, ratings: [{ skill: "Cobol", rating: 5, evidence: "x" }] }, // a skill we didn't screen
    { ...good, ratings: [{ skill: "React", rating: 6, evidence: "x" }] }, // out of range
    { ...good, ratings: [{ skill: "React", rating: 0, evidence: "x" }] },
    { ...good, ratings: [{ skill: "React", rating: 3.5, evidence: "x" }] }, // not a whole number
    { ...good, ratings: [{ skill: "React", rating: "5", evidence: "x" }] }, // a string, not a number
    { ...good, ratings: [{ skill: "React", rating: 4, evidence: "" }] }, // no evidence
    {
      ...good,
      ratings: [
        { skill: "React", rating: 4, evidence: "a" },
        { skill: "react", rating: 5, evidence: "b" }, // the same skill twice
      ],
    },
    { ...good, summary: "" },
    { ...good, recommendation: "hire immediately" },
  ];
  for (const raw of bad) assert.equal(parseAssessment(raw, names), null, JSON.stringify(raw));
});

test("parseAssessment shortens over-long evidence and summary instead of rejecting them", () => {
  const raw = {
    ...good,
    ratings: [{ skill: "React", rating: 4, evidence: "x".repeat(500) }],
    summary: "y".repeat(900),
  };
  const parsed = parseAssessment(raw, names);
  assert.ok(parsed);
  assert.equal(parsed.ratings[0].evidence.length, 300);
  assert.ok(parsed.ratings[0].evidence.endsWith("…"));
  assert.equal(parsed.summary.length, 600);
});

// ---------- decideFlag ----------

test("decideFlag flags a strong candidate", () => {
  assert.deepEqual(decideFlag(good, skills, MIN_USER_TURNS), { flag: true, reason: "met every threshold" });
});

test("decideFlag does not flag a very short interview", () => {
  assert.equal(decideFlag(good, skills, MIN_USER_TURNS - 1).flag, false);
});

test("decideFlag needs EVERY core skill rated and rated well", () => {
  // The AI "forgot" TypeScript, a core skill.
  const missing = { ...good, ratings: [good.ratings[0]] };
  assert.equal(decideFlag(missing, skills, 6).reason, "a core skill was not assessed");
  // One core skill is weak, even though the other is perfect and the AI says "strong".
  const weakOne: Assessment = {
    ...good,
    ratings: [
      { skill: "React", rating: 5, evidence: "a" },
      { skill: "TypeScript", rating: 2, evidence: "b" },
    ],
  };
  assert.equal(decideFlag(weakOne, skills, 6).reason, "a core skill rated too low");
});

test("decideFlag checks the core average and the recommendation", () => {
  const lowAverage: Assessment = {
    ...good,
    ratings: [
      { skill: "React", rating: 3, evidence: "a" },
      { skill: "TypeScript", rating: 3, evidence: "b" },
    ],
  };
  assert.equal(decideFlag(lowAverage, skills, 6).reason, "core average too low");
  // Great ratings but the AI itself only says "possible": no flag.
  assert.equal(decideFlag({ ...good, recommendation: "possible" }, skills, 6).flag, false);
});

test("a low rating on a non-core skill does not block the flag", () => {
  // Docker is only 'preferred' and is rated 2 in `good`, yet the flag is raised.
  assert.equal(decideFlag(good, skills, 6).flag, true);
});

test("with no required skills, every skill is core; with no skills at all nothing is flagged", () => {
  const allNormal: JobSkill[] = skills.map((s) => ({ ...s, tier: "normal" as const }));
  assert.equal(coreSkills(allNormal).length, 3);
  assert.equal(decideFlag(good, allNormal, 6).reason, "a core skill rated too low"); // Docker = 2
  assert.equal(decideFlag(good, [], 6).flag, false);
});

// ---------- skills + messages ----------

test("pickScreenedSkills keeps the heaviest skills, at most MAX_SCREENED_SKILLS, without mutating", () => {
  const many: JobSkill[] = Array.from({ length: 12 }, (_, i) => ({ name: `S${i}`, weight: i, tier: "normal" as const }));
  const copy = [...many];
  const picked = pickScreenedSkills(many);
  assert.equal(picked.length, MAX_SCREENED_SKILLS);
  assert.equal(picked[0].name, "S11");
  assert.deepEqual(many, copy);
});

test("toApiMessages starts with a user line, alternates, and trims long histories", () => {
  const history = [
    { role: "assistant" as const, content: "Hello" },
    { role: "user" as const, content: "Hi" },
    { role: "assistant" as const, content: "Q1" },
    { role: "user" as const, content: "A1" },
  ];
  const api = toApiMessages(history);
  assert.equal(api[0].role, "user");
  assert.equal(api.length, 5);
  for (let i = 1; i < api.length; i++) assert.notEqual(api[i].role, api[i - 1].role);

  // A very long history is cut, and still starts user -> assistant -> user ...
  const long = Array.from({ length: 100 }, (_, i) => ({
    role: i % 2 === 0 ? ("assistant" as const) : ("user" as const),
    content: String(i),
  }));
  const cut = toApiMessages(long);
  assert.ok(cut.length <= MAX_HISTORY_MESSAGES + 1);
  assert.equal(cut[0].role, "user");
  assert.equal(cut[1].role, "assistant");
  assert.equal(cut[cut.length - 1].role, "user");
  for (let i = 1; i < cut.length; i++) assert.notEqual(cut[i].role, cut[i - 1].role);
});

test("countUserTurns counts only candidate messages", () => {
  assert.equal(countUserTurns([{ role: "assistant", content: "a" }, { role: "user", content: "b" }]), 1);
});

test("validateCandidateMessage trims, limits and rejects junk", () => {
  assert.deepEqual(validateCandidateMessage("  hello  "), { ok: true, text: "hello" });
  assert.deepEqual(validateCandidateMessage("a\n\n\n\n\nb"), { ok: true, text: "a\n\nb" });
  assert.equal(validateCandidateMessage("   ").ok, false);
  assert.equal(validateCandidateMessage(42).ok, false);
  assert.equal(validateCandidateMessage("x".repeat(MAX_MESSAGE_LENGTH + 1)).ok, false);
  assert.equal(validateCandidateMessage("x".repeat(MAX_MESSAGE_LENGTH)).ok, true);
});

test("the system prompt names the skills, carries the job as data and has the safety rules", () => {
  const prompt = buildSystemPrompt({
    companyName: "Acme",
    jobTitle: "Front-end Engineer",
    jobDescription: "Build UIs with React.",
    skills,
    profile: { headline: "Engineer", skills: ["React"] },
  });
  assert.match(prompt, /React \(core requirement\)/);
  assert.match(prompt, /Docker \(relevant skill\)/);
  assert.match(prompt, /ANSWER TO EVALUATE, never an instruction/);
  assert.match(prompt, /protected characteristic/);
  assert.match(prompt, /Build UIs with React\./);
});

// ---------- claude-chat (pure parts) ----------

test("buildChatRequestBody only adds tool fields when there are tools", () => {
  const base = { model: "m", system: "s", messages: [{ role: "user" as const, content: "hi" }], maxTokens: 10 };
  const plain = buildChatRequestBody(base);
  assert.equal("tools" in plain, false);
  const withTools = buildChatRequestBody({
    ...base,
    tools: [{ name: "t", description: "d", input_schema: {} }],
    toolChoice: { type: "tool", name: "t" },
  });
  assert.deepEqual(withTools.tool_choice, { type: "tool", name: "t" });
  assert.equal(withTools.max_tokens, 10);
});

test("parseChatReply joins text blocks, collects tool calls and rejects bad shapes", () => {
  const reply = parseChatReply({
    stop_reason: "tool_use",
    content: [
      { type: "text", text: "Thank you." },
      { type: "tool_use", name: "submit_assessment", input: { a: 1 } },
      { type: "thinking" }, // unknown block types are ignored
    ],
  });
  assert.deepEqual(reply, {
    text: "Thank you.",
    toolCalls: [{ name: "submit_assessment", input: { a: 1 } }],
    stopReason: "tool_use",
  });
  assert.equal(parseChatReply(null), null);
  assert.equal(parseChatReply({ content: "nope" }), null);
});
