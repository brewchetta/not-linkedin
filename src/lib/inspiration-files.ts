// The rules for the files a person attaches to the brand kit as INSPIRATION (images and PDFs the model looks at).
//
// WHY the rules are code: an upload is untrusted. The browser's "this is a JPEG" is only a claim, and a file is
// the biggest, costliest thing we ever pass on to a paid outside service. So, before anything is sent to Claude,
// this file decides, from the file's REAL first bytes and size, whether it is allowed (the same habit as
// `looksLikePdf` in resume.ts).
//
// NOTHING HERE STORES A FILE: the action reads the bytes in memory, sends them to Anthropic with the brief, and
// forgets them. There is no bucket, table or migration.
//
// Pure: no framework imports, no network, no clock (Node's test runner loads it: inspiration-files.test.ts).
import type { ImageMediaType } from "./claude-chat.ts";

// ---------- Policy numbers (pinned by a test with literals; drift-tested against next.config.ts) ----------

export const MAX_INSPIRATION_FILES = 3;
export const MAX_INSPIRATION_IMAGE_BYTES = 3 * 1024 * 1024; // each image
export const MAX_INSPIRATION_PDF_BYTES = 5 * 1024 * 1024; // each PDF
// All files together. The app-wide Server Action body cap is 6 MB (next.config.ts), and the brief text and the
// multipart framing share it, so the files get a little less than that.
export const MAX_INSPIRATION_TOTAL_BYTES = 5.5 * 1024 * 1024;

// The name of the file input in the form (the form and the action must agree).
export const INSPIRATION_FIELD = "inspiration";

// ---------- What a file really is ----------

export type InspirationKind = "jpeg" | "png" | "webp" | "gif" | "pdf";

// What the browser file picker is told to offer (a convenience only: the server re-checks the real bytes).
export const INSPIRATION_ACCEPT = "image/jpeg,image/png,image/webp,image/gif,application/pdf";

const startsWith = (bytes: Uint8Array, magic: readonly number[], offset = 0): boolean =>
  bytes.length >= offset + magic.length && magic.every((value, i) => bytes[offset + i] === value);

const ascii = (text: string): number[] => Array.from(text, (ch) => ch.charCodeAt(0));

// Looks at the first bytes only. Returns the kind, or null for anything we don't accept (including an empty file).
// JPEG: FF D8 FF. PNG: 89 'PNG' 0D 0A 1A 0A. GIF: 'GIF87a' or 'GIF89a'. WebP: 'RIFF' + 4 size bytes + 'WEBP'.
// PDF: '%PDF-'.
export function sniffInspirationKind(bytes: Uint8Array): InspirationKind | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) return "gif";
  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)) return "webp";
  if (startsWith(bytes, ascii("%PDF-"))) return "pdf";
  return null;
}

// The media type the API wants for an image kind (PDFs are not images).
const IMAGE_MEDIA_TYPES: Record<Exclude<InspirationKind, "pdf">, ImageMediaType> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
};

export function imageMediaType(kind: Exclude<InspirationKind, "pdf">): ImageMediaType {
  return IMAGE_MEDIA_TYPES[kind];
}

// ---------- Checking a whole upload ----------

export type InspirationFile = { kind: InspirationKind; bytes: Uint8Array };

// Fixed codes, so a refusal travels as a short word and the page looks the sentence up (never free text).
export type InspirationErrorCode = "too_many_files" | "file_type" | "file_too_big" | "files_too_big";

export type InspirationResult = { ok: true; files: InspirationFile[] } | { ok: false; error: InspirationErrorCode };

// Did the browser send a real file? A file input left empty still arrives as ONE entry with no bytes and no name.
// The action drops those before counting, so "no files" is a normal, valid brief.
// WHICH name "no name" is depends on the layer that decoded the form: the browser sends an empty file name, but Next's
// Server Action decoding hands it to us as the TEXT "undefined" (found by testing in the browser: without this, every
// brief with no files was refused with "file_type"). Both mean "nothing was chosen". A file that really has bytes, or a
// real name such as "a.png", is never an empty pick, even when it is empty.
export function isEmptyPick(file: { name: string; size: number }): boolean {
  return file.size === 0 && (file.name === "" || file.name === "undefined");
}

// Checks the files in the order given and reports the FIRST problem:
//   1. more than MAX_INSPIRATION_FILES -> too_many_files (checked first: cheapest, and it bounds the work below)
//   2. for each file: not a JPEG/PNG/GIF/WebP/PDF by its real bytes, or empty -> file_type
//      an image over 3 MB or a PDF over 5 MB (exactly the limit is fine) -> file_too_big
//   3. all files together over 5.5 MB (exactly the limit is fine) -> files_too_big
export function parseInspirationFiles(entries: readonly Uint8Array[]): InspirationResult {
  if (entries.length > MAX_INSPIRATION_FILES) return { ok: false, error: "too_many_files" };
  const files: InspirationFile[] = [];
  let total = 0;
  for (const bytes of entries) {
    const kind = sniffInspirationKind(bytes);
    if (kind === null) return { ok: false, error: "file_type" };
    const limit = kind === "pdf" ? MAX_INSPIRATION_PDF_BYTES : MAX_INSPIRATION_IMAGE_BYTES;
    if (bytes.length > limit) return { ok: false, error: "file_too_big" };
    total += bytes.length;
    files.push({ kind, bytes });
  }
  if (total > MAX_INSPIRATION_TOTAL_BYTES) return { ok: false, error: "files_too_big" };
  return { ok: true, files };
}

// One plain sentence per code, with the numbers taken from the constants so a message can't disagree with a rule.
const mb = (bytes: number) => `${bytes / (1024 * 1024)} MB`;
export const INSPIRATION_ERRORS: Record<InspirationErrorCode, string> = Object.assign(Object.create(null), {
  too_many_files: `You can attach up to ${MAX_INSPIRATION_FILES} files.`,
  file_type: "Attach JPG, PNG, WebP or GIF images, or PDFs. One of those files wasn't one of them.",
  file_too_big: `A file is too big. Images can be up to ${mb(MAX_INSPIRATION_IMAGE_BYTES)} and PDFs up to ${mb(MAX_INSPIRATION_PDF_BYTES)}.`,
  files_too_big: `Those files are too big together. The total can be up to ${mb(MAX_INSPIRATION_TOTAL_BYTES)}.`,
});

// `Object.hasOwn`, like every other message table here, so a code such as "constructor" finds nothing.
export function inspirationErrorMessage(code: string): string | undefined {
  return Object.hasOwn(INSPIRATION_ERRORS, code) ? INSPIRATION_ERRORS[code as InspirationErrorCode] : undefined;
}

// A QUICK check for the browser, on what the file picker reports (name-free: only declared type and size), so the
// person hears about a problem before uploading megabytes. It is a convenience only: the server never trusts it
// and re-checks the real bytes with `parseInspirationFiles`. Same order of problems as the server.
export function precheckPicks(picks: readonly { type: string; size: number }[]): InspirationErrorCode | null {
  if (picks.length > MAX_INSPIRATION_FILES) return "too_many_files";
  const accepted = INSPIRATION_ACCEPT.split(",");
  let total = 0;
  for (const pick of picks) {
    if (!accepted.includes(pick.type) || pick.size === 0) return "file_type";
    const limit = pick.type === "application/pdf" ? MAX_INSPIRATION_PDF_BYTES : MAX_INSPIRATION_IMAGE_BYTES;
    if (pick.size > limit) return "file_too_big";
    total += pick.size;
  }
  return total > MAX_INSPIRATION_TOTAL_BYTES ? "files_too_big" : null;
}
