// Tests for src/lib/design-tokens-report.ts: the PDF report. The file is read back the way a viewer would read it:
// its text operators are pulled out of each page, so we can check what was written, where, and that nothing runs off
// the page. (The same report was also opened with pdfinfo, pdftotext and Ghostscript while writing this.)
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { guessRoleMap, type RoleMap } from "./design-roles.ts";
import { MAX_TOKENS, type TokenSet } from "./design-tokens.ts";
import { NOTLINKEDIN_SAMPLE } from "./design-tokens-sample.ts";
import { buildTokenReport, reportFilename } from "./design-tokens-report.ts";
import { encodeText } from "./pdf-doc.ts";

const SAMPLE_MAP = guessRoleMap(NOTLINKEDIN_SAMPLE);
const file = (bytes: Uint8Array) => new TextDecoder("ascii").decode(bytes);

// Every text operator in the file: page number (0-based), x, y (PDF coordinates, from the bottom) and the raw string.
type Text = { page: number; x: number; y: number; raw: string };
function texts(bytes: Uint8Array): Text[] {
  const streams = [...file(bytes).matchAll(/stream\n([\s\S]*?)\nendstream/g)].map((m) => m[1]);
  return streams.flatMap((stream, page) =>
    [...stream.matchAll(/1 0 0 1 ([\d.]+) ([\d.]+) Tm \(((?:[^\\)]|\\.)*)\) Tj ET/g)].map((m) => ({ page, x: Number(m[1]), y: Number(m[2]), raw: m[3] })),
  );
}
const pageCount = (bytes: Uint8Array) => Number(/\/Count (\d+) >>/.exec(file(bytes))?.[1]);
// Is this exact text written somewhere? (Compared as PDF writes it, so brackets and Latin-1 letters are escaped.)
const has = (bytes: Uint8Array, text: string) => texts(bytes).some((t) => t.raw === encodeText(text));

// The footer lines ("Page 2 of 8", "<set name> - design tokens report"). A role called "Page background" is NOT one.
const FOOTER = /^(Page \d+ of \d+|.* - design tokens report)$/;

const sample = buildTokenReport({ set: NOTLINKEDIN_SAMPLE, roleMap: SAMPLE_MAP, date: "2026-12-17" });

describe("buildTokenReport: the NotLinkedIn sample", () => {
  it("is a PDF with several landscape A4 pages, titled with the set's name", () => {
    assert.ok(file(sample).startsWith("%PDF-1.4\n") && file(sample).endsWith("%%EOF\n"));
    assert.ok(pageCount(sample) >= 5, `pages: ${pageCount(sample)}`);
    assert.match(file(sample), /\/MediaBox \[0 0 841\.89 595\.28\]/);
    assert.match(file(sample), /\/Title \(NotLinkedIn - design tokens report\)/);
  });
  it("has the title block: name, date, counts and modes", () => {
    assert.ok(has(sample, "NotLinkedIn"));
    assert.ok(has(sample, "Design tokens report - 2026-12-17"));
    assert.ok(has(sample, "61 tokens in 2 modes: worker, corporate (the first is the base)."));
  });
  it("lists every token by name, in its group, with its type", () => {
    for (const token of NOTLINKEDIN_SAMPLE.tokens) assert.ok(has(sample, token.name), token.name);
    for (const heading of ["Colours (39)", "Sizes and corners (12)", "Fonts (5)", "Numbers (2)", "Shadows (3)"]) assert.ok(has(sample, heading), heading);
    assert.ok(has(sample, "dimension") && has(sample, "fontFamily") && has(sample, "shadow"));
  });
  it("writes each mode's value: an own value, an inherited one, an alias with what it gives, and 'no value'", () => {
    assert.ok(has(sample, "#f0ece4") && has(sample, "#eef0f3")); // color-page in worker and corporate
    assert.ok(has(sample, "(inherited)")); // color-paper on the corporate look
    assert.ok(has(sample, "{color-fg-soft}")); // color-muted
    assert.ok(has(sample, "= #5e594f") && has(sample, "= #4a5360")); // ... and what it gives on each look
    assert.ok(has(sample, "(no value)")); // glass on the worker look
    assert.ok(has(sample, "rgba(226, 36, 31, 0.32)")); // the highlight colour, brackets and all
    assert.ok(has(sample, '"Courier Prime", "Courier New", monospace')); // a font stack fits one line
  });
  it("draws a colour sample beside colour values (a filled, outlined square in the colour)", () => {
    const text = file(sample);
    assert.ok(text.includes("q 0.941 0.925 0.894 rg 0.35 0.35 0.35 RG 0.5 w")); // #f0ece4 (240, 236, 228 of 255)
    assert.ok(text.includes("q 0.886 0.141 0.122 rg")); // #e2241f (226, 36, 31 of 255)
  });
  it("lists the roles with their tokens and per-mode values, defaults marked", () => {
    assert.ok(has(sample, "Which token plays which part"));
    assert.ok(has(sample, "Main button fill") && has(sample, "accent") && has(sample, "color-accent"));
    // A role whose token has no value in a mode: the sample's own map has none any more (shadow-card has a worker
    // value), so map the card shadow to the corporate-only shadow-lift to see it.
    const lift = buildTokenReport({ set: NOTLINKEDIN_SAMPLE, roleMap: { ...SAMPLE_MAP, shadow: "shadow-lift" }, date: "2026-12-17" });
    assert.ok(has(lift, "(no value in this mode)") && has(lift, "default: none")); // the card shadow on the worker look
  });
  it("has a contrast table for each mode with ratios and the verdict in words", () => {
    assert.ok(has(sample, "worker: 15 pass, 0 fail, 0 not checked"));
    assert.ok(has(sample, "corporate: 15 pass, 0 fail, 0 not checked"));
    assert.ok(has(sample, "16.03:1") && has(sample, "4.51:1") && has(sample, "9.90:1"));
    assert.ok(has(sample, "Passes (AAA)") && has(sample, "Passes"));
    assert.ok(has(sample, "Passes (AAA) (as a mark)")); // the border pair
  });
  it("numbers every page 'Page n of N' and names the set in the footer", () => {
    const total = pageCount(sample);
    for (let n = 1; n <= total; n++) {
      const onPage = texts(sample).filter((t) => t.page === n - 1);
      assert.ok(onPage.some((t) => t.raw === `Page ${n} of ${total}`), `page ${n}`);
      assert.ok(onPage.some((t) => t.raw === "NotLinkedIn - design tokens report"), `footer ${n}`);
    }
  });
  it("never writes text below the footer line or off the right edge, on any page", () => {
    for (const t of texts(sample)) {
      const footer = FOOTER.test(t.raw);
      if (footer) assert.equal(t.y, 34, t.raw);
      else assert.ok(t.y >= 64, `${t.raw} at y=${t.y} on page ${t.page + 1}`);
      assert.ok(t.x <= 841.89 - 40, `${t.raw} starts at x=${t.x}`);
    }
  });
  it("repeats the column titles at the top of each page a table continues onto", () => {
    // One header per type table (colours, sizes, fonts, numbers, shadows) plus one for each page the colours table continues onto.
    const tokenHeaders = texts(sample).filter((t) => t.raw === "Token");
    assert.ok(tokenHeaders.length > 5, `headers: ${tokenHeaders.length}`);
    const colourPages = [...new Set(texts(sample).filter((t) => /^color-/.test(t.raw)).map((t) => t.page))];
    assert.ok(colourPages.length >= 3);
    for (const page of colourPages) assert.ok(tokenHeaders.some((t) => t.page === page), `page ${page + 1} has colour rows but no column titles`);
  });
  it("is plain ASCII and the same every time", () => {
    assert.ok(sample.every((b) => b < 128));
    assert.deepEqual(buildTokenReport({ set: NOTLINKEDIN_SAMPLE, roleMap: SAMPLE_MAP, date: "2026-12-17" }), sample);
  });
});

describe("buildTokenReport: details", () => {
  const small: TokenSet = {
    version: 1,
    name: "Small",
    modes: ["light"],
    tokens: [{ name: "color-fg", type: "color", description: "Main text, all pages", values: { light: "#111111" } }],
  };
  const build = (set: TokenSet, extra: { roleMap?: unknown; date?: string } = {}) =>
    buildTokenReport({ set, roleMap: (extra.roleMap ?? guessRoleMap(set)) as RoleMap, date: extra.date });

  it("shows the singular for one token in one mode, the description, and no date unless one is given", () => {
    const bytes = build(small);
    assert.ok(has(bytes, "Design tokens report"));
    assert.ok(has(bytes, "1 token in 1 mode: light (the first is the base)."));
    assert.ok(has(bytes, "Main text, all pages"));
    assert.ok(has(bytes, "light (base)"));
  });
  it("shows a date only when it has the shape yyyy-mm-dd", () => {
    assert.ok(has(build(small, { date: "2026-12-17" }), "Design tokens report - 2026-12-17"));
    for (const bad of ["17/12/2026", "2026-12-17; evil", "2026-1-1", "", "today", "2026-12-17\n"]) {
      assert.ok(has(build(small, { date: bad }), "Design tokens report"), `date ${JSON.stringify(bad)} must not be printed`);
    }
  });
  it("writes Latin-1 letters and turns other characters into ?", () => {
    const bytes = build({ ...small, name: "Café Жук" });
    assert.ok(has(bytes, "Café ???")); // é is written as the octal escape \351; the Cyrillic letters have no glyph
  });
  it("writes a token that has no value in the base mode, and an unreadable colour without a sample", () => {
    const set: TokenSet = {
      ...small,
      modes: ["light", "dark"],
      tokens: [
        { name: "dark-only", type: "color", values: { dark: "oklch(0.5 0.1 100)" } },
        { name: "shadow", type: "shadow", values: { light: "none" } },
      ],
    };
    const bytes = build(set);
    assert.ok(has(bytes, "(no value)")); // dark-only on light
    assert.ok(has(bytes, "oklch(0.5 0.1 100)"));
    assert.ok(!file(bytes).includes("q 0 0 0 rg 0.35 0.35 0.35 RG")); // no sample was drawn for it
  });
  it("says '= (no value)' for an alias whose target is not set in that mode", () => {
    const set: TokenSet = {
      ...small,
      modes: ["light", "dark"],
      tokens: [
        { name: "glass", type: "color", values: { dark: "#ffffff" } },
        { name: "uses-glass", type: "color", values: { light: "{glass}" } },
      ],
    };
    const bytes = build(set);
    assert.ok(has(bytes, "{glass}"));
    assert.ok(has(bytes, "= (no value)")); // in light, glass has no value
    assert.ok(has(bytes, "= #ffffff")); // in dark, uses-glass inherits the alias and glass has a value
  });
  it("draws a see-through colour's sample as it looks on white paper", () => {
    const set: TokenSet = { ...small, tokens: [{ name: "color-highlight", type: "color", values: { light: "rgba(226, 36, 31, 0.32)" } }] };
    // 32% of (226, 36, 31) over white (255) is (246, 185, 183) of 255
    assert.ok(file(build(set)).includes("q 0.965 0.725 0.718 rg"));
  });
  it("reads a mode named like an Object property without tripping over what every object inherits", () => {
    const set: TokenSet = {
      ...small,
      modes: ["base", "constructor"],
      tokens: [{ name: "color-fg", type: "color", values: { base: "#111111" } }],
    };
    const bytes = build(set);
    assert.ok(has(bytes, "constructor"));
    assert.ok(has(bytes, "(inherited)"));
    assert.equal(texts(bytes).filter((t) => t.raw === "#111111").length >= 2, true); // its value, in both modes
  });
  it("never leaves a heading alone at the bottom of a page", () => {
    const heading = /^(Tokens|Contrast|Colours \(\d+\)|Which token plays which part|[a-z0-9]+: \d+ pass, \d+ fail, \d+ not checked)$/;
    const big: TokenSet = {
      version: 1,
      name: "Big",
      modes: ["a", "b"],
      tokens: Array.from({ length: 120 }, (_, i) => ({ name: `t${i}`, type: "color" as const, values: { a: "#111111", b: "#222222" } })),
    };
    for (const bytes of [sample, build(big)]) {
      const all = texts(bytes).filter((t) => !FOOTER.test(t.raw));
      for (let page = 0; page < pageCount(bytes); page++) {
        const lowest = all.filter((t) => t.page === page).sort((x, y) => x.y - y.y)[0];
        assert.ok(lowest !== undefined && !heading.test(lowest.raw), `page ${page + 1} ends with the heading ${lowest?.raw}`);
      }
    }
  });
  it("copes with an empty token list and with a role map that is garbage", () => {
    assert.ok(pageCount(build({ ...small, tokens: [] })) >= 1);
    for (const junk of [null, undefined, "x", 5, { text: 5 }]) assert.ok(pageCount(build(small, { roleMap: junk })) >= 1, String(junk));
    // With no usable role map every pair says why it was not checked.
    assert.ok(has(build(small, { roleMap: null }), "0 pass, 0 fail, 15 not checked".replace(/^/, "light: ")));
  });
  it("refuses a set that did not pass the token gate, without echoing it", () => {
    for (const bad of [{ ...small, version: 2 }, { ...small, tokens: [{ name: "Bad Name", type: "color", values: { light: "#fff" } }] }]) {
      assert.throws(
        () => buildTokenReport({ set: bad as unknown as TokenSet, roleMap: SAMPLE_MAP }),
        (error: Error) => error instanceof RangeError && /^not a valid token set \([a-z-]+\): refusing to write a report of it$/.test(error.message),
      );
    }
  });
  it("runs a large set over many pages without losing a token or going off the page", () => {
    const tokens = Array.from({ length: MAX_TOKENS }, (_, i) => ({
      name: `t${i}`,
      type: "color" as const,
      values: { a: "#111111", b: "#222222", c: "#333333", d: "#444444" },
    }));
    const set: TokenSet = { version: 1, name: "Big", modes: ["a", "b", "c", "d"], tokens };
    const bytes = build(set);
    assert.ok(pageCount(bytes) > 15, `pages: ${pageCount(bytes)}`);
    for (const token of tokens) assert.ok(has(bytes, token.name), token.name);
    for (const t of texts(bytes)) {
      assert.ok(FOOTER.test(t.raw) ? t.y === 34 : t.y >= 64, `${t.raw} y=${t.y}`);
    }
  });
  it("wraps a long value inside its column instead of running into the next one", () => {
    const stack = Array.from({ length: 10 }, (_, i) => `"Family Number ${i}"`).join(", "); // 190 characters
    const set: TokenSet = {
      ...small,
      modes: ["a", "b", "c", "d"],
      tokens: [{ name: "font-body", type: "fontFamily", values: { a: stack, b: stack, c: stack, d: stack } }],
    };
    const lines = texts(build(set)).filter((t) => /Family|Number \d/.test(t.raw));
    // The tokens table gives each of 4 modes (761.89 - 190) / 4 = 143 points, minus padding: about 28 Courier 8 characters.
    assert.ok(lines.length > 8, `the stack was split into several lines per mode (got ${lines.length} lines)`);
    for (const line of lines) assert.ok(line.raw.length <= 28, `${line.raw.length} characters: ${line.raw}`);
  });
});

describe("reportFilename", () => {
  it("is the set's name in kebab-case plus -report.pdf, never empty", () => {
    assert.equal(reportFilename("NotLinkedIn"), "notlinkedin-report.pdf");
    assert.equal(reportFilename("My System (v2)"), "my-system-v2-report.pdf");
    assert.equal(reportFilename(""), "design-tokens-report.pdf");
    assert.equal(reportFilename("é"), "design-tokens-report.pdf");
  });
});
