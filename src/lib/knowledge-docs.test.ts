// Tests for src/lib/knowledge-docs.ts: the rules every knowledge-base document must follow.
// Run with `npm test`.
//
// The policy numbers (150 and 400 words per section, 30 for glossary-style files, ...) are written
// out as plain numbers on purpose: if a test used the exported constant to build its input, a wrong
// constant would produce a wrong test and nothing would fail. Each limit is tested on BOTH sides:
// exactly at the limit (accepted) and one past it (refused, with a message naming the problem).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ALLOWED_SITE_LINKS,
  AREAS,
  ATOMIC_AREAS,
  ATOMIC_MIN_SECTION_WORDS,
  MAX_SECTION_WORDS,
  MAX_SUMMARY_LENGTH,
  MAX_TAGS,
  MAX_TITLE_LENGTH,
  MIN_SECTION_WORDS,
  MIN_SUMMARY_LENGTH,
  QUESTION_TYPES,
  QUESTION_TYPE_SECTIONS,
  countWords,
  expectedIdForPath,
  extractSkillsShown,
  findDuplicateIds,
  parseKnowledgeDoc,
  splitIntoSections,
  type KnowledgeDoc,
} from "./knowledge-docs.ts";

// ---------- Helpers that build test documents ----------

// A string of exactly `n` words ("w w w ...").
const words = (n: number) => Array.from({ length: n }, () => "w").join(" ");

type Opts = {
  path?: string;
  fields?: Record<string, string | null>; // null removes a field
  title?: string; // the # line
  sections?: [string, string][]; // [heading, body]
  raw?: (text: string) => string; // last-minute edit of the whole file
};

// Builds a complete, VALID file (a `site` document with two 150-word sections) and lets each test
// change one thing. Returns the path and text to hand to parseKnowledgeDoc.
function build(opts: Opts = {}): { path: string; text: string } {
  const path = opts.path ?? "site/example-doc.md";
  const fields: Record<string, string | null> = {
    id: expectedIdForPath(path),
    title: "Example document",
    area: path.split("/")[0],
    audience: "person",
    level: "all",
    tags: "[example, test]",
    summary: "A document used only by the tests of the validator.",
    status: "draft",
    last_reviewed: "2026-12-09",
    ...opts.fields,
  };
  const front = Object.entries(fields)
    .filter(([, v]) => v !== null)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
  const sections = opts.sections ?? [
    ["First part", words(150)],
    ["Second part", words(150)],
  ];
  const body = sections.map(([h, b]) => `## ${h}\n\n${b}`).join("\n\n");
  const text = `---\n${front}\n---\n\n# ${opts.title ?? "Example document"}\n\n${body}\n`;
  return { path, text: opts.raw ? opts.raw(text) : text };
}

// Parses and returns the document (failing the test with the errors if it is not valid).
function mustParse(opts: Opts = {}): KnowledgeDoc {
  const { path, text } = build(opts);
  const result = parseKnowledgeDoc(path, text);
  assert.ok(result.ok, result.ok ? "" : result.errors.join("; "));
  return result.doc;
}

// Parses and returns the error list (failing if the document was accepted).
function mustFail(opts: Opts = {}): string[] {
  const { path, text } = build(opts);
  const result = parseKnowledgeDoc(path, text);
  assert.ok(!result.ok, "expected the document to be refused");
  return result.errors;
}

// True if some error message contains every given fragment (so a test checks the REASON).
const mentions = (errors: string[], ...fragments: string[]) => errors.some((e) => fragments.every((f) => e.includes(f)));

// ---------- Policy numbers ----------

describe("policy numbers", () => {
  it("pins the limits with literals", () => {
    assert.equal(MIN_SECTION_WORDS, 150);
    assert.equal(MAX_SECTION_WORDS, 400);
    assert.equal(ATOMIC_MIN_SECTION_WORDS, 30);
    assert.deepEqual([...ATOMIC_AREAS], ["glossary", "templates"]);
    assert.equal(MAX_TITLE_LENGTH, 80);
    assert.equal(MIN_SUMMARY_LENGTH, 20);
    assert.equal(MAX_SUMMARY_LENGTH, 200);
    assert.equal(MAX_TAGS, 8);
  });

  it("pins the lists of allowed values", () => {
    assert.deepEqual([...AREAS], [
      "resumes", "interviews", "search", "offers", "employers", "industries", "skills", "work", "site",
      "employers-guide", "templates", "glossary", "portfolio",
    ]);
    assert.deepEqual([...QUESTION_TYPES], [
      "behavioral", "situational", "introduction", "weakness-failure-conflict", "leadership", "motivation",
      "technical", "case-estimation", "culture-fit", "curveball", "compensation", "inappropriate", "questions-for-employer",
    ]);
    assert.deepEqual([...QUESTION_TYPE_SECTIONS], [
      "What this kind of question is", "Why interviewers ask it", "A strategy you can reuse", "Worked example", "Pitfalls and variations",
    ]);
  });

  it("only allows links to pages this app really has", () => {
    assert.deepEqual([...ALLOWED_SITE_LINKS], ["/matches", "/search", "/profile/edit", "/shortlist", "/login", "/signup"]);
  });
});

// ---------- A valid document ----------

describe("a valid document", () => {
  it("is accepted and parsed into its parts", () => {
    const doc = mustParse();
    assert.equal(doc.meta.id, "site-example-doc");
    assert.equal(doc.meta.title, "Example document");
    assert.equal(doc.meta.area, "site");
    assert.equal(doc.meta.audience, "person");
    assert.equal(doc.meta.level, "all");
    assert.deepEqual(doc.meta.tags, ["example", "test"]);
    assert.equal(doc.meta.status, "draft");
    assert.equal(doc.meta.last_reviewed, "2026-12-09");
    assert.deepEqual(doc.meta.site_links, []);
    assert.equal(doc.meta.question_type, undefined);
    assert.equal(doc.title, "Example document");
    assert.deepEqual(doc.sections.map((s) => [s.heading, s.words]), [["First part", 150], ["Second part", 150]]);
  });

  it("accepts Windows line endings", () => {
    const doc = mustParse({ raw: (t) => t.replace(/\n/g, "\r\n") });
    assert.equal(doc.sections.length, 2);
  });

  it("reads site_links when they are allowed", () => {
    const doc = mustParse({ fields: { site_links: "[/matches, /profile/edit]" } });
    assert.deepEqual(doc.meta.site_links, ["/matches", "/profile/edit"]);
  });

  it("accepts an empty site_links list", () => {
    assert.deepEqual(mustParse({ fields: { site_links: "[]" } }).meta.site_links, []);
  });

  it("a summary with a colon and a hash is fine (the front matter has no comments)", () => {
    const doc = mustParse({ fields: { summary: "Covers three things: pay # and offers, and more." } });
    assert.equal(doc.meta.summary, "Covers three things: pay # and offers, and more.");
  });
});

// ---------- Section length: both sides of both limits ----------

describe("section length", () => {
  it("accepts 150 words and refuses 149 (the minimum)", () => {
    mustParse({ sections: [["Only part", words(150)]] });
    const errors = mustFail({ sections: [["Only part", words(149)]] });
    assert.ok(mentions(errors, 'section "Only part"', "has 149 words", "at least 150"), errors.join("; "));
  });

  it("accepts 400 words and refuses 401 (the maximum)", () => {
    mustParse({ sections: [["Long part", words(400)]] });
    const errors = mustFail({ sections: [["Long part", words(401)]] });
    assert.ok(mentions(errors, 'section "Long part"', "has 401 words", "at most 400"), errors.join("; "));
  });

  it("every section is checked, not only the first", () => {
    const errors = mustFail({ sections: [["Fine", words(150)], ["Short", words(10)], ["Huge", words(500)]] });
    assert.ok(mentions(errors, '"Short"', "10 words"));
    assert.ok(mentions(errors, '"Huge"', "500 words"));
    assert.ok(!errors.some((e) => e.includes('"Fine"')));
  });

  it("glossary and templates documents may have short sections: 30 accepted, 29 refused", () => {
    for (const area of ["glossary", "templates"]) {
      mustParse({ path: `${area}/short-entries.md`, sections: [["Entry", words(30)]] });
      const errors = mustFail({ path: `${area}/short-entries.md`, sections: [["Entry", words(29)]] });
      assert.ok(mentions(errors, "has 29 words", "at least 30"), `${area}: ${errors.join("; ")}`);
    }
  });

  it("the 400-word maximum applies to glossary documents too", () => {
    mustParse({ path: "glossary/terms.md", sections: [["Entry", words(400)]] });
    assert.ok(mentions(mustFail({ path: "glossary/terms.md", sections: [["Entry", words(401)]] }), "401 words"));
  });

  it("the short minimum is only for the atomic areas", () => {
    assert.ok(mentions(mustFail({ path: "resumes/short.md", sections: [["Entry", words(30)]] }), "at least 150"));
  });

  it("countWords counts runs of non-space characters", () => {
    assert.equal(countWords(""), 0);
    assert.equal(countWords("   \n "), 0);
    assert.equal(countWords("one"), 1);
    assert.equal(countWords("  one\ttwo\nthree  "), 3);
  });
});

// ---------- Body structure ----------

describe("body structure", () => {
  it("refuses a heading deeper than ##", () => {
    const errors = mustFail({ sections: [["Part", `${words(150)}\n\n### Detail\n\nmore`]] });
    assert.ok(mentions(errors, '"Detail"', "level 3", "cut at ##"), errors.join("; "));
  });

  it("refuses text before the first section", () => {
    const errors = mustFail({ raw: (t) => t.replace("# Example document\n", "# Example document\n\nSome introduction text.\n") });
    assert.ok(mentions(errors, "before the first ## section"), errors.join("; "));
  });

  it("refuses a document with no sections", () => {
    assert.ok(mentions(mustFail({ sections: [] }), "no ## sections"));
  });

  it("refuses a missing title line", () => {
    const errors = mustFail({ raw: (t) => t.replace("# Example document\n", "") });
    assert.ok(mentions(errors, "must start with a # title"), errors.join("; "));
  });

  it("refuses a second # title", () => {
    const errors = mustFail({ raw: (t) => `${t}\n# Another title\n` });
    assert.ok(mentions(errors, "second # title", "Another title"), errors.join("; "));
  });

  it("refuses a # title that differs from the title field", () => {
    const errors = mustFail({ title: "A different title" });
    assert.ok(mentions(errors, "must be the same as the title field"), errors.join("; "));
  });

  it("refuses two sections with the same heading", () => {
    const errors = mustFail({ sections: [["Same", words(150)], ["Same", words(150)]] });
    assert.ok(mentions(errors, 'section "Same"', "appears twice"), errors.join("; "));
  });

  it("refuses a table", () => {
    const errors = mustFail({ sections: [["Part", `${words(150)}\n\n| a | b |\n|---|---|\n| 1 | 2 |`]] });
    assert.ok(mentions(errors, 'section "Part"', "table"), errors.join("; "));
  });

  it("a pipe in the middle of a sentence is not a table", () => {
    mustParse({ sections: [["Part", `${words(150)} left | right`]] });
  });

  it("refuses each cross-reference phrase (one case per phrase)", () => {
    // [text written in the document, the part of it the check should quote back]
    const phrases: [string, string][] = [
      ["as mentioned above", "as mentioned above"],
      ["As discussed below", "As discussed below"],
      ["as noted earlier", "as noted earlier"],
      ["see below", "see below"],
      ["Refer to above", "Refer to above"],
      ["in the previous section", "the previous section"],
      ["The next section", "The next section"],
      ["the above-mentioned point", "above-mentioned"],
      ["more on this later", "more on this later"],
    ];
    for (const [phrase, quoted] of phrases) {
      const errors = mustFail({ sections: [["Part", `${words(150)} ${phrase} for details.`]] });
      // The message quotes the matched text exactly as written, so the whole phrase must appear in it.
      assert.ok(mentions(errors, 'section "Part"', `says "${quoted}"`, "read alone"), `${phrase}: ${errors.join("; ")}`);
    }
  });

  it("ordinary uses of 'above' and 'below' are not flagged", () => {
    mustParse({ sections: [["Part", `${words(150)} Aim above the median. Keep costs below the cap.`]] });
  });
});

// ---------- Front matter ----------

describe("front matter", () => {
  it("must exist and be closed", () => {
    assert.ok(mentions(mustFail({ raw: (t) => t.replace(/^---\n/, "") }), "must start with a --- line"));
    const closed = build().text.replace("\n---\n", "\n");
    const r = parseKnowledgeDoc("site/example-doc.md", closed);
    assert.ok(!r.ok && mentions(r.errors, "not closed"));
  });

  it("every required field is checked, one case per field", () => {
    for (const field of ["id", "title", "area", "audience", "level", "tags", "summary", "status", "last_reviewed"]) {
      const errors = mustFail({ fields: { [field]: null } });
      assert.ok(mentions(errors, `"${field}"`, "missing"), `${field}: ${errors.join("; ")}`);
    }
  });

  it("refuses an unknown field (a typo)", () => {
    assert.ok(mentions(mustFail({ fields: { sumary: "oops" } }), 'unknown front matter field "sumary"'));
  });

  it("refuses a field written twice", () => {
    const errors = mustFail({ raw: (t) => t.replace("status: draft", "status: draft\nstatus: reviewed") });
    assert.ok(mentions(errors, '"status"', "twice"), errors.join("; "));
  });

  it("refuses a line that is not key: value", () => {
    const errors = mustFail({ raw: (t) => t.replace("status: draft", "status draft") });
    assert.ok(mentions(errors, "not", "key: value"), errors.join("; "));
  });

  it("refuses a value that is not in the allowed list, naming the field", () => {
    assert.ok(mentions(mustFail({ fields: { audience: "everyone" } }), '"audience"', "person, company, both"));
    assert.ok(mentions(mustFail({ fields: { level: "expert" } }), '"level"', "student, early, mid, senior, all"));
    assert.ok(mentions(mustFail({ fields: { status: "final" } }), '"status"', "draft, reviewed"));
  });

  it("accepts every allowed audience, level and status", () => {
    for (const audience of ["person", "company", "both"]) mustParse({ fields: { audience } });
    for (const level of ["student", "early", "mid", "senior", "all"]) mustParse({ fields: { level } });
    for (const status of ["draft", "reviewed"]) mustParse({ fields: { status } });
  });

  it("last_reviewed must be a real date", () => {
    mustParse({ fields: { last_reviewed: "2028-02-29" } }); // a leap day
    for (const bad of ["2026-02-30", "2026-13-01", "2026-00-10", "12/09/2026", "2026-1-5", "yesterday"]) {
      assert.ok(mentions(mustFail({ fields: { last_reviewed: bad } }), '"last_reviewed"', "real date"), bad);
    }
    assert.ok(mentions(mustFail({ fields: { last_reviewed: "2027-02-29" } }), '"last_reviewed"'), "not a leap year");
  });

  it("title: 3 and 80 characters accepted, 2 and 81 refused", () => {
    mustParse({ fields: { title: "abc" }, title: "abc" });
    mustParse({ fields: { title: "t".repeat(80) }, title: "t".repeat(80) });
    assert.ok(mentions(mustFail({ fields: { title: "ab" }, title: "ab" }), '"title"', "3 to 80"));
    assert.ok(mentions(mustFail({ fields: { title: "t".repeat(81) }, title: "t".repeat(81) }), '"title"', "3 to 80"));
  });

  it("summary: 20 and 200 characters accepted, 19 and 201 refused", () => {
    mustParse({ fields: { summary: "s".repeat(20) } });
    mustParse({ fields: { summary: "s".repeat(200) } });
    assert.ok(mentions(mustFail({ fields: { summary: "s".repeat(19) } }), '"summary"', "20 to 200"));
    assert.ok(mentions(mustFail({ fields: { summary: "s".repeat(201) } }), '"summary"', "20 to 200"));
  });

  it("tags: must be a bracketed list of 1 to 8 distinct lowercase-dash words", () => {
    mustParse({ fields: { tags: "[one]" } });
    mustParse({ fields: { tags: "[a, b, c, d, e, f, g, h]" } });
    assert.ok(mentions(mustFail({ fields: { tags: "[a, b, c, d, e, f, g, h, i]" } }), '"tags"', "1 to 8"));
    assert.ok(mentions(mustFail({ fields: { tags: "[]" } }), '"tags"', "1 to 8"));
    assert.ok(mentions(mustFail({ fields: { tags: "one, two" } }), '"tags"', "square brackets"));
    assert.ok(mentions(mustFail({ fields: { tags: "[Resume]" } }), 'tag "Resume"'));
    assert.ok(mentions(mustFail({ fields: { tags: "[two words]" } }), 'tag "two words"'));
    assert.ok(mentions(mustFail({ fields: { tags: "[a, a]" } }), "repeated"));
  });

  it("site_links: refuses a page the app does not have and a list without brackets", () => {
    assert.ok(mentions(mustFail({ fields: { site_links: "[/admin]" } }), 'site link "/admin"', "not allowed"));
    assert.ok(mentions(mustFail({ fields: { site_links: "/matches" } }), '"site_links"', "square brackets"));
    for (const link of ["/matches", "/search", "/profile/edit", "/shortlist", "/login", "/signup"]) {
      mustParse({ fields: { site_links: `[${link}]` } });
    }
  });
});

// ---------- Path, id and area ----------

describe("path, id and area", () => {
  it("expectedIdForPath turns slashes into dashes and drops .md", () => {
    assert.equal(expectedIdForPath("site/how-job-matches-work.md"), "site-how-job-matches-work");
    assert.equal(expectedIdForPath("interviews/question-types/behavioral.md"), "interviews-question-types-behavioral");
  });

  it("the id must equal the one the path requires", () => {
    const errors = mustFail({ fields: { id: "site-something-else" } });
    assert.ok(mentions(errors, '"id"', "site-something-else", "site-example-doc"), errors.join("; "));
  });

  it("the id must be lowercase words and dashes", () => {
    assert.ok(mentions(mustFail({ fields: { id: "Site_Example" } }), '"id"', "lowercase"));
  });

  it("the area field must match the folder", () => {
    const errors = mustFail({ fields: { area: "resumes" } });
    assert.ok(mentions(errors, '"area"', "resumes", '"site" folder'), errors.join("; "));
  });

  it("an unknown area folder is refused", () => {
    assert.ok(mentions(mustFail({ path: "misc/note.md", fields: { area: "misc" } }), "not a known area"));
  });

  it("a file outside any folder is refused", () => {
    const { text } = build();
    const r = parseKnowledgeDoc("loose.md", text);
    assert.ok(!r.ok && mentions(r.errors, "inside an area folder"));
  });

  it("refuses odd file names", () => {
    const { text } = build();
    for (const path of ["site/Upper Case.md", "site/notes.txt", "site/a_b.md"]) {
      const r = parseKnowledgeDoc(path, text);
      assert.ok(!r.ok, path);
    }
  });

  it("accepts every known area", () => {
    for (const area of AREAS) {
      const atomic = ATOMIC_AREAS.includes(area);
      mustParse({ path: `${area}/doc.md`, sections: [["Part", words(atomic ? 30 : 150)]] });
    }
  });
});

// ---------- Interview question types ----------

describe("question-type documents", () => {
  const sections = QUESTION_TYPE_SECTIONS.map((h): [string, string] => [h, words(150)]);
  const typed = (extra: Opts = {}): Opts => ({ path: "interviews/question-types/behavioral-questions.md", fields: { question_type: "behavioral" }, sections, ...extra });

  it("accepts the five standard sections in order", () => {
    assert.equal(mustParse(typed()).meta.question_type, "behavioral");
  });

  it("accepts every question type name", () => {
    for (const question_type of QUESTION_TYPES) mustParse(typed({ fields: { question_type } }));
  });

  it("refuses an unknown question type, naming the field", () => {
    assert.ok(mentions(mustFail(typed({ fields: { question_type: "riddle" } })), '"question_type"', "behavioral"));
  });

  it("question_type is only allowed in the interviews folder", () => {
    const errors = mustFail({ fields: { question_type: "behavioral" } });
    assert.ok(mentions(errors, '"question_type"', "interviews folder"), errors.join("; "));
  });

  it("refuses a missing, extra or reordered standard section", () => {
    const missing = mustFail(typed({ sections: sections.slice(0, 4) }));
    assert.ok(mentions(missing, "exactly these sections", "Pitfalls and variations"), missing.join("; "));
    assert.ok(mentions(mustFail(typed({ sections: [...sections, ["Bonus", words(150)]] })), "exactly these sections"));
    assert.ok(mentions(mustFail(typed({ sections: [sections[1], sections[0], ...sections.slice(2)] })), "exactly these sections"));
  });

  it("a document in that folder WITHOUT a question_type (the overview) needs no standard sections", () => {
    mustParse({ path: "interviews/question-types/which-kind-of-question-is-this.md", sections: [["Overview", words(150)]] });
  });
});

// ---------- Portfolio documents ----------

describe("portfolio documents", () => {
  const project = (skills: string | null): [string, string] => ["Build a budget tracker", skills === null ? words(150) : `${words(150)}\n\nSkills shown: ${skills}`];

  it("an expected or helpful project list needs a Skills shown line in every section", () => {
    for (const portfolio_applicability of ["expected", "helpful"]) {
      const opts = { path: "portfolio/example-projects.md", fields: { portfolio_applicability } };
      const doc = mustParse({ ...opts, sections: [project("React, SQL")] });
      assert.equal(doc.meta.portfolio_applicability, portfolio_applicability);
      const errors = mustFail({ ...opts, sections: [project("React"), project(null)] });
      assert.ok(mentions(errors, "Skills shown:"), errors.join("; "));
    }
  });

  it("a 'rare' document needs no Skills shown lines", () => {
    mustParse({ path: "portfolio/example-what-to-show.md", fields: { portfolio_applicability: "rare" }, sections: [project(null)] });
  });

  it("a general portfolio document (no applicability field) needs none either", () => {
    mustParse({ path: "portfolio/general.md", sections: [project(null)] });
  });

  it("refuses an unknown applicability and one outside the portfolio folder", () => {
    assert.ok(mentions(mustFail({ path: "portfolio/x.md", fields: { portfolio_applicability: "always" } }), '"portfolio_applicability"', "expected, helpful, rare"));
    assert.ok(mentions(mustFail({ fields: { portfolio_applicability: "rare" } }), '"portfolio_applicability"', "portfolio folder"));
  });

  it("extractSkillsShown reads the names (and ignores a trailing full stop)", () => {
    const doc = mustParse({ path: "portfolio/example-projects.md", fields: { portfolio_applicability: "helpful" }, sections: [project("React, SQL,  Data Analysis.")] });
    assert.deepEqual(extractSkillsShown(doc.sections[0]), ["React", "SQL", "Data Analysis"]);
    assert.deepEqual(extractSkillsShown({ heading: "x", body: "no line", words: 2 }), []);
  });
});

// ---------- Several errors at once ----------

describe("error reporting", () => {
  it("reports every problem, not just the first", () => {
    const errors = mustFail({ fields: { audience: "everyone", status: "final" }, sections: [["Short", words(10)]] });
    assert.ok(mentions(errors, '"audience"'));
    assert.ok(mentions(errors, '"status"'));
    assert.ok(mentions(errors, "10 words"));
  });
});

// ---------- Duplicate ids ----------

describe("findDuplicateIds", () => {
  it("finds an id used twice and names both files", () => {
    const a = mustParse();
    const b = mustParse({ path: "site/other-doc.md", fields: { id: "site-other-doc" } });
    const clash: KnowledgeDoc = { ...b, meta: { ...b.meta, id: a.meta.id } };
    const errors = findDuplicateIds([
      { path: "site/example-doc.md", doc: a },
      { path: "site/other-doc.md", doc: clash },
    ]);
    assert.equal(errors.length, 1);
    assert.ok(mentions(errors, `"site-example-doc"`, "site/example-doc.md", "site/other-doc.md"));
  });

  it("finds nothing when every id is different", () => {
    const a = mustParse();
    const b = mustParse({ path: "site/other-doc.md" });
    assert.deepEqual(findDuplicateIds([{ path: "site/example-doc.md", doc: a }, { path: "site/other-doc.md", doc: b }]), []);
  });
});

// ---------- Chunking step ----------

describe("splitIntoSections", () => {
  it("makes one chunk per section, with a breadcrumb, stable ids and the section text", () => {
    const doc = mustParse({ sections: [["First part", "alpha ".repeat(150).trim()], ["Second part", "beta ".repeat(150).trim()]] });
    const chunks = splitIntoSections(doc);
    assert.equal(chunks.length, 2);
    assert.deepEqual(chunks.map((c) => c.chunkId), ["site-example-doc#1", "site-example-doc#2"]);
    assert.ok(chunks.every((c) => c.docId === "site-example-doc"));
    assert.equal(chunks[0].breadcrumb, "Example document > First part");
    assert.ok(chunks[0].text.startsWith("Example document > First part\n\nalpha alpha"));
    assert.ok(!chunks[0].text.includes("beta"), "a chunk holds only its own section");
    assert.ok(chunks[1].text.startsWith("Example document > Second part\n\nbeta"));
  });
});
