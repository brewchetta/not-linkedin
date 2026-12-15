"use client";

// The band across the top of a news story card (see CompanyStock.tsx): CNBC's picture when the
// story has one and it loads, otherwise a solid dark block (`.on-inverse`) with the source's name.
//
// Why a client component? We only store a LINK to the picture on CNBC's image server (we never
// copy the file), and that server can refuse or lose the picture at any time (when we tried it
// from a script it answered "Access Denied"). A broken picture would leave a blank grey band, so
// this component notices the failed load in the browser and switches to the dark block. A
// server component can't do that, because it can't react to something that happens in the browser.
import { useEffect, useRef, useState } from "react";

export default function StoryPicture({ image, source }: { image: string | null; source: string }) {
  // true once the picture has failed to load (or there never was one).
  const [failed, setFailed] = useState(image === null);
  const ref = useRef<HTMLImageElement>(null);

  // A picture can fail BEFORE React has attached its onError handler (the page is server-rendered,
  // so the browser may already have given up by the time this code runs). In that case `complete`
  // is true but the image has no width, so check for it once after the first render.
  useEffect(() => {
    const el = ref.current;
    if (el && el.complete && el.naturalWidth === 0) setFailed(true);
  }, []);

  if (failed || !image) {
    return (
      // aria-hidden: the headline below already says what the story is, and the source is
      // repeated under it.
      <div className="on-inverse flex h-44 shrink-0 items-center justify-center px-4 text-center" aria-hidden>
        <span className="font-heading text-3xl uppercase leading-none">{source}</span>
      </div>
    );
  }
  return (
    <div className="relative h-44 shrink-0 bg-fg/5">
      {/* A plain <img>, not next/image: the link is CNBC's own image host (checked by the scraper)
          and we deliberately don't run it through our image optimiser, so nothing is copied or
          stored on our side. `alt=""` because it is decoration: the headline says what the story
          is. `referrerPolicy` keeps our page address from being sent to CNBC's image server. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={ref}
        src={image}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="h-full w-full object-cover"
      />
      <span className="tag absolute bottom-3 left-4">{source}</span>
    </div>
  );
}
