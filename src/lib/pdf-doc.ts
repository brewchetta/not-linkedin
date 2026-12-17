// A tiny PDF writer, just big enough for the design tools' report (text, rectangles and lines on pages).
//
// WHY HAND-WRITTEN. The project keeps its dependencies to a handful (Next, React, Supabase), and a report of text and
// colour swatches needs very little of the PDF format: a file is a list of numbered objects, a table saying where each
// one starts, and a trailer. Writing that directly is about 150 lines, runs in the browser and in Node's test runner,
// and adds nothing to the bundle. (A full PDF library would add hundreds of kilobytes and a new supply-chain risk for
// one button.)
//
// WHAT IT CAN DO. Pages of a fixed size; text in the three standard fonts every PDF viewer has (Helvetica,
// Helvetica-Bold, Courier: nothing is embedded); filled and outlined rectangles; horizontal lines; measuring and
// wrapping text. Text is Latin-1 only (the letters of Western European languages): any other character is written as
// "?", because the standard fonts have no glyph for it.
//
// SAFETY. Every string is written through `encodeText`, which escapes `(`, `)` and `\` and turns everything outside
// printable Latin-1 into an octal escape or "?", so text can never break out of its string or add PDF operators. The
// whole file is plain ASCII.
//
// COORDINATES are in points (1/72 inch) measured from the TOP-LEFT of the page, as on a screen; the writer converts to
// PDF's bottom-left origin. `y` for text is its baseline.
//
// Pure: no framework imports, no network, no clock (pdf-doc.test.ts).

export type PdfFont = "helvetica" | "helvetica-bold" | "courier";
/** A colour as red, green, blue from 0 to 1. */
export type PdfColor = readonly [number, number, number];

/** A4 landscape, in points. */
export const A4_LANDSCAPE = { width: 841.89, height: 595.28 } as const;

// ---------- 1. Text: encoding and measuring ----------

/**
  The inside of a PDF string literal for `text`: printable ASCII as is (with `(`, `)` and `\` escaped), Latin-1 letters
  as octal escapes (`é` -> `\351`), and anything else (controls, emoji, other alphabets) as `?`.
*/
export function encodeText(text: string): string {
  let out = "";
  for (const char of text) {
    const code = char.codePointAt(0) as number;
    if (code === 0x28 || code === 0x29 || code === 0x5c) out += `\\${char}`;
    else if (code >= 0x20 && code <= 0x7e) out += char;
    else if (code >= 0xa0 && code <= 0xff) out += `\\${code.toString(8)}`; // 160-255 is always three octal digits (240-377)
    else out += "?";
  }
  return out;
}

// Glyph widths of Helvetica for the characters space (32) to ~ (126), in thousandths of the font size (the standard
// Adobe font metrics). Used only to decide where a line wraps, so Helvetica-Bold borrows them with a small allowance.
export const HELVETICA_WIDTHS: readonly number[] = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, // space ! " # $ % & ' ( ) * + , - . /
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, // 0-9 : ; < = > ?
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, // @ A-O
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, // P-Z [ \ ] ^ _
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, // ` a-o
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, // p-z { | } ~
];

const BOLD_ALLOWANCE = 1.06;
const COURIER_WIDTH = 600;
const OTHER_WIDTH = 556; // Latin-1 letters and the "?" stand-in

/** The width of `text` in points when set in `font` at `size`. */
export function measureText(text: string, font: PdfFont, size: number): number {
  let units = 0;
  for (const char of text) {
    const code = char.codePointAt(0) as number;
    if (font === "courier") units += COURIER_WIDTH;
    else units += code >= 0x20 && code <= 0x7e ? HELVETICA_WIDTHS[code - 0x20] : OTHER_WIDTH;
  }
  return (units * size * (font === "helvetica-bold" ? BOLD_ALLOWANCE : 1)) / 1000;
}

/**
  Breaks `text` into lines no wider than `maxWidth`: at spaces where it can, and in the middle of a word that is too
  long to fit on a line by itself (a long hex list, a font stack with no spaces). Runs of spaces become one. Always
  returns at least one line.
*/
export function wrapText(text: string, font: PdfFont, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  const push = (word: string) => {
    const trial = line === "" ? word : `${line} ${word}`;
    if (measureText(trial, font, size) <= maxWidth) {
      line = trial;
      return;
    }
    if (line !== "") lines.push(line);
    line = "";
    // The word alone is too wide: break it by characters (at least one per line, so this always finishes).
    let rest = word;
    while (measureText(rest, font, size) > maxWidth && Array.from(rest).length > 1) {
      let take = 1;
      const chars = Array.from(rest);
      while (take < chars.length && measureText(chars.slice(0, take + 1).join(""), font, size) <= maxWidth) take += 1;
      lines.push(chars.slice(0, take).join(""));
      rest = chars.slice(take).join("");
    }
    line = rest;
  };
  for (const word of text.split(/\s+/).filter((w) => w.length > 0)) push(word);
  lines.push(line);
  return lines;
}

// ---------- 2. The document ----------

const FONT_RESOURCES: Record<PdfFont, { name: string; base: string }> = {
  helvetica: { name: "F1", base: "Helvetica" },
  "helvetica-bold": { name: "F2", base: "Helvetica-Bold" },
  courier: { name: "F3", base: "Courier" },
};

// A number as PDF wants it: plain decimal, at most 3 places, never "1e-7" or "NaN".
function num(n: number): string {
  if (!Number.isFinite(n)) throw new RangeError("not a finite number");
  return String(Number(n.toFixed(3)));
}
const colorOps = (c: PdfColor) => c.map((channel) => num(Math.min(1, Math.max(0, channel)))).join(" ");

export class PdfDocument {
  readonly width: number;
  readonly height: number;
  // One list of drawing operators per page.
  private pages: string[][] = [];
  private current = -1;

  constructor(size: { width: number; height: number } = A4_LANDSCAPE) {
    this.width = size.width;
    this.height = size.height;
  }

  get pageCount(): number {
    return this.pages.length;
  }

  /** Starts a new page and makes it the one being drawn on. Returns its index (0 for the first). */
  addPage(): number {
    this.pages.push([]);
    this.current = this.pages.length - 1;
    return this.current;
  }

  /** Makes an earlier page the one being drawn on (for page numbers added once the total is known). */
  setPage(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.pages.length) throw new RangeError("no such page");
    this.current = index;
  }

  private ops(): string[] {
    if (this.current < 0) throw new RangeError("add a page first");
    return this.pages[this.current];
  }

  /** Draws one line of text with its baseline at `y` (points from the top) starting at `x`. No wrapping. */
  text(x: number, y: number, text: string, style: { font: PdfFont; size: number; color?: PdfColor }): void {
    const font = FONT_RESOURCES[style.font];
    this.ops().push(
      `BT /${font.name} ${num(style.size)} Tf ${colorOps(style.color ?? [0, 0, 0])} rg 1 0 0 1 ${num(x)} ${num(this.height - y)} Tm (${encodeText(text)}) Tj ET`,
    );
  }

  /** A rectangle with its top-left corner at (x, y). `fill` and/or `stroke` colour it. */
  rect(x: number, y: number, w: number, h: number, style: { fill?: PdfColor; stroke?: PdfColor; lineWidth?: number }): void {
    const parts = ["q"];
    if (style.fill) parts.push(`${colorOps(style.fill)} rg`);
    if (style.stroke) parts.push(`${colorOps(style.stroke)} RG ${num(style.lineWidth ?? 0.5)} w`);
    parts.push(`${num(x)} ${num(this.height - y - h)} ${num(w)} ${num(h)} re`);
    parts.push(style.fill && style.stroke ? "B" : style.fill ? "f" : "S");
    parts.push("Q");
    this.ops().push(parts.join(" "));
  }

  /** A horizontal line from (x1, y) to (x2, y). */
  hline(x1: number, x2: number, y: number, style: { color?: PdfColor; lineWidth?: number } = {}): void {
    this.ops().push(
      `q ${colorOps(style.color ?? [0, 0, 0])} RG ${num(style.lineWidth ?? 0.5)} w ${num(x1)} ${num(this.height - y)} m ${num(x2)} ${num(this.height - y)} l S Q`,
    );
  }

  /** The file, as bytes. `title` is stored in the document's properties. A document with no pages gets one blank page. */
  toBytes(info: { title?: string } = {}): Uint8Array {
    if (this.pages.length === 0) this.addPage();
    // Object numbers: 1 catalog, 2 page tree, 3-5 fonts, 6 info, then a page and its content for each page.
    const pageObject = (i: number) => 7 + 2 * i;
    const objects: string[] = [];
    objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
    objects[2] = `<< /Type /Pages /Kids [${this.pages.map((_, i) => `${pageObject(i)} 0 R`).join(" ")}] /Count ${this.pages.length} >>`;
    Object.values(FONT_RESOURCES).forEach((font, i) => {
      objects[3 + i] = `<< /Type /Font /Subtype /Type1 /BaseFont /${font.base} /Encoding /WinAnsiEncoding >>`;
    });
    objects[6] = `<< ${info.title !== undefined ? `/Title (${encodeText(info.title)}) ` : ""}/Producer (NotLinkedIn design tools) >>`;
    const fontDictionary = Object.values(FONT_RESOURCES)
      .map((font, i) => `/${font.name} ${3 + i} 0 R`)
      .join(" ");
    this.pages.forEach((ops, i) => {
      const stream = ops.join("\n");
      objects[pageObject(i)] =
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(this.width)} ${num(this.height)}] ` +
        `/Resources << /Font << ${fontDictionary} >> >> /Contents ${pageObject(i) + 1} 0 R >>`;
      objects[pageObject(i) + 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
    });

    // Write the objects, remembering where each starts: the table at the end needs those byte positions. The file is
    // plain ASCII, so a position in the string is a position in the bytes.
    let file = "%PDF-1.4\n";
    const offsets: number[] = [];
    for (let n = 1; n < objects.length; n++) {
      offsets[n] = file.length;
      file += `${n} 0 obj\n${objects[n]}\nendobj\n`;
    }
    const tableAt = file.length;
    file += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
    for (let n = 1; n < objects.length; n++) file += `${String(offsets[n]).padStart(10, "0")} 00000 n \n`;
    file += `trailer\n<< /Size ${objects.length} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${tableAt}\n%%EOF\n`;
    return new TextEncoder().encode(file);
  }
}
