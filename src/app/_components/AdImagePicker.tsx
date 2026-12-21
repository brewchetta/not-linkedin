"use client";

// The picture part of ONE ad card in the Social ad generator: find a photo on Unsplash, or add a picture from the person's
// own computer, and write the copyright / credit line that is printed under it on the ad.
//
// A CONTROLLED COMPONENT: the parent (AdResults) owns each ad's image state (`AdImageValue`) because the canvas and the PDF
// need it too. This component does the searching, the loading and the checking, and reports changes with `onChange`.
//
// THE TWO SOURCES
//   - Unsplash: `searchAdPhotos` (a Server Action: the access key stays on the server) returns re-validated results. A chosen
//     photo is HOTLINKED from Unsplash (their guidelines require it), loaded with `crossOrigin="anonymous"` (their image host
//     allows it) so the canvas stays exportable, and cropped by Unsplash to the photo block's size.
//   - A file from the computer: checked by its real bytes and pixel size (`checkUpload`), decoded with `createImageBitmap`,
//     and NEVER uploaded: it stays in this browser tab.
//
// WORDS ABOUT THE LICENCE appear where the choice is made (the Unsplash note above the search and under a chosen photo; the
// upload note by the file button) and again beside the PDF button (AdResults). They say what is true: Unsplash photos are free
// to use under the Unsplash License, still subject to Unsplash's terms, and we don't check anyone's right to use a picture.
import { useEffect, useRef, useState } from "react";
import { searchAdPhotos } from "../ad-image-actions";
import { sizedImage } from "@/lib/image-url";
import { withUtm } from "@/lib/unsplash-map";
import { photoBlock } from "@/lib/ad-layout";
import type { AdFormat } from "@/lib/ad-formats";
import {
  CREDIT_HELP,
  MAX_AD_CREDIT,
  MAX_UPLOAD_BYTES,
  UNSPLASH_API_TERMS_URL,
  UNSPLASH_LICENSE_URL,
  UNSPLASH_NOTE,
  UPLOAD_ACCEPT,
  UPLOAD_NOTE,
  adPhotoErrorMessage,
  checkUpload,
  creditWarning,
  displayFileName,
  unsplashCredit,
  uploadErrorMessage,
  type AdImageChoice,
  type AdPhoto,
} from "@/lib/ad-photo";

// What the parent keeps for one ad. `picture` holds the decoded pixels (an <img> or an ImageBitmap), which can't be plain data.
export type AdImageValue = {
  choice: AdImageChoice | null;
  credit: string;
  picture: { source: CanvasImageSource; width: number; height: number } | null;
  loading: boolean;
  problem: string | null;
};

export const NO_IMAGE: AdImageValue = { choice: null, credit: "", picture: null, loading: false, problem: null };

// Frees the memory of a decoded file picture (an <img> is left to the garbage collector).
export function releasePicture(picture: AdImageValue["picture"]): void {
  if (picture && typeof ImageBitmap !== "undefined" && picture.source instanceof ImageBitmap) picture.source.close();
}

// Loads a picture from another site for drawing. `crossOrigin="anonymous"` asks for the picture with CORS, which Unsplash's
// image host allows; without it the canvas would be "tainted" and the PDF could not be made.
function loadRemoteImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("load"));
    img.src = url;
  });
}

const UNSPLASH_HOME = withUtm("https://unsplash.com/");

export default function AdImagePicker({
  index,
  format,
  value,
  onChange,
  block,
  noun = "ad",
  modal = false,
}: {
  index: number;
  // The ad size: its id sets the photo orientation asked of Unsplash, and its pixel size sets the photo block (unless `block` is given).
  format: { id: AdFormat["id"]; width: number; height: number };
  value: AdImageValue;
  onChange: (patch: Partial<AdImageValue>) => void;
  // The pitch deck designer reuses this picker for its slides: `block` is the size of the slide's photo block (pitch-layout.ts), and
  // `noun` is the word used in the labels ("slide" instead of "ad"). Both default to the ad generator's behaviour.
  block?: { width: number; height: number };
  noun?: string;
  // True shows the Unsplash finder in a pop-up window (a native modal <dialog>: it traps focus, closes on Escape, and the photo is chosen
  // there) instead of opening it inline, so the card around it never changes size. The pitch deck designer uses this; the ad generator
  // keeps its inline finder.
  modal?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // The pop-up window (modal mode only). `open` is the single source of truth; this effect makes the dialog follow it, and the dialog's own
  // `close` event (Escape, or the Close button) sets `open` back to false.
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!modal || !dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      // Start in the search box, so the person can type straight away.
      dialog.querySelector<HTMLInputElement>('input[type="text"]')?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open, modal]);
  const [term, setTerm] = useState("");
  const [results, setResults] = useState<AdPhoto[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchProblem, setSearchProblem] = useState<string | null>(null);
  const [uploadProblem, setUploadProblem] = useState<string | null>(null);
  // Only the LATEST choice may finish loading: if the person picks another photo meanwhile, the older load is ignored.
  const latest = useRef(0);
  // The decoded picture being shown now, so a replaced one can be released.
  const current = useRef(value.picture);
  useEffect(() => {
    current.current = value.picture;
  });

  async function search() {
    setSearching(true);
    setSearchProblem(null);
    const result = await searchAdPhotos({ term, format: format.id });
    setSearching(false);
    if (result.status === "error") {
      setResults(null);
      setSearchProblem(adPhotoErrorMessage(result.error) ?? "Sorry, that didn't work. Please try again.");
      return;
    }
    setResults(result.photos);
  }

  async function pickPhoto(photo: AdPhoto) {
    const token = ++latest.current;
    if (modal) setOpen(false); // the choice is made: back to the slide
    setUploadProblem(null);
    releasePicture(current.current);
    onChange({ choice: { kind: "unsplash", photo }, credit: unsplashCredit(photo), picture: null, loading: true, problem: null });
    // Ask Unsplash for the picture cropped to the size of the photo block in THIS ad size.
    const box = block ?? photoBlock(format.width, format.height, true).photo;
    try {
      const img = await loadRemoteImage(sizedImage(photo.imageUrl, box.width, box.height));
      if (token !== latest.current) return;
      onChange({ picture: { source: img, width: img.naturalWidth, height: img.naturalHeight }, loading: false });
    } catch {
      if (token !== latest.current) return;
      onChange({ loading: false, problem: `That photo couldn't be loaded, so the ${noun} is shown without it. Try another photo.` });
    }
  }

  async function pickFile(file: File | undefined) {
    setUploadProblem(null);
    if (!file) return;
    // A huge file is refused before it is read into memory.
    if (file.size > MAX_UPLOAD_BYTES) {
      setUploadProblem(uploadErrorMessage("too_big") ?? "That picture is too big.");
      return;
    }
    const token = ++latest.current;
    const checked = checkUpload({ size: file.size, bytes: new Uint8Array(await file.arrayBuffer()) });
    if (!checked.ok) {
      setUploadProblem(uploadErrorMessage(checked.error) ?? "That file can't be used.");
      return;
    }
    try {
      // `from-image` applies a photo's own rotation (phones store pictures sideways with a rotation flag).
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      if (token !== latest.current) {
        bitmap.close();
        return;
      }
      releasePicture(current.current);
      onChange({ choice: { kind: "upload", name: displayFileName(file.name) }, credit: "", picture: { source: bitmap, width: bitmap.width, height: bitmap.height }, loading: false, problem: null });
    } catch {
      setUploadProblem("That picture couldn't be opened. Try a different file.");
    }
  }

  function remove() {
    latest.current += 1;
    releasePicture(current.current);
    setUploadProblem(null);
    onChange({ ...NO_IMAGE });
  }

  const warning = creditWarning(value.choice, value.credit);
  const chosen = value.choice;

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 md:col-span-2">
      <h4 className="m-0">Picture (optional)</h4>
      <div className="flex flex-wrap items-center gap-3">
        {modal ? (
          <button type="button" className="btn-secondary max-w-full text-center max-sm:!h-auto max-sm:!whitespace-normal max-sm:py-3" onClick={() => setOpen(true)} aria-haspopup="dialog">
            Find a photo on Unsplash
          </button>
        ) : (
          <button type="button" className="btn-secondary max-w-full text-center max-sm:!h-auto max-sm:!whitespace-normal max-sm:py-3" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            {open ? "Hide Unsplash photos" : "Find a photo on Unsplash"}
          </button>
        )}
        <label className="btn-secondary max-w-full cursor-pointer text-center max-sm:!h-auto max-sm:!whitespace-normal max-sm:py-3">
          Add a picture from my computer
          <input
            type="file"
            accept={UPLOAD_ACCEPT}
            className="sr-only"
            // The accessible name must START with the visible words ("Add a picture from my computer") so speech-control
            // users can say what they see (WCAG 2.5.3); the rest says which ad it is for.
            aria-label={`Add a picture from my computer to ${noun} ${index + 1}`}
            onChange={(e) => {
              void pickFile(e.target.files?.[0]);
              e.target.value = ""; // so choosing the same file again still counts as a choice
            }}
          />
        </label>
        {chosen && (
          <button type="button" className="btn-quiet" onClick={remove}>
            Remove picture
          </button>
        )}
      </div>

      {uploadProblem && (
        <p role="alert" className="alert m-0">
          {uploadProblem}
        </p>
      )}

      {/* The finder: the same content either inline (the ad generator) or in a pop-up window (the pitch deck designer). */}
      {modal ? (
        <dialog
          ref={dialogRef}
          aria-labelledby={`finder-title-${noun}-${index}`}
          onClose={() => setOpen(false)}
          // A click on the dimmed area outside the window lands on the dialog itself (its own content has padding inside a wrapper), so it closes.
          onClick={(e) => {
            if (e.target === e.currentTarget) setOpen(false);
          }}
          className="m-auto max-h-[88vh] w-[min(92vw,56rem)] overflow-y-auto border border-line bg-page p-0 text-fg"
        >
          <div className="grid min-w-0 gap-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h4 id={`finder-title-${noun}-${index}`} className="m-0">
                Find a photo for {noun} {index + 1}
              </h4>
              <button type="button" className="btn-secondary" onClick={() => setOpen(false)}>
                Close
              </button>
            </div>
          <p className="m-0 text-fg-soft">
            {UNSPLASH_NOTE}{" "}
            <a href={UNSPLASH_LICENSE_URL} target="_blank" rel="noopener noreferrer">
              Unsplash License
            </a>
            {" · "}
            <a href={UNSPLASH_API_TERMS_URL} target="_blank" rel="noopener noreferrer">
              Unsplash API terms
            </a>
          </p>
          <p className="eyebrow m-0 text-muted">What you type here is sent to Unsplash to find photos. Their pictures load from Unsplash&apos;s servers.</p>
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void search();
            }}
          >
            <label className="grid min-w-0 flex-1 basis-48 gap-1">
              <span className="eyebrow">Search for photos</span>
              {/* `w-full min-w-0`: without it the box keeps its default width and runs underneath the Search button on a phone. */}
              <input type="text" className="w-full min-w-0" value={term} maxLength={60} onChange={(e) => setTerm(e.target.value)} placeholder="For example: fresh bread" />
            </label>
            <button type="submit" className="btn" disabled={searching || term.trim().length === 0}>
              {searching ? "Searching…" : "Search"}
            </button>
          </form>
          {searchProblem && (
            <p role="alert" className="alert m-0">
              {searchProblem}
            </p>
          )}
          {results !== null && results.length === 0 && !searchProblem && <p className="m-0">No photos found. Try another word.</p>}
          {results !== null && results.length > 0 && (
            <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-3">
              {results.map((photo) => (
                <li key={photo.id} className="grid min-w-0 content-start gap-1">
                  <button
                    type="button"
                    onClick={() => void pickPhoto(photo)}
                    aria-label={`Use this photo by ${photo.photographerName} in ${noun} ${index + 1}`}
                    className="m-0 block w-full border-0 bg-transparent p-0"
                  >
                    {/* A plain <img>: the picture is hotlinked from Unsplash at a small size (their guidelines require
                        hotlinking, and next/image would re-host it). */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={sizedImage(photo.imageUrl, 360, 360)} alt={`Photo by ${photo.photographerName}`} className="block aspect-square w-full object-cover" loading="lazy" />
                  </button>
                  {/* The credit Unsplash's guidelines ask for, with links back (carrying our utm_* tags). */}
                  <span className="text-sm [overflow-wrap:anywhere]">
                    Photo by{" "}
                    <a href={photo.photographerUrl} target="_blank" rel="noopener noreferrer">
                      {photo.photographerName}
                    </a>{" "}
                    on{" "}
                    <a href={UNSPLASH_HOME} target="_blank" rel="noopener noreferrer">
                      Unsplash
                    </a>
                  </span>
                </li>
              ))}
            </ul>
          )}
          </div>
        </dialog>
      ) : (
        open && (
          <div className="card grid min-w-0 gap-3 p-3">
          <p className="m-0 text-fg-soft">
            {UNSPLASH_NOTE}{" "}
            <a href={UNSPLASH_LICENSE_URL} target="_blank" rel="noopener noreferrer">
              Unsplash License
            </a>
            {" · "}
            <a href={UNSPLASH_API_TERMS_URL} target="_blank" rel="noopener noreferrer">
              Unsplash API terms
            </a>
          </p>
          <p className="eyebrow m-0 text-muted">What you type here is sent to Unsplash to find photos. Their pictures load from Unsplash&apos;s servers.</p>
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void search();
            }}
          >
            <label className="grid min-w-0 flex-1 gap-1">
              <span className="eyebrow">Search for photos</span>
              <input type="text" value={term} maxLength={60} onChange={(e) => setTerm(e.target.value)} placeholder="For example: fresh bread" />
            </label>
            <button type="submit" className="btn" disabled={searching || term.trim().length === 0}>
              {searching ? "Searching…" : "Search"}
            </button>
          </form>
          {searchProblem && (
            <p role="alert" className="alert m-0">
              {searchProblem}
            </p>
          )}
          {results !== null && results.length === 0 && !searchProblem && <p className="m-0">No photos found. Try another word.</p>}
          {results !== null && results.length > 0 && (
            <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-3">
              {results.map((photo) => (
                <li key={photo.id} className="grid min-w-0 content-start gap-1">
                  <button
                    type="button"
                    onClick={() => void pickPhoto(photo)}
                    aria-label={`Use this photo by ${photo.photographerName} in ${noun} ${index + 1}`}
                    className="m-0 block w-full border-0 bg-transparent p-0"
                  >
                    {/* A plain <img>: the picture is hotlinked from Unsplash at a small size (their guidelines require
                        hotlinking, and next/image would re-host it). */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={sizedImage(photo.imageUrl, 360, 360)} alt={`Photo by ${photo.photographerName}`} className="block aspect-square w-full object-cover" loading="lazy" />
                  </button>
                  {/* The credit Unsplash's guidelines ask for, with links back (carrying our utm_* tags). */}
                  <span className="text-sm [overflow-wrap:anywhere]">
                    Photo by{" "}
                    <a href={photo.photographerUrl} target="_blank" rel="noopener noreferrer">
                      {photo.photographerName}
                    </a>{" "}
                    on{" "}
                    <a href={UNSPLASH_HOME} target="_blank" rel="noopener noreferrer">
                      Unsplash
                    </a>
                  </span>
                </li>
              ))}
            </ul>
          )}
          </div>
        )
      )}

      {chosen && (
        <div className="grid min-w-0 gap-2">
          <p className="m-0 [overflow-wrap:anywhere]" role="status">
            {value.loading
              ? "Loading the photo…"
              : chosen.kind === "unsplash"
                ? `Using a photo by ${chosen.photo.photographerName} from Unsplash.`
                : `Using the picture “${chosen.name}” from your computer.`}
          </p>
          {chosen.kind === "unsplash" ? (
            <p className="eyebrow m-0 text-muted">
              {UNSPLASH_NOTE}{" "}
              <a href={chosen.photo.photoPageUrl} target="_blank" rel="noopener noreferrer">
                See this photo on Unsplash
              </a>
            </p>
          ) : (
            <p className="eyebrow m-0 text-muted">{UPLOAD_NOTE}</p>
          )}
          {value.problem && (
            <p role="alert" className="alert m-0">
              {value.problem}
            </p>
          )}
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Copyright or credit line (optional)</span>
            <input
              type="text"
              value={value.credit}
              maxLength={MAX_AD_CREDIT}
              onChange={(e) => onChange({ credit: e.target.value })}
              placeholder={chosen.kind === "upload" ? "For example: © Jane Doe 2026, used with permission" : ""}
            />
            <span className="text-sm text-fg-soft">
              {Array.from(value.credit).length} of {MAX_AD_CREDIT} characters. {CREDIT_HELP}
            </span>
          </label>
          {warning && (
            <p role="status" className="alert-notice m-0">
              {warning}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
