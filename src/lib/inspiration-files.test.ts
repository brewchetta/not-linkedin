// Tests for the inspiration-file rules (inspiration-files.ts).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  INSPIRATION_ACCEPT,
  INSPIRATION_ERRORS,
  MAX_INSPIRATION_FILES,
  MAX_INSPIRATION_IMAGE_BYTES,
  MAX_INSPIRATION_PDF_BYTES,
  MAX_INSPIRATION_TOTAL_BYTES,
  imageMediaType,
  inspirationErrorMessage,
  isEmptyPick,
  parseInspirationFiles,
  precheckPicks,
  sniffInspirationKind,
} from "./inspiration-files.ts";

const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
const JPEG = [0xff, 0xd8, 0xff, 0xe0];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const GIF89 = ascii("GIF89a");
const WEBP = [...ascii("RIFF"), 0x10, 0, 0, 0, ...ascii("WEBP"), 0x56, 0x50];
const PDF = ascii("%PDF-1.7");

// A file of exactly `size` bytes that starts with `head` (the rest zeros).
function file(head: number[], size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(head.slice(0, size));
  return bytes;
}

describe("policy numbers (pinned with literals)", () => {
  it("are 3 files, 3 MiB per image, 5 MiB per PDF, 5.5 MiB in all", () => {
    assert.equal(MAX_INSPIRATION_FILES, 3);
    assert.equal(MAX_INSPIRATION_IMAGE_BYTES, 3145728); // 3 * 1024 * 1024
    assert.equal(MAX_INSPIRATION_PDF_BYTES, 5242880); // 5 * 1024 * 1024
    assert.equal(MAX_INSPIRATION_TOTAL_BYTES, 5767168); // 5.5 * 1024 * 1024
  });
  it("the total stays under the app-wide Server Action body cap in next.config.ts (drift test)", () => {
    const config = readFileSync(new URL("../../next.config.ts", import.meta.url), "utf8");
    const match = config.match(/bodySizeLimit:\s*"(\d+)mb"/);
    assert.ok(match, "next.config.ts should set bodySizeLimit in mb");
    const cap = Number(match[1]) * 1024 * 1024; // 6 MB = 6291456
    assert.ok(MAX_INSPIRATION_TOTAL_BYTES < cap, "files plus the brief text must fit under the cap");
    assert.ok(MAX_INSPIRATION_PDF_BYTES < MAX_INSPIRATION_TOTAL_BYTES);
  });
  it("the file picker offers exactly the five kinds we accept", () => {
    assert.equal(INSPIRATION_ACCEPT, "image/jpeg,image/png,image/webp,image/gif,application/pdf");
  });
});

describe("sniffInspirationKind: the real first bytes decide", () => {
  it("recognises each accepted kind", () => {
    assert.equal(sniffInspirationKind(Uint8Array.from(JPEG)), "jpeg");
    assert.equal(sniffInspirationKind(Uint8Array.from(PNG)), "png");
    assert.equal(sniffInspirationKind(Uint8Array.from(GIF89)), "gif");
    assert.equal(sniffInspirationKind(Uint8Array.from(ascii("GIF87a"))), "gif");
    assert.equal(sniffInspirationKind(Uint8Array.from(WEBP)), "webp");
    assert.equal(sniffInspirationKind(Uint8Array.from(PDF)), "pdf");
  });
  it("refuses everything else, including an empty file and files that are too short to tell", () => {
    assert.equal(sniffInspirationKind(new Uint8Array(0)), null);
    assert.equal(sniffInspirationKind(Uint8Array.from([0xff, 0xd8])), null, "two bytes of a JPEG are not enough");
    assert.equal(sniffInspirationKind(Uint8Array.from(PNG.slice(0, 7))), null, "seven of the eight PNG bytes");
    assert.equal(sniffInspirationKind(Uint8Array.from(ascii("%PDF"))), null, "'%PDF' without the dash");
    assert.equal(sniffInspirationKind(Uint8Array.from(ascii("GIF88a"))), null);
    assert.equal(sniffInspirationKind(Uint8Array.from(ascii("<svg xmlns='http://www.w3.org/2000/svg'/>"))), null, "SVG can hold scripts: not accepted");
    assert.equal(sniffInspirationKind(Uint8Array.from(ascii("MZ\u0090\u0000"))), null, "a program");
    assert.equal(sniffInspirationKind(Uint8Array.from(ascii("PK\u0003\u0004"))), null, "a zip");
  });
  it("RIFF alone is not WebP: the word WEBP must sit at bytes 8-11 (a WAV file is also RIFF)", () => {
    const wav = [...ascii("RIFF"), 0x10, 0, 0, 0, ...ascii("WAVE")];
    assert.equal(sniffInspirationKind(Uint8Array.from(wav)), null);
    const tooShort = [...ascii("RIFF"), 0x10, 0, 0, 0, ...ascii("WEB")];
    assert.equal(sniffInspirationKind(Uint8Array.from(tooShort)), null);
  });
  it("only the START of the file counts: a PDF header later on does not make it a PDF", () => {
    assert.equal(sniffInspirationKind(Uint8Array.from([0, ...PDF])), null);
  });
});

describe("imageMediaType", () => {
  it("maps each image kind to the type the API wants", () => {
    assert.equal(imageMediaType("jpeg"), "image/jpeg");
    assert.equal(imageMediaType("png"), "image/png");
    assert.equal(imageMediaType("webp"), "image/webp");
    assert.equal(imageMediaType("gif"), "image/gif");
  });
});

describe("isEmptyPick", () => {
  it("is true only for the empty entry a blank file input sends (no name AND no bytes)", () => {
    assert.equal(isEmptyPick({ name: "", size: 0 }), true);
    assert.equal(isEmptyPick({ name: "a.png", size: 0 }), false, "a named empty file is a real (bad) file");
    assert.equal(isEmptyPick({ name: "", size: 1 }), false);
  });

  it("the blank input arrives from Next's Server Action decoding named 'undefined': that is an empty pick too", () => {
    assert.equal(isEmptyPick({ name: "undefined", size: 0 }), true);
    // ...but only while it has no bytes, and only that exact text (not other look-alikes).
    assert.equal(isEmptyPick({ name: "undefined", size: 1 }), false);
    assert.equal(isEmptyPick({ name: "undefined.png", size: 0 }), false);
    assert.equal(isEmptyPick({ name: "Undefined", size: 0 }), false);
    assert.equal(isEmptyPick({ name: " ", size: 0 }), false);
  });
});

describe("parseInspirationFiles", () => {
  const code = (entries: Uint8Array[]) => {
    const r = parseInspirationFiles(entries);
    return r.ok ? "ok" : r.error;
  };

  it("no files is fine", () => {
    const r = parseInspirationFiles([]);
    assert.ok(r.ok);
    assert.deepEqual(r.files, []);
  });
  it("returns each file's kind and bytes in order", () => {
    const a = file(JPEG, 10);
    const b = file(PDF, 20);
    const r = parseInspirationFiles([a, b]);
    assert.ok(r.ok);
    assert.deepEqual(r.files.map((f) => f.kind), ["jpeg", "pdf"]);
    assert.equal(r.files[0].bytes, a);
    assert.equal(r.files[1].bytes, b);
  });
  it("count: 3 pass, 4 fail (and the count is checked before the bytes)", () => {
    assert.equal(code([file(PNG, 8), file(PNG, 8), file(PNG, 8)]), "ok");
    assert.equal(code([file(PNG, 8), file(PNG, 8), file(PNG, 8), file(PNG, 8)]), "too_many_files");
    assert.equal(code([new Uint8Array(0), new Uint8Array(0), new Uint8Array(0), new Uint8Array(0)]), "too_many_files");
  });
  it("a file of the wrong kind or an empty file fails with file_type", () => {
    assert.equal(code([file(ascii("hello world"), 11)]), "file_type");
    assert.equal(code([new Uint8Array(0)]), "file_type");
    assert.equal(code([file(PNG, 8), file(ascii("nope"), 4)]), "file_type", "one bad file spoils the lot");
  });
  it("image size: exactly 3 MiB passes, one byte more fails", () => {
    assert.equal(code([file(JPEG, MAX_INSPIRATION_IMAGE_BYTES)]), "ok");
    assert.equal(code([file(JPEG, MAX_INSPIRATION_IMAGE_BYTES + 1)]), "file_too_big");
    assert.equal(code([file(GIF89, MAX_INSPIRATION_IMAGE_BYTES + 1)]), "file_too_big");
    assert.equal(code([file(WEBP, MAX_INSPIRATION_IMAGE_BYTES + 1)]), "file_too_big");
    assert.equal(code([file(PNG, MAX_INSPIRATION_IMAGE_BYTES + 1)]), "file_too_big");
  });
  it("PDF size: exactly 5 MiB passes, one byte more fails, and a PDF may be bigger than an image may", () => {
    assert.equal(code([file(PDF, MAX_INSPIRATION_PDF_BYTES)]), "ok");
    assert.equal(code([file(PDF, MAX_INSPIRATION_PDF_BYTES + 1)]), "file_too_big");
    assert.equal(code([file(PDF, MAX_INSPIRATION_IMAGE_BYTES + 1)]), "ok");
  });
  it("total size: exactly 5.5 MiB passes, one byte more fails", () => {
    // 3 MiB image + 2.5 MiB PDF = 5.5 MiB exactly.
    const half = MAX_INSPIRATION_TOTAL_BYTES - MAX_INSPIRATION_IMAGE_BYTES; // 2.5 MiB = 2621440
    assert.equal(code([file(JPEG, MAX_INSPIRATION_IMAGE_BYTES), file(PDF, half)]), "ok");
    assert.equal(code([file(JPEG, MAX_INSPIRATION_IMAGE_BYTES), file(PDF, half + 1)]), "files_too_big");
  });
  it("a single oversize file reports file_too_big, not files_too_big (the first problem wins)", () => {
    assert.equal(code([file(JPEG, MAX_INSPIRATION_IMAGE_BYTES + 1), file(PDF, MAX_INSPIRATION_PDF_BYTES)]), "file_too_big");
  });
});

describe("precheckPicks (the browser's quick check, same limits as the server)", () => {
  const img = (size: number) => ({ type: "image/png", size });
  const pdf = (size: number) => ({ type: "application/pdf", size });
  it("no picks, or fine ones, give null", () => {
    assert.equal(precheckPicks([]), null);
    assert.equal(precheckPicks([img(1000), pdf(1000), img(5)]), null);
  });
  it("count: 3 pass, 4 fail", () => {
    assert.equal(precheckPicks([img(1), img(1), img(1)]), null);
    assert.equal(precheckPicks([img(1), img(1), img(1), img(1)]), "too_many_files");
  });
  it("wrong declared type or an empty file is file_type", () => {
    assert.equal(precheckPicks([{ type: "image/svg+xml", size: 10 }]), "file_type");
    assert.equal(precheckPicks([{ type: "", size: 10 }]), "file_type");
    assert.equal(precheckPicks([img(0)]), "file_type");
  });
  it("sizes: image 3 MiB / PDF 5 MiB / total 5.5 MiB, both sides", () => {
    assert.equal(precheckPicks([img(MAX_INSPIRATION_IMAGE_BYTES)]), null);
    assert.equal(precheckPicks([img(MAX_INSPIRATION_IMAGE_BYTES + 1)]), "file_too_big");
    assert.equal(precheckPicks([pdf(MAX_INSPIRATION_PDF_BYTES)]), null);
    assert.equal(precheckPicks([pdf(MAX_INSPIRATION_PDF_BYTES + 1)]), "file_too_big");
    const half = MAX_INSPIRATION_TOTAL_BYTES - MAX_INSPIRATION_IMAGE_BYTES;
    assert.equal(precheckPicks([img(MAX_INSPIRATION_IMAGE_BYTES), pdf(half)]), null);
    assert.equal(precheckPicks([img(MAX_INSPIRATION_IMAGE_BYTES), pdf(half + 1)]), "files_too_big");
  });
});

describe("INSPIRATION_ERRORS / inspirationErrorMessage", () => {
  it("names the real limits", () => {
    assert.equal(INSPIRATION_ERRORS.too_many_files, "You can attach up to 3 files.");
    assert.equal(INSPIRATION_ERRORS.file_too_big, "A file is too big. Images can be up to 3 MB and PDFs up to 5 MB.");
    assert.equal(INSPIRATION_ERRORS.files_too_big, "Those files are too big together. The total can be up to 5.5 MB.");
    assert.ok(INSPIRATION_ERRORS.file_type.includes("JPG, PNG, WebP or GIF"));
  });
  it("finds nothing for names that are not our codes, even inherited ones", () => {
    assert.ok(inspirationErrorMessage("too_many_files"));
    assert.equal(inspirationErrorMessage("constructor"), undefined);
    assert.equal(inspirationErrorMessage("toString"), undefined);
    assert.equal(inspirationErrorMessage("nope"), undefined);
  });
});
