// A tiny PDF writer: one JPEG picture per page, nothing else. It is how the Social ad generator turns the ads drawn on
// canvases into a downloadable PDF WITHOUT adding a PDF library to the project.
//
// WHY it can be this small: a PDF is a text-like file made of numbered "objects" (a catalog, a list of pages, and for
// each page a page object, a content stream that says "draw the picture full-page", and the picture itself) followed by
// a table (`xref`) that lists the BYTE POSITION of every object, and a pointer to that table (`startxref`). JPEG data
// can be embedded as it is (the `DCTDecode` filter), so we never have to decode or re-encode a picture.
//
// WHAT IS IN THE FILE: only the pages. No title, author, date, producer or any other metadata (nothing about the person
// or the site is written into a file that will be shared).
//
// SIZE: a page is the picture's pixel size times 0.75 points (a CSS pixel is 1/96 inch and a PDF point is 1/72 inch),
// so a 1080 x 1080 ad is an 810 x 810 point page, the size a viewer shows it at "100%" on screen.
//
// Pure: bytes in, bytes out. No framework imports, no network, no clock (pdf-image.test.ts checks the structure,
// including that every offset in the table really points at its object).
import { MAX_PDF_PAGES } from "./ad-formats.ts";

export type PdfPage = { jpeg: Uint8Array; width: number; height: number };

export type PdfError = "no_pages" | "too_many_pages" | "bad_size" | "not_jpeg" | "too_big";
export type PdfResult = { ok: true; bytes: Uint8Array } | { ok: false; error: PdfError };

// Points per CSS pixel (72 / 96).
export const PT_PER_PX = 0.75;
// One picture's size limit. A 1080 x 1920 JPEG at high quality is well under 1 MB; this only stops a runaway value.
export const MAX_JPEG_BYTES = 8_000_000;
// The biggest side we accept, in pixels (the ad sizes are all under 2000).
export const MAX_SIDE_PX = 4000;

// A JPEG starts with the bytes FF D8 and ends with FF D9. (This is a sanity check on what the browser gave us, not a decoder.)
function looksLikeJpeg(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9;
}

// A number for the PDF: at most 2 decimals, no trailing zeros ("810", "471", "472.25").
function num(n: number): string {
  return String(Math.round(n * 100) / 100);
}

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (ch) => ch.charCodeAt(0) & 0xff);

// `maxPages` is how many pages this document may have: the ad generator's 3 by default, and the pitch deck designer passes its own 6.
// It is a CALLER's choice of a cap, never a way to switch the cap off: anything that is not a whole number of at least 1 falls
// back to the default.
export function buildImagePdf(pages: readonly PdfPage[], maxPages: number = MAX_PDF_PAGES): PdfResult {
  const cap = Number.isInteger(maxPages) && maxPages >= 1 ? maxPages : MAX_PDF_PAGES;
  if (pages.length === 0) return { ok: false, error: "no_pages" };
  if (pages.length > cap) return { ok: false, error: "too_many_pages" };
  for (const p of pages) {
    const okSide = (n: number) => Number.isInteger(n) && n >= 1 && n <= MAX_SIDE_PX;
    if (!okSide(p.width) || !okSide(p.height)) return { ok: false, error: "bad_size" };
    if (p.jpeg.length > MAX_JPEG_BYTES) return { ok: false, error: "too_big" };
    if (!looksLikeJpeg(p.jpeg)) return { ok: false, error: "not_jpeg" };
  }

  // The output, as a list of chunks with a running byte count (the count IS each object's offset).
  const chunks: Uint8Array[] = [];
  let length = 0;
  const push = (chunk: Uint8Array) => {
    chunks.push(chunk);
    length += chunk.length;
  };
  // offsets[n] = where object number n starts. Object numbers start at 1; slot 0 is the free-list head.
  const offsets: number[] = [0];

  // "%PDF-1.4", then a comment of four high bytes: it tells programs that look at the start of the file that it is binary.
  push(ascii("%PDF-1.4\n"));
  push(Uint8Array.from([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const object = (id: number, body: Uint8Array[]) => {
    offsets[id] = length;
    push(ascii(`${id} 0 obj\n`));
    for (const part of body) push(part);
    push(ascii("\nendobj\n"));
  };

  // Object numbers: 1 catalog, 2 page list, then three per page: page, content, image.
  const pageId = (i: number) => 3 + 3 * i;
  const contentId = (i: number) => 4 + 3 * i;
  const imageId = (i: number) => 5 + 3 * i;

  object(1, [ascii("<< /Type /Catalog /Pages 2 0 R >>")]);
  object(2, [ascii(`<< /Type /Pages /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(" ")}] /Count ${pages.length} >>`)]);

  pages.forEach((p, i) => {
    const w = num(p.width * PT_PER_PX);
    const h = num(p.height * PT_PER_PX);
    object(pageId(i), [
      ascii(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${imageId(i)} 0 R >> >> /Contents ${contentId(i)} 0 R >>`),
    ]);
    // "Save the state, scale the unit square up to the page, draw the picture, restore": a full-page picture.
    const draw = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
    object(contentId(i), [ascii(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`)]);
    object(imageId(i), [
      ascii(
        `<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`,
      ),
      p.jpeg,
      ascii("\nendstream"),
    ]);
  });

  // The cross-reference table: one 20-byte line per object ("0000000015 00000 n \n"), starting with the free entry 0.
  const count = offsets.length; // objects 1..n plus slot 0
  const xrefAt = length;
  const lines = ["xref", `0 ${count}`, "0000000000 65535 f "];
  for (let id = 1; id < count; id++) lines.push(`${String(offsets[id]).padStart(10, "0")} 00000 n `);
  push(ascii(`${lines.join("\n")}\n`));
  push(ascii(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`));

  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return { ok: true, bytes };
}
