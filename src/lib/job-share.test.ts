// Tests for src/lib/job-share.ts: the public preview path the proxy opens, the share links, and the preview text.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  PREVIEW_DESCRIPTION_CHARS,
  PREVIEW_SKILL_COUNT,
  isJobId,
  isJobSharePath,
  jobShareImagePath,
  jobSharePath,
  jobShareUrls,
  plainExcerpt,
  previewDescription,
  topSkills,
} from "./job-share.ts";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("job ids and the preview path", () => {
  it("accepts a UUID and refuses anything else", () => {
    assert.equal(isJobId(ID), true);
    assert.equal(isJobId(ID.toUpperCase()), true);
    assert.equal(isJobId("123"), false);
    assert.equal(isJobId(`${ID}x`), false);
  });

  it("builds the preview and picture paths", () => {
    assert.equal(jobSharePath(ID), `/jobs/${ID}/share`);
    assert.equal(jobShareImagePath(ID), `/jobs/${ID}/share/image`);
  });

  it("opens exactly /jobs/<uuid>/share and its /image, and nothing near them", () => {
    assert.equal(isJobSharePath(`/jobs/${ID}/share`), true);
    assert.equal(isJobSharePath(`/jobs/${ID}/share/image`), true);
    for (const closed of [
      `/jobs/${ID}/share/image/`,
      `/jobs/${ID}/share/images`,
      `/jobs/${ID}/share/image/x`,
      `/jobs/not-a-uuid/share/image`,
      `/jobs/${ID}`, // the full job page stays sign-in only
      `/jobs/${ID}/share/`,
      `/jobs/${ID}/share/more`,
      `/jobs/not-a-uuid/share`,
      `/jobs/${ID}/x/share`,
      `/x/jobs/${ID}/share`,
      "/jobs",
    ]) {
      assert.equal(isJobSharePath(closed), false, closed);
    }
  });
});

describe("jobShareUrls", () => {
  it("builds Facebook's and X's share pages with the link encoded (hand-encoded expectations)", () => {
    const urls = jobShareUrls(`https://notlinkedin.example/jobs/${ID}/share`, "Barista & Baker");
    assert.equal(
      urls.facebook,
      `https://www.facebook.com/sharer/sharer.php?u=https%3A%2F%2Fnotlinkedin.example%2Fjobs%2F${ID}%2Fshare`,
    );
    assert.equal(
      urls.x,
      `https://x.com/intent/post?text=Job%20opening%3A%20Barista%20%26%20Baker&url=https%3A%2F%2Fnotlinkedin.example%2Fjobs%2F${ID}%2Fshare`,
    );
  });
});

describe("plainExcerpt", () => {
  it("pins the preview length", () => {
    assert.equal(PREVIEW_DESCRIPTION_CHARS, 200);
  });

  it("drops headings and rules, turns a list into one sentence and keeps link labels", () => {
    const md = "## About us\n\nWe **bake** ==bread== daily.\n\n- Early `shifts`\n- Free croissants.\n> Apply [here](https://x.example/apply)\n---\n1. Fun";
    assert.equal(plainExcerpt(md), "We bake bread daily. Early shifts, Free croissants. Apply here Fun.");
  });

  it("keeps text at the limit and cuts longer text at a word with an ellipsis", () => {
    assert.equal(plainExcerpt("abcde", 5), "abcde");
    assert.equal(plainExcerpt("one two three four", 12), "one two…");
  });

  it("cuts mid-word when there is no space in the second half", () => {
    assert.equal(plainExcerpt("a bcdefghijkl", 8), "a bcdef…");
  });

  it("returns nothing for a description that is only headings", () => {
    assert.equal(plainExcerpt("## Title\n\n### More"), "");
  });
});

describe("topSkills", () => {
  it("puts required skills first, then fills up with the others, three at most", () => {
    assert.equal(PREVIEW_SKILL_COUNT, 3);
    const description = "## Requirements\n- Sourdough\n- Lamination\n\n## Nice to have\n- Latte art";
    assert.deepEqual(topSkills({ title: "Baker", description, vocabulary: ["Sourdough", "Lamination", "Latte art"] }), [
      "Lamination",
      "Sourdough",
      "Latte art",
    ]);
    assert.deepEqual(topSkills({ title: "Baker", description, vocabulary: ["Sourdough", "Lamination", "Latte art"] }, 2), [
      "Lamination",
      "Sourdough",
    ]);
  });

  it("finds nothing when the posting names no skill", () => {
    assert.deepEqual(topSkills({ title: "Helper", description: "Come and help out.", vocabulary: [] }), []);
  });
});

describe("previewDescription", () => {
  it("puts pay, then skills, then the start of the description", () => {
    assert.equal(
      previewDescription({ pay: { min: 25, max: 30, period: "hour" }, skills: ["Sourdough", "Lamination"], description: "## About\n\nWe bake bread daily." }),
      "$25–$30 an hour · Skills: Sourdough, Lamination · We bake bread daily.",
    );
  });

  it("leaves out pay for an older posting and skills when none were found", () => {
    assert.equal(previewDescription({ pay: null, skills: [], description: "We bake bread daily." }), "We bake bread daily.");
  });

  it("keeps the whole card text within the preview length", () => {
    const text = previewDescription({ pay: { min: 62500, max: 75000, period: "year" }, skills: ["Sourdough"], description: "word ".repeat(100) });
    assert.ok(text.length <= PREVIEW_DESCRIPTION_CHARS, `${text.length} characters`);
    assert.ok(text.startsWith("$62,500–$75,000 a year · Skills: Sourdough · word word"));
    assert.ok(text.endsWith("…"));
  });

  it("skips the excerpt when there's no room for a useful one", () => {
    const skills = ["A".repeat(60), "B".repeat(60), "C".repeat(40)];
    assert.equal(previewDescription({ pay: null, skills, description: "We bake." }), `Skills: ${skills.join(", ")}`);
  });
});
