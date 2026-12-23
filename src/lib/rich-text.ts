// Rich text for job postings: a SMALL, SAFE subset of markdown.
//
// WHY MARKDOWN (and not HTML)?
//   - The job matcher (src/lib/match.ts) already reads markdown-style headings ("## Requirements",
//     "**Nice to have**"), so a posting stored as markdown keeps scoring exactly as before.
//   - We never store or render HTML. The stored text is parsed into a small tree of known pieces
//     (headings, paragraphs, lists, callouts, bold, italic, highlight, https links) and React draws
//     that tree. React escapes every piece of text, so nothing a company types can become a tag,
//     a script or an event handler. There is no `dangerouslySetInnerHTML` anywhere.
//   - Old plain-text postings are valid markdown too, so they keep working (line breaks inside a
//     paragraph are kept, as the old `whitespace-pre-line` rendering did).
//
// WHAT IS ALLOWED (the "allowlist"; anything else is shown as plain text):
//   ## Heading   ### Subheading      (# counts as ##; #### and deeper count as ###)
//   **bold**   *italic*   _italic_   ==highlight==
//   - bullet   * bullet   1. numbered          (one level; an indented line continues the item above)
//   > callout box                              (consecutive ">" lines form one box)
//   ---                                        (a divider line)
//   [label](https://example.com)               (https only, see `safeLinkUrl`)
//   \*  \_  \[  \=  \\                         (a backslash makes the next marker plain text)
//
// A SECOND, SMALLER FLAVOR ("basic") is used for the short texts on a person's profile (the bio and
// "What I'm working toward", see profile-text.ts): only bold, italic, lists and links. In that flavor
// a "## ", "> ", "---" or "==" line is simply not special, so it shows as the characters typed. The
// owner chose this (Dec 2026): a bio is a few lines about a person, and headings or callouts there
// would make one profile shout louder than the rest of the page.
//
// This file is PURE (no React, no database, no network), so Server Actions, the browser editor and
// Node's test runner can all use it (see rich-text.test.ts).

// ---------- Limits ----------

// The longest description we store, in whole characters (code points). This is the number in the
// CHECK constraint of migration 0006 (`char_length(description) between 1 and 10000`); a drift test
// in rich-text.test.ts reads the migration to make sure they stay equal.
export const MAX_DESCRIPTION_CHARS = 10000;
// At most this many links in one posting (a link-stuffed posting is spam, and each link is a place a
// reader could be sent away from the site).
export const MAX_LINKS = 20;
// The longest address and the longest visible label of one link.
export const MAX_LINK_URL_CHARS = 500;
export const MAX_LINK_LABEL_CHARS = 120;
// Bold inside italic inside highlight... is allowed, but only this many levels deep, so a hostile
// string of nested markers can't make the parser recurse without end.
const MAX_INLINE_DEPTH = 3;

// ---------- The tree the parser produces ----------

// A piece of text inside a line.
export type Inline =
  | { t: "text"; text: string }
  | { t: "strong" | "em" | "mark"; children: Inline[] }
  | { t: "link"; href: string; label: string };

// A block of the posting. A heading level is only ever 2 or 3: the page's own title is the h1.
export type Block =
  | { t: "heading"; level: 2 | 3; children: Inline[] }
  // `lines` are the paragraph's lines; a single line break inside a paragraph is kept as a break.
  | { t: "paragraph"; lines: Inline[][] }
  | { t: "list"; ordered: boolean; items: Inline[][] }
  // A callout box: one entry per ">" line.
  | { t: "callout"; lines: Inline[][] }
  | { t: "rule" };

// Things the parser noticed that a person should fix before posting. Rendering ignores them (the
// text is drawn safely anyway); `validateDescription` turns the first one into an error.
export type LinkIssue = "bad_link" | "too_many_links" | "misleading_link";

export type ParseResult = { blocks: Block[]; issues: LinkIssue[] };

// ---------- Links ----------

// Characters that may never appear in a link address: whitespace and control characters, the
// characters that end an HTML attribute or a tag, and a backslash (browsers treat it like "/").
const BAD_URL_CHARS = /[\s\u0000-\u001f\u007f<>"`\\]/;

// Returns the cleaned address if `raw` is a link we are willing to show, otherwise null.
// Rules: it must LITERALLY start with "https://" (so `javascript:`, `data:`, `http:`, `mailto:` and
// scheme-relative `//host` are all refused), parse as a real URL, carry no username or password
// (`https://paypal.com@evil.example` hides the real host), and name a host with a dot in it.
export function safeLinkUrl(raw: string): string | null {
  if (raw.length === 0 || raw.length > MAX_LINK_URL_CHARS) return null;
  if (BAD_URL_CHARS.test(raw)) return null;
  if (!/^https:\/\//i.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;
  if (!url.hostname.includes(".")) return null;
  return url.href;
}

// Top-level domains common enough that a label ending in one almost certainly means "this is a web
// address" (and not a product name like "Node.js" or "ASP.NET").
const ADDRESS_TLDS = "com|org|net|io|co|dev|app|edu|gov|ai";
const ADDRESS_LABEL = new RegExp(`^(?:https?://)?[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.(?:${ADDRESS_TLDS})(?:[/?#].*)?$`, "i");

// A link whose visible text is itself a web address that points somewhere ELSE is how phishing
// links look ("[paypal.com](https://evil.example)"). We refuse those. A label that merely CONTAINS
// "://" or starts with "www." counts as an address too. Same host or a sub-domain relation
// (careers.acme.com <-> acme.com) is fine.
export function isMisleadingLabel(label: string, href: string): boolean {
  const text = label.trim();
  const looksLikeAddress = text.includes("://") || /^www\./i.test(text) || ADDRESS_LABEL.test(text);
  if (!looksLikeAddress) return false;
  const labelHost = text
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .split(/[/?#]/)[0]
    .toLowerCase()
    .replace(/^www\./, "");
  const targetHost = new URL(href).hostname.toLowerCase().replace(/^www\./, "");
  if (labelHost === targetHost) return false;
  return !(labelHost.endsWith(`.${targetHost}`) || targetHost.endsWith(`.${labelHost}`));
}

// ---------- Inline parsing (bold, italic, highlight, links) ----------

// Characters a backslash may escape.
const ESCAPABLE = "\\*_[]=()#>-`";

// Which syntax the parser recognises. "full" is everything listed at the top of this file (job
// postings, collab projects); "basic" is bold, italic, lists and links only (profile texts).
export type RichTextFlavor = "full" | "basic";

export type ParseOptions = {
  /** Defaults to "full". */
  flavor?: RichTextFlavor;
  /** The most links allowed before `too_many_links`. Defaults to MAX_LINKS; never more than it. */
  maxLinks?: number;
};

// What the inline parser carries along a whole text: how many links it has seen, what problems it
// noticed, and the two settings above (so the same functions serve both flavors).
type ParseState = { links: number; issues: LinkIssue[]; flavor: RichTextFlavor; maxLinks: number };

const isSpace = (c: string | undefined) => c === undefined || /\s/.test(c);
const isWordChar = (c: string | undefined) => c !== undefined && /[A-Za-z0-9]/.test(c);

// Finds where a two-character marker ("**" or "==") that opens at `open` closes. The text between
// must be non-empty and must not start or end with a space (so "2 ** 3 ** 4" stays plain text).
// Returns the index of the closing marker, or -1.
function findPairClose(text: string, open: number, marker: string): number {
  const start = open + marker.length;
  if (isSpace(text[start])) return -1;
  let from = start + 1; // at least one character of content
  while (from <= text.length - marker.length) {
    const at = text.indexOf(marker, from);
    if (at === -1) return -1;
    if (!isSpace(text[at - 1])) return at;
    from = at + 1;
  }
  return -1;
}

// Finds where a single-character italic marker opened at `open` closes. For "*" the closer must not
// be part of a "**"; for "_" the closer must not touch a letter or digit (so snake_case_names are
// not italic). Returns the index of the closer, or -1.
function findItalicClose(text: string, open: number, marker: "*" | "_"): number {
  let from = open + 2; // at least one character of content
  while (from < text.length) {
    const at = text.indexOf(marker, from);
    if (at === -1) return -1;
    const before = text[at - 1];
    const after = text[at + 1];
    const okEnd = marker === "*" ? after !== "*" && before !== "*" : !isWordChar(after);
    if (!isSpace(before) && okEnd) return at;
    from = at + 1;
  }
  return -1;
}

// Tries to read "[label](https://...)" starting at `at` (which is a "["). Returns the link and the
// index just after it, or null when it isn't a (safe) link, in which case the "[" is plain text.
function readLink(text: string, at: number, state: ParseState): { link: Inline; end: number } | null {
  const close = text.indexOf("]", at + 1);
  if (close === -1 || text[close + 1] !== "(") return null;
  const label = text.slice(at + 1, close);
  if (label.trim() === "" || label.length > MAX_LINK_LABEL_CHARS) return null;
  const end = text.indexOf(")", close + 2);
  if (end === -1) return null;
  const rawUrl = text.slice(close + 2, end);
  const href = safeLinkUrl(rawUrl);
  if (href === null) {
    state.issues.push("bad_link");
    return null;
  }
  if (isMisleadingLabel(label, href)) {
    state.issues.push("misleading_link");
    return null;
  }
  if (state.links >= state.maxLinks) {
    state.issues.push("too_many_links");
    return null;
  }
  state.links += 1;
  return { link: { t: "link", href, label }, end: end + 1 };
}

// Turns one line of text into inline pieces.
function parseInline(text: string, state: ParseState, depth: number): Inline[] {
  const out: Inline[] = [];
  let plain = ""; // plain text collected since the last piece
  const flush = () => {
    if (plain !== "") out.push({ t: "text", text: plain });
    plain = "";
  };
  // Wraps the text between two markers; beyond the depth limit it stays plain text.
  const wrap = (kind: "strong" | "em" | "mark", inner: string) => {
    flush();
    out.push({
      t: kind,
      children: depth + 1 >= MAX_INLINE_DEPTH ? [{ t: "text", text: inner }] : parseInline(inner, state, depth + 1),
    });
  };

  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "\\" && i + 1 < text.length && ESCAPABLE.includes(text[i + 1])) {
      plain += text[i + 1]; // an escaped marker is just a character
      i += 2;
    } else if (c === "[") {
      const read = readLink(text, i, state);
      if (read) {
        flush();
        out.push(read.link);
        i = read.end;
      } else {
        plain += c;
        i += 1;
      }
    } else if (text.startsWith("**", i) || (state.flavor === "full" && text.startsWith("==", i))) {
      // ("==highlight==" is a "full"-flavor mark only; in "basic" the "=" signs are plain text.)
      const marker = text.slice(i, i + 2);
      const close = findPairClose(text, i, marker);
      if (close === -1) {
        plain += marker;
        i += 2;
      } else {
        wrap(marker === "**" ? "strong" : "mark", text.slice(i + 2, close));
        i = close + 2;
      }
    } else if (c === "*" || (c === "_" && !isWordChar(text[i - 1]))) {
      const close = isSpace(text[i + 1]) || text[i + 1] === c ? -1 : findItalicClose(text, i, c as "*" | "_");
      if (close === -1) {
        plain += c;
        i += 1;
      } else {
        wrap("em", text.slice(i + 1, close));
        i = close + 1;
      }
    } else {
      plain += c;
      i += 1;
    }
  }
  flush();
  return out;
}

// ---------- Block parsing ----------

// "## Title" (the closing "##" some writers add is dropped, but "C#" keeps its "#").
const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/;
const BULLET = /^\s{0,3}[-*•]\s+(.*\S)\s*$/;
const NUMBERED = /^\s{0,3}\d{1,3}[.)]\s+(.*\S)\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
// Three or more of the same marker on a line by itself: "---", "***", "___", "- - -".
const RULE = /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
// A continuation line of a list item is indented by at least two spaces.
const INDENTED = /^(?: {2,}|\t)\S/;

// Parses a whole description. It never throws and always returns safe pieces, whatever the input.
// In the "basic" flavor the heading, callout and divider rules are never tried, so those lines fall
// through to the paragraph branch and keep their "#", ">" or "-" characters as plain text.
export function parseBlocks(markdown: string, options: ParseOptions = {}): ParseResult {
  const flavor = options.flavor ?? "full";
  // Math.min: a caller can ask for FEWER links than the global cap, never more.
  const maxLinks = Math.min(options.maxLinks ?? MAX_LINKS, MAX_LINKS);
  const full = flavor === "full";
  const state: ParseState = { links: 0, issues: [], flavor, maxLinks };
  const inline = (text: string) => parseInline(text, state, 0);
  const blocks: Block[] = [];

  // The block being collected. At most one of these is non-empty at a time.
  let paragraph: string[] = [];
  // (The `as` cast stops TypeScript from assuming this is still `null` after calls to the closures
  // below, which reassign it: it can't see assignments made inside a function.)
  let list = null as { ordered: boolean; items: string[] } | null;
  let quote: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ t: "paragraph", lines: paragraph.map(inline) });
    if (list) blocks.push({ t: "list", ordered: list.ordered, items: list.items.map(inline) });
    // A bare ">" line inside a callout is just a spacer: it adds no text, so it is dropped (and a
    // callout made only of spacers is not drawn at all).
    const quoteLines = quote.filter((q) => q !== "");
    if (quoteLines.length) blocks.push({ t: "callout", lines: quoteLines.map(inline) });
    paragraph = [];
    list = null;
    quote = [];
  };
  const addListItem = (ordered: boolean, text: string) => {
    // A bullet after a numbered item (or the other way round) starts a new list.
    if (list && list.ordered !== ordered) flush();
    if (paragraph.length || quote.length) flush();
    if (!list) list = { ordered, items: [] };
    list.items.push(text);
  };

  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    if (line.trim() === "") {
      flush();
      continue;
    }
    // Order matters: a rule ("- - -") must be tried before a bullet ("- text").
    const heading = full ? HEADING.exec(line) : null;
    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    const quoted = full ? QUOTE.exec(line) : null;
    if (full && RULE.test(line)) {
      flush();
      blocks.push({ t: "rule" });
    } else if (heading) {
      flush();
      blocks.push({ t: "heading", level: heading[1].length <= 2 ? 2 : 3, children: inline(heading[2]) });
    } else if (bullet) {
      addListItem(false, bullet[1]);
    } else if (numbered) {
      addListItem(true, numbered[1]);
    } else if (quoted) {
      if (paragraph.length || list) flush();
      quote.push(quoted[1].trim());
    } else if (list && INDENTED.test(line)) {
      list.items[list.items.length - 1] += ` ${line.trim()}`; // continues the item above
    } else {
      if (list || quote.length) flush();
      paragraph.push(line.trim());
    }
  }
  flush();
  return { blocks, issues: state.issues };
}

// ---------- Cleaning and validating what a company submits ----------

// Characters removed from submitted text: control characters (except the line break, which is kept)
// and the invisible direction-override characters that can make text display in a different order
// from how it is stored. (Same family as clean-text.ts, but a description keeps its line breaks.)
const UNSAFE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g;

// Tidies the text a company typed: line endings unified, tabs turned into two spaces, unsafe
// characters removed, trailing spaces dropped, three or more blank lines squeezed to one blank
// line, ends trimmed. Anything that isn't a string (a hand-made request) becomes "".
export function normalizeDescription(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/\r\n?|\u2028|\u2029/g, "\n")
    .replace(/\t/g, "  ")
    .replace(UNSAFE, "")
    .replace(/[ \u00a0]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export type DescriptionError =
  | "empty"
  | "too_long"
  | "html"
  | "image"
  | "bad_link"
  | "too_many_links"
  | "misleading_link";

// The message the person sees for each problem. A lookup with `Object.hasOwn` (see `descriptionErrorMessage`),
// never free text from a URL.
export const DESCRIPTION_ERRORS: Record<DescriptionError, string> = {
  empty: "A job posting needs a title and a description.",
  too_long: `The description can be at most ${MAX_DESCRIPTION_CHARS.toLocaleString("en-US")} characters.`,
  html: "The description can't contain HTML tags. Use the formatting buttons or markdown instead (for example **bold**).",
  image: "Images aren't supported in descriptions. Link to the page that has the picture instead.",
  bad_link: `A link isn't allowed: links must start with https:// , have no spaces and be at most ${MAX_LINK_URL_CHARS} characters long.`,
  too_many_links: `A description can have at most ${MAX_LINKS} links.`,
  misleading_link: "A link's text looks like a different web address than the one it goes to. Use words like \"Apply here\" as the link text.",
};

export function descriptionErrorMessage(code: string): string {
  return Object.hasOwn(DESCRIPTION_ERRORS, code)
    ? DESCRIPTION_ERRORS[code as DescriptionError]
    : "That description couldn't be saved.";
}

// A start of an HTML tag, comment or processing instruction: "<" followed by a letter, "/", "!" or "?".
// (A lone "<" as in "salary < 100k" or "<3" is not a tag and is allowed.)
const HTML_TAG = /<[A-Za-z/!?]/;

export type DescriptionResult = { ok: true; value: string } | { ok: false; error: DescriptionError };

// The markup problems shared by every rich text, whatever its length rules: HTML, images and bad
// links. Returns the FIRST problem as a fixed code, or null when the (already normalized) text is
// fine. Split out of `validateDescription` so profile texts (profile-text.ts) apply the very same
// rules with their own flavor, link cap and length limits.
export type MarkupError = "html" | "image" | LinkIssue;
export function markupError(value: string, options: ParseOptions = {}): MarkupError | null {
  if (HTML_TAG.test(value)) return "html";
  if (value.includes("![")) return "image";
  const { issues } = parseBlocks(value, options);
  return issues.length > 0 ? issues[0] : null;
}

// Counted in whole characters (an emoji is one), like the database's char_length.
export const charCount = (value: string): number => Array.from(value).length;

// The one rule for "may this description be saved?". Returns the cleaned text to store or the FIRST
// problem as a fixed code. The text is stored as markdown (the matcher reads it as it is).
export function validateDescription(raw: unknown): DescriptionResult {
  const value = normalizeDescription(raw);
  if (value === "") return { ok: false, error: "empty" };
  if (charCount(value) > MAX_DESCRIPTION_CHARS) return { ok: false, error: "too_long" };
  const problem = markupError(value);
  if (problem) return { ok: false, error: problem };
  return { ok: true, value };
}

// ---------- For the job matcher ----------

// The text the matcher should read. Formatting marks (** == > - #) are harmless to it (it only
// looks for skill names and heading lines), but a link's ADDRESS is not: "[Docs](https://x.example/python)"
// would count as a mention of the skill "Python". So every link is replaced by its visible label.
// Everything else is left exactly as typed, so "## Requirements" and "**Nice to have**" are still
// recognised as headings.
export function toMatchingText(markdown: string): string {
  return markdown.replace(/\[([^\]\n]{1,120})\]\([^)\s]{1,500}\)/g, "$1");
}
