// Reads the WORDS out of a PDF, in the browser, for the Social media calendar (see "THE PDF NEVER LEAVES THE BROWSER" in
// src/lib/social-calendar.ts). Only the text is sent to the server; the file itself never is.
//
// WHY pdf.js (Mozilla's PDF reader, the one inside Firefox). Reading text out of a PDF means decompressing its streams and
// decoding its fonts' character maps, which is far beyond the small hand-written writers in src/lib (pdf-doc.ts,
// xlsx-writer.ts). pdf.js is the most widely used, best maintained open-source PDF reader. It is pinned to an exact version
// in package.json and loaded ONLY when someone picks a file on this page (`import()` below), so no other page pays for it.
//
// SAFETY. The PDF is an untrusted file. pdf.js parses it in a Web Worker (a separate thread with no access to the page),
// we never draw it (no canvas, no fonts loaded: `disableFontFace`), XFA forms stay off (the default), and what comes back
// is plain strings, which the page only ever treats as text. Version 6 of pdf.js no longer has the `eval` font path behind
// CVE-2024-4367.
//
// Browser-only (it creates a Worker), so it lives beside the component rather than in src/lib, where Node's test runner
// would try to load it. The rules for what happens to the text (cleaning, the length cap) are pure and tested:
// `joinReportPages` in src/lib/social-calendar.ts.
import { MAX_REPORT_CHARS } from "@/lib/social-calendar";

export type PdfPages = { pages: string[]; totalPages: number };

// One worker for the whole page, made on first use. `new Worker(new URL(..., import.meta.url))` is the pattern the bundler
// understands: it copies pdf.js's worker file into the build and gives us its address.
let worker: Worker | null = null;

/** The text of each page, up to `maxPages` pages, stopping early once there is clearly more text than we will send (so a
 *  300-page report doesn't keep the browser busy for nothing). Throws if pdf.js can't open the file (damaged, password). */
export async function readPdfPages(bytes: Uint8Array, maxPages: number): Promise<PdfPages> {
  const pdfjs = await import("pdfjs-dist");
  if (worker === null) {
    worker = new Worker(new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url), { type: "module" });
    pdfjs.GlobalWorkerOptions.workerPort = worker;
  }
  // In pdf.js 6 the LOADING TASK owns the document's resources, so it is what we destroy when done (our shared worker,
  // passed in as `workerPort`, is left running for the next file).
  // `verbosity: ERRORS` keeps pdf.js from warning about font data it would only need for DRAWING (we only read text).
  const task = pdfjs.getDocument({ data: bytes, disableFontFace: true, verbosity: pdfjs.VerbosityLevel.ERRORS });
  try {
    const doc = await task.promise;
    const pages: string[] = [];
    let total = 0;
    const last = Math.min(doc.numPages, maxPages);
    for (let n = 1; n <= last; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      // Each item is a run of text; `hasEOL` marks the end of a line. Marked-content items (no `str`) carry no words.
      const text = content.items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "")).join("");
      page.cleanup();
      pages.push(text);
      total += text.length;
      // A little over the cap is enough for joinReportPages to decide where to stop.
      if (total > MAX_REPORT_CHARS * 1.2) break;
    }
    return { pages, totalPages: doc.numPages };
  } finally {
    await task.destroy();
  }
}
