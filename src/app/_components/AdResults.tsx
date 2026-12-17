"use client";

// The result of the Social ad generator: the three ads drawn on canvases, their words editable, and the PDF download.
//
// EVERYTHING HERE IS TEMPORARY, and the page says so (twice): nothing is stored on the server and nothing in the
// browser either. The ads exist only in this component's state. The one way to keep them is the PDF, which is built in
// the browser from what is on screen (no server involved), and a "leave this page?" prompt is shown while ads are open.
//
// WHERE THE RULES ARE: the words are checked with the SAME validator as Claude's answer (`checkAdVariant`, so an edit is
// no more trusted than the model); the look is decided by `buildAdScene`; the PDF is built by `buildImagePdf`. This file only holds the
// edited text and the ticked boxes, and shows the answers in plain words.
import { useEffect, useState } from "react";
import type { BrandKit } from "@/lib/creative-brief";
import { AD_TEMPORARY_NOTE, MAX_AD_CTA, MAX_AD_HEADLINE, adFormatById, type AdFormat } from "@/lib/ad-formats";
import { adEditErrorMessage, checkAdVariant, type AdVariant } from "@/lib/ad-copy";
import { layoutForVariant } from "@/lib/ad-layout";
import { buildImagePdf, type PdfPage } from "@/lib/pdf-image";
import AdCanvas from "./AdCanvas";
import { renderAdJpeg } from "./ad-draw";
import { loadKitFonts } from "./useKitFonts";

export default function AdResults({ kit, variants, formatId }: { kit: BrandKit; variants: AdVariant[]; formatId: string }) {
  const format: AdFormat = adFormatById(formatId) ?? adFormatById("square")!;
  // The words the person is editing (start as Claude's), and which ads go in the PDF.
  const [edits, setEdits] = useState(() => variants.map((v) => ({ headline: v.headline, cta: v.cta })));
  const [included, setIncluded] = useState(() => variants.map(() => true));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  // While ads are on screen, ask the browser to confirm before the page is closed or reloaded (it shows its own
  // wording). A link inside the site does not trigger it; the notes on the page cover that.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  // Each ad, checked with the same rules as Claude's answer. Only valid ads are drawn into the PDF.
  const checked = variants.map((v, i) => checkAdVariant({ angle: v.angle, headline: edits[i].headline, cta: edits[i].cta }));

  async function download() {
    const picks = checked.flatMap((c, i) => (c.ok && included[i] ? [{ i, variant: c.variant }] : []));
    if (picks.length === 0) {
      setMessage("Tick at least one ad that has no problem to put in the PDF.");
      return;
    }
    setBusy(true);
    setMessage("Making your PDF…");
    try {
      // The fonts must be loaded before drawing, or the PDF would silently use a fallback font.
      const fontsOk = await loadKitFonts(kit.fonts, `${kit.name} ${picks.map((p) => `${p.variant.headline} ${p.variant.cta}`).join(" ")}`);
      const pages: PdfPage[] = [];
      for (const { i, variant } of picks) {
        const jpeg = await renderAdJpeg({ kit, headline: variant.headline, cta: variant.cta, format, layout: layoutForVariant(i) });
        if (jpeg === null) throw new Error("encode");
        pages.push({ jpeg, width: format.width, height: format.height });
      }
      const pdf = buildImagePdf(pages);
      if (!pdf.ok) throw new Error(pdf.error);
      // A download made in the browser from bytes we already have: nothing goes to a server. The file name is fixed.
      const url = URL.createObjectURL(new Blob([new Uint8Array(pdf.bytes)], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "social-ads.pdf";
      link.click();
      URL.revokeObjectURL(url);
      setMessage(
        fontsOk
          ? "Your PDF was downloaded. Remember: we don't keep your ads, so keep the PDF."
          : "Your PDF was downloaded, but one of the kit's fonts could not be loaded, so it uses a similar font. We don't keep your ads, so keep the PDF.",
      );
    } catch {
      setMessage("Sorry, we couldn't make the PDF. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const setEdit = (i: number, patch: Partial<{ headline: string; cta: string }>) =>
    setEdits((all) => all.map((e, n) => (n === i ? { ...e, ...patch } : e)));

  return (
    <section aria-labelledby="ads-heading" className="mt-10 grid max-w-4xl gap-6">
      <div>
        <p className="tag m-0 w-fit">AI generated: check it before you use it</p>
        <h2 id="ads-heading" className="mb-0 mt-3">
          Your ads
        </h2>
        <p className="mt-1">
          Three different approaches, drawn in your brand kit&apos;s colours and fonts. Change any words you like: each ad is
          checked as you type.
        </p>
        <p role="note" className="alert-notice mt-2">
          {AD_TEMPORARY_NOTE}
        </p>
      </div>

      <ul className="m-0 grid list-none gap-6 p-0">
        {variants.map((v, i) => {
          const result = checked[i];
          return (
            <li key={i} className="card grid gap-4 p-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              <div className="grid content-start gap-3">
                <p className="eyebrow m-0">
                  Ad {i + 1}: {v.angle}
                </p>
                <label className="grid gap-1">
                  <span className="eyebrow">Headline</span>
                  <input type="text" value={edits[i].headline} onChange={(e) => setEdit(i, { headline: e.target.value })} aria-describedby={`ad-${i}-problem`} />
                  <span className="text-sm text-fg-soft">
                    {Array.from(edits[i].headline).length} of {MAX_AD_HEADLINE} characters
                  </span>
                </label>
                <label className="grid gap-1">
                  <span className="eyebrow">Call to action (the button)</span>
                  <input type="text" value={edits[i].cta} onChange={(e) => setEdit(i, { cta: e.target.value })} aria-describedby={`ad-${i}-problem`} />
                  <span className="text-sm text-fg-soft">
                    {Array.from(edits[i].cta).length} of {MAX_AD_CTA} characters
                  </span>
                </label>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={included[i]} onChange={(e) => setIncluded((all) => all.map((x, n) => (n === i ? e.target.checked : x)))} />
                  <span>Include this ad in the PDF</span>
                </label>
                <p id={`ad-${i}-problem`} role={result.ok ? undefined : "alert"} className={result.ok ? "sr-only" : "alert m-0"}>
                  {result.ok ? "" : `${adEditErrorMessage(result.error) ?? "Something in this ad needs fixing."} It is left out of the PDF until this is fixed.`}
                </p>
              </div>
              {/* Only a valid ad is drawn: the canvas always shows a version that could go in the PDF. */}
              {result.ok ? (
                <AdCanvas kit={kit} headline={result.variant.headline} cta={result.variant.cta} format={format} layout={layoutForVariant(i)} />
              ) : (
                <p className="eyebrow m-0 text-muted">Fix the words to see this ad.</p>
              )}
            </li>
          );
        })}
      </ul>

      <div className="grid gap-2">
        <h3 className="m-0">Download</h3>
        <p className="eyebrow m-0 text-muted">
          One PDF with a page for each ticked ad, at {format.width} × {format.height} pixels. {AD_TEMPORARY_NOTE}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="btn" onClick={download} disabled={busy}>
            {busy ? "Making PDF…" : "Download PDF"}
          </button>
          <span role="status" className="eyebrow">
            {message}
          </span>
        </div>
      </div>
    </section>
  );
}
