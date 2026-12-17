// Tests for src/lib/pdf-doc.ts: the tiny PDF writer. The structure checks read the finished file back the way a PDF
// viewer does (the table of byte positions at the end must point at the objects), and the same files were opened with
// real tools (pdfinfo, pdftotext, Ghostscript) while writing this.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  A4_LANDSCAPE,
  HELVETICA_WIDTHS,
  PdfDocument,
  encodeText,
  measureText,
  wrapText,
} from "./pdf-doc.ts";
import { assertClose } from "./test-helpers.ts";

const decode = (bytes: Uint8Array) => new TextDecoder("ascii").decode(bytes);

describe("encodeText", () => {
  it("leaves printable ASCII alone", () => {
    assert.equal(encodeText("Hello, World! #e2241f {a-b} 100%"), "Hello, World! #e2241f {a-b} 100%");
  });
  it("escapes the three characters that could end or change a PDF string", () => {
    assert.equal(encodeText("a(b)c\\d"), "a\\(b\\)c\\\\d");
    assert.equal(encodeText(") Tj ET /Evil (x"), "\\) Tj ET /Evil \\(x"); // a closing bracket can never end the string early
  });
  it("writes Latin-1 letters as octal escapes", () => {
    assert.equal(encodeText("é"), "\\351");
    assert.equal(encodeText("ñÿ"), "\\361\\377");
    assert.equal(encodeText("\u00a0"), "\\240"); // the first Latin-1 character after the controls
    assert.equal(encodeText("\u00ff"), "\\377"); // and the last
  });
  it("writes everything else as ? : controls, DEL, the C1 block, other alphabets and emoji (one ? each)", () => {
    for (const bad of ["\n", "\t", "\u0000", "\u007f", "\u0080", "\u009f", "\u0100", "€", "Ж", "😀"]) {
      assert.equal(encodeText(bad), "?", JSON.stringify(bad));
    }
    assert.equal(encodeText("a😀b"), "a?b");
  });
  it("produces only ASCII", () => {
    assert.match(encodeText("é€\n(x)\\ŷ"), /^[\x20-\x7e]*$/);
  });
});

describe("measureText", () => {
  it("has the standard Helvetica table for space to ~ (95 entries), spot-checked", () => {
    assert.equal(HELVETICA_WIDTHS.length, 95);
    const width = (char: string) => HELVETICA_WIDTHS[char.charCodeAt(0) - 32];
    assert.deepEqual(
      [" ", "i", "A", "W", "m", "a", "0", "@", "~"].map(width),
      [278, 222, 667, 944, 833, 556, 556, 1015, 584],
    );
  });
  it("measures Helvetica in thousandths of the size", () => {
    assertClose(measureText("A", "helvetica", 10), 6.67, "A", 1e-9);
    assertClose(measureText("iii", "helvetica", 10), 6.66, "iii", 1e-9);
    assertClose(measureText("", "helvetica", 10), 0, "empty");
  });
  it("gives every Courier character 0.6 of the size, and bold a small allowance over regular", () => {
    assertClose(measureText("abc", "courier", 10), 18, "courier");
    assertClose(measureText("é€", "courier", 10), 12, "courier non-ascii");
    assertClose(measureText("A", "helvetica-bold", 10), 7.0702, "bold", 1e-9);
  });
  it("counts Latin-1 letters and the ? stand-in as an average letter, not as zero", () => {
    assertClose(measureText("é", "helvetica", 10), 5.56, "é");
    assertClose(measureText("€", "helvetica", 10), 5.56, "€");
    assertClose(measureText("\n", "helvetica", 10), 5.56, "control");
  });
});

describe("wrapText", () => {
  // Courier at size 10: every character is exactly 6 points wide, so widths are easy to count by hand.
  const wrap = (text: string, width: number) => wrapText(text, "courier", 10, width);
  it("keeps text that fits on one line, and returns one empty line for no text", () => {
    assert.deepEqual(wrap("hello world", 100), ["hello world"]);
    assert.deepEqual(wrap("", 100), [""]);
    assert.deepEqual(wrap("   ", 100), [""]);
  });
  it("breaks at spaces and collapses runs of them", () => {
    assert.deepEqual(wrap("abcde  fghij", 30), ["abcde", "fghij"]);
    assert.deepEqual(wrap("ab cd ef", 30), ["ab cd", "ef"]);
  });
  it("fits a line exactly at the limit (30 points = 5 characters) and breaks one point under", () => {
    assert.deepEqual(wrap("abcde", 30), ["abcde"]);
    assert.deepEqual(wrap("abcde", 29.9), ["abcd", "e"]);
  });
  it("breaks a word that is too long for any line, by characters", () => {
    assert.deepEqual(wrap("abcdefghijkl", 30), ["abcde", "fghij", "kl"]);
    assert.deepEqual(wrap("xx abcdefghijkl", 30), ["xx", "abcde", "fghij", "kl"]);
  });
  it("puts one character per line when even that is too wide, and still finishes", () => {
    assert.deepEqual(wrap("abc", 1), ["a", "b", "c"]);
  });
  it("counts an emoji as one character when it breaks a word", () => {
    assert.deepEqual(wrap("😀😀😀😀😀😀", 18), ["😀😀😀", "😀😀😀"]);
  });
});

describe("PdfDocument", () => {
  it("is A4 landscape by default, with the page count and page switching working", () => {
    const doc = new PdfDocument();
    assert.deepEqual([doc.width, doc.height], [A4_LANDSCAPE.width, A4_LANDSCAPE.height]);
    assert.equal(doc.pageCount, 0);
    assert.equal(doc.addPage(), 0);
    assert.equal(doc.addPage(), 1);
    assert.equal(doc.pageCount, 2);
    doc.setPage(0);
    assert.doesNotThrow(() => doc.text(1, 1, "x", { font: "helvetica", size: 10 }));
  });
  it("refuses to draw before a page exists, and to switch to a page that does not", () => {
    const doc = new PdfDocument();
    assert.throws(() => doc.text(0, 0, "x", { font: "helvetica", size: 10 }), RangeError);
    assert.throws(() => doc.rect(0, 0, 1, 1, { fill: [0, 0, 0] }), RangeError);
    doc.addPage();
    for (const bad of [-1, 1, 1.5, Number.NaN]) assert.throws(() => doc.setPage(bad), RangeError, String(bad));
  });
  it("writes a blank document as one empty page", () => {
    const file = decode(new PdfDocument({ width: 100, height: 200 }).toBytes());
    assert.match(file, /\/Count 1 >>/);
    assert.match(file, /\/MediaBox \[0 0 100 200\]/);
  });

  describe("the finished file", () => {
    const doc = new PdfDocument();
    doc.addPage();
    doc.text(10, 20, "First (page) \\ é", { font: "helvetica", size: 12 });
    doc.addPage();
    doc.text(30, 40.5, "Second", { font: "courier", size: 8.5, color: [1, 0, 0] });
    doc.setPage(0);
    doc.text(50, 60, "Also first", { font: "helvetica-bold", size: 10 });
    const bytes = doc.toBytes({ title: "A (title) é" });
    const file = decode(bytes);

    it("is plain ASCII with the PDF header and trailer", () => {
      assert.ok(bytes.every((b) => b < 128));
      assert.ok(file.startsWith("%PDF-1.4\n"));
      assert.ok(file.endsWith("%%EOF\n"));
    });
    it("has a byte-position table whose every entry points at the object it names", () => {
      const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(file)?.[1]);
      assert.equal(file.slice(startxref, startxref + 5), "xref\n");
      const count = Number(/^xref\n0 (\d+)\n/.exec(file.slice(startxref))?.[1]);
      assert.equal(count, 11); // the free entry + catalog, page tree, 3 fonts, info (6 objects) + 2 pages x (page + content)
      const entries = [...file.slice(startxref).matchAll(/^(\d{10}) (\d{5}) ([nf]) $/gm)];
      assert.equal(entries.length, count);
      assert.deepEqual([entries[0][1], entries[0][3]], ["0000000000", "f"]);
      for (let n = 1; n < count; n++) {
        const at = Number(entries[n][1]);
        assert.equal(file.slice(at, at + `${n} 0 obj\n`.length), `${n} 0 obj\n`, `object ${n}`);
      }
      assert.match(file, new RegExp(`trailer\\n<< /Size ${count} /Root 1 0 R /Info 6 0 R >>`));
    });
    it("lists the pages in order, with the right count and size, and the three fonts", () => {
      assert.match(file, /\/Kids \[7 0 R 9 0 R\] \/Count 2/);
      assert.equal([...file.matchAll(/\/Type \/Page \/Parent/g)].length, 2);
      assert.match(file, /\/MediaBox \[0 0 841\.89 595\.28\]/);
      for (const base of ["Helvetica", "Helvetica-Bold", "Courier"]) assert.match(file, new RegExp(`/BaseFont /${base} /Encoding /WinAnsiEncoding`));
    });
    it("stores each stream's real length, and puts text on the page that was current when it was drawn", () => {
      for (const match of file.matchAll(/<< \/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/g)) assert.equal(Number(match[1]), match[2].length);
      const streams = [...file.matchAll(/stream\n([\s\S]*?)\nendstream/g)].map((m) => m[1]);
      assert.equal(streams.length, 2);
      assert.ok(streams[0].includes("(First \\(page\\) \\\\ \\351)") && streams[0].includes("(Also first)"));
      assert.ok(streams[1].includes("(Second)") && !streams[1].includes("First"));
    });
    it("flips y to the PDF's bottom-left origin and writes the font, size and colour", () => {
      assert.ok(file.includes("BT /F1 12 Tf 0 0 0 rg 1 0 0 1 10 575.28 Tm (First"));
      assert.ok(file.includes("BT /F3 8.5 Tf 1 0 0 rg 1 0 0 1 30 554.78 Tm (Second) Tj ET"));
      assert.ok(file.includes("BT /F2 10 Tf 0 0 0 rg 1 0 0 1 50 535.28 Tm (Also first) Tj ET"));
    });
    it("stores the title, escaped", () => {
      assert.match(file, /\/Title \(A \\\(title\\\) \\351\) \/Producer \(NotLinkedIn design tools\)/);
      assert.match(decode(new PdfDocument().toBytes()), /<< \/Producer \(NotLinkedIn design tools\) >>/);
    });
  });

  describe("shapes", () => {
    const stream = (draw: (doc: PdfDocument) => void) => {
      const doc = new PdfDocument({ width: 200, height: 100 });
      doc.addPage();
      draw(doc);
      return /stream\n([\s\S]*?)\nendstream/.exec(decode(doc.toBytes()))?.[1];
    };
    it("fills, outlines or both, with the top-left corner at (x, y)", () => {
      assert.equal(stream((d) => d.rect(10, 20, 30, 40, { fill: [0.94, 0.93, 0.89] })), "q 0.94 0.93 0.89 rg 10 40 30 40 re f Q");
      assert.equal(stream((d) => d.rect(10, 20, 30, 40, { stroke: [0, 0, 0] })), "q 0 0 0 RG 0.5 w 10 40 30 40 re S Q");
      assert.equal(
        stream((d) => d.rect(10, 20, 30, 40, { fill: [1, 1, 1], stroke: [0.5, 0.5, 0.5], lineWidth: 2 })),
        "q 1 1 1 rg 0.5 0.5 0.5 RG 2 w 10 40 30 40 re B Q",
      );
    });
    it("draws a horizontal line", () => {
      assert.equal(stream((d) => d.hline(5, 95, 30)), "q 0 0 0 RG 0.5 w 5 70 m 95 70 l S Q");
      assert.equal(stream((d) => d.hline(5, 95, 30, { color: [0.7, 0.7, 0.7], lineWidth: 1 })), "q 0.7 0.7 0.7 RG 1 w 5 70 m 95 70 l S Q");
    });
    it("clamps colours to 0..1 and rounds numbers to 3 places", () => {
      assert.equal(stream((d) => d.rect(0, 0, 1.23456, 1, { fill: [1.5, -1, 0.12345] })), "q 1 0 0.123 rg 0 99 1.235 1 re f Q");
    });
    it("refuses numbers that are not finite", () => {
      assert.throws(() => stream((d) => d.rect(Number.NaN, 0, 1, 1, { fill: [0, 0, 0] })), RangeError);
      assert.throws(() => stream((d) => d.text(0, Number.POSITIVE_INFINITY, "x", { font: "courier", size: 8 })), RangeError);
    });
  });
});
