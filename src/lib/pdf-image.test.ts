// Tests for src/lib/pdf-image.ts: the tiny PDF writer behind the ad generator's download.
//
// WHAT IS CHECKED, and how it avoids grading the code with itself: the structure is read back from the BYTES, not from
// anything the writer computed. Every byte offset in the cross-reference table is compared with where the text
// "N 0 obj" is really found in the file, the page sizes are hand-computed (a CSS pixel is 0.75 of a PDF point), and the
// embedded JPEG must appear byte for byte.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MAX_JPEG_BYTES, MAX_SIDE_PX, PT_PER_PX, buildImagePdf, type PdfPage } from "./pdf-image.ts";

// A stand-in JPEG: the start marker FF D8, some bytes that include text-like and binary values, and the end marker FF D9.
// (The writer does not decode pictures, it only embeds them, so the bytes only have to look like a JPEG at both ends.)
function fakeJpeg(seed: number, size = 40): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  for (let i = 2; i < size - 2; i++) bytes[i] = (seed * 31 + i * 7) & 0xff;
  bytes[size - 2] = 0xff;
  bytes[size - 1] = 0xd9;
  return bytes;
}

const page = (width: number, height: number, seed = 1): PdfPage => ({ jpeg: fakeJpeg(seed), width, height });

// The file as text with one character per byte, so offsets in the text are offsets in the file.
const latin1 = (bytes: Uint8Array): string => Array.from(bytes, (b) => String.fromCharCode(b)).join("");

function build(pages: PdfPage[]): { bytes: Uint8Array; text: string } {
  const result = buildImagePdf(pages);
  assert.ok(result.ok, "expected a PDF");
  return { bytes: result.bytes, text: latin1(result.bytes) };
}

// Find the index of an exact byte sequence inside a byte array (-1 if absent).
function indexOfBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

describe("the file frame", () => {
  it("starts with the PDF header and a binary marker comment, and ends with %%EOF", () => {
    const { bytes, text } = build([page(1080, 1080)]);
    assert.ok(text.startsWith("%PDF-1.4\n%"));
    // The four high bytes after the % tell programs the file is binary.
    assert.deepEqual(Array.from(bytes.slice(9, 15)), [0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]);
    assert.ok(text.endsWith("%%EOF\n"));
  });

  it("startxref points at the xref table, and every table entry points at its object", () => {
    const { text } = build([page(1080, 1080, 1), page(1080, 1920, 2), page(1200, 628, 3)]);
    // The pointer, read from the end of the file.
    const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)![1]);
    assert.equal(text.slice(startxref, startxref + 5), "xref\n");
    // Header of the table: "0 N", where N = objects + the free entry. 2 + 3 per page = 11 objects, so 12 entries.
    assert.match(text.slice(startxref), /^xref\n0 12\n/);
    const entries = [...text.slice(startxref).matchAll(/^(\d{10}) (\d{5}) ([nf]) $/gm)];
    assert.equal(entries.length, 12);
    // Entry 0 is the free list head; the others are in use.
    assert.deepEqual(entries[0].slice(1), ["0000000000", "65535", "f"]);
    for (let id = 1; id < 12; id++) {
      const offset = Number(entries[id][1]);
      assert.equal(entries[id][3], "n", `object ${id} is in use`);
      // The text at the offset must be exactly this object's start, found independently of the table.
      assert.ok(text.startsWith(`${id} 0 obj\n`, offset), `object ${id} really starts at byte ${offset}`);
    }
  });

  it("each table line is exactly 20 bytes (a PDF requirement)", () => {
    const { text } = build([page(100, 100)]);
    const lines = text.split("\n").filter((l) => /^\d{10} \d{5} [nf] $/.test(l));
    assert.equal(lines.length, 6); // 5 objects (catalog, pages, page, content, image) + the free entry
    for (const l of lines) assert.equal((l + "\n").length, 20);
  });

  it("the trailer names the catalog as the root and the right object count", () => {
    const { text } = build([page(100, 100), page(100, 100)]);
    // 2 pages -> 2 + 6 = 8 objects, so /Size 9.
    assert.ok(text.includes("trailer\n<< /Size 9 /Root 1 0 R >>"));
  });

  it("contains no metadata: no title, author, producer or date", () => {
    const { text } = build([page(1080, 1080)]);
    for (const word of ["/Info", "/Title", "/Author", "/Producer", "/Creator", "/CreationDate", "/ModDate", "/Metadata"]) {
      assert.ok(!text.includes(word), word);
    }
  });
});

describe("pages", () => {
  it("lists every page in order, and the count matches", () => {
    const { text } = build([page(1080, 1080), page(1080, 1080), page(1080, 1080)]);
    // Pages are objects 3, 6 and 9 (three objects per page after the catalog and the page list).
    assert.ok(text.includes("<< /Type /Pages /Kids [3 0 R 6 0 R 9 0 R] /Count 3 >>"));
    assert.equal(text.match(/\/Type \/Page /g)!.length, 3);
  });

  it("a page's size is its pixel size times 0.75 (1080 px = 810 pt, 1920 px = 1440 pt, 1200 x 628 px = 900 x 471 pt)", () => {
    assert.equal(PT_PER_PX, 0.75);
    const square = build([page(1080, 1080)]).text;
    assert.ok(square.includes("/MediaBox [0 0 810 810]"));
    const story = build([page(1080, 1920)]).text;
    assert.ok(story.includes("/MediaBox [0 0 810 1440]"));
    const wide = build([page(1200, 628)]).text;
    assert.ok(wide.includes("/MediaBox [0 0 900 471]"));
  });

  it("a size that is not a whole number of points keeps at most two decimals (1 px = 0.75 pt, 3 px = 2.25 pt)", () => {
    assert.ok(build([page(1, 3)]).text.includes("/MediaBox [0 0 0.75 2.25]"));
  });

  it("draws the picture over the whole page: the content stream scales the unit square to the page size", () => {
    const { text } = build([page(1080, 1920)]);
    const draw = "q 810 0 0 1440 0 0 cm /Im0 Do Q";
    assert.ok(text.includes(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`));
  });

  it("each page points at its OWN picture and content (page 2 uses objects 7 and 8)", () => {
    const { text } = build([page(100, 100), page(100, 100)]);
    assert.ok(text.includes("/Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R"));
    assert.ok(text.includes("/Resources << /XObject << /Im0 8 0 R >> >> /Contents 7 0 R"));
  });
});

describe("the embedded pictures", () => {
  it("describes each picture with its pixel size, RGB colour, 8 bits, the JPEG filter and its byte length", () => {
    const { text } = build([page(1080, 1920)]);
    assert.ok(
      text.includes("<< /Type /XObject /Subtype /Image /Width 1080 /Height 1920 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length 40 >>\nstream\n"),
    );
  });

  it("embeds each JPEG byte for byte, between 'stream' and 'endstream', in page order", () => {
    const a = fakeJpeg(11, 57);
    const b = fakeJpeg(22, 90);
    const result = buildImagePdf([
      { jpeg: a, width: 10, height: 10 },
      { jpeg: b, width: 10, height: 10 },
    ]);
    assert.ok(result.ok);
    const first = indexOfBytes(result.bytes, a);
    const second = indexOfBytes(result.bytes, b);
    assert.ok(first > 0 && second > first, "both pictures are present, a before b");
    // The bytes right after the picture are the end of the stream; the bytes before it are the start of it.
    const text = latin1(result.bytes);
    assert.equal(text.slice(first + a.length, first + a.length + 10), "\nendstream");
    assert.equal(text.slice(first - 7, first), "stream\n");
    // The declared /Length of the second picture is its real length.
    assert.ok(text.includes("/Length 90 >>\nstream\n"));
  });
});

describe("what is refused", () => {
  const refused = (pages: PdfPage[]) => {
    const result = buildImagePdf(pages);
    assert.equal(result.ok, false);
    return result.ok ? null : result.error;
  };

  it("no pages", () => assert.equal(refused([]), "no_pages"));

  it("more than 3 pages (3 is fine)", () => {
    assert.equal(buildImagePdf([page(10, 10), page(10, 10), page(10, 10)]).ok, true);
    assert.equal(refused([page(10, 10), page(10, 10), page(10, 10), page(10, 10)]), "too_many_pages");
  });

  it("the page cap is a caller's choice: 6 pages are fine when asked for 6, 7 are not, and a bad cap falls back to 3", () => {
    const six = Array.from({ length: 6 }, () => page(10, 10));
    assert.equal(buildImagePdf(six, 6).ok, true);
    assert.equal(buildImagePdf([...six, page(10, 10)], 6).ok, false);
    assert.equal(refused(six), "too_many_pages"); // the default is still the ad generator's 3
    // A cap that is not a whole number of at least 1 can never switch the limit off.
    for (const bad of [0, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(buildImagePdf(six, bad).ok, false, String(bad));
    assert.equal(buildImagePdf([page(10, 10)], 0).ok, true); // ... it falls back to 3, so one page is still fine
  });

  it("a size that is not a whole number from 1 to 4000 (1 and 4000 are fine)", () => {
    assert.equal(MAX_SIDE_PX, 4000);
    assert.equal(buildImagePdf([page(1, 4000)]).ok, true);
    assert.equal(refused([page(0, 10)]), "bad_size");
    assert.equal(refused([page(10, 0)]), "bad_size");
    assert.equal(refused([page(4001, 10)]), "bad_size");
    assert.equal(refused([page(10, 4001)]), "bad_size");
    assert.equal(refused([page(10.5, 10)]), "bad_size");
    assert.equal(refused([page(Number.NaN, 10)]), "bad_size");
    assert.equal(refused([page(-5, 10)]), "bad_size");
  });

  it("bytes that are not a JPEG: no start marker, no end marker, too short, or empty", () => {
    const ok = fakeJpeg(1);
    const noStart = Uint8Array.from(ok);
    noStart[0] = 0x00;
    const noEnd = Uint8Array.from(ok);
    noEnd[noEnd.length - 1] = 0x00;
    assert.equal(refused([{ jpeg: noStart, width: 10, height: 10 }]), "not_jpeg");
    assert.equal(refused([{ jpeg: noEnd, width: 10, height: 10 }]), "not_jpeg");
    assert.equal(refused([{ jpeg: Uint8Array.from([0xff, 0xd8, 0xff]), width: 10, height: 10 }]), "not_jpeg"); // 3 bytes: too short
    assert.equal(refused([{ jpeg: new Uint8Array(0), width: 10, height: 10 }]), "not_jpeg");
    assert.equal(refused([{ jpeg: new TextEncoder().encode("<html>not a picture</html>"), width: 10, height: 10 }]), "not_jpeg");
    // The smallest thing that passes: 4 bytes, FF D8 FF D9.
    assert.equal(buildImagePdf([{ jpeg: Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]), width: 10, height: 10 }]).ok, true);
  });

  it("a picture over 8,000,000 bytes (exactly 8,000,000 is fine)", () => {
    assert.equal(MAX_JPEG_BYTES, 8_000_000);
    const big = (n: number) => {
      const bytes = new Uint8Array(n);
      bytes[0] = 0xff;
      bytes[1] = 0xd8;
      bytes[n - 2] = 0xff;
      bytes[n - 1] = 0xd9;
      return bytes;
    };
    assert.equal(buildImagePdf([{ jpeg: big(8_000_000), width: 10, height: 10 }]).ok, true);
    assert.equal(refused([{ jpeg: big(8_000_001), width: 10, height: 10 }]), "too_big");
  });

  it("a bad page anywhere in the list refuses the whole file", () => {
    assert.equal(refused([page(10, 10), { jpeg: new Uint8Array(0), width: 10, height: 10 }]), "not_jpeg");
  });
});
