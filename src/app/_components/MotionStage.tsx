"use client";

// The STAGE of the motion tools: where the animation plays, and the player that drives it (play, pause, restart, loop,
// speed, scrubber).
//
// HOW IT DRAWS. Each frame, the playhead time goes through the pure maths in src/lib (`sampleSpec` -> `frameStyle`),
// which returns plain CSS text for opacity, transform, filter, clip and colours; those become the element's inline
// style. The browser's own animation engine is not used, so scrubbing, pausing and changing speed are exact, and the
// stage shows exactly what the unit-tested maths (and so the exported code) does. Every number in that text passed the
// spec gate, so an inline style can never carry anything but numbers and fixed words.
//
// WHY THE PLAYER OWNS THE CLOCK. The clock changes about 60 times a second while playing. Keeping it in this component
// means only the stage redraws each frame, not the whole tool with its many controls.
//
// ACCESSIBILITY. The stage is a picture: one `role="img"` with a description, its contents hidden from screen readers
// (they are a mock-up, not controls). Play and pause are always visible next to it (WCAG 2.2.2), and the parent decides
// whether playing starts on its own (never when the person's system asks for reduced motion).
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { frameSize, AD_FRAME_LAYOUT, AD_LAYERS, type AdLayerId } from "@/lib/motion-ad";
import type { MicroElement } from "@/lib/motion-library";
import { frameStyle, sampleSpec, type ResolvedSpec } from "@/lib/motion-spec";
import { SPEED, advance, formatMs, shownTime, timelineMs, type Clock } from "@/lib/motion-timeline";
import type { AdFormatId } from "@/lib/ad-formats";
import { NumberField } from "./EasingEditor";

/** What the stage shows: one microinteraction element, or an ad with a spec per layer. */
export type StageView =
  | { kind: "micro"; element: MicroElement; spec: ResolvedSpec }
  | {
      kind: "ad";
      format: AdFormatId;
      layers: Record<AdLayerId, ResolvedSpec>;
      text: { headline: string; body: string; button: string; logo: string };
      colors: { background: string; text: string; button: string; onButton: string; accent: string; photo: string };
      fonts: { heading: string; body: string };
      photoUrl: string | null;
    };

/** The CSS for one element at `ms` (only what its tracks set, so its own classes style the rest). */
function styleAt(spec: ResolvedSpec, ms: number): CSSProperties {
  const s = frameStyle(sampleSpec(spec, ms), spec.origin);
  return {
    transformOrigin: s.transformOrigin,
    ...(s.opacity !== undefined && { opacity: s.opacity }),
    ...(s.transform !== undefined && { transform: s.transform }),
    ...(s.filter !== undefined && { filter: s.filter }),
    ...(s.clipPath !== undefined && { clipPath: s.clipPath }),
    ...(s.borderRadius !== undefined && { borderRadius: s.borderRadius }),
    ...(s.backgroundColor !== undefined && { backgroundColor: s.backgroundColor }),
    ...(s.color !== undefined && { color: s.color }),
  };
}

// ---------- The microinteraction mock-ups ----------

function Micro({ element, style }: { element: MicroElement; style: CSSProperties }) {
  switch (element) {
    case "button":
      return (
        <div className="btn pointer-events-none" style={style}>
          Save changes
        </div>
      );
    case "toggle":
      return (
        <div className="flex items-center gap-3">
          <div className="relative h-8 w-12 rounded-full border-2 border-fg bg-page">
            <div className="absolute left-[2px] top-[2px] h-6 w-6 rounded-full bg-fg" style={style} />
          </div>
          <span>Email me new matches</span>
        </div>
      );
    case "menu":
      return (
        <div className="grid w-56 gap-2">
          <div className="btn-secondary pointer-events-none">Menu</div>
          <ul className="card m-0 grid list-none gap-1 p-3" style={style}>
            <li>Profile</li>
            <li>Settings</li>
            <li>Sign out</li>
          </ul>
        </div>
      );
    case "toast":
      return (
        <div className="card max-w-xs p-4 font-bold" style={style}>
          Saved. Your changes are live.
        </div>
      );
    case "card":
      return (
        <div className="card w-60 p-5" style={style}>
          <p className="m-0 font-bold">Quarterly report</p>
          <p className="m-0 text-muted">Updated today</p>
        </div>
      );
    case "spinner":
      return <div className="h-12 w-12 rounded-full border-4 border-line border-t-fg" style={style} />;
    case "field":
      return (
        <div className="grid w-64 gap-1">
          <span className="font-bold">Email</span>
          <div className="border-2 border-fg bg-page px-3 py-2" style={style}>
            name@example
          </div>
          <span className="text-muted">Enter a full email address.</span>
        </div>
      );
    default:
      // "check": a round badge with a tick.
      return (
        <div className="grid h-16 w-16 place-items-center rounded-full bg-fg text-page" style={style}>
          <svg viewBox="0 0 24 24" className="h-9 w-9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 12.5l4.5 4.5L19 7.5" />
          </svg>
        </div>
      );
  }
}

// ---------- The ad frame ----------

// The widest each ad size is drawn, so a tall story ad stays on screen.
const AD_MAX_WIDTH: Record<AdFormatId, number> = { square: 520, story: 340, wide: 640 };

function Ad({ view, ms }: { view: Extract<StageView, { kind: "ad" }>; ms: number }) {
  const size = frameSize(view.format);
  const layout = AD_FRAME_LAYOUT[view.format];
  // Sizes in `cqw` (a hundredth of the frame's width), so the ad looks the same at any width; never under 14px (the
  // site's floor). `.keep-font`: this frame shows the brand kit's own fonts at the ad's own sizes.
  const textSize = (cqw: number) => `max(14px, ${cqw}cqw)`;
  const wide = view.format === "wide";
  const box = (id: AdLayerId, children: ReactNode, extra: CSSProperties = {}) => {
    const b = layout[id];
    return (
      <div key={id} className="absolute" style={{ left: `${b.x}%`, top: `${b.y}%`, width: `${b.width}%`, height: `${b.height}%`, ...extra, ...styleAt(view.layers[id], ms) }}>
        {children}
      </div>
    );
  };
  return (
    <div
      className="keep-font relative mx-auto w-full overflow-hidden"
      style={{ aspectRatio: `${size.width} / ${size.height}`, maxWidth: AD_MAX_WIDTH[view.format], containerType: "inline-size", color: view.colors.text }}
    >
      {box("background", null, { background: view.colors.background })}
      {box(
        "photo",
        view.photoUrl !== null ? (
          // eslint-disable-next-line @next/next/no-img-element -- a local blob: picture the person chose; it never leaves the browser
          <img src={view.photoUrl} alt="" className="h-full w-full object-cover" />
        ) : (
          <div className="h-full w-full" style={{ background: `linear-gradient(135deg, ${view.colors.photo}, ${view.colors.accent})` }} />
        ),
        { overflow: "hidden" },
      )}
      {box(
        "headline",
        <p className="m-0 leading-tight" style={{ fontFamily: view.fonts.heading, fontSize: textSize(wide ? 4.2 : 7), fontWeight: 700 }}>
          {view.text.headline}
        </p>,
      )}
      {box(
        "body",
        <p className="m-0 leading-snug" style={{ fontFamily: view.fonts.body, fontSize: textSize(wide ? 2.4 : 4) }}>
          {view.text.body}
        </p>,
      )}
      {box(
        "button",
        <div
          className="grid h-full w-full place-items-center rounded-full px-2 text-center font-bold"
          style={{ background: view.colors.button, color: view.colors.onButton, fontFamily: view.fonts.body, fontSize: textSize(wide ? 2.4 : 4) }}
        >
          {view.text.button}
        </div>,
      )}
      {box(
        "logo",
        <p className="m-0 font-bold" style={{ fontFamily: view.fonts.heading, fontSize: textSize(wide ? 2.4 : 4), color: view.colors.accent }}>
          {view.text.logo}
        </p>,
      )}
    </div>
  );
}

// ---------- The player ----------

export default function MotionPlayer({
  view,
  stageWidth,
  autoPlay,
  description,
  extraControls,
}: {
  view: StageView;
  /** The stage's width in CSS pixels, or null for the full width available. */
  stageWidth: number | null;
  /** Start playing on mount (false when the person's system asks for reduced motion). */
  autoPlay: boolean;
  /** Words for screen readers: what is shown. */
  description: string;
  extraControls?: ReactNode;
}) {
  const specs = view.kind === "micro" ? [view.spec] : AD_LAYERS.map((l) => view.layers[l.id]);
  const end = timelineMs(specs);
  const [clock, setClock] = useState<Clock>({ time: 0, playing: autoPlay });
  const [loop, setLoop] = useState(true);
  const [speed, setSpeed] = useState(1);

  // The animation loop: on each screen refresh, move the clock by the time that really passed. It runs only while
  // playing, and stops (cancelAnimationFrame) when paused, hidden or unmounted.
  useEffect(() => {
    if (!clock.playing) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      const elapsed = now - last;
      last = now;
      setClock((c) => advance(c, elapsed, speed, end, loop));
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [clock.playing, speed, end, loop]);

  const ms = shownTime(clock, end);
  const stage =
    view.kind === "micro" ? (
      <div className="grid min-h-64 place-items-center p-8">
        <Micro element={view.element} style={styleAt(view.spec, ms)} />
      </div>
    ) : (
      <div className="p-4">
        <Ad view={view} ms={ms} />
      </div>
    );

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div className="overflow-auto border border-line bg-page">
        <div className="mx-auto" style={{ maxWidth: stageWidth ?? undefined }} role="img" aria-label={`${description}, at ${formatMs(ms)}`}>
          <div aria-hidden="true">{stage}</div>
        </div>
      </div>
      <div className="flex flex-col items-center gap-3 sm:flex-row sm:flex-wrap">
        <button type="button" className="btn" onClick={() => setClock((c) => ({ time: c.time >= end ? 0 : c.time, playing: !c.playing }))}>
          {clock.playing ? "Pause" : "Play"}
        </button>
        <button type="button" className="btn-secondary" onClick={() => setClock({ time: 0, playing: true })}>
          Play from the start
        </button>
        <label className="flex items-center gap-2 font-normal">
          <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} />
          Loop
        </label>
        <span className="font-mono" aria-live="off">
          {formatMs(ms)} / {formatMs(end)}
        </span>
        {extraControls}
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="grid grid-cols-1 gap-1">
          <label htmlFor="mt-scrub">Playhead</label>
          <input
            id="mt-scrub"
            type="range"
            min={0}
            max={end}
            step={10}
            value={ms}
            aria-valuetext={formatMs(ms)}
            // Scrubbing pauses, so the frame you land on stays put.
            onChange={(e) => setClock({ time: Number(e.target.value), playing: false })}
          />
        </div>
        <NumberField label="Speed" unit="times" value={speed} min={SPEED.min} max={SPEED.max} step={SPEED.step} onChange={setSpeed} />
      </div>
    </div>
  );
}
