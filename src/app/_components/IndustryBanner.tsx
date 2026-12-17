// The hero banner at the top of a profile: an industry photo behind the
// person's / company's name, with the photographer credit Unsplash requires.
//
// This is a Server Component (no "use client"): it only renders HTML from the
// props it is given, so it needs no JavaScript in the browser.
import { sizedImage } from "@/lib/image-url";

// The same shape of data whether it came from a person's saved columns or from
// the company industry cache.
export type BannerPhoto = {
  imageUrl: string;
  photographerName: string;
  photographerUrl: string;
  photoPageUrl: string;
};

export default function IndustryBanner({
  photo,
  children,
  actions,
}: {
  photo: BannerPhoto | null;
  children: React.ReactNode; // the heading content to place on top of the photo
  // Optional buttons for the banner (the company page passes "Watch this company"). They sit in the LOWER RIGHT
  // corner, above the photo credit, while the heading is centred vertically.
  actions?: React.ReactNode;
}) {
  // No photo (no industry, no API key, Unsplash down...): show the heading
  // content as before, so a missing photo never breaks the page. The actions still go lower right.
  if (!photo) {
    return (
      <div>
        <div>{children}</div>
        {actions && <div className="mt-4 flex justify-end">{actions}</div>}
      </div>
    );
  }

  return (
    <header className="relative mb-8 grid min-h-56 grid-rows-[1fr_auto_1fr] overflow-hidden on-inverse rounded-3xl p-6 offset-shadow sm:min-h-72 sm:p-10">
      {/*
        A plain <img> instead of next/image on purpose: Unsplash's rules ask us
        to hotlink their image URLs directly (that is how they count views), and
        next/image would download and re-serve a copy from our own server.
        Unsplash resizes images for us through the w/h/fit URL parameters.
        `alt=""` marks it as decoration, because the heading already says who
        this profile is about.
      */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={sizedImage(photo.imageUrl, 1600, 600)}
        alt=""
        className="absolute inset-0 h-full w-full object-cover"
      />
      {/* Dark gradient so the light text stays readable on any photo (`on-inverse` above flips the text colours to light). */}
      <div className="absolute inset-0 bg-gradient-to-t from-ink via-ink/60 to-ink/10" />

      {/* The banner is a grid of three rows: a flexible top row, the heading in the middle, and a flexible bottom
          row. The two flexible rows are always the same height, so the HEADING (logo, name, handle) is centred
          vertically in the photo. The actions (the "Watch / Stop watching" button) and the Unsplash credit are
          NOT centred: they sit in the bottom row, pushed to the lower right corner (`self-end justify-self-end`,
          right-aligned). `relative` lifts the content above the absolutely-positioned image and gradient. */}
      <div className="relative row-start-2">{children}</div>
      <div className="relative row-start-3 flex flex-col items-end gap-3 self-end justify-self-end text-right">
        {actions}
        {/* Credit line required by Unsplash's API guidelines. */}
        <p className="m-0 text-xs text-fg-soft">
          Photo by{" "}
          <a href={photo.photographerUrl} target="_blank" rel="noopener noreferrer">
            {photo.photographerName}
          </a>{" "}
          on{" "}
          <a href="https://unsplash.com/?utm_source=notlinkedin&utm_medium=referral" target="_blank" rel="noopener noreferrer">
            Unsplash
          </a>
        </p>
      </div>
    </header>
  );
}
