// Tests for src/lib/resume.ts: the rules for resume uploads. Run with `npm test`.
//
// The limits here must agree with migration 0025 (the private `resumes` bucket and the
// `person_resumes` table) and with the body-size cap in next.config.ts. Those files promise "the
// same number is used there", so the drift tests below read them as plain text.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULT_RESUME_NAME,
  MAX_RESUME_BYTES,
  MAX_RESUME_NAME_LENGTH,
  RESUME_ERRORS,
  RESUME_MIME_TYPE,
  cleanResumeFileName,
  formatFileSize,
  isResumeType,
  looksLikePdf,
  resumeErrorMessage,
  resumeStoragePath,
} from "./resume.ts";

const readProjectFile = (relativePath: string) => readFileSync(new URL(`../../${relativePath}`, import.meta.url), "utf8");

// Turns text into the bytes a file would hold (all test text is plain ASCII).
const bytesOf = (text: string) => new TextEncoder().encode(text);

describe("the limits", () => {
  it("are pinned: 5 MiB, PDF only, names up to 120 characters", () => {
    assert.equal(MAX_RESUME_BYTES, 5_242_880); // = 5 * 1024 * 1024
    assert.equal(RESUME_MIME_TYPE, "application/pdf");
    assert.equal(MAX_RESUME_NAME_LENGTH, 120);
  });

  it("match migration 0025: the bucket limit, the table CHECK, the allowed type and the name length", () => {
    const sql = readProjectFile("supabase/migrations/0025_resumes.sql");
    // The number appears twice: the bucket's file_size_limit and the table's size_bytes CHECK.
    const sizes = [...sql.matchAll(/\b(5242880)\b/g)].map((m) => Number(m[1]));
    assert.deepEqual(sizes, [MAX_RESUME_BYTES, MAX_RESUME_BYTES]);
    // Only one MIME type is allowed, and it is ours.
    const types = sql.match(/allowed_mime_types[\s\S]*?array\[([^\]]*)\]/)?.[1];
    assert.equal(types?.trim(), `'${RESUME_MIME_TYPE}'`);
    // The bucket must be private.
    assert.match(sql, /'resumes',\s*'resumes',[\s\S]*?\bfalse,/);
    assert.match(sql, new RegExp(`char_length\\(file_name\\) between 1 and ${MAX_RESUME_NAME_LENGTH}\\b`));
  });

  it("sit below Next's Server Action body cap, so a 5-6 MB file gets our friendly 'too big' message", () => {
    const config = readProjectFile("next.config.ts");
    const megabytes = Number(config.match(/bodySizeLimit:\s*"(\d+)mb"/)?.[1]);
    assert.ok(Number.isFinite(megabytes), "next.config.ts should set serverActions.bodySizeLimit in mb");
    assert.ok(megabytes * 1024 * 1024 > MAX_RESUME_BYTES, `a ${megabytes} MB cap is not above the ${MAX_RESUME_BYTES} byte limit`);
  });

  it("migration 0025 gives users no write access to person_resumes and no update policy on the bucket", () => {
    const sql = readProjectFile("supabase/migrations/0025_resumes.sql");
    assert.match(sql, /revoke all on person_resumes from anon, authenticated;/);
    assert.match(sql, /grant select on person_resumes to authenticated;/);
    assert.doesNotMatch(sql, /grant[^;]*\b(insert|update|delete)\b[^;]*on person_resumes/i);
    // Only these three storage policies exist: read, upload, delete (no "update", no policy for strangers).
    const policies = [...sql.matchAll(/create policy "(resumes: [^"]+)" on storage\.objects\s+for (\w+)/g)].map((m) => `${m[2]}`);
    assert.deepEqual(policies, ["select", "insert", "delete"]);
  });
});

describe("isResumeType", () => {
  it("accepts exactly application/pdf", () => {
    assert.equal(isResumeType("application/pdf"), true);
  });

  it("refuses other types, near misses and the names an ordinary object inherits", () => {
    for (const type of [
      "",
      "application/PDF",
      "application/pdf ",
      "application/x-pdf",
      "application/msword",
      "text/html",
      "image/png",
      "application/octet-stream",
      "constructor",
      "__proto__",
      "toString",
    ]) {
      assert.equal(isResumeType(type), false, `"${type}" must be refused`);
    }
  });
});

describe("looksLikePdf", () => {
  it("accepts data that starts with %PDF- (also when it is only those five bytes)", () => {
    assert.equal(looksLikePdf(bytesOf("%PDF-1.7\n%âãÏÓ\n")), true);
    assert.equal(looksLikePdf(bytesOf("%PDF-")), true);
  });

  it("refuses an empty file and one shorter than the signature", () => {
    assert.equal(looksLikePdf(new Uint8Array(0)), false);
    assert.equal(looksLikePdf(bytesOf("%PDF")), false); // four bytes: one short
  });

  it("refuses a file that only CONTAINS the signature somewhere else", () => {
    assert.equal(looksLikePdf(bytesOf(" %PDF-1.7")), false); // one leading space
    assert.equal(looksLikePdf(bytesOf("<html>%PDF-1.7")), false);
    assert.equal(looksLikePdf(bytesOf("\n%PDF-1.7")), false);
  });

  it("refuses each single changed byte of the signature, and other formats' signatures", () => {
    for (const bad of ["XPDF-", "%XDF-", "%PXF-", "%PDX-", "%PDFx", "%pdf-"]) {
      assert.equal(looksLikePdf(bytesOf(bad)), false, `${bad} must be refused`);
    }
    // MZ = Windows program, PK = zip/docx, GIF8, an HTML page, a PNG header.
    assert.equal(looksLikePdf(Uint8Array.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00])), false);
    assert.equal(looksLikePdf(Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])), false);
    assert.equal(looksLikePdf(bytesOf("GIF89a")), false);
    assert.equal(looksLikePdf(bytesOf("<!DOCTYPE html>")), false);
    assert.equal(looksLikePdf(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])), false);
  });
});

describe("cleanResumeFileName", () => {
  it("keeps an ordinary name as it is", () => {
    assert.equal(cleanResumeFileName("Jane Doe - CV (2026).pdf"), "Jane Doe - CV (2026).pdf");
  });

  it("keeps only what follows the last slash or backslash", () => {
    assert.equal(cleanResumeFileName("C:\\Users\\jo\\cv.pdf"), "cv.pdf");
    assert.equal(cleanResumeFileName("/etc/passwd/cv.pdf"), "cv.pdf");
    assert.equal(cleanResumeFileName("../../secret/cv.pdf"), "cv.pdf");
    assert.equal(cleanResumeFileName("a/b\\c.pdf"), "c.pdf");
  });

  it("removes control characters and the right-to-left override trick, and collapses spaces", () => {
    assert.equal(cleanResumeFileName("cv\u0000.pdf"), "cv.pdf");
    assert.equal(cleanResumeFileName("cv\n\r\t.pdf"), "cv.pdf"); // line breaks and tabs are control characters: removed
    assert.equal(cleanResumeFileName("resume\u202Efdp.exe"), "resumefdp.exe"); // U+202E would display backwards
    assert.equal(cleanResumeFileName("  a   b  .pdf "), "a b .pdf");
    assert.equal(cleanResumeFileName("bell\u0007.pdf"), "bell.pdf");
    assert.equal(cleanResumeFileName("del\u007f.pdf"), "del.pdf");
  });

  it("falls back to resume.pdf when nothing usable is left", () => {
    for (const raw of ["", "   ", "\u0000\u0001", "/", "folder/", "C:\\dir\\", "\u202E"]) {
      assert.equal(cleanResumeFileName(raw), DEFAULT_RESUME_NAME, `"${raw}" should fall back`);
    }
    assert.equal(DEFAULT_RESUME_NAME, "resume.pdf");
  });

  it("allows exactly 120 characters and cuts at 121", () => {
    const at = "a".repeat(120);
    assert.equal(cleanResumeFileName(at), at);
    assert.equal(cleanResumeFileName(at + "b"), at);
    assert.equal(Array.from(cleanResumeFileName("a".repeat(500))).length, 120);
  });

  it("never cuts a multi-code-unit character in half", () => {
    // 119 letters + one emoji (2 UTF-16 units, 1 character) = 120 characters: kept whole.
    const exact = "a".repeat(119) + "😀";
    assert.equal(cleanResumeFileName(exact), exact);
    // One more character: the emoji is still intact (cut happens after 120 whole characters).
    assert.equal(cleanResumeFileName(exact + "z"), exact);
    // The emoji sits across the cut line: it is dropped entirely, never left as half a character.
    const straddle = "a".repeat(120) + "😀";
    assert.equal(cleanResumeFileName(straddle), "a".repeat(120));
  });
});

describe("resumeStoragePath", () => {
  it("is <user id>/<timestamp>.pdf, so the first folder is the owner (what the Storage policies check)", () => {
    const id = "5eed0000-0000-4000-9000-000000000001";
    assert.equal(resumeStoragePath(id, 1_700_000_000_000), `${id}/1700000000000.pdf`);
  });

  it("changes with the timestamp, so a replacement never overwrites the old file", () => {
    assert.notEqual(resumeStoragePath("u", 1), resumeStoragePath("u", 2));
  });
});

describe("formatFileSize", () => {
  it("uses bytes below 1 KB, whole KB below 1 MB and one-decimal MB from there", () => {
    assert.equal(formatFileSize(1), "1 bytes");
    assert.equal(formatFileSize(1023), "1023 bytes"); // 1 byte under the KB line
    assert.equal(formatFileSize(1024), "1 KB");
    assert.equal(formatFileSize(1536), "2 KB"); // 1.5 rounds to 2
    assert.equal(formatFileSize(230 * 1024), "230 KB");
    assert.equal(formatFileSize(1024 * 1024 - 1), "1024 KB"); // 1 byte under the MB line
    assert.equal(formatFileSize(1024 * 1024), "1.0 MB");
    assert.equal(formatFileSize(1.5 * 1024 * 1024), "1.5 MB");
    assert.equal(formatFileSize(MAX_RESUME_BYTES), "5.0 MB");
  });
});

describe("resumeErrorMessage", () => {
  it("returns the fixed text for each known code", () => {
    assert.equal(resumeErrorMessage("size"), "That file is too big. The limit is 5 MB.");
    assert.equal(resumeErrorMessage("type"), "Resumes must be PDF files.");
    assert.equal(resumeErrorMessage("not_pdf"), "That file doesn't look like a real PDF. Please choose a different file.");
    for (const code of Object.keys(RESUME_ERRORS)) {
      assert.ok(resumeErrorMessage(code), `${code} should have a message`);
    }
  });

  it("returns nothing for free text, a missing value or an inherited name (URL text is never shown)", () => {
    for (const code of [undefined, "", "Visit evil.example", "constructor", "__proto__", "toString", "SIZE"]) {
      assert.equal(resumeErrorMessage(code), undefined, `${String(code)} must not give a message`);
    }
  });

  it("the size message names the same limit as MAX_RESUME_BYTES (5 MB)", () => {
    assert.equal(MAX_RESUME_BYTES / (1024 * 1024), 5);
    assert.match(RESUME_ERRORS.size, /5 MB/);
  });
});

describe("the error codes used by the Server Actions", () => {
  it("every resumeError('<code>') call in actions.ts names a code that has a message", () => {
    // `resumeError` takes any string (RESUME_ERRORS is a plain Record), so a typo would compile and the
    // page would silently show no message. This reads the source to catch that.
    const source = readProjectFile("src/app/actions.ts");
    const used = [...source.matchAll(/resumeError\("([a-z_]+)"\)/g)].map((m) => m[1]);
    assert.ok(used.length >= 8, `expected to find the calls, found ${used.length}`);
    for (const code of used) assert.ok(Object.hasOwn(RESUME_ERRORS, code), `actions.ts uses "${code}", which has no message`);
  });
});
