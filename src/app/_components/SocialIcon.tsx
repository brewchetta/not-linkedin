// Small line icons for the social sites (company profile links and the job "Share" buttons).
//
// Drawn here as inline SVG, like the site's other icons (there is no icon package). They are simple outlines in
// `currentColor`, so they take the text colour of the side (worker or corporate) and never need their own contrast
// check. They are ALWAYS decoration next to the site's name in text (`aria-hidden`): an icon alone is never the
// only way to tell the links apart.
import type { SocialPlatformKey } from "@/lib/social-links";

const PATHS: Record<SocialPlatformKey | "link", React.ReactNode> = {
  // A rounded square with a lower-case "f".
  facebook: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="4" />
      <path d="M15.5 7.5h-1.75A2.25 2.25 0 0 0 11.5 9.75V21M9 13h6" />
    </>
  ),
  // A rounded screen with a "play" triangle.
  youtube: (
    <>
      <rect x="2.5" y="5.5" width="19" height="13" rx="4" />
      <path d="M10 9.5v5l4.5-2.5z" />
    </>
  ),
  // A camera outline: rounded square, lens and flash dot.
  instagram: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="5" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="17.25" cy="6.75" r="0.75" />
    </>
  ),
  // A musical note.
  tiktok: <path d="M14 3v11.5a3.5 3.5 0 1 1-3.5-3.5M14 3c.5 2.5 2.5 4.5 5 4.5" />,
  // A plain "X".
  x: <path d="M5 4l14 16M19 4L5 20" />,
  // A chain link, for "Copy link".
  link: (
    <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />
  ),
};

export default function SocialIcon({ site }: { site: SocialPlatformKey | "link" }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      {PATHS[site]}
    </svg>
  );
}
