// The rules every knowledge-base document must follow, as code.
//
// WHAT THE KNOWLEDGE BASE IS: a folder of Markdown documents (`knowledge/`) with career advice and
// "how NotLinkedIn works" help. Later, a separate step will cut each document into small pieces
// ("chunks"), turn each chunk into numbers (an "embedding") and store them in a vector database, so
// the chatbot can look up the pieces that answer a question.
//
// WHY THIS FILE EXISTS: a chunk is only useful if it still makes sense when it is read ALONE, away
// from the rest of its document. So the documents follow strict rules (one topic per file, `##`
// sections that stand on their own, 150 to 400 words, no "as mentioned above"). Rules that nobody
// checks get broken, so this file checks them, and `knowledge.test.ts` runs the checks over every real
// file, which means a badly formed document fails `npm test` (and CI) instead of quietly producing
// poor chunks months later.
//
// This file is PURE: it takes text in and gives results out. It does not read files (the test does),
// and it has no `server-only` or `@/` imports, so Node can run it in tests. It also has no npm
// dependencies: the front matter format is small enough to parse by hand (see parseFrontMatter).
//
// The authoring guide for humans is `knowledge/README.md`.

// ---------- The allowed values (one place, so the guide, the checks and the tests agree) ----------

// The folders under knowledge/. The first part of a document's path must be one of these, and the
// `area` field must repeat it (so moving a file without updating it is caught).
export const AREAS = [
  "resumes",
  "interviews",
  "search",
  "offers",
  "employers",
  "industries",
  "skills",
  "work",
  "site",
  "employers-guide",
  "templates",
  "glossary",
  "portfolio",
] as const;

export const AUDIENCES = ["person", "company", "both"] as const;
export const LEVELS = ["student", "early", "mid", "senior", "all"] as const;

// "draft" = written but not yet fact-checked by a person; only "reviewed" documents should ever be
// embedded (that filter is a later step: this file only checks the value is valid).
export const STATUSES = ["draft", "reviewed"] as const;

// The kinds of interview question that have a strategy document (interviews/question-types/).
export const QUESTION_TYPES = [
  "behavioral",
  "situational",
  "introduction",
  "weakness-failure-conflict",
  "leadership",
  "motivation",
  "technical",
  "case-estimation",
  "culture-fit",
  "curveball",
  "compensation",
  "inappropriate",
  "questions-for-employer",
] as const;

// How much a portfolio matters in a field: "expected" (hiring managers look for one), "helpful"
// (it can set you apart) or "rare" (it is unusual, so the document says what to show instead).
export const PORTFOLIO_APPLICABILITIES = ["expected", "helpful", "rare"] as const;

// Pages a document may point a reader to (front matter `site_links`). Only paths that exist in this
// app: a link to a page we don't have would send the reader (and the chatbot) nowhere.
export const ALLOWED_SITE_LINKS = ["/matches", "/search", "/profile/edit", "/shortlist", "/login", "/signup"] as const;

// ---------- The size limits ----------

// Words per `##` section. Too short and a chunk carries too little to be found or understood; too
// long and one chunk mixes several ideas, which makes retrieval vaguer. Every number here is a
// policy decision (pinned by a test), not a technical limit.
export const MIN_SECTION_WORDS = 150;
export const MAX_SECTION_WORDS = 400;

// Some documents are made of many tiny self-contained entries on purpose: a glossary has one term
// per section and a templates file one message per section. These are still good chunks even when
// short, so these areas get a lower minimum (the maximum is the same).
export const ATOMIC_AREAS: readonly string[] = ["glossary", "templates"];
export const ATOMIC_MIN_SECTION_WORDS = 30;

export const MIN_TITLE_LENGTH = 3;
export const MAX_TITLE_LENGTH = 80;
export const MIN_SUMMARY_LENGTH = 20;
export const MAX_SUMMARY_LENGTH = 200;
export const MAX_TAGS = 8;

// ---------- Body rules ----------

// Phrases that only work if the reader can see the rest of the document. A retrieved chunk can't,
// so each section must repeat what it needs instead of pointing at its neighbours.
export const CROSS_REFERENCE_PHRASES: readonly RegExp[] = [
  /\bas (mentioned|discussed|described|noted|explained|covered|shown|seen) (above|below|earlier|before|previously)\b/i,
  /\b(see|refer to|read|look) (above|below)\b/i,
  /\b(the )?(previous|preceding|next|following) section\b/i,
  /\b(above|below)[ -]mentioned\b/i,
  /\bmore on this later\b/i,
];

// The exact headings every interview question-type document has (in this order): what the kind of
// question is, why it is asked, a reusable strategy, a worked example and the mistakes. The last
// one covers both pitfalls and look-alike variations.
export const QUESTION_TYPE_SECTIONS = [
  "What this kind of question is",
  "Why interviewers ask it",
  "A strategy you can reuse",
  "Worked example",
  "Pitfalls and variations",
] as const;

// ---------- Types ----------

export type DocMeta = {
  id: string;
  title: string;
  area: (typeof AREAS)[number];
  audience: (typeof AUDIENCES)[number];
  level: (typeof LEVELS)[number];
  tags: string[];
  summary: string;
  status: (typeof STATUSES)[number];
  last_reviewed: string; // YYYY-MM-DD
  site_links: string[]; // [] when the document has none
  question_type?: (typeof QUESTION_TYPES)[number];
  portfolio_applicability?: (typeof PORTFOLIO_APPLICABILITIES)[number];
};

export type DocSection = {
  heading: string;
  body: string; // the section text without its heading line, trimmed
  words: number;
};

export type KnowledgeDoc = {
  meta: DocMeta;
  title: string; // the `#` heading (equal to meta.title; checked)
  sections: DocSection[];
};

// `errors` lists EVERY problem found, not just the first, so an author fixes a document in one go.
export type ParseResult = { ok: true; doc: KnowledgeDoc } | { ok: false; errors: string[] };

// What the future chunker will store for one section: the text to embed plus the metadata that
// travels with it. `text` starts with the "title > heading" breadcrumb so the chunk names its own
// topic even when it is read alone.
export type DocChunk = {
  chunkId: string; // "<doc id>#<position>", the position is 1-based, so ids don't change unless sections are reordered
  docId: string;
  breadcrumb: string;
  text: string;
};

// ---------- Small helpers ----------

// Words = runs of non-space characters. Deliberately simple and the same rule everywhere.
export function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed === "" ? 0 : trimmed.split(/\s+/).length;
}

function isOneOf<T extends string>(list: readonly T[], value: string): value is T {
  return (list as readonly string[]).includes(value);
}

// "2026-12-09" must be a REAL date: the regex alone would accept 2026-02-31, so we also build the
// date and check it reads back the same.
function isRealDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

// The id a file must have, worked out from its path: "interviews/question-types/behavioral.md"
// becomes "interviews-question-types-behavioral". (Slashes become dashes, the ".md" goes.)
export function expectedIdForPath(path: string): string {
  return path.replace(/\.md$/, "").replace(/\//g, "-");
}

// ---------- Front matter ----------

// Front matter is the block between two `---` lines at the very top of the file:
//
//   ---
//   id: resumes-achievement-bullets
//   tags: [resume, bullets]
//   ---
//
// Each line is `key: value`. A value in square brackets is a list (items separated by commas).
// That is ALL the syntax we support: no quotes, no nesting, no comments (so a summary can safely
// contain a `#` or a `:`). Anything else is reported as an error instead of being guessed at.
type RawFrontMatter = { fields: Map<string, string>; body: string; errors: string[] };

function parseFrontMatter(text: string): RawFrontMatter {
  const errors: string[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const fields = new Map<string, string>();

  if (lines[0] !== "---") {
    return { fields, body: text, errors: ["the file must start with a --- line (front matter)"] };
  }
  const end = lines.indexOf("---", 1);
  if (end === -1) {
    return { fields, body: "", errors: ["front matter is not closed: add a second --- line"] };
  }

  for (const [i, line] of lines.slice(1, end).entries()) {
    if (line.trim() === "") continue;
    const m = /^([a-z_]+): (.*)$/.exec(line);
    if (!m) {
      errors.push(`front matter line ${i + 1} is not "key: value": ${JSON.stringify(line.slice(0, 60))}`);
      continue;
    }
    if (fields.has(m[1])) {
      errors.push(`front matter field "${m[1]}" appears twice`);
      continue;
    }
    fields.set(m[1], m[2].trim());
  }
  return { fields, body: lines.slice(end + 1).join("\n"), errors };
}

// "[a, b, c]" -> ["a","b","c"]; "[]" -> []; anything not in brackets -> null (an error for the caller).
function parseList(value: string): string[] | null {
  const m = /^\[(.*)\]$/.exec(value);
  if (!m) return null;
  return m[1]
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

// Every key a document may have. An unknown key is almost always a typo ("sumary:"), so it is an
// error rather than being ignored.
const KNOWN_FIELDS = [
  "id",
  "title",
  "area",
  "audience",
  "level",
  "tags",
  "summary",
  "status",
  "last_reviewed",
  "site_links",
  "question_type",
  "portfolio_applicability",
] as const;
const REQUIRED_FIELDS = ["id", "title", "area", "audience", "level", "tags", "summary", "status", "last_reviewed"] as const;

// ---------- The body ----------

type RawBody = { title: string | null; sections: DocSection[]; errors: string[] };

function parseBody(body: string): RawBody {
  const errors: string[] = [];
  const lines = body.split("\n");
  let title: string | null = null;
  const sections: DocSection[] = [];
  let current: { heading: string; lines: string[] } | null = null;
  // Text that appears before the first `##` (between the title and the first section) belongs to no
  // chunk, so it would be lost to the chatbot: not allowed.
  let strayText = false;

  const closeSection = () => {
    if (!current) return;
    const text = current.lines.join("\n").trim();
    sections.push({ heading: current.heading, body: text, words: countWords(text) });
    current = null;
  };

  for (const line of lines) {
    const h = /^(#{1,6})\s+(.*?)\s*$/.exec(line);
    if (h) {
      const level = h[1].length;
      if (level === 1) {
        if (title !== null) errors.push(`a second # title was found ("${h[2]}"): a document has exactly one`);
        else title = h[2];
        closeSection();
        continue;
      }
      if (level === 2) {
        closeSection();
        current = { heading: h[2], lines: [] };
        continue;
      }
      errors.push(`heading "${h[2]}" is level ${level}: only # (title) and ## (sections) are allowed, because chunks are cut at ##`);
      continue;
    }
    if (current) current.lines.push(line);
    else if (line.trim() !== "") strayText = true;
  }
  closeSection();

  if (title === null) errors.push("the body must start with a # title line");
  if (strayText) errors.push("there is text before the first ## section: it belongs to no chunk, so move it into a section");
  if (sections.length === 0) errors.push("the document has no ## sections");
  return { title, sections, errors };
}

// ---------- The main check ----------

// `path` is relative to the knowledge folder with forward slashes ("site/how-job-matches-work.md");
// `text` is the whole file. Returns the parsed document, or EVERY problem found.
export function parseKnowledgeDoc(path: string, text: string): ParseResult {
  const errors: string[] = [];
  const fail = (message: string) => errors.push(message);

  // --- the path itself ---
  const pathArea = path.split("/")[0];
  if (!path.endsWith(".md")) fail("the file name must end in .md");
  if (!/^[a-z0-9-]+(\/[a-z0-9-]+)*\.md$/.test(path)) {
    fail("the path may only contain lowercase letters, digits, dashes and / (and end in .md)");
  }
  if (path.split("/").length < 2) fail("a document must sit inside an area folder, like site/how-job-matches-work.md");
  if (!isOneOf(AREAS, pathArea)) fail(`the first folder "${pathArea}" is not a known area (${AREAS.join(", ")})`);

  // --- front matter ---
  const fm = parseFrontMatter(text);
  errors.push(...fm.errors);
  const f = fm.fields;

  for (const key of f.keys()) {
    if (!isOneOf(KNOWN_FIELDS, key)) fail(`unknown front matter field "${key}"`);
  }
  for (const key of REQUIRED_FIELDS) {
    if (fm.errors.length === 0 && !f.has(key)) fail(`front matter field "${key}" is missing`);
  }

  const get = (key: string) => f.get(key) ?? "";

  if (f.has("id")) {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(get("id"))) fail('field "id" must be lowercase words joined by dashes');
    else if (get("id") !== expectedIdForPath(path)) {
      fail(`field "id" is "${get("id")}" but the path ${path} requires "${expectedIdForPath(path)}"`);
    }
  }
  if (f.has("title") && (get("title").length < MIN_TITLE_LENGTH || get("title").length > MAX_TITLE_LENGTH)) {
    fail(`field "title" must be ${MIN_TITLE_LENGTH} to ${MAX_TITLE_LENGTH} characters`);
  }
  if (f.has("area") && !isOneOf(AREAS, get("area"))) fail(`field "area" must be one of: ${AREAS.join(", ")}`);
  else if (f.has("area") && get("area") !== pathArea) fail(`field "area" is "${get("area")}" but the file is in the "${pathArea}" folder`);
  if (f.has("audience") && !isOneOf(AUDIENCES, get("audience"))) fail(`field "audience" must be one of: ${AUDIENCES.join(", ")}`);
  if (f.has("level") && !isOneOf(LEVELS, get("level"))) fail(`field "level" must be one of: ${LEVELS.join(", ")}`);
  if (f.has("status") && !isOneOf(STATUSES, get("status"))) fail(`field "status" must be one of: ${STATUSES.join(", ")}`);
  if (f.has("last_reviewed") && !isRealDate(get("last_reviewed"))) fail('field "last_reviewed" must be a real date written YYYY-MM-DD');
  if (f.has("summary") && (get("summary").length < MIN_SUMMARY_LENGTH || get("summary").length > MAX_SUMMARY_LENGTH)) {
    fail(`field "summary" must be ${MIN_SUMMARY_LENGTH} to ${MAX_SUMMARY_LENGTH} characters`);
  }

  let tags: string[] = [];
  if (f.has("tags")) {
    const parsed = parseList(get("tags"));
    if (!parsed) fail('field "tags" must be a list in square brackets, like [resume, bullets]');
    else {
      tags = parsed;
      if (tags.length < 1 || tags.length > MAX_TAGS) fail(`field "tags" must have 1 to ${MAX_TAGS} tags`);
      for (const tag of tags) if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(tag)) fail(`tag "${tag}" must be lowercase words joined by dashes`);
      if (new Set(tags).size !== tags.length) fail('field "tags" has a repeated tag');
    }
  }

  let siteLinks: string[] = [];
  if (f.has("site_links")) {
    const parsed = parseList(get("site_links"));
    if (!parsed) fail('field "site_links" must be a list in square brackets, like [/matches]');
    else {
      siteLinks = parsed;
      for (const link of siteLinks) {
        if (!isOneOf(ALLOWED_SITE_LINKS, link)) fail(`site link "${link}" is not allowed (use one of: ${ALLOWED_SITE_LINKS.join(", ")})`);
      }
    }
  }

  // question_type belongs to interview documents; portfolio_applicability to portfolio documents.
  if (f.has("question_type")) {
    if (!isOneOf(QUESTION_TYPES, get("question_type"))) fail(`field "question_type" must be one of: ${QUESTION_TYPES.join(", ")}`);
    if (pathArea !== "interviews") fail('field "question_type" is only for documents in the interviews folder');
  }
  if (f.has("portfolio_applicability")) {
    if (!isOneOf(PORTFOLIO_APPLICABILITIES, get("portfolio_applicability"))) {
      fail(`field "portfolio_applicability" must be one of: ${PORTFOLIO_APPLICABILITIES.join(", ")}`);
    }
    if (pathArea !== "portfolio") fail('field "portfolio_applicability" is only for documents in the portfolio folder');
  }

  // --- body ---
  const body = parseBody(fm.body);
  errors.push(...body.errors);
  if (body.title !== null && f.has("title") && body.title !== get("title")) {
    fail(`the # title ("${body.title}") must be the same as the title field ("${get("title")}")`);
  }

  const atomic = ATOMIC_AREAS.includes(pathArea);
  const minWords = atomic ? ATOMIC_MIN_SECTION_WORDS : MIN_SECTION_WORDS;
  const seenHeadings = new Set<string>();
  for (const s of body.sections) {
    const label = `section "${s.heading}"`;
    if (seenHeadings.has(s.heading)) fail(`${label} appears twice`);
    seenHeadings.add(s.heading);
    if (s.words < minWords) fail(`${label} has ${s.words} words: at least ${minWords} are needed so the chunk stands on its own`);
    if (s.words > MAX_SECTION_WORDS) fail(`${label} has ${s.words} words: at most ${MAX_SECTION_WORDS} (split it into two sections)`);
    // Tables chunk badly (the header row ends up in a different chunk from the rows): use sentences or lists.
    if (/^\s*\|/m.test(s.body)) fail(`${label} contains a table: use short lists or sentences instead`);
    for (const phrase of CROSS_REFERENCE_PHRASES) {
      const hit = phrase.exec(s.body);
      if (hit) fail(`${label} says "${hit[0]}": a chunk is read alone, so repeat what it needs instead of pointing at other sections`);
    }
  }

  // Interview question-type documents: the five standard sections, in order.
  if (f.has("question_type") && path.startsWith("interviews/question-types/")) {
    const headings = body.sections.map((s) => s.heading);
    if (headings.join("|") !== QUESTION_TYPE_SECTIONS.join("|")) {
      fail(`a question-type document needs exactly these sections in this order: ${QUESTION_TYPE_SECTIONS.join("; ")}`);
    }
  }

  // Portfolio project lists (expected or helpful): every project section names the skills it shows.
  const applicability = get("portfolio_applicability");
  if (applicability === "expected" || applicability === "helpful") {
    for (const s of body.sections) {
      if (!/^Skills shown: .+/m.test(s.body)) {
        fail(`section "${s.heading}" needs a line starting "Skills shown:" followed by skill names (so a missing skill can find a project that shows it)`);
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    doc: {
      meta: {
        id: get("id"),
        title: get("title"),
        area: get("area") as DocMeta["area"],
        audience: get("audience") as DocMeta["audience"],
        level: get("level") as DocMeta["level"],
        tags,
        summary: get("summary"),
        status: get("status") as DocMeta["status"],
        last_reviewed: get("last_reviewed"),
        site_links: siteLinks,
        question_type: f.has("question_type") ? (get("question_type") as DocMeta["question_type"]) : undefined,
        portfolio_applicability: f.has("portfolio_applicability") ? (applicability as DocMeta["portfolio_applicability"]) : undefined,
      },
      title: body.title ?? "",
      sections: body.sections,
    },
  };
}

// ---------- Checks across several documents ----------

// Two documents must never share an id (the id becomes the chunk id prefix in the vector database).
// `docs` pairs each path with its parsed document.
export function findDuplicateIds(docs: { path: string; doc: KnowledgeDoc }[]): string[] {
  const seen = new Map<string, string>();
  const errors: string[] = [];
  for (const { path, doc } of docs) {
    const first = seen.get(doc.meta.id);
    if (first) errors.push(`id "${doc.meta.id}" is used by both ${first} and ${path}`);
    else seen.set(doc.meta.id, path);
  }
  return errors;
}

// ---------- What the later steps need ----------

// The first step of chunking, kept here so the rule "one chunk = one ## section" exists in exactly
// one place. The breadcrumb ("Document title > Section heading") is put in front of the text so the
// chunk always says what it is about, even when found alone.
export function splitIntoSections(doc: KnowledgeDoc): DocChunk[] {
  return doc.sections.map((section, index) => {
    const breadcrumb = `${doc.title} > ${section.heading}`;
    return {
      chunkId: `${doc.meta.id}#${index + 1}`,
      docId: doc.meta.id,
      breadcrumb,
      text: `${breadcrumb}\n\n${section.body}`,
    };
  });
}

// The skill names listed on a section's "Skills shown:" line ("Skills shown: React, SQL" -> ["React", "SQL"]).
// Returns [] when the section has no such line.
export function extractSkillsShown(section: DocSection): string[] {
  const m = /^Skills shown: (.+)$/m.exec(section.body);
  if (!m) return [];
  return m[1]
    .replace(/\.$/, "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
}
