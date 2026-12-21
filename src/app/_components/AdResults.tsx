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
//
// PICTURES: each ad may have a photo (AdImagePicker.tsx): found on Unsplash or added from the person's own computer, with a
// copyright / credit line that is printed under it. The decoded pictures live in this component's state with the rest, so
// they are as temporary as the ads. A picture from the computer never leaves the browser. When the PDF is downloaded, Unsplash
// is told (a Server Action) which of its photos were used, as its API guidelines ask.
import { useEffect, useMemo, useRef, useState } from "react";
import type { BrandKit } from "@/lib/creative-brief";
import { AD_TEMPORARY_NOTE, MAX_AD_CTA, MAX_AD_HEADLINE, adFormatById, type AdFormat } from "@/lib/ad-formats";
import { adEditErrorMessage, checkAdVariant, type AdVariant } from "@/lib/ad-copy";
import { layoutForVariant } from "@/lib/ad-layout";
import { UNSPLASH_LICENSE_URL, UNSPLASH_NOTE, cleanCredit, type AdPhoto } from "@/lib/ad-photo";
import { withUtm } from "@/lib/unsplash-map";
import { trackAdPhotoDownloads } from "../ad-image-actions";
import { buildImagePdf, type PdfPage } from "@/lib/pdf-image";
import AdCanvas from "./AdCanvas";
import AdImagePicker, { NO_IMAGE, releasePicture, type AdImageValue } from "./AdImagePicker";
import { renderAdJpeg, type AdPicture } from "./ad-draw";
import { loadKitFonts } from "./useKitFonts";

export default function AdResults({ kit, variants, formatId }: { kit: BrandKit; variants: AdVariant[]; formatId: string }) {
  const format: AdFormat = adFormatById(formatId) ?? adFormatById("square")!;
  // The words the person is editing (start as Claude's), and which ads go in the PDF.
  const [edits, setEdits] = useState(() => variants.map((v) => ({ headline: v.headline, cta: v.cta })));
  const [included, setIncluded] = useState(() => variants.map(() => true));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  // Each ad's picture (or none), its credit line and its loading state (AdImagePicker.tsx).
  const [images, setImages] = useState<AdImageValue[]>(() => variants.map(() => NO_IMAGE));
  const setImage = (i: number, patch: Partial<AdImageValue>) => setImages((all) => all.map((img, n) => (n === i ? { ...img, ...patch } : img)));
  // The Unsplash photos whose download Unsplash has already been told about, so one photo is counted once per visit.
  const reported = useRef(new Set<string>());

  // Frees the decoded pictures when the results go away (a new set of ads, or leaving the page).
  const latestImages = useRef(images);
  useEffect(() => {
    latestImages.current = images;
  });
  useEffect(() => () => latestImages.current.forEach((img) => releasePicture(img.picture)), []);

  // What each canvas draws: the decoded picture with its cleaned credit, or null. Memoised so a canvas only redraws when its
  // own picture or credit changes, not on every keystroke elsewhere.
  const pictures = useMemo<(AdPicture | null)[]>(
    () => images.map((img) => (img.picture ? { ...img.picture, credit: cleanCredit(img.credit) } : null)),
    [images],
  );
  // The Unsplash photos chosen for any ad, for the credits and the notice by the download button.
  const unsplashPhotos: AdPhoto[] = images.flatMap((img) => (img.choice?.kind === "unsplash" ? [img.choice.photo] : []));
  const anyUpload = images.some((img) => img.choice?.kind === "upload");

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
    if (picks.some(({ i }) => images[i].loading)) {
      setMessage("A photo is still loading. Wait a moment, then download again.");
      return;
    }
    setBusy(true);
    setMessage("Making your PDF…");
    try {
      // The fonts must be loaded before drawing, or the PDF would silently use a fallback font.
      const fontsOk = await loadKitFonts(kit.fonts, `${kit.name} ${picks.map((p) => `${p.variant.headline} ${p.variant.cta}`).join(" ")}`);
      const pages: PdfPage[] = [];
      for (const { i, variant } of picks) {
        const jpeg = await renderAdJpeg({ kit, headline: variant.headline, cta: variant.cta, format, layout: layoutForVariant(i), picture: pictures[i] });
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

      // Tell Unsplash which of its photos were used (once each), as its API guidelines ask. The PDF is already made, so a
      // failure here changes nothing for the person.
      const used = picks.flatMap(({ i }) => {
        const choice = images[i].choice;
        return choice?.kind === "unsplash" && pictures[i] !== null && !reported.current.has(choice.photo.id) ? [choice.photo] : [];
      });
      const locations = [...new Set(used.map((photo) => photo.downloadLocation))];
      if (locations.length > 0) {
        trackAdPhotoDownloads(locations)
          .then((result) => {
            if (result.status === "done") for (const photo of used) reported.current.add(photo.id);
          })
          .catch(() => {});
      }

      // A photo that was chosen but could not be loaded is simply not in its ad: say so.
      const missing = picks.filter(({ i }) => images[i].choice !== null && pictures[i] === null).length;
      const parts = [fontsOk ? "Your PDF was downloaded." : "Your PDF was downloaded, but one of the kit's fonts could not be loaded, so it uses a similar font."];
      if (missing > 0) parts.push(`${missing === 1 ? "One ad" : `${missing} ads`} could not load its photo, so ${missing === 1 ? "it was" : "they were"} made without.`);
      parts.push("We don't keep your ads, so keep the PDF.");
      setMessage(parts.join(" "));
    } catch {
      setMessage("Sorry, we couldn't make the PDF. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const setEdit = (i: number, patch: Partial<{ headline: string; cta: string }>) =>
    setEdits((all) => all.map((e, n) => (n === i ? { ...e, ...patch } : e)));

  return (
    <section aria-labelledby="ads-heading" className="mt-10 grid max-w-7xl gap-6">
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
                <label className="grid grid-cols-1 gap-1">
                  <span className="eyebrow">Headline</span>
                  <input type="text" value={edits[i].headline} onChange={(e) => setEdit(i, { headline: e.target.value })} aria-describedby={`ad-${i}-problem`} />
                  <span className="text-sm text-fg-soft">
                    {Array.from(edits[i].headline).length} of {MAX_AD_HEADLINE} characters
                  </span>
                </label>
                <label className="grid grid-cols-1 gap-1">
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
                <AdCanvas kit={kit} headline={result.variant.headline} cta={result.variant.cta} format={format} layout={layoutForVariant(i)} picture={pictures[i]} />
              ) : (
                <p className="eyebrow m-0 text-muted">Fix the words to see this ad.</p>
              )}
              <AdImagePicker index={i} format={format} value={images[i]} onChange={(patch) => setImage(i, patch)} />
            </li>
          );
        })}
      </ul>

      <div className="grid gap-2">
        <h3 className="m-0">Download</h3>
        <p className="eyebrow m-0 text-muted">
          One PDF with a page for each ticked ad, at {format.width} × {format.height} pixels. {AD_TEMPORARY_NOTE}
        </p>
        {unsplashPhotos.length > 0 && (
          <div className="grid gap-1">
            <p role="note" className="alert-notice m-0">
              {UNSPLASH_NOTE}{" "}
              <a href={UNSPLASH_LICENSE_URL} target="_blank" rel="noopener noreferrer">
                Unsplash License
              </a>
              . When you download, we tell Unsplash its photos were downloaded, as its guidelines ask.
            </p>
            <p className="eyebrow m-0 text-muted [overflow-wrap:anywhere]">
              Photos:{" "}
              {unsplashPhotos.map((photo, n) => (
                <span key={photo.id}>
                  {n > 0 && ", "}
                  <a href={photo.photographerUrl} target="_blank" rel="noopener noreferrer">
                    {photo.photographerName}
                  </a>{" "}
                  on{" "}
                  <a href={withUtm("https://unsplash.com/")} target="_blank" rel="noopener noreferrer">
                    Unsplash
                  </a>
                </span>
              ))}
            </p>
          </div>
        )}
        {anyUpload && (
          <p className="eyebrow m-0 text-muted">
            Pictures you added from your computer are your responsibility: only use ones you own or have permission to use.
          </p>
        )}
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
