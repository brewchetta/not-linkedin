// Checks every REAL document in the knowledge/ folder against the rules in knowledge-docs.ts.
// Run with `npm test`.
//
// The other test file (knowledge-docs.test.ts) proves the rules work on made-up documents; this one
// applies them to the actual files, so a badly formed or mis-numbered document fails the build (and
// CI) the moment it is added, not months later when it is chunked. This is the only place that reads
// the disk: the validator itself stays pure.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { AREAS, extractSkillsShown, findDuplicateIds, parseKnowledgeDoc, splitIntoSections, type KnowledgeDoc } from "./knowledge-docs.ts";
import { COMMON_SKILLS } from "./common-skills.ts";

// fileURLToPath (not URL.pathname): a folder name with a space or accent breaks the latter.
const KNOWLEDGE_DIR = fileURLToPath(new URL("../../knowledge/", import.meta.url));

// Every .md file under knowledge/ as a path relative to it ("site/x.md"), except the authoring guide
// (knowledge/README.md) which is about the documents and is not one of them.
function documentPaths(): string[] {
  return (readdirSync(KNOWLEDGE_DIR, { recursive: true }) as string[])
    .map((p) => p.replace(/\\/g, "/"))
    .filter((p) => p.endsWith(".md") && p !== "README.md")
    .sort();
}

describe("the knowledge folder", () => {
  it("exists and holds documents", () => {
    assert.ok(existsSync(KNOWLEDGE_DIR), "knowledge/ is missing");
    assert.ok(documentPaths().length >= 1, "knowledge/ has no documents");
  });

  it("has an authoring guide", () => {
    assert.ok(existsSync(`${KNOWLEDGE_DIR}README.md`), "knowledge/README.md is missing");
  });

  it("has no loose files: every document is inside a known area folder", () => {
    // (parseKnowledgeDoc also checks this per file; this test names the stray file clearly.)
    const loose = documentPaths().filter((p) => !p.includes("/"));
    assert.deepEqual(loose, [], `documents must be inside an area folder: ${loose.join(", ")}`);
  });
});

// Parsed documents, filled in by the loop below and used by the cross-document checks.
const parsed: { path: string; doc: KnowledgeDoc }[] = [];

describe("each real document follows the rules", () => {
  for (const path of documentPaths()) {
    it(path, () => {
      const result = parseKnowledgeDoc(path, readFileSync(`${KNOWLEDGE_DIR}${path}`, "utf8"));
      assert.ok(result.ok, result.ok ? "" : `\n  - ${result.errors.join("\n  - ")}`);
      parsed.push({ path, doc: result.doc });
    });
  }
});

describe("across all documents", () => {
  it("no two documents share an id", () => {
    assert.deepEqual(findDuplicateIds(parsed), []);
  });

  it("every chunk id is unique (document id + section position)", () => {
    const ids = parsed.flatMap(({ doc }) => splitIntoSections(doc).map((c) => c.chunkId));
    assert.equal(new Set(ids).size, ids.length);
  });

  it("every area folder that exists is a known area", () => {
    const folders = new Set(documentPaths().map((p) => p.split("/")[0]));
    for (const folder of folders) assert.ok((AREAS as readonly string[]).includes(folder), `unknown area folder: ${folder}`);
  });

  it("prints how many documents and chunks each area has (for visibility)", (t) => {
    const perArea = new Map<string, { docs: number; chunks: number }>();
    for (const { doc } of parsed) {
      const entry = perArea.get(doc.meta.area) ?? { docs: 0, chunks: 0 };
      entry.docs += 1;
      entry.chunks += doc.sections.length;
      perArea.set(doc.meta.area, entry);
    }
    t.diagnostic([...perArea].map(([area, n]) => `${area}: ${n.docs} docs / ${n.chunks} chunks`).join("; "));
  });

  // Not a failure: a hint. Portfolio project sections name the skills they show; the ones that are
  // in COMMON_SKILLS can be matched with the "missing skills" on the match page. Names that are not
  // in that list may just be non-technical skills (fine) or a typo ("Javascript" vs "JavaScript").
  it(
    "every skill named in a 'Skills shown:' line is in COMMON_SKILLS (case-insensitive)",
    { todo: "non-technical skills (design, marketing...) are not all in the built-in list yet; extend it or fix typos" },
    () => {
      const known = new Set(COMMON_SKILLS.map((s) => s.toLowerCase()));
      const unknown = new Set<string>();
      for (const { doc } of parsed) {
        for (const section of doc.sections) {
          for (const skill of extractSkillsShown(section)) if (!known.has(skill.toLowerCase())) unknown.add(skill);
        }
      }
      assert.deepEqual([...unknown].sort(), [], "skills named in portfolio documents but missing from common-skills.ts");
    },
  );
});
