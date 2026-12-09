"use client";

// The pirate-ship intro on the login page: a full-screen, linocut-style animation of a pirate ship
// sailing across the waves that ends on an "All hands on deck" card with a skull stamp, then
// FADES AWAY to reveal the login page underneath.
//
// How it is put together:
//   * <ShipIntro>{login page}</ShipIntro> wraps the login page (passed in as `children`).
//   * The drawings are SVG markup strings from src/lib/ship-art.ts, put in the page once.
//   * Every animation frame we ask src/lib/ship-intro.ts "what does the scene look like at time t?"
//     and apply the numbers it returns to a handful of elements (their `transform` or `opacity`).
//     That is done directly on the DOM through refs, NOT through React state, because 60
//     state updates a second would make React re-render the page 60 times a second.
//
// Why a Client Component? It needs a clock (requestAnimationFrame), the window size, the
// keyboard and sessionStorage, which only exist in the browser. The login form itself stays a
// Server Component: it is passed in as `children`, so it is still rendered on the server.
//
// Good manners:
//   * It plays ONCE per browser tab session (remembered in sessionStorage), so a failed password
//     (which reloads the login page with `?error=...`) doesn't replay it. A "Replay intro" button
//     at the bottom of the page plays it again.
//   * It never plays for visitors who ask for reduced motion (`prefers-reduced-motion`).
//   * "Skip intro" button, Escape key, or a click anywhere starts the fade right away.
//   * While it plays the login form underneath is `inert` (can't be reached with Tab), so keyboard
//     users can't type into a form they can't see.
//   * No flashing: nothing here changes faster than a few times a second, and it is silent.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { CLOUDS, FAR_WAVES, FOAM_COUNT, MID_WAVES, NEAR_WAVES, sceneMarkup } from "@/lib/ship-art";
import {
  STAGE_HEIGHT,
  STAGE_WIDTH,
  FADE_START,
  cloudPosition,
  endCard,
  fadeProgress,
  flagFlutter,
  foamStreak,
  introLayout,
  lerp,
  pennantSkew,
  pushProgress,
  sailScaleX,
  shipPose,
  waveOffset,
} from "@/lib/ship-intro";

// sessionStorage key that remembers "already played in this tab". Not personal data.
const SEEN_KEY = "nl-intro-seen";

// Where each depth layer zooms to during the camera push-in (1 = no zoom). The sea in front zooms
// more than the sky behind, which gives a feeling of depth ("parallax").
const PUSH_ZOOM = [
  [".sail-farl", 1.03],
  [".sail-shipl", 1.07],
  [".sail-midl", 1.09],
  [".sail-foaml", 1.09],
  [".sail-nearl", 1.15],
] as const;

// The scene's palette as CSS variables. Every drawing reads these, so the colours are set here once.
// (They are the same ink / red / bone as the rest of the site's punk look.)
const PALETTE = {
  "--ground": "#ff2a1f",
  "--main": "#7a0f0a",
  "--second": "#0b0b0b",
  "--accent": "#ffe1dd",
  "--sea1": "color-mix(in srgb, #ff2a1f 70%, #7a0f0a)",
  "--sea2": "color-mix(in srgb, #ff2a1f 40%, #7a0f0a)",
  "--sea3": "#7a0f0a",
  "--sea4": "#0b0b0b",
} as React.CSSProperties;

// The scene markup never changes, so build the string once when this file loads.
const SCENE = sceneMarkup();

// "Should the intro be skipped for this visitor?" can only be answered in the browser (it reads
// sessionStorage and the reduced-motion setting). useSyncExternalStore is React's tool for reading
// such browser-only values safely: the server (and React's first hydration pass) uses the server
// answer, `false` = "play it", and the browser then re-renders with the real one if it differs.
function alreadySkippable(): boolean {
  let seen = false;
  try {
    seen = sessionStorage.getItem(SEEN_KEY) === "1";
  } catch {
    // Storage can be blocked (private windows, strict settings): just play the intro.
  }
  return seen || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
// Nothing here changes while the page is open, so there is nothing to subscribe to.
const subscribeToNothing = () => () => {};

// The elements the animation moves, looked up once per run.
type Parts = {
  stage: HTMLElement;
  layers: [HTMLElement, number][];
  bands: [Element, readonly (string | number)[]][];
  clouds: Element[];
  ship: Element;
  sails: Element[];
  flag: Element;
  p1: Element;
  p2: Element;
  foam: Element[];
  scrim: HTMLElement;
  stampLayer: HTMLElement;
  stamp: Element;
  words: HTMLElement;
  wordsBox: HTMLElement;
  bar: HTMLElement;
};

export default function ShipIntro({ children, skipFirstPlay = false }: { children: ReactNode; skipFirstPlay?: boolean }) {
  // Has the intro finished (or been skipped and faded out) in this page view?
  const [finished, setFinished] = useState(false);
  // True after "Replay intro" so the intro plays even though it has been seen before.
  const [forcePlay, setForcePlay] = useState(false);
  // Bumped by "Replay intro" so the animation effect starts over with a fresh clock.
  const [run, setRun] = useState(0);
  const skippable = useSyncExternalStore(subscribeToNothing, alreadySkippable, () => false);
  // Play unless it's over, or this visitor shouldn't see it (error reload, seen already, reduced motion).
  const phase: "playing" | "done" = !finished && (forcePlay || !(skipFirstPlay || skippable)) ? "playing" : "done";

  const overlayRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const skipButtonRef = useRef<HTMLButtonElement>(null);
  // When (in intro seconds) the fade should start. Normally FADE_START; "skip" lowers it to now.
  const fadeStartsAt = useRef(FADE_START);
  // Remembers the clock's current time so a skip knows "now".
  const nowRef = useRef(0);

  const skip = useCallback(() => {
    // Start the fade now (but never LATER than the normal start).
    fadeStartsAt.current = Math.min(fadeStartsAt.current, nowRef.current);
  }, []);

  // The animation itself.
  useEffect(() => {
    if (phase !== "playing") return;
    const overlay = overlayRef.current;
    const content = contentRef.current;
    if (!overlay || !content) return;

    fadeStartsAt.current = FADE_START;
    nowRef.current = 0;

    const q = <T extends Element = HTMLElement>(sel: string) => overlay.querySelector(sel) as T;
    const qa = (sel: string) => Array.from(overlay.querySelectorAll(sel));
    const parts: Parts = {
      stage: q(".si-stage"),
      layers: PUSH_ZOOM.map(([sel, zoom]) => {
        const el = q(sel);
        el.style.transformOrigin = "960px 760px"; // zoom toward the horizon
        return [el, zoom] as [HTMLElement, number];
      }),
      // Each wave band keeps the numbers it slides with (speed, period, bob) from ship-art.ts.
      bands: [...FAR_WAVES, ...MID_WAVES, ...NEAR_WAVES].map((w) => [q("." + w[0]), w] as [Element, readonly (string | number)[]]),
      clouds: CLOUDS.map((_, i) => q(".sail-cl" + i)),
      ship: q(".sail-ship"),
      sails: qa(".sail-sh-s"),
      flag: q(".sail-sh-f"),
      p1: q(".sail-sh-p1"),
      p2: q(".sail-sh-p2"),
      foam: qa(".sail-foam"),
      scrim: q(".sail-scrim"),
      stampLayer: q(".sail-stampl"),
      stamp: q(".sail-stamp"),
      words: q(".si-words"),
      wordsBox: q(".si-wordsbox"),
      bar: q(".si-bar"),
    };

    // Fit the canvas to the screen (and place the words and stamp), now and when the window resizes.
    let layout = introLayout(window.innerWidth, window.innerHeight);
    const fit = () => {
      layout = introLayout(window.innerWidth, window.innerHeight);
      parts.stage.style.transform = `translate(-50%, -50%) scale(${layout.scale})`;
      parts.wordsBox.style.left = layout.wordsLeft + "px";
      parts.wordsBox.style.top = layout.wordsTop + "px";
      parts.wordsBox.style.width = layout.wordsWidth + "px";
      parts.words.style.fontSize = layout.wordsFontSize + "px";
    };
    fit();
    window.addEventListener("resize", fit);

    // Apply one moment of the scene to the page.
    const draw = (t: number) => {
      const push = pushProgress(t);
      parts.layers.forEach(([el, zoom]) => {
        el.style.transform = `scale(${lerp(1, zoom, push).toFixed(4)})`;
      });
      parts.bands.forEach(([el, w], i) => {
        // w = [class, y, height, period, amp, fill, seed, speed, bob]
        const o = waveOffset(t, w[7] as number, w[3] as number, w[8] as number, i);
        el.setAttribute("transform", `translate(${o.x.toFixed(1)} ${o.y.toFixed(1)})`);
      });
      CLOUDS.forEach((c, i) => {
        const p = cloudPosition(t, c[0], c[1], i);
        parts.clouds[i].setAttribute("transform", `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) scale(${c[2]})`);
      });
      const pose = shipPose(t);
      parts.ship.setAttribute("transform", `translate(${pose.x.toFixed(1)} ${pose.y.toFixed(1)}) rotate(${pose.rotate.toFixed(2)}) scale(.9)`);
      parts.sails.forEach((s, i) => s.setAttribute("transform", `scale(${sailScaleX(t, i).toFixed(4)} 1)`));
      const flag = flagFlutter(t);
      parts.flag.setAttribute("transform", `skewY(${flag.skew.toFixed(2)}) scale(${flag.scaleX.toFixed(3)} 1)`);
      parts.p1.setAttribute("transform", `skewY(${pennantSkew(t, 0).toFixed(2)})`);
      parts.p2.setAttribute("transform", `skewY(${pennantSkew(t, 1.6).toFixed(2)})`);
      for (let i = 0; i < FOAM_COUNT; i++) {
        const f = foamStreak(t, i, pose.x);
        parts.foam[i].setAttribute("transform", `translate(${f.x.toFixed(1)} ${f.y})`);
        (parts.foam[i] as HTMLElement).style.opacity = f.opacity.toFixed(3);
      }
      // The end card: red wash, stamp, words, underline.
      const card = endCard(t);
      parts.scrim.style.opacity = card.scrimOpacity.toFixed(3);
      parts.stampLayer.style.opacity = card.stampOpacity.toFixed(3);
      parts.stamp.setAttribute(
        "transform",
        `translate(${layout.stampX.toFixed(1)} ${layout.stampY.toFixed(1)}) rotate(${card.stampRotate.toFixed(2)}) scale(${(card.stampScale * layout.stampSize).toFixed(4)})`,
      );
      parts.words.style.opacity = card.wordsOpacity.toFixed(3);
      parts.words.style.transform = `translateX(${card.wordsShift.toFixed(1)}px)`;
      parts.bar.style.transform = `scaleX(${card.barScale.toFixed(4)})`;
    };

    // The clock. performance.now() is milliseconds; the scene works in seconds.
    const start = performance.now();
    let raf = 0;
    const frame = (now: number) => {
      // `now` can be a hair before `start` on the very first frame, so never go below 0.
      const t = Math.max(0, now - start) / 1000;
      nowRef.current = t;
      draw(t);
      // The fade: the intro goes see-through while the login page rises up underneath it.
      const f = fadeProgress(t, fadeStartsAt.current);
      overlay.style.opacity = String(1 - f);
      content.style.opacity = String(f);
      content.style.transform = `translateY(${((1 - f) * 24).toFixed(1)}px)`;
      if (f >= 1) {
        // Finished (or skipped and faded): remember it and remove the overlay.
        try {
          sessionStorage.setItem(SEEN_KEY, "1");
        } catch {
          // Not being able to remember just means it may play again next time.
        }
        setFinished(true);
        return;
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    // Freeze page scrolling while the intro covers the screen (the wheel would otherwise scroll the
    // login page hidden behind it), and start the login page at its top for when it appears.
    const previousOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    window.scrollTo(0, 0);

    // Put keyboard focus on the Skip button so one keypress skips.
    skipButtonRef.current?.focus({ preventScroll: true });

    // Escape skips too.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") skip();
    };
    document.addEventListener("keydown", onKey);

    return () => {
      cancelAnimationFrame(raf);
      document.documentElement.style.overflow = previousOverflow;
      window.removeEventListener("resize", fit);
      document.removeEventListener("keydown", onKey);
    };
    // `run` is here on purpose: bumping it (Replay) restarts this effect from time zero.
  }, [phase, run, skip]);

  // When the intro is over, clear the inline opacity/transform we set during the fade so the
  // login page is exactly as designed (and keeps working if the page is zoomed or resized).
  useEffect(() => {
    if (phase !== "done") return;
    const content = contentRef.current;
    if (content) {
      content.style.opacity = "";
      content.style.transform = "";
    }
  }, [phase]);

  const playing = phase === "playing";

  return (
    <>
      {/* The login page. While the intro plays it is invisible (opacity 0) and `inert`: not focusable,
          not clickable, hidden from screen readers. The inline style only exists while playing, so
          with JavaScript off nothing here is hidden (the noscript rule below hides the overlay). */}
      <div ref={contentRef} inert={playing} style={playing ? { opacity: 0 } : undefined}>
        {children}
        {/* Play it again, for fun. */}
        {!playing && (
          <p className="mt-10 text-center">
            <button
              type="button"
              onClick={() => {
                setRun((r) => r + 1);
                setForcePlay(true);
                setFinished(false);
              }}
              className="border-0 bg-transparent p-0 font-mono text-sm font-bold uppercase tracking-wide text-muted underline shadow-none hover:text-acid"
            >
              &#9654; Replay intro
            </button>
          </p>
        )}
      </div>

      {playing && (
        <>
          {/* Without JavaScript nothing could ever fade the overlay out, so hide it. */}
          <noscript>
            <style>{`.si-overlay{display:none !important}`}</style>
          </noscript>
          <div
            ref={overlayRef}
            // `fixed inset-0` covers the whole window; z-[60] sits above the nav and chat bubble.
            // Clicking anywhere skips. The red ground is the sky colour, so a gap never shows white.
            className="si-overlay fixed inset-0 z-[60] cursor-pointer overflow-hidden bg-signal"
            style={PALETTE}
            onClick={skip}
          >
            {/* The 1920 x 1080 canvas, centred and scaled to COVER the window (see introLayout). */}
            <div
              className="si-stage absolute left-1/2 top-1/2 origin-center"
              style={{ width: STAGE_WIDTH, height: STAGE_HEIGHT, transform: "translate(-50%, -50%)" }}
            >
              {/* The drawings. Safe to inject: the string is built entirely from this project's own code. */}
              <div className="absolute inset-0" dangerouslySetInnerHTML={{ __html: SCENE }} />

              {/* The end-card words are real text (so screen readers read them), placed and sized by
                  introLayout() once the window size is known. */}
              <div className="si-wordsbox absolute" style={{ left: 110, top: 140, width: 1000 }}>
                <h2 className="si-words m-0 font-display uppercase leading-[0.95] text-ink [overflow-wrap:normal]" style={{ fontSize: 200, opacity: 0 }}>
                  All hands on deck
                </h2>
                {/* The underline that draws itself under the words. */}
                <div className="si-bar mt-6 h-[18px] w-[620px] origin-left bg-ink" style={{ transform: "scaleX(0)" }} />
              </div>
            </div>

            {/* The thick black frame, like the border of a print. It is outside the scaled canvas so
                it always hugs the window edge. */}
            <div aria-hidden className="pointer-events-none absolute inset-3 border-[10px] border-ink sm:inset-5 sm:border-[14px]" />

            {/* Skip button. A real button (keyboard and screen reader friendly), top right. */}
            <button
              ref={skipButtonRef}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                skip();
              }}
              className="btn-punk absolute right-8 top-8 z-10 min-h-11 text-lg [--shadow:var(--color-signal)] sm:right-12 sm:top-12"
            >
              Skip intro
            </button>
          </div>
        </>
      )}
    </>
  );
}
