"use client";

// The easing editor of the motion tools: choose HOW a change happens over time.
//
//   Curve   a cubic-bezier curve: pick a named curve, drag the two handles on the drawing, or type the four numbers.
//   Steps   jumps instead of gliding: how many, and where each jump happens (start, end, both, none).
//   Spring  a physical spring: stiffness, damping and mass, with named presets. The settle time and damping ratio are
//           shown, because they are what a developer asks for.
//   Token   one of the motion token set's easing curves, so the handoff names the token.
//
// ACCESSIBILITY. Dragging is a shortcut, never the only way: every number has its own labelled slider and number box,
// which work from the keyboard. The drawing is decoration (aria-hidden); the numbers are the value.
//
// Every change is a new `EasingRef` passed to `onChange`; the parent runs the whole spec through the gate
// (`parseMotionSpec`), so a value outside the limits can never reach the stage or an export.
import { useId, useRef, useState, type PointerEvent } from "react";
import { MAX_BEZIER_Y, MIN_BEZIER_Y, type BezierPoints } from "@/lib/design-tokens";
import {
  EASING_PRESETS,
  MAX_STEPS,
  SPRING_LIMITS,
  SPRING_PRESETS,
  STEP_POSITIONS,
  curvePoints,
  dampingRatio,
  round,
  springSettleMs,
  type Easing,
  type StepPosition,
} from "@/lib/easing";
import type { EasingRef } from "@/lib/motion-spec";

const SIZE = 200; // the drawing's box, in SVG units
const PAD = 50; // room above and below for curves that overshoot (y from -0.5 to 1.5 fits; further is clamped at the edge)

const STEP_WORDS: Record<StepPosition, string> = {
  end: "Jump at the end of each step",
  start: "Jump at the start of each step",
  both: "Jump at both ends",
  none: "No jump at the ends",
};

type Kind = "bezier" | "steps" | "spring" | "token";

export default function EasingEditor({
  value,
  onChange,
  curveTokens,
  label,
}: {
  value: EasingRef;
  onChange: (next: EasingRef) => void;
  /** The easing curve tokens that resolve, by name (empty when the set has none). */
  curveTokens: ReadonlyMap<string, BezierPoints>;
  /** What this easing is for, used in every control's accessible name ("Easing of track 2"). */
  label: string;
}) {
  const id = useId();
  const kind: Kind = "token" in value ? "token" : value.kind;
  // The curve the drawing shows: a token's curve, or the easing itself.
  const shown: Easing | null = "token" in value ? (curveTokens.has(value.token) ? { kind: "bezier", points: curveTokens.get(value.token) as BezierPoints } : null) : value;

  function switchKind(next: Kind) {
    if (next === kind) return;
    // Each kind starts from a sensible default; a token starts from the first curve token.
    if (next === "bezier") onChange({ kind: "bezier", points: [0.2, 0, 0, 1] });
    else if (next === "steps") onChange({ kind: "steps", count: 4, position: "end" });
    else if (next === "spring") onChange({ kind: "spring", stiffness: 300, damping: 20, mass: 1 });
    else {
      const first = [...curveTokens.keys()][0];
      if (first !== undefined) onChange({ token: first });
    }
  }

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <div className="grid grid-cols-1 gap-1">
        <label htmlFor={`${id}-kind`}>{label}: kind</label>
        <select id={`${id}-kind`} value={kind} onChange={(e) => switchKind(e.target.value as Kind)}>
          <option value="bezier">Curve (cubic-bezier)</option>
          <option value="steps">Steps</option>
          <option value="spring">Spring</option>
          {curveTokens.size > 0 ? <option value="token">Easing token</option> : null}
        </select>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-start">
        {shown !== null ? (
          <CurveDrawing easing={shown} onDrag={shown.kind === "bezier" && kind === "bezier" ? (points) => onChange({ kind: "bezier", points }) : null} />
        ) : (
          <p className="m-0 text-muted">That token has no value.</p>
        )}
        <div className="grid min-w-0 grid-cols-1 gap-3">
          {"token" in value ? (
            <div className="grid grid-cols-1 gap-1">
              <label htmlFor={`${id}-token`}>{label}: token</label>
              <select id={`${id}-token`} value={value.token} onChange={(e) => onChange({ token: e.target.value })}>
                {curveTokens.has(value.token) ? null : <option value={value.token}>{value.token} (missing)</option>}
                {[...curveTokens.keys()].map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
          ) : value.kind === "bezier" ? (
            <BezierFields points={value.points} label={label} onChange={(points) => onChange({ kind: "bezier", points })} />
          ) : value.kind === "steps" ? (
            <StepsFields easing={value} label={label} onChange={onChange} />
          ) : (
            <SpringFields easing={value} label={label} onChange={onChange} />
          )}
        </div>
      </div>
    </div>
  );
}

// ---------- The drawing, with draggable handles for a curve ----------

function CurveDrawing({ easing, onDrag }: { easing: Easing; onDrag: ((points: BezierPoints) => void) | null }) {
  const svg = useRef<SVGSVGElement>(null);
  // Which handle is being dragged (state, not a ref: the React compiler forbids refs reached from render-time callbacks).
  const [dragging, setDragging] = useState<0 | 1 | null>(null);
  const span = SIZE - 2 * PAD;
  const toX = (x: number) => PAD + x * span;
  const toY = (y: number) => PAD + (1 - y) * span;

  // From a pointer position to curve numbers, kept inside the limits (x 0 to 1, y within the token rules).
  function fromPointer(event: PointerEvent): [number, number] {
    const box = (svg.current as SVGSVGElement).getBoundingClientRect();
    const sx = ((event.clientX - box.left) / box.width) * SIZE;
    const sy = ((event.clientY - box.top) / box.height) * SIZE;
    const x = Math.min(1, Math.max(0, (sx - PAD) / span));
    const y = Math.min(MAX_BEZIER_Y, Math.max(MIN_BEZIER_Y, 1 - (sy - PAD) / span));
    return [round(x, 2), round(y, 2)];
  }

  // Grabbing a handle: remember which, and keep receiving the pointer even when it leaves the drawing.
  function startDrag(handle: 0 | 1, event: PointerEvent) {
    setDragging(handle);
    (event.target as Element).setPointerCapture(event.pointerId);
  }
  const stopDrag = () => {
    setDragging(null);
  };

  function move(event: PointerEvent) {
    if (dragging === null || onDrag === null || easing.kind !== "bezier") return;
    const [x, y] = fromPointer(event);
    const [x1, y1, x2, y2] = easing.points;
    onDrag(dragging === 0 ? [x, y, x2, y2] : [x1, y1, x, y]);
  }

  const handles = easing.kind === "bezier" && onDrag !== null ? easing.points : null;
  return (
    <svg
      ref={svg}
      aria-hidden="true"
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      className="h-48 w-48 shrink-0 touch-none justify-self-center border border-line bg-page"
      onPointerMove={move}
      onPointerUp={stopDrag}
      onPointerCancel={stopDrag}
    >
      {/* The 0 and 1 lines, so overshoot is visible. */}
      <line x1={PAD} y1={toY(0)} x2={SIZE - PAD} y2={toY(0)} stroke="currentColor" strokeOpacity="0.35" strokeDasharray="4 4" />
      <line x1={PAD} y1={toY(1)} x2={SIZE - PAD} y2={toY(1)} stroke="currentColor" strokeOpacity="0.35" strokeDasharray="4 4" />
      <polyline points={curvePoints(easing, SIZE, PAD)} fill="none" stroke="currentColor" strokeWidth="3" />
      {handles !== null
        ? ([0, 1] as const).map((i) => {
            const hx = toX(handles[i * 2]);
            const hy = Math.min(SIZE - 6, Math.max(6, toY(handles[i * 2 + 1])));
            return (
              <g key={i}>
                <line x1={toX(i)} y1={toY(i)} x2={hx} y2={hy} stroke="currentColor" strokeWidth="1.5" />
                <circle
                  cx={hx}
                  cy={hy}
                  r="9"
                  className="cursor-grab fill-page"
                  stroke="currentColor"
                  strokeWidth="3"
                  onPointerDown={(event) => startDrag(i, event)}
                />
              </g>
            );
          })
        : null}
    </svg>
  );
}

// ---------- Number fields ----------

// A labelled slider plus a number box for one number. The box takes exact values the slider can't reach easily.
export function NumberField({
  label,
  value,
  min,
  max,
  step,
  onChange,
  unit = "",
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (n: number) => void;
  unit?: string;
}) {
  const id = useId();
  const set = (raw: string) => {
    const n = Number(raw);
    if (raw.trim() !== "" && Number.isFinite(n)) onChange(Math.min(max, Math.max(min, n)));
  };
  return (
    <div className="grid grid-cols-1 gap-1">
      <label htmlFor={`${id}-n`}>
        {label}
        {unit !== "" ? ` (${unit})` : ""}
      </label>
      <div className="flex min-w-0 items-center gap-2">
        <input type="range" aria-label={`${label}: slider`} className="min-w-0 flex-1" min={min} max={max} step={step} value={value} onChange={(e) => set(e.target.value)} />
        <input id={`${id}-n`} type="number" className="w-24 shrink-0" min={min} max={max} step={step} value={value} onChange={(e) => set(e.target.value)} />
      </div>
    </div>
  );
}

function BezierFields({ points, label, onChange }: { points: BezierPoints; label: string; onChange: (p: BezierPoints) => void }) {
  const id = useId();
  const preset = EASING_PRESETS.find((p) => p.points.every((n, i) => n === points[i]));
  const set = (i: number, n: number) => onChange(points.map((old, j) => (j === i ? n : old)) as unknown as BezierPoints);
  return (
    <>
      <div className="grid grid-cols-1 gap-1">
        <label htmlFor={`${id}-preset`}>{label}: named curve</label>
        <select
          id={`${id}-preset`}
          value={preset?.id ?? ""}
          onChange={(e) => {
            const next = EASING_PRESETS.find((p) => p.id === e.target.value);
            if (next) onChange(next.points);
          }}
        >
          <option value="">Custom</option>
          {EASING_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </div>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <NumberField label={`${label}: first handle x`} value={points[0]} min={0} max={1} step={0.01} onChange={(n) => set(0, n)} />
        <NumberField label={`${label}: first handle y`} value={points[1]} min={MIN_BEZIER_Y} max={MAX_BEZIER_Y} step={0.01} onChange={(n) => set(1, n)} />
        <NumberField label={`${label}: second handle x`} value={points[2]} min={0} max={1} step={0.01} onChange={(n) => set(2, n)} />
        <NumberField label={`${label}: second handle y`} value={points[3]} min={MIN_BEZIER_Y} max={MAX_BEZIER_Y} step={0.01} onChange={(n) => set(3, n)} />
      </div>
      <p className="m-0 font-mono text-sm">cubic-bezier({points.join(", ")})</p>
    </>
  );
}

function StepsFields({ easing, label, onChange }: { easing: Extract<Easing, { kind: "steps" }>; label: string; onChange: (e: Easing) => void }) {
  const id = useId();
  // "none" needs at least two steps (CSS's own rule), so the slider's minimum follows the position.
  const min = easing.position === "none" ? 2 : 1;
  return (
    <>
      <NumberField label={`${label}: steps`} value={easing.count} min={min} max={MAX_STEPS} step={1} onChange={(count) => onChange({ ...easing, count: Math.round(count) })} />
      <div className="grid grid-cols-1 gap-1">
        <label htmlFor={`${id}-pos`}>{label}: where the jumps happen</label>
        <select
          id={`${id}-pos`}
          value={easing.position}
          onChange={(e) => {
            const position = e.target.value as StepPosition;
            onChange({ ...easing, position, count: position === "none" ? Math.max(2, easing.count) : easing.count });
          }}
        >
          {STEP_POSITIONS.map((p) => (
            <option key={p} value={p}>
              {STEP_WORDS[p]}
            </option>
          ))}
        </select>
      </div>
    </>
  );
}

function SpringFields({ easing, label, onChange }: { easing: Extract<Easing, { kind: "spring" }>; label: string; onChange: (e: Easing) => void }) {
  const id = useId();
  const preset = SPRING_PRESETS.find((p) => p.stiffness === easing.stiffness && p.damping === easing.damping && p.mass === easing.mass);
  const zeta = dampingRatio(easing.stiffness, easing.damping, easing.mass);
  const L = SPRING_LIMITS;
  return (
    <>
      <div className="grid grid-cols-1 gap-1">
        <label htmlFor={`${id}-preset`}>{label}: named spring</label>
        <select
          id={`${id}-preset`}
          value={preset?.id ?? ""}
          onChange={(e) => {
            const next = SPRING_PRESETS.find((p) => p.id === e.target.value);
            if (next) onChange({ kind: "spring", stiffness: next.stiffness, damping: next.damping, mass: next.mass });
          }}
        >
          <option value="">Custom</option>
          {SPRING_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </div>
      <NumberField label={`${label}: stiffness`} value={easing.stiffness} min={L.stiffness.min} max={L.stiffness.max} step={1} onChange={(stiffness) => onChange({ ...easing, stiffness })} />
      <NumberField label={`${label}: damping`} value={easing.damping} min={L.damping.min} max={L.damping.max} step={0.5} onChange={(damping) => onChange({ ...easing, damping })} />
      <NumberField label={`${label}: mass`} value={easing.mass} min={L.mass.min} max={L.mass.max} step={0.1} onChange={(mass) => onChange({ ...easing, mass })} />
      <p className="m-0 text-sm">
        Settles in about {springSettleMs(easing.stiffness, easing.damping, easing.mass)} ms. Damping ratio {round(zeta, 2)}
        {zeta < 1 ? " (bounces)" : zeta === 1 ? " (no bounce, quickest)" : " (no bounce, slow to settle)"}. The spring is fitted to the track&apos;s
        duration, so for true-to-life physics set the duration close to the settle time.
      </p>
    </>
  );
}
