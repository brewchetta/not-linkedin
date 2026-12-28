// Tests for src/lib/figma-import.ts: the link and token checks, the one-call wrapper (every failure reason, the size cap,
// the token only in its header), the validators for Figma's answers, the style -> token conversion (worked out by hand
// in the comments, never with the code under test), and the whole import with a stubbed fetch (never a real request).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MAX_TOKENS, parseTokenSet } from "./design-tokens.ts";
import {
  DEFAULT_SET_NAME,
  FIGMA_IMPORT_ERRORS,
  FIGMA_IMPORT_SKIP_REASONS,
  FIGMA_TIMEOUT_MS,
  MAX_FIGMA_RESPONSE_BYTES,
  MAX_FIGMA_STYLES,
  MAX_TOKEN_LENGTH,
  MIN_TOKEN_LENGTH,
  figmaGet,
  figmaImportErrorMessage,
  figmaImportSkipMessage,
  importFigmaStyles,
  isPlausibleToken,
  parseFigmaFileUrl,
  readLocalStyles,
  readNodes,
  readPublishedStyles,
  stylesToTokenSet,
  type StyleRef,
} from "./figma-import.ts";

const KEY = "AbCdEf0123456789";
const TOKEN = "figd_test-token-0123456789abcdef";

// ---------- fetch stubs ----------

type Call = { url: string; init: RequestInit };
// A fetch that answers each call with the next response from the list, and records what it was asked.
function stubFetch(responses: (Response | Error)[]) {
  const calls: Call[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    if (next === undefined) throw new Error("unexpected extra call");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { impl, calls };
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

// ---------- Figma-shaped fixtures ----------

const solid = (r: number, g: number, b: number, a = 1, extra: Record<string, unknown> = {}) => ({ type: "SOLID", color: { r, g, b, a }, ...extra });
const fillNode = (...fills: unknown[]) => ({ document: { id: "x", type: "RECTANGLE", fills } });
const textNode = (style: Record<string, unknown>) => ({ document: { id: "x", type: "TEXT", style } });
const effectNode = (...effects: unknown[]) => ({ document: { id: "x", type: "RECTANGLE", effects } });
const shadow = (type: string, x: number, y: number, radius: number, spread: number | undefined, a: number, extra: Record<string, unknown> = {}) => ({
  type,
  offset: { x, y },
  radius,
  ...(spread !== undefined && { spread }),
  color: { r: 0, g: 0, b: 0, a },
  ...extra,
});
const INTER = { fontFamily: "Inter", fontWeight: 700, fontSize: 16, lineHeightPx: 24, lineHeightUnit: "PIXELS" };

// Converts styles given as [name, kind, node] triples; node ids are made up in order.
function convert(styles: [string, StyleRef["kind"], unknown][], setName = "Demo") {
  const refs: StyleRef[] = styles.map(([name, kind], i) => ({ nodeId: `1:${i}`, name, kind }));
  const nodes = readNodes({ nodes: Object.fromEntries(styles.map(([, , node], i) => [`1:${i}`, node])) });
  assert.ok(nodes);
  return stylesToTokenSet(refs, nodes, setName);
}
function tokensOf(result: ReturnType<typeof convert>) {
  assert.ok(result.ok, "expected a set");
  return Object.fromEntries(result.set.tokens.map((t) => [t.name, t]));
}

// ---------- 1. Policy numbers ----------

describe("policy numbers", () => {
  it("pins the limits", () => {
    assert.equal(FIGMA_TIMEOUT_MS, 10_000);
    assert.equal(MAX_FIGMA_RESPONSE_BYTES, 2_000_000);
    assert.equal(MAX_FIGMA_STYLES, 150);
    assert.equal(MIN_TOKEN_LENGTH, 20);
    assert.equal(MAX_TOKEN_LENGTH, 200);
    assert.equal(DEFAULT_SET_NAME, "Figma styles");
  });
});

// ---------- 2. Link and token ----------

describe("parseFigmaFileUrl", () => {
  it("takes the key from design and file links, with or without www, title and query", () => {
    assert.equal(parseFigmaFileUrl(`https://www.figma.com/design/${KEY}/My-System?node-id=0-1&t=abc`), KEY);
    assert.equal(parseFigmaFileUrl(`https://figma.com/file/${KEY}/Title`), KEY);
    assert.equal(parseFigmaFileUrl(`https://www.figma.com/design/${KEY}`), KEY);
    assert.equal(parseFigmaFileUrl(`  https://www.figma.com/design/${KEY}/  `), KEY);
    assert.equal(parseFigmaFileUrl(`https://www.figma.com/design/${KEY}#x`), KEY);
  });

  it("refuses other hosts, schemes, link kinds and branch links", () => {
    for (const bad of [
      `http://www.figma.com/design/${KEY}/x`,
      `https://www.figma.com.evil.example/design/${KEY}/x`,
      `https://evil.example/https://www.figma.com/design/${KEY}`,
      `https://www.figma.com/proto/${KEY}/x`,
      `https://www.figma.com/design/${KEY}/x/branch/ZZZZZZZZZZ/y`,
      `https://www.figma.com/design/${KEY}-x/y`,
      "not a link",
      "",
    ]) {
      assert.equal(parseFigmaFileUrl(bad), null, bad);
    }
  });

  it("needs a key of 10 to 64 letters and digits", () => {
    assert.equal(parseFigmaFileUrl(`https://www.figma.com/design/${"a".repeat(9)}/x`), null);
    assert.equal(parseFigmaFileUrl(`https://www.figma.com/design/${"a".repeat(10)}/x`), "a".repeat(10));
    assert.equal(parseFigmaFileUrl(`https://www.figma.com/design/${"a".repeat(64)}/x`), "a".repeat(64));
    assert.equal(parseFigmaFileUrl(`https://www.figma.com/design/${"a".repeat(65)}/x`), null);
  });

  it("refuses a link longer than 2000 characters", () => {
    const base = `https://www.figma.com/design/${KEY}/x?q=`;
    assert.equal(parseFigmaFileUrl(base + "a".repeat(2000 - base.length)), KEY);
    assert.equal(parseFigmaFileUrl(base + "a".repeat(2001 - base.length)), null);
  });
});

describe("isPlausibleToken", () => {
  it("accepts 20 to 200 token characters", () => {
    assert.equal(isPlausibleToken("a".repeat(19)), false);
    assert.equal(isPlausibleToken("a".repeat(20)), true);
    assert.equal(isPlausibleToken("a".repeat(200)), true);
    assert.equal(isPlausibleToken("a".repeat(201)), false);
    assert.equal(isPlausibleToken(TOKEN), true);
  });

  it("refuses spaces, newlines and other characters", () => {
    assert.equal(isPlausibleToken(`${TOKEN} x`), false);
    assert.equal(isPlausibleToken(`${TOKEN}\n`), false);
    assert.equal(isPlausibleToken(`${TOKEN}<`), false);
  });
});

// ---------- 3. figmaGet ----------

describe("figmaGet", () => {
  it("calls the API host with the token only in X-Figma-Token, no cookies, no redirects", async () => {
    const { impl, calls } = stubFetch([json({ hello: 1 })]);
    const result = await figmaGet("/v1/files/K/styles", TOKEN, impl);
    assert.deepEqual(result, { ok: true, body: { hello: 1 } });
    assert.equal(calls[0].url, "https://api.figma.com/v1/files/K/styles");
    assert.deepEqual(calls[0].init.headers, { "X-Figma-Token": TOKEN });
    assert.equal(calls[0].init.credentials, "omit");
    assert.equal(calls[0].init.redirect, "error");
    assert.equal(calls[0].init.cache, "no-store");
    assert.ok(calls[0].init.signal instanceof AbortSignal);
    assert.ok(!calls[0].url.includes(TOKEN));
  });

  it("maps 401 and 403 to forbidden, 404 to not_found, other codes to status", async () => {
    for (const [status, expected] of [
      [401, { ok: false, reason: "forbidden" }],
      [403, { ok: false, reason: "forbidden" }],
      [404, { ok: false, reason: "not_found" }],
      [500, { ok: false, reason: "status", status: 500 }],
      [201, { ok: false, reason: "status", status: 201 }],
    ] as const) {
      const { impl } = stubFetch([json({ err: "x" }, status)]);
      assert.deepEqual(await figmaGet("/p", TOKEN, impl), expected, String(status));
    }
  });

  it("keeps only the documented rate-limit seat and a sane Retry-After", async () => {
    const cases: [Record<string, string>, unknown][] = [
      [{ "x-figma-rate-limit-type": "low", "retry-after": "60" }, { ok: false, reason: "rate_limited", seat: "low", retryAfterSeconds: 60 }],
      [{ "x-figma-rate-limit-type": "high", "retry-after": "0" }, { ok: false, reason: "rate_limited", seat: "high", retryAfterSeconds: 0 }],
      [{ "x-figma-rate-limit-type": "other", "retry-after": "1.5" }, { ok: false, reason: "rate_limited", seat: null, retryAfterSeconds: null }],
      [{ "retry-after": "31536000" }, { ok: false, reason: "rate_limited", seat: null, retryAfterSeconds: 31_536_000 }],
      [{ "retry-after": "31536001" }, { ok: false, reason: "rate_limited", seat: null, retryAfterSeconds: null }],
      [{ "retry-after": "-1" }, { ok: false, reason: "rate_limited", seat: null, retryAfterSeconds: null }],
    ];
    for (const [headers, expected] of cases) {
      const { impl } = stubFetch([json({}, 429, headers)]);
      assert.deepEqual(await figmaGet("/p", TOKEN, impl), expected, JSON.stringify(headers));
    }
  });

  it("tells a timeout from any other thrown error", async () => {
    const timeout = stubFetch([new DOMException("too slow", "TimeoutError")]);
    assert.deepEqual(await figmaGet("/p", TOKEN, timeout.impl), { ok: false, reason: "timeout" });
    const abort = stubFetch([new DOMException("aborted", "AbortError")]);
    assert.deepEqual(await figmaGet("/p", TOKEN, abort.impl), { ok: false, reason: "timeout" });
    const network = stubFetch([new TypeError("fetch failed")]);
    assert.deepEqual(await figmaGet("/p", TOKEN, network.impl), { ok: false, reason: "network" });
  });

  it("refuses a declared length over 2 MB without reading it, and accepts exactly 2 MB", async () => {
    const over = stubFetch([new Response("{}", { status: 200, headers: { "content-length": String(MAX_FIGMA_RESPONSE_BYTES + 1) } })]);
    assert.deepEqual(await figmaGet("/p", TOKEN, over.impl), { ok: false, reason: "too_large" });
    // A body of exactly the limit: a JSON string of 2,000,000 bytes in total.
    const exact = `"${"a".repeat(MAX_FIGMA_RESPONSE_BYTES - 2)}"`;
    const ok = stubFetch([new Response(exact, { status: 200 })]);
    const result = await figmaGet("/p", TOKEN, ok.impl);
    assert.equal(result.ok, true);
  });

  it("stops reading a body that streams past 2 MB with no declared length", async () => {
    const chunk = new Uint8Array(500_001);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        controller.enqueue(chunk); // 3 chunks = 1,500,003 bytes; the 4th makes 2,000,004, past the 2,000,000 limit
        if (sent === 10) controller.close();
      },
    });
    const { impl } = stubFetch([new Response(stream, { status: 200 })]);
    assert.deepEqual(await figmaGet("/p", TOKEN, impl), { ok: false, reason: "too_large" });
    assert.equal(sent < 10, true, "it cancelled the stream instead of reading it all");
  });

  it("refuses a streamed body exactly one byte over the limit", async () => {
    // 4 chunks of 500,000 bytes = 2,000,000 (allowed), then 1 more byte = 2,000,001 (refused).
    const pieces = [500_000, 500_000, 500_000, 500_000, 1];
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        const size = pieces.shift();
        if (size === undefined) controller.close();
        else controller.enqueue(new Uint8Array(size).fill(32)); // spaces
      },
    });
    const { impl } = stubFetch([new Response(stream, { status: 200 })]);
    assert.deepEqual(await figmaGet("/p", TOKEN, impl), { ok: false, reason: "too_large" });
  });

  it("reports a body that breaks while being read as a network failure", async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("connection reset"));
      },
    });
    const { impl } = stubFetch([new Response(stream, { status: 200 })]);
    assert.deepEqual(await figmaGet("/p", TOKEN, impl), { ok: false, reason: "network" });
  });

  it("reports text that isn't JSON, and an empty body, as bad_json", async () => {
    const text = stubFetch([new Response("<html>", { status: 200 })]);
    assert.deepEqual(await figmaGet("/p", TOKEN, text.impl), { ok: false, reason: "bad_json" });
    const empty = stubFetch([new Response(null, { status: 200 })]);
    assert.deepEqual(await figmaGet("/p", TOKEN, empty.impl), { ok: false, reason: "bad_json" });
  });
});

// ---------- 4. Validators ----------

describe("readPublishedStyles", () => {
  it("keeps well-formed styles and drops the rest", () => {
    const refs = readPublishedStyles({
      meta: {
        styles: [
          { node_id: "1:2", name: " Brand/Primary ", style_type: "FILL", key: "k", thumbnail_url: "https://x" },
          { node_id: "1:3", name: "Body", style_type: "TEXT" },
          { node_id: "1:4", name: "Card", style_type: "EFFECT" },
          { node_id: "1:5", name: "Grid", style_type: "GRID" },
          { node_id: "1:6", name: "Odd", style_type: "PAINT" }, // unknown kind
          { node_id: "1:6;2", name: "Bad id", style_type: "FILL" },
          { node_id: "1:7", name: "", style_type: "FILL" },
          { node_id: "1:8", name: "x".repeat(201), style_type: "FILL" },
          { node_id: "1:9", name: "x".repeat(200), style_type: "FILL" },
          { node_id: 12, name: "Number id", style_type: "FILL" },
          "not an object",
        ],
      },
    });
    assert.deepEqual(refs, [
      { nodeId: "1:2", name: "Brand/Primary", kind: "FILL" },
      { nodeId: "1:3", name: "Body", kind: "TEXT" },
      { nodeId: "1:4", name: "Card", kind: "EFFECT" },
      { nodeId: "1:5", name: "Grid", kind: "GRID" },
      { nodeId: "1:9", name: "x".repeat(200), kind: "FILL" },
    ]);
  });

  it("refuses an answer of the wrong shape", () => {
    assert.equal(readPublishedStyles(null), null);
    assert.equal(readPublishedStyles({ meta: {} }), null);
    assert.equal(readPublishedStyles({ meta: { styles: {} } }), null);
    assert.equal(readPublishedStyles([]), null);
  });
});

describe("readLocalStyles", () => {
  it("reads the styles map and the file name, leaving out styles from other libraries", () => {
    assert.deepEqual(
      readLocalStyles({
        name: "Acme System",
        document: { children: [] },
        styles: {
          "1:2": { key: "a", name: "Page", styleType: "FILL", remote: false },
          "1:3": { key: "b", name: "Library colour", styleType: "FILL", remote: true },
          "1:4": { name: "Body", styleType: "TEXT" },
          bad: { name: "Bad id", styleType: "FILL" },
          "1:5": "not an object",
        },
      }),
      {
        name: "Acme System",
        refs: [
          { nodeId: "1:2", name: "Page", kind: "FILL" },
          { nodeId: "1:4", name: "Body", kind: "TEXT" },
        ],
      },
    );
  });

  it("gives a null name when there is none, and refuses the wrong shape", () => {
    assert.deepEqual(readLocalStyles({ styles: {} }), { name: null, refs: [] });
    assert.equal(readLocalStyles({ name: "x" }), null);
    assert.equal(readLocalStyles("x"), null);
  });
});

describe("readNodes", () => {
  it("keeps nodes that came back, by id", () => {
    const nodes = readNodes({ nodes: { "1:2": { document: { fills: [] } }, "1:3": null, "1:4": { components: {} }, bad: { document: {} } } });
    assert.ok(nodes);
    assert.deepEqual([...nodes.keys()], ["1:2"]);
  });
  it("refuses the wrong shape", () => {
    assert.equal(readNodes({}), null);
    assert.equal(readNodes(null), null);
  });
});

// ---------- 5. Conversion ----------

describe("colour styles", () => {
  it("turns a solid fill into #rrggbb with a color- prefix", () => {
    // 0.2*255 = 51 (33), 0.4*255 = 102 (66), 0.6*255 = 153 (99).
    const t = tokensOf(convert([["Brand/Primary 500", "FILL", fillNode(solid(0.2, 0.4, 0.6))]]));
    assert.deepEqual(t["color-brand-primary-500"], { name: "color-brand-primary-500", type: "color", values: { base: "#336699" } });
  });

  it("doesn't double a color prefix the name already has", () => {
    const t = tokensOf(convert([["Color/Text", "FILL", fillNode(solid(0, 0, 0))], ["Color", "FILL", fillNode(solid(1, 1, 1))]]));
    assert.deepEqual(Object.keys(t), ["color-text", "color"]);
    assert.equal(t.color.values.base, "#ffffff");
  });

  it("multiplies paint opacity by colour alpha into rgba()", () => {
    // 0.5 opacity on a solid colour -> alpha 0.5; colour alpha 0.5 times opacity 0.5 -> 0.25.
    const t = tokensOf(
      convert([
        ["A", "FILL", fillNode(solid(0.2, 0.4, 0.6, 1, { opacity: 0.5 }))],
        ["B", "FILL", fillNode(solid(1, 0, 0, 0.5, { opacity: 0.5 }))],
      ]),
    );
    assert.equal(t["color-a"].values.base, "rgba(51, 102, 153, 0.5)");
    assert.equal(t["color-b"].values.base, "rgba(255, 0, 0, 0.25)");
  });

  it("ignores hidden fills, and treats an alpha that rounds to 1 as solid", () => {
    const t = tokensOf(convert([["A", "FILL", fillNode(solid(1, 0, 0, 1, { visible: false }), solid(0, 0, 1, 0.9999))]]));
    assert.equal(t["color-a"].values.base, "#0000ff");
  });

  it("skips gradients, stacked fills, no fills and out-of-range colours", () => {
    const result = convert([
      ["Gradient", "FILL", fillNode({ type: "GRADIENT_LINEAR", gradientStops: [] })],
      ["Two", "FILL", fillNode(solid(1, 0, 0), solid(0, 0, 1))],
      ["None", "FILL", fillNode()],
      ["Bad", "FILL", fillNode(solid(2, 0, 0))],
      ["Ok", "FILL", fillNode(solid(0, 0, 0))],
    ]);
    assert.ok(result.ok);
    assert.deepEqual(result.skipped, [{ reason: "unsupported-paint" }, { reason: "unsupported-paint" }, { reason: "unsupported-paint" }, { reason: "unsupported-value" }]);
  });
});

describe("text styles", () => {
  it("makes family, weight, size and line-height tokens", () => {
    // line height 24px / 16px = 1.5.
    const t = tokensOf(convert([["Heading/H1", "TEXT", textNode(INTER)]]));
    assert.deepEqual(
      Object.fromEntries(Object.values(t).map((x) => [x.name, [x.type, x.values.base]])),
      {
        "heading-h1-font-family": ["fontFamily", "Inter"],
        "heading-h1-font-weight": ["fontWeight", "700"],
        "heading-h1-font-size": ["dimension", "16px"],
        "heading-h1-line-height": ["number", "1.5"],
      },
    );
  });

  it("quotes a family with a space, rounds the ratio to 3 places and the size to 2", () => {
    // 20 / 14 = 1.428571... -> 1.429; 13.333 px -> 13.33px.
    const t = tokensOf(convert([["Body", "TEXT", textNode({ ...INTER, fontFamily: "Courier Prime", fontSize: 14, lineHeightPx: 20 })]]));
    assert.equal(t["body-font-family"].values.base, '"Courier Prime"');
    assert.equal(t["body-line-height"].values.base, "1.429");
    const s = tokensOf(convert([["Small", "TEXT", textNode({ ...INTER, fontSize: 13.333, lineHeightPx: 20 })]]));
    assert.equal(s["small-font-size"].values.base, "13.33px");
  });

  it("makes no line-height token for auto line height", () => {
    const t = tokensOf(convert([["Body", "TEXT", textNode({ ...INTER, lineHeightUnit: "INTRINSIC_%" })]]));
    assert.equal(Object.hasOwn(t, "body-line-height"), false);
    assert.equal(Object.keys(t).length, 3);
  });

  it("skips fonts and numbers the tool can't store", () => {
    const result = convert([
      ["A", "TEXT", textNode({ ...INTER, fontFamily: "Font & Co" })],
      ["B", "TEXT", textNode({ ...INTER, fontWeight: 0 })],
      ["C", "TEXT", textNode({ ...INTER, fontWeight: 1001 })],
      ["D", "TEXT", textNode({ ...INTER, fontWeight: 450.5 })],
      ["E", "TEXT", textNode({ ...INTER, fontSize: 0 })],
      ["F", "TEXT", textNode({ ...INTER, fontSize: 10_001 })],
      ["G", "TEXT", { document: { id: "x" } }],
      ["H", "TEXT", textNode({ ...INTER, fontWeight: 1, fontSize: 10_000 })],
    ]);
    assert.ok(result.ok);
    assert.equal(result.skipped.length, 7);
    assert.ok(result.skipped.every((s) => s.reason === "unsupported-value"));
    assert.equal(tokensOf(result)["h-font-size"].values.base, "10000px");
  });
});

describe("effect styles", () => {
  it("writes drop and inner shadows as one shadow token with a shadow- prefix", () => {
    const t = tokensOf(
      convert([
        ["Card", "EFFECT", effectNode(shadow("DROP_SHADOW", 0, 4, 8, 0, 0.25))],
        ["Shadow/Pressed", "EFFECT", effectNode(shadow("INNER_SHADOW", 0, 1, 2, undefined, 1), shadow("DROP_SHADOW", 1.5, -2, 0, 3, 0.5))],
      ]),
    );
    assert.equal(t["shadow-card"].values.base, "0px 4px 8px 0px rgba(0, 0, 0, 0.25)");
    // A missing spread is 0.
    assert.equal(t["shadow-pressed"].values.base, "inset 0px 1px 2px 0px #000000, 1.5px -2px 0px 3px rgba(0, 0, 0, 0.5)");
  });

  it("ignores blurs and hidden shadows beside a real shadow", () => {
    const t = tokensOf(
      convert([["Card", "EFFECT", effectNode({ type: "LAYER_BLUR", radius: 4 }, shadow("DROP_SHADOW", 9, 9, 9, 0, 1, { visible: false }), shadow("DROP_SHADOW", 0, 2, 4, 0, 1))]]),
    );
    assert.equal(t["shadow-card"].values.base, "0px 2px 4px 0px #000000");
  });

  it("skips blur-only effects, too many layers and broken shadows", () => {
    const seven = Array.from({ length: 7 }, () => shadow("DROP_SHADOW", 0, 1, 1, 0, 1));
    const six = seven.slice(1);
    const result = convert([
      ["Blur", "EFFECT", effectNode({ type: "BACKGROUND_BLUR", radius: 4 })],
      ["Seven", "EFFECT", effectNode(...seven)],
      ["Broken", "EFFECT", effectNode({ type: "DROP_SHADOW", radius: 2, color: { r: 0, g: 0, b: 0, a: 1 } })],
      ["NoEffects", "EFFECT", { document: { id: "x" } }],
      ["Six", "EFFECT", effectNode(...six)],
    ]);
    assert.ok(result.ok);
    assert.deepEqual(result.skipped, [{ reason: "unsupported-effect" }, { reason: "unsupported-effect" }, { reason: "unsupported-value" }, { reason: "unsupported-effect" }]);
    assert.deepEqual(Object.keys(tokensOf(result)), ["shadow-six"]);
  });
});

describe("other skips and names", () => {
  it("skips grid styles and styles whose node didn't come back", () => {
    const refs: StyleRef[] = [
      { nodeId: "1:1", name: "Grid", kind: "GRID" },
      { nodeId: "1:2", name: "Lost", kind: "FILL" },
      { nodeId: "1:3", name: "Ok", kind: "FILL" },
    ];
    const result = stylesToTokenSet(refs, new Map([["1:3", fillNode(solid(0, 0, 0)).document]]), "Demo");
    assert.ok(result.ok);
    assert.deepEqual(result.skipped, [{ reason: "unsupported-style" }, { reason: "missing-node" }]);
  });

  it("skips a name that can't be a token name, without showing it", () => {
    const result = convert([
      ["123", "TEXT", textNode(INTER)],
      [`A${"b".repeat(60)}`, "FILL", fillNode(solid(0, 0, 0))], // color-a + 60 = 67 characters, over 64
      [`A${"b".repeat(57)}`, "FILL", fillNode(solid(0, 0, 0))], // exactly 64
    ]);
    assert.ok(result.ok);
    assert.deepEqual(result.skipped, [{ reason: "bad-name" }, { reason: "bad-name" }]);
    assert.deepEqual(Object.keys(tokensOf(result)), [`color-a${"b".repeat(57)}`]);
  });

  it("skips the second style that makes the same token name, or the same name with another type", () => {
    const result = convert([
      ["Brand/Primary", "FILL", fillNode(solid(1, 0, 0))],
      ["Brand Primary", "FILL", fillNode(solid(0, 0, 1))],
      ["Body", "TEXT", textNode(INTER)],
      ["Body/Font size", "FILL", fillNode(solid(0, 0, 0))], // color-body-font-size: free
      ["Body font", "TEXT", textNode(INTER)], // body-font-font-family...: free
    ]);
    assert.ok(result.ok);
    assert.deepEqual(result.skipped, [{ reason: "duplicate-name", name: "color-brand-primary" }]);
    assert.equal(tokensOf(result)["color-brand-primary"].values.base, "#ff0000");
    const typeClash = convert([
      ["X", "TEXT", textNode(INTER)],
      ["X font size", "TEXT", textNode(INTER)], // x-font-size-font-family: free
    ]);
    assert.ok(typeClash.ok);
    assert.deepEqual(typeClash.skipped, []);
  });

  it("uses the set name when it is a legal label, else the default", () => {
    const ok = convert([["A", "FILL", fillNode(solid(0, 0, 0))]], "Acme System (v2)");
    assert.ok(ok.ok);
    assert.equal(ok.set.name, "Acme System (v2)");
    const bad = convert([["A", "FILL", fillNode(solid(0, 0, 0))]], "Acme <script>");
    assert.ok(bad.ok);
    assert.equal(bad.set.name, "Figma styles");
  });

  it("says no_usable when nothing converts", () => {
    const result = convert([["Grid", "GRID", null]]);
    assert.deepEqual(result, { ok: false, error: "no_usable", skipped: [{ reason: "unsupported-style" }], moreSkipped: 0 });
  });
});

describe("light and dark folders", () => {
  it("makes modes from Light/ and Dark/ folders (light first) and drops the folder from the name", () => {
    const result = convert([
      ["Dark/Page", "FILL", fillNode(solid(0, 0, 0))],
      ["Light/Page", "FILL", fillNode(solid(1, 1, 1))],
      ["light/Accent", "FILL", fillNode(solid(0, 0, 1))],
      ["Dark/Body", "TEXT", textNode(INTER)],
    ]);
    assert.ok(result.ok);
    assert.deepEqual(result.set.modes, ["light", "dark"]);
    const t = tokensOf(result);
    assert.deepEqual(t["color-page"].values, { light: "#ffffff", dark: "#000000" });
    assert.deepEqual(t["color-accent"].values, { light: "#0000ff" });
    assert.deepEqual(t["body-font-size"].values, { dark: "16px" });
  });

  it("keeps the mode on a skipped entry in a split file", () => {
    const result = convert([
      ["Light/Page", "FILL", fillNode(solid(1, 1, 1))],
      ["Dark/Page", "FILL", fillNode({ type: "IMAGE" })],
    ]);
    assert.ok(result.ok);
    assert.deepEqual(result.skipped, [{ reason: "unsupported-paint", mode: "dark" }]);
    // The dark mode ended up empty, so the set has only light.
    assert.deepEqual(result.set.modes, ["light"]);
  });

  it("is one mode when not every style is in a Light/ or Dark/ folder, or only one of them appears", () => {
    const mixed = convert([
      ["Light/Page", "FILL", fillNode(solid(1, 1, 1))],
      ["Dark/Page", "FILL", fillNode(solid(0, 0, 0))],
      ["Brand", "FILL", fillNode(solid(0, 0, 1))],
    ]);
    assert.ok(mixed.ok);
    assert.deepEqual(mixed.set.modes, ["base"]);
    assert.deepEqual(Object.keys(tokensOf(mixed)), ["color-light-page", "color-dark-page", "color-brand"]);
    const onlyLight = convert([["Light/Page", "FILL", fillNode(solid(1, 1, 1))]]);
    assert.ok(onlyLight.ok);
    assert.deepEqual(onlyLight.set.modes, ["base"]);
    const bareLight = convert([
      ["Light", "FILL", fillNode(solid(1, 1, 1))],
      ["Dark/Page", "FILL", fillNode(solid(0, 0, 0))],
    ]);
    assert.ok(bareLight.ok);
    assert.deepEqual(bareLight.set.modes, ["base"]);
  });
});

describe("limits", () => {
  it("converts at most 150 styles and lists the rest", () => {
    const styles: [string, StyleRef["kind"], unknown][] = Array.from({ length: 151 }, (_, i) => [`C ${i}`, "FILL", fillNode(solid(0, 0, 0))]);
    const result = convert(styles);
    assert.ok(result.ok);
    assert.equal(result.set.tokens.length, 150);
    assert.deepEqual(result.skipped, [{ reason: "too-many-styles" }]);
  });

  it("stops adding tokens at the set's limit (75 text styles of 4 tokens = 300)", () => {
    assert.equal(MAX_TOKENS, 300);
    const styles: [string, StyleRef["kind"], unknown][] = Array.from({ length: 76 }, (_, i) => [`T ${i}`, "TEXT", textNode(INTER)]);
    const result = convert(styles);
    assert.ok(result.ok);
    assert.equal(result.set.tokens.length, 300);
    assert.deepEqual(result.skipped, [{ reason: "too-many-tokens", name: "t-75-font-family" }]);
  });

  it("lists at most 100 skipped styles and counts the rest", () => {
    const styles: [string, StyleRef["kind"], unknown][] = Array.from({ length: 150 }, (_, i) => [`G ${i}`, "GRID", null]);
    const result = convert(styles);
    assert.equal(result.ok, false);
    assert.equal(result.skipped.length, 100);
    assert.equal(result.moreSkipped, 50);
  });

  it("always produces a set that passes the gate", () => {
    const result = convert([
      ["Light/Page", "FILL", fillNode(solid(1, 1, 1))],
      ["Dark/Page", "FILL", fillNode(solid(0.1, 0.1, 0.1, 0.5))],
      ["Light/Body", "TEXT", textNode({ ...INTER, fontFamily: "IBM Plex Sans" })],
      ["Dark/Card", "EFFECT", effectNode(shadow("DROP_SHADOW", 0, 4, 8, 0, 0.25))],
    ]);
    assert.ok(result.ok);
    assert.equal(parseTokenSet(result.set).ok, true);
  });
});

// ---------- 6. The whole import ----------

const STYLES_LIST = {
  meta: {
    styles: [
      { node_id: "1:2", name: "Brand/Primary", style_type: "FILL" },
      { node_id: "1:3", name: "Body", style_type: "TEXT" },
      { node_id: "1:4", name: "Layout", style_type: "GRID" },
    ],
  },
};
const NODES = {
  nodes: {
    "1:2": fillNode(solid(1, 0, 0)),
    "1:3": textNode(INTER),
  },
};

describe("importFigmaStyles", () => {
  it("reads published styles, then their nodes (2 calls, grids not asked for)", async () => {
    const { impl, calls } = stubFetch([json(STYLES_LIST), json(NODES)]);
    const result = await importFigmaStyles(KEY, TOKEN, impl);
    assert.ok(result.ok);
    assert.equal(result.calls, 2);
    assert.deepEqual(
      calls.map((c) => c.url),
      [`https://api.figma.com/v1/files/${KEY}/styles`, `https://api.figma.com/v1/files/${KEY}/nodes?ids=1%3A2%2C1%3A3`],
    );
    assert.equal(result.set.name, "Figma styles");
    assert.deepEqual(result.set.tokens.map((t) => t.name), ["color-brand-primary", "body-font-family", "body-font-weight", "body-font-size", "body-line-height"]);
    assert.deepEqual(result.skipped, [{ reason: "unsupported-style" }]);
    assert.equal(result.moreSkipped, 0);
  });

  it("falls back to the file's local styles when none are published, using the file's name (3 calls)", async () => {
    const file = { name: "  Acme System  ", styles: { "1:2": { name: "Page", styleType: "FILL" } } };
    const { impl, calls } = stubFetch([json({ meta: { styles: [] } }), json(file), json({ nodes: { "1:2": fillNode(solid(1, 1, 1)) } })]);
    const result = await importFigmaStyles(KEY, TOKEN, impl);
    assert.ok(result.ok);
    assert.equal(result.calls, 3);
    assert.equal(calls[1].url, `https://api.figma.com/v1/files/${KEY}?depth=1`);
    assert.equal(result.set.name, "Acme System");
  });

  it("cuts a long file name to 60 characters", async () => {
    const file = { name: "N".repeat(70), styles: { "1:2": { name: "Page", styleType: "FILL" } } };
    const { impl } = stubFetch([json({ meta: { styles: [] } }), json(file), json({ nodes: { "1:2": fillNode(solid(1, 1, 1)) } })]);
    const result = await importFigmaStyles(KEY, TOKEN, impl);
    assert.ok(result.ok);
    assert.equal(result.set.name, "N".repeat(60));
  });

  it("falls back to local styles when listing published ones is forbidden (missing scope)", async () => {
    const file = { styles: { "1:2": { name: "Page", styleType: "FILL" } } };
    const { impl } = stubFetch([json({}, 403), json(file), json({ nodes: { "1:2": fillNode(solid(1, 1, 1)) } })]);
    const result = await importFigmaStyles(KEY, TOKEN, impl);
    assert.ok(result.ok);
    assert.equal(result.set.name, "Figma styles");
  });

  it("stops at the first call for any other failure, with a fixed code", async () => {
    const cases: [Response | Error, string][] = [
      [json({}, 404), "figma_not_found"],
      [json({}, 429, { "x-figma-rate-limit-type": "low" }), "figma_rate_limited_seat"],
      [json({}, 429, { "x-figma-rate-limit-type": "high" }), "figma_rate_limited"],
      [json({}, 429), "figma_rate_limited"],
      [json({}, 500), "figma_failed"],
      [new TypeError("down"), "figma_failed"],
      [json({ wrong: true }), "figma_failed"],
    ];
    for (const [response, code] of cases) {
      const { impl } = stubFetch([response]);
      const result = await importFigmaStyles(KEY, TOKEN, impl);
      assert.equal(result.ok, false);
      assert.equal(!result.ok && result.error, code);
      assert.equal(result.calls, 1);
    }
  });

  it("keeps the failure reason (for the log) but nothing from Figma's body", async () => {
    const { impl } = stubFetch([json({ message: "secret detail" }, 429, { "x-figma-rate-limit-type": "low", "retry-after": "120" })]);
    const result = await importFigmaStyles(KEY, TOKEN, impl);
    assert.deepEqual(result, {
      ok: false,
      error: "figma_rate_limited_seat",
      calls: 1,
      failure: { ok: false, reason: "rate_limited", seat: "low", retryAfterSeconds: 120 },
    });
  });

  it("reports a failed or malformed local styles call", async () => {
    const forbidden = stubFetch([json({}, 403), json({}, 403)]);
    const a = await importFigmaStyles(KEY, TOKEN, forbidden.impl);
    assert.equal(!a.ok && a.error, "figma_forbidden");
    assert.equal(a.calls, 2);
    const malformed = stubFetch([json({ meta: { styles: [] } }), json({ name: "x" })]);
    const b = await importFigmaStyles(KEY, TOKEN, malformed.impl);
    assert.equal(!b.ok && b.error, "figma_failed");
  });

  it("says no_styles when the file has none", async () => {
    const { impl } = stubFetch([json({ meta: { styles: [] } }), json({ styles: {} })]);
    assert.deepEqual(await importFigmaStyles(KEY, TOKEN, impl), { ok: false, error: "no_styles", calls: 2 });
  });

  it("skips the nodes call when there are only grid styles", async () => {
    const { impl, calls } = stubFetch([json({ meta: { styles: [{ node_id: "1:4", name: "Layout", style_type: "GRID" }] } })]);
    assert.deepEqual(await importFigmaStyles(KEY, TOKEN, impl), { ok: false, error: "no_usable", calls: 1 });
    assert.equal(calls.length, 1);
  });

  it("asks for at most 150 nodes", async () => {
    const styles = Array.from({ length: 151 }, (_, i) => ({ node_id: `1:${i}`, name: `C ${i}`, style_type: "FILL" }));
    const nodes = Object.fromEntries(styles.map((s) => [s.node_id, fillNode(solid(0, 0, 0))]));
    const { impl, calls } = stubFetch([json({ meta: { styles } }), json({ nodes })]);
    const result = await importFigmaStyles(KEY, TOKEN, impl);
    assert.ok(result.ok);
    const ids = decodeURIComponent(new URL(calls[1].url).searchParams.get("ids") ?? "").split(",");
    assert.equal(ids.length, 150);
    assert.equal(ids.at(-1), "1:149");
  });

  it("reports a failed or malformed nodes call", async () => {
    const failed = stubFetch([json(STYLES_LIST), json({}, 404)]);
    const a = await importFigmaStyles(KEY, TOKEN, failed.impl);
    assert.equal(!a.ok && a.error, "figma_not_found");
    assert.equal(a.calls, 2);
    const malformed = stubFetch([json(STYLES_LIST), json({ notNodes: 1 })]);
    const b = await importFigmaStyles(KEY, TOKEN, malformed.impl);
    assert.equal(!b.ok && b.error, "figma_failed");
  });

  it("never puts the token in a URL", async () => {
    const { impl, calls } = stubFetch([json(STYLES_LIST), json(NODES)]);
    await importFigmaStyles(KEY, TOKEN, impl);
    for (const call of calls) assert.ok(!call.url.includes(TOKEN));
  });
});

// ---------- 7. Messages ----------

describe("messages", () => {
  it("has a sentence for every skip reason and error code, and nothing for unknown codes", () => {
    assert.deepEqual(Object.keys(FIGMA_IMPORT_SKIP_REASONS).sort(), [
      "bad-name",
      "duplicate-name",
      "missing-node",
      "too-many-styles",
      "too-many-tokens",
      "unsupported-effect",
      "unsupported-paint",
      "unsupported-style",
      "unsupported-value",
    ]);
    assert.deepEqual(Object.keys(FIGMA_IMPORT_ERRORS).sort(), [
      "bad_token",
      "bad_url",
      "companies_only",
      "figma_failed",
      "figma_forbidden",
      "figma_not_found",
      "figma_rate_limited",
      "figma_rate_limited_seat",
      "no_styles",
      "no_usable",
      "rate_limited",
    ]);
    assert.equal(figmaImportSkipMessage("too-many-styles"), "Only the first 150 styles are imported.");
    assert.equal(figmaImportSkipMessage("constructor"), undefined);
    assert.equal(figmaImportErrorMessage("no_usable"), "None of the file's styles could be converted. Only solid colours, text styles and shadows can.");
    assert.equal(figmaImportErrorMessage("constructor"), undefined);
    assert.equal(figmaImportErrorMessage("nope"), undefined);
  });
});
