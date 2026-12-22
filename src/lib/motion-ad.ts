// The animated ad of the motion tools (/resources/motion-tools): an ad frame at the Social ad generator's sizes
// (square, story, wide) with six LAYERS (background, photo, headline, body, button, logo), each with its own
// animation. Together the layers' animations form the ad's timeline: a layer's start time is simply its tracks' delay.
//
// WHY EACH LAYER IS A WHOLE MotionSpec. A layer can then use everything a single animation can (several tracks,
// keyframes, springs, tokens, breakpoints, reduced motion), the same gate checks it, the same stage draws it and the
// same exporters write it: the ad export is just every layer's export with its own class name. Nothing is ad-specific
// below the layer list and the frame layout.
//
// The frame layout is a fixed set of boxes per size, in percent of the frame, so the stage can scale the ad to any
// width (a phone screen or a desktop) and it still looks the same.
//
// Pure data and builders, no framework imports (motion-ad.test.ts).
import { AD_FORMATS, type AdFormatId } from "./ad-formats.ts";
import { adEntranceById } from "./motion-library.ts";
import { MOTION_SPEC_VERSION, type MotionSpec, type Track } from "./motion-spec.ts";

export const AD_LAYERS = [
  { id: "background", label: "Background" },
  { id: "photo", label: "Photo" },
  { id: "headline", label: "Headline" },
  { id: "body", label: "Body text" },
  { id: "button", label: "Button" },
  { id: "logo", label: "Logo" },
] as const;
export type AdLayerId = (typeof AD_LAYERS)[number]["id"];

/** A box in percent of the ad frame. */
export type LayerBox = { x: number; y: number; width: number; height: number };

/** Where each layer sits, per ad size. Text layers hold their text in the box; the photo fills its box. */
export const AD_FRAME_LAYOUT: Record<AdFormatId, Record<AdLayerId, LayerBox>> = {
  square: {
    background: { x: 0, y: 0, width: 100, height: 100 },
    photo: { x: 0, y: 0, width: 100, height: 52 },
    headline: { x: 7, y: 57, width: 86, height: 17 },
    body: { x: 7, y: 75, width: 86, height: 8 },
    button: { x: 7, y: 86, width: 40, height: 8 },
    logo: { x: 5, y: 4, width: 18, height: 7 },
  },
  story: {
    background: { x: 0, y: 0, width: 100, height: 100 },
    photo: { x: 0, y: 0, width: 100, height: 48 },
    headline: { x: 8, y: 53, width: 84, height: 15 },
    body: { x: 8, y: 69, width: 84, height: 7 },
    button: { x: 8, y: 81, width: 56, height: 6 },
    logo: { x: 6, y: 3, width: 26, height: 5 },
  },
  wide: {
    background: { x: 0, y: 0, width: 100, height: 100 },
    photo: { x: 0, y: 0, width: 48, height: 100 },
    headline: { x: 53, y: 18, width: 42, height: 32 },
    body: { x: 53, y: 52, width: 42, height: 14 },
    button: { x: 53, y: 72, width: 28, height: 14 },
    logo: { x: 53, y: 4, width: 16, height: 10 },
  },
};

/** The ad frame's size in pixels (from the ad generator's list, so the two tools never disagree). */
export function frameSize(format: AdFormatId): { width: number; height: number } {
  const f = AD_FORMATS.find((x) => x.id === format) as (typeof AD_FORMATS)[number];
  return { width: f.width, height: f.height };
}

/** The ad being designed: its size and one animation per layer, in AD_LAYERS order. */
export type AdTimeline = { format: AdFormatId; layers: Record<AdLayerId, MotionSpec> };

/** A layer's animation built from an entrance preset starting at `start` ms (an empty preset gives a layer with no tracks yet). */
export function layerSpec(layer: AdLayerId, entranceId: string, start: number): MotionSpec {
  const entrance = adEntranceById(entranceId);
  const tracks: Track[] = entrance === undefined ? [] : entrance.tracks(start);
  const label = (AD_LAYERS.find((l) => l.id === layer) as (typeof AD_LAYERS)[number]).label;
  return {
    version: MOTION_SPEC_VERSION,
    name: `Ad ${label.toLowerCase()}`,
    trigger: "load",
    origin: { x: 50, y: 50 },
    tracks,
    breakpoints: { tablet: { duration: 1, distance: 1 }, phone: { duration: 1, distance: 0.6 } },
    reduced: "fade",
  };
}

/** The starting ad: a staggered build, photo first, then the words, then the button, as most animated ads do. */
export const DEFAULT_AD_ENTRANCES: Record<AdLayerId, { entrance: string; start: number }> = {
  background: { entrance: "fade-in", start: 0 },
  photo: { entrance: "slow-zoom", start: 0 },
  headline: { entrance: "fade-up", start: 300 },
  body: { entrance: "fade-up", start: 500 },
  button: { entrance: "pop", start: 800 },
  logo: { entrance: "fade-in", start: 1100 },
};

export function defaultAdTimeline(format: AdFormatId = "square"): AdTimeline {
  const layers = Object.fromEntries(
    AD_LAYERS.map((l) => [l.id, layerSpec(l.id, DEFAULT_AD_ENTRANCES[l.id].entrance, DEFAULT_AD_ENTRANCES[l.id].start)]),
  ) as Record<AdLayerId, MotionSpec>;
  return { format, layers };
}

/** The class name a layer gets in the exported code: `ad-headline`. */
export const layerClass = (layer: AdLayerId): string => `ad-${layer}`;
