// Import a design system from a Figma file through Figma's REST API, WITHOUT the Enterprise plan.
//
// WHY STYLES, NOT VARIABLES. Figma's Variables REST API needs a Full seat in an Enterprise org (Figma developer docs,
// "Variables", checked Dec 28 2026). Every plan can read STYLES, though: colour (FILL), text (TEXT), effect (EFFECT) and
// grid (GRID) styles. A style's VALUES are not in the styles list; they are on the style's own node, read with the
// "file nodes" endpoint. So an import is:
//   1. GET /v1/files/:key/styles        published styles: name, type, node id (rate-limit tier 3, scope library_content:read)
//      or, when the file has published none (or the token lacks that scope),
//      GET /v1/files/:key?depth=1      the file's own `styles` map, local styles included (tier 1, scope file_content:read)
//   2. GET /v1/files/:key/nodes?ids=... each style node with its `fills`, `style` (font) or `effects` (tier 1)
// so 1 or 2 "tier 1" calls per import. Tier 1 is the scarce one: a token whose owner has a View or Collab seat gets
// only about 20 of those A MONTH; Dev and Full seats get 10-20 a minute depending on the plan (Figma "Rate limits").
//
// THE TOKEN. The person pastes a Figma personal access token for each import (the owner's decision, Dec 28 2026). It is
// only ever put in the `X-Figma-Token` header of these calls: never stored, never logged, never returned. That keeps us
// out of the business of holding other companies' Figma credentials (no table, no encryption key, no refresh logic).
//
// UNTRUSTED DATA. Everything Figma returns is treated like a pasted file: hand-written validators read only the fields we
// need, names are rebuilt in kebab-case, values are rebuilt from NUMBERS (never copied text), and the finished set goes
// through the same gate as every other import (`parseTokenSet`). The response size is capped while it is read.
//
// THE RULE (the same as the CSS/JSON importer): never throw on bad input and never silently lose a style. Anything we
// can't convert is listed in `skipped` with a fixed reason code.
//
// Pure: no framework imports, no clock; `fetch` is passed in, so the tests stub it (figma-import.test.ts).
import { MAX_TOKENS, isValidLabel, isValidName, parseTokenSet, type TokenSet, type TokenType } from "./design-tokens.ts";
import { MAX_SKIPPED } from "./design-tokens-import.ts";

// ---------- 1. Policy numbers (pinned as literals in the test) ----------

/** How long one call to Figma may take before we give up. */
export const FIGMA_TIMEOUT_MS = 10_000;
/** The most of one Figma response we will read (2 MB). Style nodes are small; a bigger answer is not what we asked for. */
export const MAX_FIGMA_RESPONSE_BYTES = 2_000_000;
/** The most styles one import converts (a text style becomes up to 4 tokens, and a set holds at most MAX_TOKENS). */
export const MAX_FIGMA_STYLES = 150;
/** Shortest and longest token text we will even send to Figma (personal access tokens are ~40-50 characters). */
export const MIN_TOKEN_LENGTH = 20;
export const MAX_TOKEN_LENGTH = 200;
/** The set name used when the file's own name can't be used (published styles don't come with one). */
export const DEFAULT_SET_NAME = "Figma styles";

const API = "https://api.figma.com";

// ---------- 2. The file link and the token ----------

// https://www.figma.com/design/<key>/<optional-title>?node-id=... (and the older /file/ form). The key is letters and
// digits. Branch links (/design/<key>/branch/<branchKey>/...) are refused for now: their styles live in the branch file,
// and reading the main file instead would quietly import the wrong thing.
const FILE_URL = /^https:\/\/(?:www\.)?figma\.com\/(?:file|design)\/([A-Za-z0-9]{10,64})(?:\/([^/?#]*))?(?:[?#].*)?$/;

/** The file key from a Figma file link, or `null` for anything else (another host, a prototype or branch link...). */
export function parseFigmaFileUrl(text: string): string | null {
  const value = text.trim();
  if (value.length > 2_000) return null;
  const match = FILE_URL.exec(value);
  return match === null ? null : match[1];
}

// Figma tokens are printable ASCII without spaces (today `figd_` plus base64url-ish text). We only check the shape, so a
// pasted sentence or a whole file never reaches Figma; whether the token WORKS is Figma's answer.
const TOKEN_CHARS = /^[A-Za-z0-9_\-.~+/=]+$/;
export function isPlausibleToken(text: string): boolean {
  return text.length >= MIN_TOKEN_LENGTH && text.length <= MAX_TOKEN_LENGTH && TOKEN_CHARS.test(text);
}

// ---------- 3. One call to Figma ----------

export type FigmaFailure =
  | { reason: "forbidden" } // 401/403: bad or expired token, missing scope, or no access to the file
  | { reason: "not_found" } // 404: no such file (or the token's owner can't see that it exists)
  | { reason: "rate_limited"; seat: "low" | "high" | null; retryAfterSeconds: number | null } // 429
  | { reason: "status"; status: number } // any other non-200
  | { reason: "timeout" | "network" | "too_large" | "bad_json" };

export type FigmaGetResult = { ok: true; body: unknown } | ({ ok: false } & FigmaFailure);

// Reads at most `limit` bytes of the body; `null` if there is more. Reading the stream ourselves (instead of res.json())
// is what makes the cap real: an oversized answer is dropped as soon as it passes the limit, not after it is in memory.
async function readCapped(res: Response, limit: number): Promise<string | null> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) return null;
  if (res.body === null) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
  GET one Figma API path with the person's token. Never throws: a timeout, a network error or an unexpected answer is a
  failure with a fixed reason. The body of a failed response is never read (it is Figma's text, not ours to show).
*/
export async function figmaGet(path: string, token: string, fetchImpl: typeof fetch = fetch): Promise<FigmaGetResult> {
  let res: Response;
  try {
    res = await fetchImpl(`${API}${path}`, {
      headers: { "X-Figma-Token": token },
      cache: "no-store",
      credentials: "omit",
      // A redirect would carry the token header to wherever it points; Figma's API doesn't redirect, so refuse.
      redirect: "error",
      signal: AbortSignal.timeout(FIGMA_TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError");
    return { ok: false, reason: timedOut ? "timeout" : "network" };
  }
  if (res.status === 401 || res.status === 403) return { ok: false, reason: "forbidden" };
  if (res.status === 404) return { ok: false, reason: "not_found" };
  if (res.status === 429) {
    // Only the two documented values are kept ("low": View/Collab seat, "high": Dev/Full seat), and only a sane number
    // of seconds; nothing else from the response travels further.
    const type = res.headers.get("x-figma-rate-limit-type");
    const after = Number(res.headers.get("retry-after"));
    return {
      ok: false,
      reason: "rate_limited",
      seat: type === "low" || type === "high" ? type : null,
      retryAfterSeconds: Number.isInteger(after) && after >= 0 && after <= 31_536_000 ? after : null,
    };
  }
  if (res.status !== 200) return { ok: false, reason: "status", status: res.status };
  let text: string | null;
  try {
    text = await readCapped(res, MAX_FIGMA_RESPONSE_BYTES);
  } catch {
    return { ok: false, reason: "network" };
  }
  if (text === null) return { ok: false, reason: "too_large" };
  try {
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, reason: "bad_json" };
  }
}

// ---------- 4. Reading Figma's answers (validators) ----------

export type StyleKind = "FILL" | "TEXT" | "EFFECT" | "GRID";
/** A style we will look up: its node id (like "12:34"), its name ("Brand/Primary") and its kind. */
export type StyleRef = { nodeId: string; name: string; kind: StyleKind };

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const KINDS: readonly string[] = ["FILL", "TEXT", "EFFECT", "GRID"];
// Node ids are "<number>:<number>"; nothing else is put into the nodes URL.
const NODE_ID = /^\d{1,12}:\d{1,12}$/;
const MAX_STYLE_NAME = 200;

function styleRef(nodeId: unknown, name: unknown, kind: unknown): StyleRef | null {
  if (typeof nodeId !== "string" || !NODE_ID.test(nodeId)) return null;
  if (typeof name !== "string" || name.trim() === "" || name.length > MAX_STYLE_NAME) return null;
  if (typeof kind !== "string" || !KINDS.includes(kind)) return null;
  return { nodeId, name: name.trim(), kind: kind as StyleKind };
}

/** The published styles from GET /v1/files/:key/styles (`{ meta: { styles: [{ node_id, name, style_type }] } }`). */
export function readPublishedStyles(body: unknown): StyleRef[] | null {
  if (!isRecord(body) || !isRecord(body.meta) || !Array.isArray(body.meta.styles)) return null;
  const refs: StyleRef[] = [];
  for (const raw of body.meta.styles) {
    if (!isRecord(raw)) continue;
    const ref = styleRef(raw.node_id, raw.name, raw.style_type);
    if (ref !== null) refs.push(ref);
  }
  return refs;
}

/**
  The file's own styles from GET /v1/files/:key (`{ name, styles: { "<node id>": { name, styleType, remote } } }`).
  Styles with `remote: true` come from another file's library: their nodes are not in this file, so they are left out
  (import that library's file instead).
*/
export function readLocalStyles(body: unknown): { name: string | null; refs: StyleRef[] } | null {
  if (!isRecord(body) || !isRecord(body.styles)) return null;
  const refs: StyleRef[] = [];
  for (const [nodeId, raw] of Object.entries(body.styles)) {
    if (!isRecord(raw) || raw.remote === true) continue;
    const ref = styleRef(nodeId, raw.name, raw.styleType);
    if (ref !== null) refs.push(ref);
  }
  return { name: typeof body.name === "string" ? body.name : null, refs };
}

/** The style nodes from GET /v1/files/:key/nodes (`{ nodes: { "<id>": { document: {...} } | null } }`), by id. */
export function readNodes(body: unknown): Map<string, Record<string, unknown>> | null {
  if (!isRecord(body) || !isRecord(body.nodes)) return null;
  const nodes = new Map<string, Record<string, unknown>>();
  for (const [id, entry] of Object.entries(body.nodes)) {
    if (NODE_ID.test(id) && isRecord(entry) && isRecord(entry.document)) nodes.set(id, entry.document);
  }
  return nodes;
}

// ---------- 5. Converting styles to tokens ----------

export type FigmaImportSkipReason =
  | "unsupported-style" // a grid style (no token type for layout grids)
  | "unsupported-paint" // not exactly one visible solid colour (gradients, images, stacked fills)
  | "unsupported-effect" // no visible drop or inner shadow (blurs only), or more shadow layers than a token holds
  | "unsupported-value" // a number out of range, or a font name the tool can't store
  | "missing-node" // Figma didn't send the style's node
  | "bad-name" // the name doesn't make a legal token name (too long, or no letters to start with)
  | "duplicate-name" // two styles make the same token name in the same mode
  | "too-many-styles" // past MAX_FIGMA_STYLES
  | "too-many-tokens"; // past the set's MAX_TOKENS

export const FIGMA_IMPORT_SKIP_REASONS: Record<FigmaImportSkipReason, string> = Object.assign(Object.create(null), {
  "unsupported-style": "Layout grid styles have no token type.",
  "unsupported-paint": "Only a single solid colour can be imported (not gradients, images or stacked fills).",
  "unsupported-effect": "Only drop and inner shadows can be imported (up to 6 layers), not blurs.",
  "unsupported-value": "A value is out of range, or the font name has characters the tool can't store.",
  "missing-node": "Figma didn't send this style's details.",
  "bad-name": "The style's name doesn't make a legal token name.",
  "duplicate-name": "Another style makes the same token name.",
  "too-many-styles": `Only the first ${MAX_FIGMA_STYLES} styles are imported.`,
  "too-many-tokens": `A set holds at most ${MAX_TOKENS} tokens.`,
});

/** The sentence for a skip code, looked up with `Object.hasOwn` (a code like "constructor" finds nothing). */
export function figmaImportSkipMessage(code: string): string | undefined {
  return Object.hasOwn(FIGMA_IMPORT_SKIP_REASONS, code) ? FIGMA_IMPORT_SKIP_REASONS[code as FigmaImportSkipReason] : undefined;
}

/** A style left out. `name` is the TOKEN name we would have made, only when it is legal (so it is safe to show). */
export type FigmaImportSkipped = { reason: FigmaImportSkipReason; name?: string; mode?: string };

// "Brand/Primary 500" -> "brand-primary-500": each path part lower-cased, every run of other characters a dash.
function kebab(path: readonly string[]): string {
  return path
    .map((part) => part.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""))
    .filter((part) => part !== "")
    .join("-");
}

const withPrefix = (prefix: string, name: string): string => (name === prefix || name.startsWith(`${prefix}-`) ? name : `${prefix}-${name}`);

// A number as CSS text with at most `places` decimals (never an exponent, never "-0").
function num(n: number, places: number): string {
  const rounded = Number(n.toFixed(places));
  return String(rounded === 0 ? 0 : rounded);
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isUnit = (x: unknown): x is number => isNum(x) && x >= 0 && x <= 1;

// A Figma colour ({ r, g, b, a } from 0 to 1) times an extra opacity, as `#rrggbb` when solid, else `rgba(...)`.
function cssColor(color: unknown, opacity: unknown = 1): string | null {
  if (!isRecord(color) || !isUnit(color.r) || !isUnit(color.g) || !isUnit(color.b)) return null;
  const a = (isUnit(color.a) ? color.a : 1) * (isUnit(opacity) ? opacity : 1);
  const channels = [color.r, color.g, color.b].map((c) => Math.round(c * 255));
  const alpha = Number(a.toFixed(3));
  if (alpha === 1) return `#${channels.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
  return `rgba(${channels.join(", ")}, ${alpha})`;
}

const visible = (x: Record<string, unknown>): boolean => x.visible !== false;

type Made = { name: string; type: TokenType; value: string };
type Conversion = { ok: true; tokens: Made[] } | { ok: false; reason: FigmaImportSkipReason };

function convertFill(node: Record<string, unknown>, base: string): Conversion {
  const paints = Array.isArray(node.fills) ? node.fills.filter((p): p is Record<string, unknown> => isRecord(p) && visible(p)) : [];
  if (paints.length !== 1 || paints[0].type !== "SOLID") return { ok: false, reason: "unsupported-paint" };
  const value = cssColor(paints[0].color, paints[0].opacity);
  if (value === null) return { ok: false, reason: "unsupported-value" };
  return { ok: true, tokens: [{ name: withPrefix("color", base), type: "color", value }] };
}

// The characters the token gate allows inside a font family name.
const FAMILY_NAME = /^[A-Za-z0-9 _-]{1,50}$/;

function convertText(node: Record<string, unknown>, base: string): Conversion {
  const style = node.style;
  if (!isRecord(style)) return { ok: false, reason: "unsupported-value" };
  const { fontFamily, fontWeight, fontSize, lineHeightPx, lineHeightUnit } = style;
  if (typeof fontFamily !== "string" || !FAMILY_NAME.test(fontFamily.trim())) return { ok: false, reason: "unsupported-value" };
  if (!isNum(fontWeight) || !Number.isInteger(fontWeight) || fontWeight < 1 || fontWeight > 1000) return { ok: false, reason: "unsupported-value" };
  if (!isNum(fontSize) || fontSize <= 0 || fontSize > 10_000) return { ok: false, reason: "unsupported-value" };
  const family = fontFamily.trim();
  const tokens: Made[] = [
    // A family with a space must be quoted to be one CSS family name.
    { name: `${base}-font-family`, type: "fontFamily", value: family.includes(" ") ? `"${family}"` : family },
    { name: `${base}-font-weight`, type: "fontWeight", value: String(fontWeight) },
    { name: `${base}-font-size`, type: "dimension", value: `${num(fontSize, 2)}px` },
  ];
  // Figma always reports the line height in px too; as a token it is the unitless ratio CSS prefers (it scales with the
  // font). "Auto" line height (INTRINSIC_%) has no fixed number, so it gets no token.
  if (lineHeightUnit !== "INTRINSIC_%" && isNum(lineHeightPx) && lineHeightPx > 0) {
    tokens.push({ name: `${base}-line-height`, type: "number", value: num(lineHeightPx / fontSize, 3) });
  }
  return { ok: true, tokens };
}

function convertEffect(node: Record<string, unknown>, base: string): Conversion {
  const effects = Array.isArray(node.effects) ? node.effects.filter((e): e is Record<string, unknown> => isRecord(e) && visible(e)) : [];
  const shadows = effects.filter((e) => e.type === "DROP_SHADOW" || e.type === "INNER_SHADOW");
  if (shadows.length === 0 || shadows.length > 6) return { ok: false, reason: "unsupported-effect" };
  const layers: string[] = [];
  for (const shadow of shadows) {
    const offset = shadow.offset;
    const spread = shadow.spread ?? 0;
    const color = cssColor(shadow.color);
    if (!isRecord(offset) || !isNum(offset.x) || !isNum(offset.y) || !isNum(shadow.radius) || !isNum(spread) || color === null) {
      return { ok: false, reason: "unsupported-value" };
    }
    const inset = shadow.type === "INNER_SHADOW" ? "inset " : "";
    layers.push(`${inset}${num(offset.x, 2)}px ${num(offset.y, 2)}px ${num(shadow.radius, 2)}px ${num(spread, 2)}px ${color}`);
  }
  return { ok: true, tokens: [{ name: withPrefix("shadow", base), type: "shadow", value: layers.join(", ") }] };
}

// Light/dark folders: when EVERY style's name starts with a "Light/" or "Dark/" folder, and both appear, the folders
// are modes and the rest of the path is the token name. Otherwise everything is one mode called "base".
const MODE_FOLDERS = ["light", "dark"];
function splitModes(refs: readonly StyleRef[]): { modes: string[]; split: boolean } {
  const firsts = refs.map((ref) => {
    const parts = ref.name.split("/").map((p) => p.trim());
    return parts.length >= 2 ? parts[0].toLowerCase() : null;
  });
  const split = refs.length > 0 && firsts.every((f) => f !== null && MODE_FOLDERS.includes(f)) && MODE_FOLDERS.every((m) => firsts.includes(m));
  return split ? { modes: MODE_FOLDERS, split: true } : { modes: ["base"], split: false };
}

export type ConvertResult =
  | { ok: true; set: TokenSet; skipped: FigmaImportSkipped[]; moreSkipped: number }
  | { ok: false; error: "no_usable"; skipped: FigmaImportSkipped[]; moreSkipped: number };

/**
  The styles (with their nodes) as a token set. FILL -> one colour token (`color-` prefix), TEXT -> font family, weight,
  size and line height tokens, EFFECT -> one shadow token (`shadow-` prefix), GRID -> skipped. The result has passed
  `parseTokenSet`.
*/
export function stylesToTokenSet(refs: readonly StyleRef[], nodes: ReadonlyMap<string, Record<string, unknown>>, setName: string): ConvertResult {
  const skipped: FigmaImportSkipped[] = [];
  let moreSkipped = 0;
  const skip = (entry: FigmaImportSkipped) => {
    if (skipped.length < MAX_SKIPPED) skipped.push(entry);
    else moreSkipped += 1;
  };

  const used = refs.slice(0, MAX_FIGMA_STYLES);
  for (let i = MAX_FIGMA_STYLES; i < refs.length; i += 1) skip({ reason: "too-many-styles" });
  const { modes, split } = splitModes(used);

  // Token name -> its type and one value per mode, in the order the styles came.
  const tokens = new Map<string, { type: TokenType; values: Record<string, string> }>();
  for (const ref of used) {
    const parts = ref.name.split("/").map((p) => p.trim());
    const mode = split ? parts[0].toLowerCase() : "base";
    const base = kebab(split ? parts.slice(1) : parts);
    const node = nodes.get(ref.nodeId);
    let conversion: Conversion;
    if (ref.kind === "GRID") conversion = { ok: false, reason: "unsupported-style" };
    else if (node === undefined) conversion = { ok: false, reason: "missing-node" };
    else if (ref.kind === "FILL") conversion = convertFill(node, base);
    else if (ref.kind === "TEXT") conversion = convertText(node, base);
    else conversion = convertEffect(node, base);

    if (!conversion.ok) {
      skip({ reason: conversion.reason, mode });
      continue;
    }
    // A style is all or nothing: if any of its tokens can't go in, none of them do.
    // A name is taken when another style already gave it a value in this mode, or gave it a different type.
    const taken = (t: Made): boolean => {
      const existing = tokens.get(t.name);
      return existing !== undefined && (existing.type !== t.type || Object.hasOwn(existing.values, mode));
    };
    const problem: FigmaImportSkipReason | null = conversion.tokens.some((t) => !isValidName(t.name))
      ? "bad-name"
      : conversion.tokens.some(taken)
        ? "duplicate-name"
        : null;
    if (problem !== null) {
      const legal = conversion.tokens[0].name;
      skip({ reason: problem, ...(isValidName(legal) && { name: legal }), mode });
      continue;
    }
    const newNames = conversion.tokens.filter((t) => !tokens.has(t.name)).length;
    if (tokens.size + newNames > MAX_TOKENS) {
      skip({ reason: "too-many-tokens", name: conversion.tokens[0].name, mode });
      continue;
    }
    for (const t of conversion.tokens) {
      const entry = tokens.get(t.name) ?? { type: t.type, values: {} };
      entry.values[mode] = t.value;
      tokens.set(t.name, entry);
    }
  }

  // Mode labels in `skipped` are only kept for a split file (for one mode, "base" says nothing).
  if (!split) for (const entry of skipped) delete entry.mode;
  if (tokens.size === 0) return { ok: false, error: "no_usable", skipped, moreSkipped };

  const checked = parseTokenSet({
    version: 1,
    name: isValidLabel(setName, 60) ? setName : DEFAULT_SET_NAME,
    // Only modes that ended up with a value (a "Light/" file whose dark styles were all skipped is one mode).
    modes: modes.filter((m) => [...tokens.values()].some((t) => Object.hasOwn(t.values, m))),
    tokens: [...tokens].map(([name, t]) => ({ name, type: t.type, values: t.values })),
  });
  // Every name and value was built to pass; a refusal here is a bug, reported like an unusable answer.
  if (!checked.ok) return { ok: false, error: "no_usable", skipped, moreSkipped };
  return { ok: true, set: checked.set, skipped, moreSkipped };
}

// ---------- 6. The whole import ----------

export type FigmaImportErrorCode =
  | "companies_only"
  | "rate_limited"
  | "bad_url"
  | "bad_token"
  | "figma_forbidden"
  | "figma_not_found"
  | "figma_rate_limited_seat"
  | "figma_rate_limited"
  | "figma_failed"
  | "no_styles"
  | "no_usable";

export const FIGMA_IMPORT_ERRORS: Record<FigmaImportErrorCode, string> = Object.assign(Object.create(null), {
  companies_only: "The design tools are for company accounts.",
  rate_limited: "Too many Figma imports right now. Please try again later.",
  bad_url: "Paste the link to a Figma design file (https://www.figma.com/design/...). Branch and prototype links don't work.",
  bad_token: "That doesn't look like a Figma personal access token.",
  figma_forbidden:
    "Figma refused the token. Check it hasn't expired, that it has the read scopes file_content:read and library_content:read, and that its owner can open the file.",
  figma_not_found: "Figma couldn't find that file. Check the link, and that the token's owner can open it.",
  figma_rate_limited_seat:
    "Figma's limit for this token was reached. Tokens from View or Collab seats get only a few file reads a month; a token from a Dev or Full seat gets many more.",
  figma_rate_limited: "Figma's rate limit for this token was reached. Please wait a minute and try again.",
  figma_failed: "Figma didn't answer as expected. Please try again.",
  no_styles: "This file has no colour, text or effect styles to import. (Variables can only be read on Figma's Enterprise plan.)",
  no_usable: "None of the file's styles could be converted. Only solid colours, text styles and shadows can.",
});

/** The sentence for an error code, looked up with `Object.hasOwn`. */
export function figmaImportErrorMessage(code: string): string | undefined {
  return Object.hasOwn(FIGMA_IMPORT_ERRORS, code) ? FIGMA_IMPORT_ERRORS[code as FigmaImportErrorCode] : undefined;
}

/** The form's field names (one place, so the form and the Server Action can't disagree). */
export const FIGMA_FIELDS = { url: "figma_url", token: "figma_token" } as const;

/** What the Server Action hands back to the form. The token is never part of it. */
export type FigmaImportState =
  | { status: "idle" }
  | { status: "error"; error: FigmaImportErrorCode }
  | { status: "done"; set: TokenSet; skipped: FigmaImportSkipped[]; moreSkipped: number };

export type FigmaImportResult =
  | { ok: true; set: TokenSet; skipped: FigmaImportSkipped[]; moreSkipped: number; calls: number }
  | { ok: false; error: FigmaImportErrorCode; calls: number; failure?: FigmaFailure };

function failed(failure: FigmaFailure, calls: number): FigmaImportResult {
  const error: FigmaImportErrorCode =
    failure.reason === "forbidden"
      ? "figma_forbidden"
      : failure.reason === "not_found"
        ? "figma_not_found"
        : failure.reason === "rate_limited"
          ? failure.seat === "low"
            ? "figma_rate_limited_seat"
            : "figma_rate_limited"
          : "figma_failed";
  return { ok: false, error, calls, failure };
}

const BAD_ANSWER: FigmaFailure = { reason: "bad_json" };

/**
  Reads a file's styles and converts them. `fileKey` must come from `parseFigmaFileUrl` and `token` must have passed
  `isPlausibleToken` (the Server Action checks both before spending its budget). `calls` counts the requests made.
*/
export async function importFigmaStyles(fileKey: string, token: string, fetchImpl: typeof fetch = fetch): Promise<FigmaImportResult> {
  let calls = 0;
  let refs: StyleRef[] = [];
  let setName = DEFAULT_SET_NAME;

  // 1. Published styles (the cheap call). A 403 here may only mean the token lacks library_content:read, so it falls
  //    through to the local styles, which need file_content:read; any other failure stops.
  calls += 1;
  const published = await figmaGet(`/v1/files/${fileKey}/styles`, token, fetchImpl);
  if (published.ok) {
    const read = readPublishedStyles(published.body);
    if (read === null) return failed(BAD_ANSWER, calls);
    refs = read;
  } else if (published.reason !== "forbidden") {
    return failed(published, calls);
  }

  // 2. None published (or not allowed to list them): the file's own styles map, top level only.
  if (refs.length === 0) {
    calls += 1;
    const file = await figmaGet(`/v1/files/${fileKey}?depth=1`, token, fetchImpl);
    if (!file.ok) return failed(file, calls);
    const local = readLocalStyles(file.body);
    if (local === null) return failed(BAD_ANSWER, calls);
    refs = local.refs;
    if (local.name !== null) setName = local.name.trim().slice(0, 60);
  }
  if (refs.length === 0) return { ok: false, error: "no_styles", calls };

  // 3. The values: one nodes call for every style we will convert (grids have nothing to read).
  const wanted = refs.slice(0, MAX_FIGMA_STYLES).filter((ref) => ref.kind !== "GRID").map((ref) => ref.nodeId);
  let nodes = new Map<string, Record<string, unknown>>();
  if (wanted.length > 0) {
    calls += 1;
    const answer = await figmaGet(`/v1/files/${fileKey}/nodes?ids=${encodeURIComponent(wanted.join(","))}`, token, fetchImpl);
    if (!answer.ok) return failed(answer, calls);
    const read = readNodes(answer.body);
    if (read === null) return failed(BAD_ANSWER, calls);
    nodes = read;
  }

  const converted = stylesToTokenSet(refs, nodes, setName);
  if (!converted.ok) return { ok: false, error: "no_usable", calls };
  return { ok: true, set: converted.set, skipped: converted.skipped, moreSkipped: converted.moreSkipped, calls };
}
