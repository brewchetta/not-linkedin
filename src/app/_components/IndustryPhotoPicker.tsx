"use client";
// The "industry + choose a photo" part of a person's edit-profile form.
//
// Why a Client Component? Searching for photos happens while the person is
// still typing in the form (before they press Save), so we need JavaScript in
// the browser to react to the "Find photos" click and show the results. Plain
// server-rendered HTML can't do that without reloading the page.
//
// It lives INSIDE the page's <form>: the inputs below have `name`s, so when the
// form is submitted they travel to the `savePersonProfile` Server Action along
// with every other field. The chosen photo is sent as just its Unsplash id; the
// server re-checks it with Unsplash (we never trust a URL from the browser).
import { useState, useTransition } from "react";
import { searchIndustryPhotos } from "../actions";
// `import type` is erased at build time, so the server-only unsplash.ts file is
// never pulled into the browser bundle. (sizedImage comes from a separate,
// browser-safe file for the same reason.)
import type { Photo } from "@/lib/unsplash";
import { sizedImage } from "@/lib/image-url";
import { INDUSTRIES } from "@/lib/industries";
import type { BannerPhoto } from "./IndustryBanner";

export default function IndustryPhotoPicker({
  initialIndustry,
  currentPhotoId,
  currentPhoto,
}: {
  initialIndustry: string;
  currentPhotoId: string | null;
  currentPhoto: BannerPhoto | null;
}) {
  const [industry, setIndustry] = useState(initialIndustry);
  const [results, setResults] = useState<Photo[]>([]);
  // The id that will be submitted. "" means "no photo".
  const [chosen, setChosen] = useState(currentPhotoId ?? "");
  const [searched, setSearched] = useState(false);
  // useTransition tracks the server request so we can show "Searching...".
  const [pending, startTransition] = useTransition();

  function findPhotos() {
    startTransition(async () => {
      // Calls the Server Action; the Unsplash key stays on the server.
      setResults(await searchIndustryPhotos(industry));
      setSearched(true);
    });
  }

  return (
    <fieldset className="my-4 border-2 border-line p-4">
      <legend className="px-2 font-bold">Industry &amp; background photo</legend>

      <p>
        <label>
          Industry{" "}
          <input
            name="industry"
            list="industry-options"
            value={industry}
            onChange={(e) => setIndustry(e.target.value)}
            placeholder="e.g. Healthcare"
          />
        </label>{" "}
        {/* type="button" so clicking it doesn't submit the whole profile form. */}
        {/* `.btn-secondary`: a shared button class, so it matches the rest of the Edit profile page. `ml-3` keeps the
            pill-shaped button from touching the field; `mt-2` spaces it when it wraps under the field on a phone. */}
        <button type="button" className="btn-secondary ml-3 mt-2" onClick={findPhotos} disabled={pending || !industry.trim()}>
          {pending ? "Searching…" : "Find photos"}
        </button>
        <datalist id="industry-options">
          {INDUSTRIES.map((i) => (
            <option key={i} value={i} />
          ))}
        </datalist>
      </p>

      {/* The radios all share name="bg_photo_id"; the checked one is submitted. */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {/* The photo saved earlier, so people can keep it without searching again. */}
        {currentPhoto && currentPhotoId && !results.some((r) => r.id === currentPhotoId) && (
          <PhotoOption
            id={currentPhotoId}
            url={currentPhoto.imageUrl}
            label="Current photo"
            chosen={chosen}
            onChoose={setChosen}
          />
        )}
        {results.map((p) => (
          <PhotoOption key={p.id} id={p.id} url={p.imageUrl} label={`Photo by ${p.photographerName}`} chosen={chosen} onChoose={setChosen} />
        ))}
      </div>

      {searched && results.length === 0 && <p>No photos found. Try a different industry word.</p>}

      <p className="mt-3">
        <label>
          <input type="radio" name="bg_photo_id" value="" checked={chosen === ""} onChange={() => setChosen("")} /> No background photo
        </label>
      </p>
      <small>Photos are from Unsplash. Your pick is saved when you press Save below.</small>
    </fieldset>
  );
}

// One selectable thumbnail: a radio input wrapped around a small image.
function PhotoOption({
  id,
  url,
  label,
  chosen,
  onChoose,
}: {
  id: string;
  url: string;
  label: string;
  chosen: string;
  onChoose: (id: string) => void;
}) {
  const selected = chosen === id;
  return (
    <label className={`relative block cursor-pointer overflow-hidden border-4 ${selected ? "border-emphasis" : "border-transparent"}`}>
      {/* sr-only hides the radio dot visually but keeps it usable by keyboard and screen readers. */}
      <input type="radio" name="bg_photo_id" value={id} checked={selected} onChange={() => onChoose(id)} className="sr-only" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={sizedImage(url, 400, 260)} alt={label} className="h-28 w-full object-cover" />
      {/* The chosen photo is marked with a check and the word "Selected", not only a different border colour (WCAG 1.4.1). */}
      {selected && <span className="absolute left-1 top-1 bg-ink px-2 py-0.5 text-sm font-bold text-white">✓ Selected</span>}
    </label>
  );
}
