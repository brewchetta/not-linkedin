"use client";

// One TRACK of an animation in the motion tools: which property it animates, its keyframes (when, and to what value),
// and its timing (duration, delay, easing, how many plays, direction, fill). Every knob of a CSS animation is here, plus
// per-keyframe easing, so a designer can shape motion as finely as a developer can code it.
//
// Each control builds a whole new `Track` and passes it up; the parent runs the whole spec through the gate
// (`parseMotionSpec`) before anything is drawn or exported. Values come from sliders and number boxes clamped to the
// property's range, token pickers that only list tokens that resolve, and a colour picker (always `#rrggbb`), so an
// out-of-range value can't be typed in the first place.
import { useId } from "react";
import { MAX_DELAY_MS, MAX_DURATION_MS, MAX_ITERATIONS, MAX_KEYFRAMES, MAX_TOKEN_FACTOR, PROPERTIES, blankTrack, propertyById, type Direction, type EasingRef, type Fill, type Keyframe, type KeyframeValue, type PropertyInfo, type TimeRef, type Track } from "@/lib/motion-spec";
import type { MotionTokenValues } from "@/lib/motion-tokens";
import EasingEditor, { NumberField } from "./EasingEditor";

const DIRECTION_WORDS: Record<Direction, string> = {
  normal: "Forwards",
  reverse: "Backwards",
  alternate: "Forwards, then back (alternate)",
  "alternate-reverse": "Backwards, then forwards",
};
const FILL_WORDS: Record<Fill, string> = {
  none: "None: snaps back after, starts at rest",
  forwards: "Forwards: keeps the end value",
  backwards: "Backwards: shows the start during the delay",
  both: "Both (usual for entrances)",
};

// The sliders' everyday range for a property; the number box beside each still takes the property's full range.
function sliderRange(p: PropertyInfo): { min: number; max: number } {
  if (p.group === "move") return { min: -600, max: 600 };
  if (p.group === "rotate") return { min: -360, max: 360 };
  if (p.id === "blur") return { min: 0, max: 40 };
  if (p.id === "radius") return { min: 0, max: 100 };
  return { min: p.min, max: p.max };
}

export default function MotionTrackEditor({
  track,
  index,
  count,
  tokens,
  onChange,
  onRemove,
  onMove,
}: {
  track: Track;
  index: number;
  count: number;
  tokens: MotionTokenValues;
  onChange: (next: Track) => void;
  onRemove: () => void;
  onMove: (by: -1 | 1) => void;
}) {
  const id = useId();
  const property = propertyById(track.property) as PropertyInfo;
  const name = `Track ${index + 1}`;
  const set = (patch: Partial<Track>) => onChange({ ...track, ...patch });
  const setFrame = (i: number, patch: Partial<Keyframe>) => set({ keyframes: track.keyframes.map((f, j) => (j === i ? { ...f, ...patch } : f)) });

  // A new keyframe halfway between a keyframe and the next, with the first one's value (so nothing jumps).
  function addKeyframeAfter(i: number) {
    const a = track.keyframes[i];
    const b = track.keyframes[i + 1];
    const offset = Math.round(((a.offset + b.offset) / 2) * 1000) / 1000;
    if (offset <= a.offset || offset >= b.offset) return; // too close together to split
    set({ keyframes: [...track.keyframes.slice(0, i + 1), { offset, value: a.value }, ...track.keyframes.slice(i + 1)] });
  }

  // Changing the property starts its keyframes afresh (a colour can't become an angle) but keeps the timing.
  function changeProperty(next: string) {
    const fresh = blankTrack(next);
    onChange({ ...track, property: next, keyframes: fresh.keyframes });
  }

  return (
    <section className="grid grid-cols-[minmax(0,1fr)] gap-4 border border-line bg-page p-4" aria-labelledby={`${id}-h`}>
      <div className="flex flex-col items-center gap-2 sm:flex-row sm:flex-wrap sm:justify-between">
        <h4 id={`${id}-h`} className="m-0">
          {name}: {property.label}
        </h4>
        <div className="flex flex-wrap justify-center gap-2">
          <button type="button" className="btn-quiet" disabled={index === 0} onClick={() => onMove(-1)} aria-label={`Move ${name} up`}>
            Up
          </button>
          <button type="button" className="btn-quiet" disabled={index === count - 1} onClick={() => onMove(1)} aria-label={`Move ${name} down`}>
            Down
          </button>
          <button type="button" className="btn-quiet" onClick={onRemove} aria-label={`Remove ${name}`}>
            Remove
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-1">
        <label htmlFor={`${id}-prop`}>{name}: property</label>
        <select id={`${id}-prop`} value={track.property} onChange={(e) => changeProperty(e.target.value)}>
          {PROPERTIES.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        <p className="m-0 text-sm text-muted">Later tracks win over earlier ones on the same property while they play, as in CSS.</p>
      </div>

      {/* ---------- Timing ---------- */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <TimeField label={`${name}: duration`} value={track.duration} max={MAX_DURATION_MS} tokens={tokens} onChange={(duration) => set({ duration })} />
        <TimeField label={`${name}: delay`} value={track.delay} max={MAX_DELAY_MS} tokens={tokens} onChange={(delay) => set({ delay })} />
        <div className="grid grid-cols-1 gap-2">
          <NumberField
            label={`${name}: plays`}
            value={track.iterations === "infinite" ? 1 : track.iterations}
            min={1}
            max={MAX_ITERATIONS}
            step={1}
            onChange={(n) => set({ iterations: Math.round(n) })}
          />
          <label className="flex items-center gap-2 font-normal">
            <input type="checkbox" checked={track.iterations === "infinite"} onChange={(e) => set({ iterations: e.target.checked ? "infinite" : 1 })} />
            Loop forever
          </label>
        </div>
        <div className="grid grid-cols-1 gap-3">
          <div className="grid grid-cols-1 gap-1">
            <label htmlFor={`${id}-dir`}>{name}: direction</label>
            <select id={`${id}-dir`} value={track.direction} onChange={(e) => set({ direction: e.target.value as Direction })}>
              {(Object.keys(DIRECTION_WORDS) as Direction[]).map((d) => (
                <option key={d} value={d}>
                  {DIRECTION_WORDS[d]}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-1 gap-1">
            <label htmlFor={`${id}-fill`}>{name}: fill</label>
            <select id={`${id}-fill`} value={track.fill} onChange={(e) => set({ fill: e.target.value as Fill })}>
              {(Object.keys(FILL_WORDS) as Fill[]).map((f) => (
                <option key={f} value={f}>
                  {FILL_WORDS[f]}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      <EasingEditor label={`${name}: easing`} value={track.easing} curveTokens={tokens.curves} onChange={(easing) => set({ easing })} />

      {/* ---------- Keyframes ---------- */}
      <fieldset className="min-w-0">
        <legend>{name}: keyframes</legend>
        <ol className="m-0 grid list-none grid-cols-[minmax(0,1fr)] gap-3 p-0">
          {track.keyframes.map((frame, i) => {
            const last = i === track.keyframes.length - 1;
            const frameName = `${name}, keyframe ${i + 1}`;
            return (
              <li key={i} className="grid grid-cols-[minmax(0,1fr)] gap-3 border-l-4 border-line pl-3">
                {i === 0 || last ? (
                  <p className="m-0 font-bold">
                    Keyframe {i + 1} at {i === 0 ? "0%" : "100%"} {i === 0 ? "(start)" : "(end)"}
                  </p>
                ) : (
                  <NumberField
                    label={`${frameName}: when, % of the duration`}
                    value={Math.round(frame.offset * 1000) / 10}
                    min={Math.round(track.keyframes[i - 1].offset * 1000) / 10 + 0.1}
                    max={Math.round(track.keyframes[i + 1].offset * 1000) / 10 - 0.1}
                    step={0.1}
                    onChange={(pct) => setFrame(i, { offset: Math.round(pct * 10) / 1000 })}
                  />
                )}
                <ValueField label={`${frameName}: value`} property={property} value={frame.value} tokens={tokens} onChange={(value) => setFrame(i, { value })} />
                {!last ? (
                  <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
                    <label className="flex items-center gap-2 font-normal">
                      <input
                        type="checkbox"
                        checked={frame.easing !== undefined}
                        onChange={(e) => {
                          if (e.target.checked) setFrame(i, { easing: track.easing });
                          else set({ keyframes: track.keyframes.map((f, j) => (j === i ? { offset: f.offset, value: f.value } : f)) });
                        }}
                      />
                      Own easing to the next keyframe
                    </label>
                    {frame.easing !== undefined ? (
                      <EasingEditor label={`${frameName}: easing`} value={frame.easing} curveTokens={tokens.curves} onChange={(easing: EasingRef) => setFrame(i, { easing })} />
                    ) : null}
                  </div>
                ) : null}
                <div className="flex flex-wrap justify-center gap-2 sm:justify-start">
                  {!last && track.keyframes.length < MAX_KEYFRAMES ? (
                    <button type="button" className="btn-secondary" onClick={() => addKeyframeAfter(i)}>
                      Add a keyframe after this one
                    </button>
                  ) : null}
                  {i > 0 && !last ? (
                    <button type="button" className="btn-quiet" onClick={() => set({ keyframes: track.keyframes.filter((_, j) => j !== i) })}>
                      Remove keyframe {i + 1}
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      </fieldset>
    </section>
  );
}

// A duration or delay: milliseconds, or a duration token.
function TimeField({ label, value, max, tokens, onChange }: { label: string; value: TimeRef; max: number; tokens: MotionTokenValues; onChange: (v: TimeRef) => void }) {
  const id = useId();
  const usesToken = typeof value !== "number";
  return (
    <div className="grid grid-cols-1 gap-2">
      <div className="grid grid-cols-1 gap-1">
        <label htmlFor={`${id}-src`}>{label}: from</label>
        <select
          id={`${id}-src`}
          value={usesToken ? value.token : ""}
          onChange={(e) => onChange(e.target.value === "" ? (usesToken ? (tokens.durations.get(value.token) ?? 0) : value) : { token: e.target.value })}
        >
          <option value="">A number of milliseconds</option>
          {usesToken && !tokens.durations.has(value.token) ? <option value={value.token}>{value.token} (missing)</option> : null}
          {[...tokens.durations].map(([name, ms]) => (
            <option key={name} value={name}>
              Token {name} ({ms} ms)
            </option>
          ))}
        </select>
      </div>
      {typeof value === "number" ? <NumberField label={label} unit="ms" value={value} min={0} max={max} step={10} onChange={(n) => onChange(Math.round(n))} /> : null}
    </div>
  );
}

// A keyframe's value: a colour picker for colours; otherwise a number, or a token times a factor.
function ValueField({ label, property, value, tokens, onChange }: { label: string; property: PropertyInfo; value: KeyframeValue; tokens: MotionTokenValues; onChange: (v: KeyframeValue) => void }) {
  const id = useId();
  if (property.kind === "color") {
    const hex = typeof value === "object" && "color" in value ? value.color : "#000000";
    return (
      <div className="flex items-center gap-3">
        <label htmlFor={`${id}-c`}>{label}</label>
        <input id={`${id}-c`} type="color" className="h-11 w-14 shrink-0 p-0" value={hex} onChange={(e) => onChange({ color: e.target.value.toLowerCase() })} />
        <code>{hex}</code>
      </div>
    );
  }
  const pool = property.tokens === "distances" ? tokens.distances : property.tokens === "numbers" ? tokens.numbers : null;
  const token = typeof value === "object" && "token" in value ? value : null;
  const range = sliderRange(property);
  return (
    <div className="grid grid-cols-1 gap-2">
      {pool !== null && pool.size > 0 ? (
        <div className="grid grid-cols-1 gap-1">
          <label htmlFor={`${id}-src`}>{label}: from</label>
          <select
            id={`${id}-src`}
            value={token?.token ?? ""}
            onChange={(e) => {
              if (e.target.value === "") onChange(token !== null ? Math.min(property.max, Math.max(property.min, (pool.get(token.token) ?? property.rest) * token.factor)) : property.rest);
              else onChange({ token: e.target.value, factor: token?.factor ?? 1 });
            }}
          >
            <option value="">A number</option>
            {token !== null && !pool.has(token.token) ? <option value={token.token}>{token.token} (missing)</option> : null}
            {[...pool].map(([name, n]) => (
              <option key={name} value={name}>
                Token {name} ({n}
                {property.unit})
              </option>
            ))}
          </select>
        </div>
      ) : null}
      {token !== null ? (
        <NumberField
          label={`${label}: multiply the token by`}
          value={token.factor}
          min={-MAX_TOKEN_FACTOR}
          max={MAX_TOKEN_FACTOR}
          step={0.05}
          onChange={(factor) => onChange({ token: token.token, factor })}
        />
      ) : (
        <NumberFieldWide
          label={label}
          unit={property.unit === "" ? "" : property.unit}
          value={value as number}
          slider={range}
          min={property.min}
          max={property.max}
          step={property.step}
          onChange={onChange}
        />
      )}
    </div>
  );
}

// Like NumberField, but the slider covers an everyday range while the box accepts the property's whole range.
function NumberFieldWide({ label, unit, value, slider, min, max, step, onChange }: { label: string; unit: string; value: number; slider: { min: number; max: number }; min: number; max: number; step: number; onChange: (n: number) => void }) {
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
        <input type="range" aria-label={`${label}: slider`} className="min-w-0 flex-1" min={slider.min} max={slider.max} step={step} value={Math.min(slider.max, Math.max(slider.min, value))} onChange={(e) => set(e.target.value)} />
        <input id={`${id}-n`} type="number" className="w-24 shrink-0" min={min} max={max} step={step} value={value} onChange={(e) => set(e.target.value)} />
      </div>
    </div>
  );
}
