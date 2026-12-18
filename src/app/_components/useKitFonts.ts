"use client";

// Loading a brand kit's Google fonts in the browser, shared by the kit editor (KitEditor.tsx) and the ad canvases
// (AdCanvas.tsx, AdResults.tsx).
//
// WHY it matters for ads: a canvas draws with whatever font the browser has loaded AT THAT MOMENT. If we drew before the
// font arrived, the ad (and the PDF made from it) would silently use a fallback font. So drawing waits for
// `loadKitFonts`, and the person is told if a font could not be loaded.
//
// TWO TRAPS THIS FILE AVOIDS (both found by testing in a browser):
//   1. `document.fonts.load()` only knows fonts whose @font-face rules are already on the page. Called right after adding
//      the stylesheet <link> it finds NOTHING and resolves at once, so we first wait for the stylesheet to arrive.
//   2. Google serves each font in pieces by character range ("latin", "latin-ext", ...), and a piece is only downloaded when
//      asked for text that needs it. `load()` with no text asks for a space only, so accented or non-English letters would
//      be drawn in a fallback font. We pass the ad's own text so every piece it needs is downloaded.
//
// The font names come from OUR fixed list of pairings (never from the model or the person), so building a stylesheet
// address from them is safe (googleFontsUrl).
import { useEffect, useState } from "react";
import { googleFontsUrl } from "@/lib/kit-export";
import type { FontPairing } from "@/lib/creative-brief";

type Fonts = Pick<FontPairing, "id" | "heading" | "body">;

// How long to wait for the stylesheet before carrying on (offline, or Google Fonts blocked): the ad then uses a fallback
// font and the person is told.
const STYLESHEET_TIMEOUT_MS = 8000;

// Resolves when a <link rel="stylesheet"> has loaded (or failed, or the wait ran out). Never rejects.
function stylesheetReady(link: HTMLLinkElement): Promise<void> {
  return new Promise((resolve) => {
    if (link.sheet) return resolve();
    const done = () => resolve();
    link.addEventListener("load", done, { once: true });
    link.addEventListener("error", done, { once: true });
    setTimeout(done, STYLESHEET_TIMEOUT_MS);
  });
}

// Adds one Google Fonts stylesheet for a pairing to <head>, once (the id is the same one KitEditor has always used, so
// the two never add it twice), and resolves when it is ready to use.
export function addFontLink(p: Fonts): Promise<void> {
  const id = `kit-font-${p.id}`;
  const existing = document.getElementById(id);
  if (existing instanceof HTMLLinkElement) return stylesheetReady(existing);
  const link = document.createElement("link");
  link.id = id;
  link.rel = "stylesheet";
  link.href = googleFontsUrl(p);
  const ready = stylesheetReady(link);
  document.head.appendChild(link);
  return ready;
}

// Makes sure the pairing's faces are loaded for `sample` (the text about to be drawn): the heading font in its one
// weight, the body font regular and bold (the weights googleFontsUrl asks for). Resolves true if every face is really
// available, false if any is missing (the browser then draws a fallback font). Never rejects.
export async function loadKitFonts(p: Fonts, sample = ""): Promise<boolean> {
  await addFontLink(p);
  // An empty sample would mean "a space": keep a space in it so the basic Latin piece always loads too.
  const text = ` ${sample}`;
  const faces = [`400 16px "${p.heading}"`, `400 16px "${p.body}"`, `700 16px "${p.body}"`];
  const results = await Promise.all(
    faces.map((face) =>
      // `load` resolves with the faces it loaded: an empty list means no such font was available.
      document.fonts
        .load(face, text)
        .then((found) => found.length > 0)
        .catch(() => false),
    ),
  );
  return results.every(Boolean);
}

// For a component that draws on a canvas: `version` goes up each time the fonts finish loading (put it in the draw
// effect's dependency list so the canvas redraws with the real font), and `failed` is true if a font could not be loaded.
// `sample` is the text the canvas will draw, so the character pieces it needs are downloaded.
export function useKitFonts(fonts: Fonts, sample: string): { version: number; failed: boolean } {
  const [state, setState] = useState({ version: 0, failed: false });
  const { id, heading, body } = fonts;
  useEffect(() => {
    let cancelled = false;
    loadKitFonts({ id, heading, body }, sample).then((ok) => {
      if (!cancelled) setState((s) => ({ version: s.version + 1, failed: !ok }));
    });
    return () => {
      cancelled = true;
    };
  }, [id, heading, body, sample]);
  return state;
}
