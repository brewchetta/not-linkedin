"use client";

// The interactive part of the motion tools (see /resources/motion-tools).
//
// WHY A CLIENT COMPONENT. Everything here reacts to dragging and typing: change a curve and the stage, the safety
// checks and the exported code must all update at once. There is no server and no outside API: the rules are pure code
// in `src/lib/` (motion-spec.ts, easing.ts, motion-safety.ts, the exporters; all unit tested) and this file only holds
// the state and draws it. Nothing is saved: reloading the page starts again from the presets.
//
// THE FLOW. Two things can be designed: an AD (six layers, each with its own animation, see motion-ad.ts) or one of
// eight MICROINTERACTIONS (motion-library.ts). Either way the thing being edited is a `MotionSpec`, and EVERY change
// to it goes through the gate (`parseMotionSpec`) in `updateSpec`: a change the gate refuses is not applied, and the
// reason is shown in words. Specs name motion TOKENS (durations, curves, distances), which live in an ordinary design
// token set edited with the design tools' own rows; `resolveSpec` turns the tokens into numbers for the breakpoint
// being previewed, and the stage, the safety checks and the exports all read that.
import { useEffect, useMemo, useState, useSyncExternalStore, type ChangeEvent } from "react";
import { STARTER_KIT, type SavedKit } from "@/lib/brand-kit-store";
import { fontStacks, previewColors } from "@/lib/brand-preview";
import { AD_FORMATS, type AdFormatId } from "@/lib/ad-formats";
import { editToken } from "@/lib/design-tokens-edit";
import { EXPORT_FORMATS, exportAs, type ExportFormat } from "@/lib/design-tokens-export";
import { isValidName, type TokenErrorCode, type TokenSet } from "@/lib/design-tokens";
import { AD_LAYERS, DEFAULT_AD_ENTRANCES, defaultAdTimeline, layerSpec, type AdLayerId, type AdTimeline } from "@/lib/motion-ad";
import { exportAd } from "@/lib/motion-ad-export";
import { MOTION_EXPORT_FORMATS, motionFilename, slugOf, toCss, toJsonSpec, type MotionExportFormat } from "@/lib/motion-export";
import { toGsap, toWaapi } from "@/lib/motion-export-js";
import { toCompose, toSwiftUI } from "@/lib/motion-export-native";
import { AD_ENTRANCES, MICROINTERACTIONS } from "@/lib/motion-library";
import { safetyMessage, safetyFlags, type SafetyFlag } from "@/lib/motion-safety";
import {
  BREAKPOINTS,
  BREAKPOINT_DISTANCE_FACTOR,
  BREAKPOINT_DURATION_FACTOR,
  MAX_SPEC_NAME_LENGTH,
  MAX_TRACKS,
  PROPERTIES,
  REDUCED_STRATEGIES,
  TRIGGERS,
  blankTrack,
  parseMotionSpec,
  reducedSpec,
  resolveSpec,
  specErrorMessage,
  type BreakpointId,
  type MotionSpec,
  type ReducedStrategy,
  type ResolvedSpec,
  type TriggerId,
} from "@/lib/motion-spec";
import { MOTION_SAMPLE, motionTokenValues, type MotionTokenValues } from "@/lib/motion-tokens";
import DesignTokenRows from "./DesignTokenRows";
import { NumberField } from "./EasingEditor";
import MotionPlayer, { type StageView } from "./MotionStage";
import MotionTrackEditor from "./MotionTrackEditor";
import { useKitFonts } from "./useKitFonts";

// A card for each section, like the design tools. (Tailwind only sees complete class strings.)
const SECTION = "card p-6 sm:p-8 [&>h2:first-child]:mt-0";
const AD_TEXT_LIMITS = { headline: 80, body: 120, button: 24, logo: 24 } as const;
/** The largest picture the ad preview takes (it never leaves the browser, but a huge file would make the page slow). */
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

type Mode = "ad" | "micro";
type Resolved = { ok: true; spec: ResolvedSpec } | { ok: false; message: string };

// Resolves for the stage: the reduced-motion version when previewing it, at the chosen breakpoint. A missing token is
// put into words (its name is a kebab-case token name, safe to show).
function resolveFor(spec: MotionSpec, tokens: MotionTokenValues, breakpoint: BreakpointId, reduced: boolean): Resolved {
  const result = resolveSpec(reduced ? reducedSpec(spec) : spec, tokens, breakpoint);
  if (result.ok) return result;
  const p = result.problem;
  return {
    ok: false,
    message:
      p.code === "missing-token"
        ? `Track ${p.track + 1} uses the token ${p.token}, which the token set doesn't have (or has no value for).`
        : `Track ${p.track + 1}: the token ${p.token}, times its factor, is outside the property's range.`,
  };
}

// `prefers-reduced-motion` as an external store for useSyncExternalStore (read during render, no effect needed).
const REDUCE_QUERY = "(prefers-reduced-motion: reduce)";
function subscribeReducedMotion(onChange: () => void) {
  const query = window.matchMedia(REDUCE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
const readReducedMotion = () => window.matchMedia(REDUCE_QUERY).matches;

const LEVEL_WORDS: Record<SafetyFlag["level"], string> = { danger: "Danger", warning: "Warning", info: "Note" };

export default function MotionTools({ savedKits }: { savedKits: SavedKit[] }) {
  // ---------- state ----------
  const [mode, setMode] = useState<Mode>("ad");
  const [tokenSet, setTokenSet] = useState<TokenSet>(MOTION_SAMPLE);
  const [tokenLoad, setTokenLoad] = useState(0);
  const [tokenFilter, setTokenFilter] = useState("");
  const [tokenFormat, setTokenFormat] = useState<ExportFormat>("css");
  const [microId, setMicroId] = useState(MICROINTERACTIONS[0].id);
  const [microSpecs, setMicroSpecs] = useState<Record<string, MotionSpec>>(() => Object.fromEntries(MICROINTERACTIONS.map((m) => [m.id, m.spec])));
  const [ad, setAd] = useState<AdTimeline>(() => defaultAdTimeline("square"));
  const [entrances, setEntrances] = useState(DEFAULT_AD_ENTRANCES);
  const [layer, setLayer] = useState<AdLayerId>("headline");
  const [adText, setAdText] = useState({ headline: "Fresh bread, baked before you wake", body: "Order by 9 pm, collect from 7 am.", button: "Order now", logo: "Crumb & Co." });
  const [kitSource, setKitSource] = useState(savedKits.length > 0 ? `saved:${savedKits[0].id}` : "starter");
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState("");
  const [stagger, setStagger] = useState({ first: 0, gap: 200 });
  const [breakpoint, setBreakpoint] = useState<BreakpointId>("desktop");
  // The person's motion setting, read from the browser and kept up to date if they change it. `null` on the server,
  // which can't know. With reduced motion on, the stage starts on the reduced version and doesn't play until asked.
  const prefersReduced = useSyncExternalStore(subscribeReducedMotion, readReducedMotion, () => null);
  // The person's own choice of preview; until they choose, it follows their setting.
  const [reducedChoice, setReducedPreview] = useState<boolean | null>(null);
  const reducedPreview = reducedChoice ?? prefersReduced ?? false;
  const [format, setFormat] = useState<MotionExportFormat>("css");
  const [scope, setScope] = useState<"ad" | "one">("ad");
  const [className, setClassName] = useState("");
  const [exportStatus, setExportStatus] = useState("");
  const [specError, setSpecError] = useState<string | null>(null);
  const [newProperty, setNewProperty] = useState("opacity");

  // A picture the person chose lives at a blob: address; free it when it is replaced or the page closes.
  useEffect(() => () => (photoUrl !== null ? URL.revokeObjectURL(photoUrl) : undefined), [photoUrl]);

  // ---------- derived ----------
  const tokens = useMemo(() => motionTokenValues(tokenSet, "base"), [tokenSet]);
  const spec = mode === "micro" ? microSpecs[microId] : ad.layers[layer];
  const micro = MICROINTERACTIONS.find((m) => m.id === microId) as (typeof MICROINTERACTIONS)[number];
  const kit = kitSource === "starter" ? STARTER_KIT : (savedKits.find((k) => `saved:${k.id}` === kitSource)?.kit ?? STARTER_KIT);
  useKitFonts(kit.fonts, `${adText.headline} ${adText.body} ${adText.button} ${adText.logo}`);

  const current = useMemo(() => resolveFor(spec, tokens, breakpoint, reducedPreview), [spec, tokens, breakpoint, reducedPreview]);
  const adResolved = useMemo(() => {
    const results = AD_LAYERS.map((l) => ({ layer: l, result: resolveFor(ad.layers[l.id], tokens, breakpoint, reducedPreview) }));
    const failed = results.find((r) => !r.result.ok);
    if (failed !== undefined && !failed.result.ok) return { ok: false as const, message: `${failed.layer.label}: ${failed.result.message}` };
    const layers = Object.fromEntries(results.map((r) => [r.layer.id, (r.result as { ok: true; spec: ResolvedSpec }).spec]));
    return { ok: true as const, layers: layers as Record<AdLayerId, ResolvedSpec> };
  }, [ad, tokens, breakpoint, reducedPreview]);

  // Safety checks on the FULL animation (not the reduced preview): that is what most people will see.
  const flags = useMemo(() => {
    const check = (s: MotionSpec) => {
      const r = resolveSpec(s, tokens, breakpoint);
      return r.ok ? safetyFlags(s, r.spec) : [];
    };
    if (mode === "micro") return [{ label: micro.label, flags: check(spec) }];
    return AD_LAYERS.map((l) => ({ label: l.label, flags: check(ad.layers[l.id]) })).filter((g) => g.flags.length > 0);
  }, [mode, micro.label, spec, ad, tokens, breakpoint]);

  const exportClass = className.trim() === "" ? slugOf(spec.name) : className.trim();
  const classOk = isValidName(exportClass);
  const exportText = useMemo(() => {
    if (!classOk) return "";
    try {
      if (mode === "ad" && scope === "ad") return exportAd(ad, tokens, format);
      const one = { css: toCss, json: toJsonSpec, waapi: toWaapi, gsap: toGsap } as const;
      if (format === "swiftui") return toSwiftUI(spec, tokens);
      if (format === "compose") return toCompose(spec, tokens);
      return one[format](spec, tokens, exportClass);
    } catch {
      // A spec that names a missing token can't be exported; the stage already says why.
      return "";
    }
  }, [classOk, mode, scope, ad, tokens, format, spec, exportClass]);
  const exportName = motionFilename(mode === "ad" && scope === "ad" ? `ad-${ad.format}` : spec.name, format);

  // ---------- editing ----------
  // The ONE way a spec changes: through the gate. A refused change is not applied; the reason is shown.
  function updateSpec(next: MotionSpec) {
    const result = parseMotionSpec(next);
    if (!result.ok) {
      const where = result.track !== undefined ? `Track ${result.track + 1}: ` : "";
      setSpecError(`${where}${specErrorMessage(result.error)}`);
      return;
    }
    setSpecError(null);
    if (mode === "micro") setMicroSpecs((all) => ({ ...all, [microId]: result.spec }));
    else setAd((a) => ({ ...a, layers: { ...a.layers, [layer]: result.spec } }));
  }

  function setLayerEntrance(id: AdLayerId, entrance: string, start: number) {
    setEntrances((e) => ({ ...e, [id]: { entrance, start } }));
    setAd((a) => ({ ...a, layers: { ...a.layers, [id]: layerSpec(id, entrance, start) } }));
  }

  // Staggers every animated layer: each starts `gap` ms after the one before, in layer order, by shifting its tracks'
  // delays (keeping their spacing inside the layer). Token delays are turned into numbers first.
  function applyStagger() {
    let n = 0;
    setAd((a) => {
      const layers = { ...a.layers };
      for (const l of AD_LAYERS) {
        const s = layers[l.id];
        if (s.tracks.length === 0) continue;
        const delays = s.tracks.map((t) => (typeof t.delay === "number" ? t.delay : (tokens.durations.get(t.delay.token) ?? 0)));
        const earliest = Math.min(...delays);
        const start = stagger.first + n * stagger.gap;
        n += 1;
        layers[l.id] = { ...s, tracks: s.tracks.map((t, i) => ({ ...t, delay: Math.min(10_000, Math.max(0, start + delays[i] - earliest)) })) };
      }
      return { ...a, layers };
    });
  }

  function onTokenEdit(tokenName: string, value: string | null): TokenErrorCode | null {
    const result = editToken(tokenSet, tokenName, "base", value);
    if (!result.ok) return result.error;
    setTokenSet(result.set);
    return null;
  }

  function choosePhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/") || file.size > MAX_PHOTO_BYTES) {
      setPhotoError("Choose a picture file of 10 MB or less.");
      return;
    }
    setPhotoError("");
    setPhotoUrl(URL.createObjectURL(file));
  }

  // ---------- exporting ----------
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setExportStatus("Copied.");
    } catch {
      setExportStatus("Couldn't copy automatically. Select the text in the box and copy it yourself.");
    }
  }

  // A download made in the browser from text we already have: nothing goes to a server. The name is built from the
  // animation's name with everything outside a-z, 0-9 and "-" removed (`motionFilename`).
  function download() {
    const info = MOTION_EXPORT_FORMATS.find((f) => f.id === format) as (typeof MOTION_EXPORT_FORMATS)[number];
    const url = URL.createObjectURL(new Blob([exportText], { type: `${info.mime};charset=utf-8` }));
    const link = document.createElement("a");
    link.href = url;
    link.download = exportName;
    link.click();
    URL.revokeObjectURL(url);
    setExportStatus(`Downloaded ${exportName}.`);
  }

  // ---------- the stage ----------
  const colors = previewColors(kit);
  const stageView: StageView | null =
    mode === "micro"
      ? current.ok
        ? { kind: "micro", element: micro.element, spec: current.spec }
        : null
      : adResolved.ok
        ? {
            kind: "ad",
            format: ad.format,
            layers: adResolved.layers,
            text: adText,
            colors: { background: colors.background, text: colors.text, button: colors.primary, onButton: colors.onPrimary, accent: colors.accent, photo: colors.secondary },
            fonts: fontStacks(kit),
            photoUrl,
          }
        : null;
  const stageError = mode === "micro" ? (current.ok ? null : current.message) : adResolved.ok ? null : adResolved.message;
  const stageWidth = BREAKPOINTS.find((b) => b.id === breakpoint)?.id === "desktop" ? null : (BREAKPOINTS.find((b) => b.id === breakpoint) as (typeof BREAKPOINTS)[number]).stageWidth;
  const editingWhat = mode === "micro" ? micro.label : `${AD_LAYERS.find((l) => l.id === layer)?.label} layer`;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8 text-center sm:text-left">
      {/* ---------- What to design ---------- */}
      <section className={SECTION} aria-labelledby="mt-what">
        <h2 id="mt-what">What are you animating?</h2>
        <div className="flex flex-col items-center gap-2 sm:flex-row sm:flex-wrap">
          {(
            [
              ["ad", "An ad"],
              ["micro", "A piece of interface"],
            ] as const
          ).map(([id, words]) => (
            <button key={id} type="button" className={mode === id ? "btn" : "btn-secondary"} aria-pressed={mode === id} onClick={() => { setMode(id); setSpecError(null); setExportStatus(""); }}>
              {mode === id ? "✓ " : ""}
              {words}
            </button>
          ))}
        </div>

        {mode === "micro" ? (
          <fieldset className="mt-4 min-w-0">
            <legend>Microinteraction</legend>
            <ul className="m-0 grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2 xl:grid-cols-4">
              {MICROINTERACTIONS.map((m) => (
                <li key={m.id}>
                  <button type="button" className={`${m.id === microId ? "btn" : "btn-secondary"} w-full`} aria-pressed={m.id === microId} onClick={() => { setMicroId(m.id); setSpecError(null); }}>
                    {m.id === microId ? "✓ " : ""}
                    {m.label}
                  </button>
                </li>
              ))}
            </ul>
            <p className="mb-0 mt-3">{micro.description}</p>
            <button type="button" className="btn-quiet mt-2" onClick={() => setMicroSpecs((all) => ({ ...all, [microId]: micro.spec }))}>
              Reset {micro.label.toLowerCase()} to the preset
            </button>
          </fieldset>
        ) : (
          <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4">
            <fieldset className="min-w-0">
              <legend>Ad size</legend>
              <div className="flex flex-col items-center gap-2 sm:flex-row sm:flex-wrap">
                {AD_FORMATS.map((f) => (
                  <button key={f.id} type="button" className={ad.format === f.id ? "btn" : "btn-secondary"} aria-pressed={ad.format === f.id} onClick={() => setAd((a) => ({ ...a, format: f.id as AdFormatId }))}>
                    {ad.format === f.id ? "✓ " : ""}
                    {f.label} ({f.width} x {f.height})
                  </button>
                ))}
              </div>
            </fieldset>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {(Object.keys(AD_TEXT_LIMITS) as (keyof typeof AD_TEXT_LIMITS)[]).map((key) => (
                <div key={key} className="grid grid-cols-1 gap-1">
                  <label htmlFor={`mt-ad-${key}`}>{key === "logo" ? "Logo text" : key === "button" ? "Button" : key === "body" ? "Body text" : "Headline"}</label>
                  <input id={`mt-ad-${key}`} type="text" maxLength={AD_TEXT_LIMITS[key]} value={adText[key]} onChange={(e) => setAdText((t) => ({ ...t, [key]: e.target.value }))} />
                </div>
              ))}
              <div className="grid grid-cols-1 gap-1">
                <label htmlFor="mt-kit">Colours and fonts</label>
                <select id="mt-kit" value={kitSource} onChange={(e) => setKitSource(e.target.value)}>
                  <option value="starter">Starter colours</option>
                  {savedKits.map((k) => (
                    <option key={k.id} value={`saved:${k.id}`}>
                      Saved kit: {k.kit.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-1 gap-1">
                <span>Photo (optional, stays in your browser)</span>
                <div className="flex flex-col items-center gap-2 sm:flex-row sm:flex-wrap">
                  {/* The input comes BEFORE its label so the `input.sr-only:focus-visible + label` rule draws the focus ring on the visible button. */}
                  <input id="mt-photo" type="file" accept="image/*" className="sr-only" onChange={choosePhoto} />
                  <label htmlFor="mt-photo" className="btn-secondary cursor-pointer">
                    Choose a picture
                  </label>
                  {photoUrl !== null ? (
                    <button type="button" className="btn-quiet" onClick={() => setPhotoUrl(null)}>
                      Remove the picture
                    </button>
                  ) : null}
                </div>
                {photoError !== "" ? (
                  <p role="alert" className="alert m-0">
                    {photoError}
                  </p>
                ) : null}
              </div>
            </div>

            <fieldset className="min-w-0">
              <legend>Layers and their timeline</legend>
              <p className="mt-0">
                Pick how each layer arrives and when it starts. Choosing a preset replaces that layer&apos;s tracks; then choose &quot;Edit&quot; to fine-tune
                every track below.
              </p>
              <ul className="m-0 grid list-none grid-cols-[minmax(0,1fr)] gap-3 p-0">
                {AD_LAYERS.map((l) => (
                  <li key={l.id} className="grid grid-cols-1 items-end gap-3 border border-line bg-page p-3 lg:grid-cols-[10rem_minmax(0,1fr)_minmax(0,1fr)_auto]">
                    <p className="m-0 self-center font-bold">{l.label}</p>
                    <div className="grid grid-cols-1 gap-1">
                      <label htmlFor={`mt-ent-${l.id}`}>{l.label}: preset</label>
                      <select id={`mt-ent-${l.id}`} value={entrances[l.id].entrance} onChange={(e) => setLayerEntrance(l.id, e.target.value, entrances[l.id].start)}>
                        {AD_ENTRANCES.map((en) => (
                          <option key={en.id} value={en.id}>
                            {en.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <NumberField label={`${l.label}: starts at`} unit="ms" value={entrances[l.id].start} min={0} max={10_000} step={50} onChange={(n) => setLayerEntrance(l.id, entrances[l.id].entrance, Math.round(n))} />
                    <button type="button" className={layer === l.id ? "btn" : "btn-secondary"} aria-pressed={layer === l.id} onClick={() => { setLayer(l.id); setSpecError(null); }}>
                      {layer === l.id ? "✓ Editing" : "Edit"}
                      <span className="sr-only"> the {l.label.toLowerCase()} layer</span>
                    </button>
                  </li>
                ))}
              </ul>
              <div className="mt-4 grid grid-cols-1 items-end gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
                <NumberField label="Stagger: first layer starts at" unit="ms" value={stagger.first} min={0} max={5000} step={50} onChange={(first) => setStagger((s) => ({ ...s, first: Math.round(first) }))} />
                <NumberField label="Stagger: gap between layers" unit="ms" value={stagger.gap} min={0} max={2000} step={10} onChange={(gap) => setStagger((s) => ({ ...s, gap: Math.round(gap) }))} />
                <button type="button" className="btn-secondary" onClick={applyStagger}>
                  Stagger the layers
                </button>
              </div>
            </fieldset>
          </div>
        )}
      </section>

      {/* ---------- Stage + editor ---------- */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-8 xl:grid-cols-[minmax(0,6fr)_minmax(0,5fr)]">
        <section className={SECTION} aria-labelledby="mt-edit">
          <h2 id="mt-edit">Edit: {editingWhat}</h2>
          {specError !== null ? (
            <p role="alert" className="alert">
              That change wasn&apos;t applied. {specError}
            </p>
          ) : null}
          <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="grid grid-cols-1 gap-1">
                <label htmlFor="mt-name">Name</label>
                <input
                  id="mt-name"
                  type="text"
                  maxLength={MAX_SPEC_NAME_LENGTH}
                  value={spec.name}
                  onChange={(e) => updateSpec({ ...spec, name: e.target.value })}
                />
              </div>
              {mode === "micro" ? (
                <div className="grid grid-cols-1 gap-1">
                  <label htmlFor="mt-trigger">Plays</label>
                  <select id="mt-trigger" value={spec.trigger} onChange={(e) => updateSpec({ ...spec, trigger: e.target.value as TriggerId })}>
                    {TRIGGERS.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <p className="m-0 self-end">Ad layers play when the ad appears.</p>
              )}
            </div>

            <fieldset className="min-w-0">
              <legend>Transform origin (the point it scales and turns around)</legend>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-[auto_minmax(0,1fr)] md:items-start">
                <div className="mx-auto grid w-fit grid-cols-3 gap-1" role="group" aria-label="Origin presets">
                  {[0, 50, 100].flatMap((y) =>
                    [0, 50, 100].map((x) => {
                      const on = spec.origin.x === x && spec.origin.y === y;
                      return (
                        <button
                          key={`${x}-${y}`}
                          type="button"
                          className={`h-11 w-11 border-2 border-line ${on ? "bg-fg" : "bg-page"}`}
                          aria-pressed={on}
                          aria-label={`Origin ${y === 0 ? "top" : y === 50 ? "middle" : "bottom"} ${x === 0 ? "left" : x === 50 ? "centre" : "right"}`}
                          onClick={() => updateSpec({ ...spec, origin: { x, y } })}
                        />
                      );
                    }),
                  )}
                </div>
                <div className="grid grid-cols-1 gap-3">
                  <NumberField label="Origin across" unit="%" value={spec.origin.x} min={0} max={100} step={1} onChange={(x) => updateSpec({ ...spec, origin: { ...spec.origin, x } })} />
                  <NumberField label="Origin down" unit="%" value={spec.origin.y} min={0} max={100} step={1} onChange={(y) => updateSpec({ ...spec, origin: { ...spec.origin, y } })} />
                </div>
              </div>
            </fieldset>

            <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
              <h3 className="m-0">Tracks ({spec.tracks.length})</h3>
              {spec.tracks.length === 0 ? <p className="m-0">This doesn&apos;t animate yet. Add a track, or pick a preset above.</p> : null}
              {spec.tracks.map((track, i) => (
                <MotionTrackEditor
                  key={`${mode}-${microId}-${layer}-${i}`}
                  track={track}
                  index={i}
                  count={spec.tracks.length}
                  tokens={tokens}
                  onChange={(next) => updateSpec({ ...spec, tracks: spec.tracks.map((t, j) => (j === i ? next : t)) })}
                  onRemove={() => updateSpec({ ...spec, tracks: spec.tracks.filter((_, j) => j !== i) })}
                  onMove={(by) => {
                    const tracks = [...spec.tracks];
                    [tracks[i], tracks[i + by]] = [tracks[i + by], tracks[i]];
                    updateSpec({ ...spec, tracks });
                  }}
                />
              ))}
              {spec.tracks.length < MAX_TRACKS ? (
                <div className="flex flex-col items-center gap-2 sm:flex-row sm:flex-wrap sm:items-end">
                  <div className="grid grid-cols-1 gap-1">
                    <label htmlFor="mt-new-track">New track for</label>
                    <select id="mt-new-track" value={newProperty} onChange={(e) => setNewProperty(e.target.value)}>
                      {PROPERTIES.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button type="button" className="btn-secondary" onClick={() => updateSpec({ ...spec, tracks: [...spec.tracks, blankTrack(newProperty)] })}>
                    Add the track
                  </button>
                </div>
              ) : (
                <p className="m-0">That is the most tracks one animation can have ({MAX_TRACKS}).</p>
              )}
            </div>

            <fieldset className="min-w-0">
              <legend>Smaller screens</legend>
              <p className="mt-0">
                Phones and tablets often want quicker motion that travels less. Desktop uses the values above; these multiply them. Only the sideways and
                up-and-down moves are scaled by distance.
              </p>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {(["tablet", "phone"] as const).map((bp) => (
                  <div key={bp} className="grid grid-cols-1 gap-3">
                    <NumberField
                      label={`${bp === "phone" ? "Phone" : "Tablet"}: time`}
                      unit="times"
                      value={spec.breakpoints[bp].duration}
                      min={BREAKPOINT_DURATION_FACTOR.min}
                      max={BREAKPOINT_DURATION_FACTOR.max}
                      step={0.05}
                      onChange={(duration) => updateSpec({ ...spec, breakpoints: { ...spec.breakpoints, [bp]: { ...spec.breakpoints[bp], duration } } })}
                    />
                    <NumberField
                      label={`${bp === "phone" ? "Phone" : "Tablet"}: distance`}
                      unit="times"
                      value={spec.breakpoints[bp].distance}
                      min={BREAKPOINT_DISTANCE_FACTOR.min}
                      max={BREAKPOINT_DISTANCE_FACTOR.max}
                      step={0.05}
                      onChange={(distance) => updateSpec({ ...spec, breakpoints: { ...spec.breakpoints, [bp]: { ...spec.breakpoints[bp], distance } } })}
                    />
                  </div>
                ))}
              </div>
            </fieldset>

            <fieldset className="min-w-0">
              <legend>Reduced motion version</legend>
              <p className="mt-0">For people who ask their system for less motion. The exported code includes it.</p>
              <div className="grid grid-cols-[minmax(0,1fr)] gap-1">
                {REDUCED_STRATEGIES.map((r) => (
                  <label key={r.id} className="flex items-center justify-center gap-2 font-normal sm:justify-start">
                    <input type="radio" name="mt-reduced" checked={spec.reduced === r.id} onChange={() => updateSpec({ ...spec, reduced: r.id as ReducedStrategy })} />
                    {r.label}
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
        </section>

        <section className={`${SECTION} xl:sticky xl:top-4 xl:self-start`} aria-labelledby="mt-preview">
          <h2 id="mt-preview">Preview</h2>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
            <fieldset className="min-w-0">
              <legend>Screen</legend>
              <div className="flex flex-col items-center gap-2 sm:flex-row sm:flex-wrap">
                {BREAKPOINTS.map((b) => (
                  <button key={b.id} type="button" className={b.id === breakpoint ? "btn" : "btn-secondary"} aria-pressed={b.id === breakpoint} onClick={() => setBreakpoint(b.id)}>
                    {b.id === breakpoint ? "✓ " : ""}
                    {b.label}
                    {b.id === "desktop" ? "" : ` (${b.stageWidth}px)`}
                  </button>
                ))}
              </div>
            </fieldset>
            <label className="flex items-center justify-center gap-2 font-normal sm:justify-start">
              <input type="checkbox" checked={reducedPreview} onChange={(e) => setReducedPreview(e.target.checked)} />
              Show the reduced motion version
              {prefersReduced ? " (your device asks for reduced motion)" : ""}
            </label>
            {stageError !== null ? (
              <p role="alert" className="alert m-0">
                {stageError}
              </p>
            ) : null}
            {stageView !== null && prefersReduced !== null ? (
              <MotionPlayer
                key={`${mode}-${microId}`}
                view={stageView}
                stageWidth={stageWidth}
                autoPlay={!prefersReduced}
                description={mode === "micro" ? `Preview of ${micro.label}` : `Preview of the ${ad.format} ad`}
              />
            ) : null}
            <div className="grid grid-cols-[minmax(0,1fr)] gap-2" aria-live="polite">
              <h3 className="m-0">Accessibility checks</h3>
              {flags.every((g) => g.flags.length === 0) ? (
                <p className="m-0">No problems found: no flashing, no large movement, no long motion that plays on its own.</p>
              ) : (
                <ul className="m-0 grid gap-2 pl-5 text-left">
                  {flags.flatMap((g) =>
                    g.flags.map((f, i) => (
                      <li key={`${g.label}-${f.code}-${i}`}>
                        <strong>
                          {LEVEL_WORDS[f.level]}
                          {mode === "ad" ? ` (${g.label}${f.track !== undefined ? `, track ${f.track + 1}` : ""})` : f.track !== undefined ? ` (track ${f.track + 1})` : ""}:
                        </strong>{" "}
                        {safetyMessage(f.code)}
                      </li>
                    )),
                  )}
                </ul>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* ---------- Tokens ---------- */}
      <section className={SECTION} aria-labelledby="mt-tokens">
        <h2 id="mt-tokens">Motion tokens</h2>
        <p>
          The durations, curves, distances and scales your animations can name. Change one and every animation that uses it changes too. They export the same
          way as the design tools&apos; tokens.
        </p>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
          <div className="flex flex-col items-center gap-3 sm:flex-row sm:flex-wrap">
            <label htmlFor="mt-token-filter" className="sr-only">
              Filter tokens by name
            </label>
            <input id="mt-token-filter" type="text" className="w-full min-w-0 sm:flex-1" placeholder="Filter tokens by name" value={tokenFilter} onChange={(e) => setTokenFilter(e.target.value)} />
            <button type="button" className="btn-secondary" disabled={tokenSet === MOTION_SAMPLE} onClick={() => { setTokenSet(MOTION_SAMPLE); setTokenLoad((n) => n + 1); }}>
              Reset tokens
            </button>
          </div>
          <details>
            <summary>Edit the {tokenSet.tokens.length} tokens</summary>
            <div className="mt-4">
              <DesignTokenRows set={tokenSet} mode="base" filter={tokenFilter} resetKey={tokenLoad} onEdit={onTokenEdit} />
            </div>
          </details>
          <fieldset className="min-w-0">
            <legend>Token export format</legend>
            <div className="flex flex-col items-center gap-2 sm:flex-row sm:flex-wrap">
              {EXPORT_FORMATS.map((f) => (
                <label key={f.id} className="flex items-center gap-2 font-normal">
                  <input type="radio" name="mt-token-format" checked={tokenFormat === f.id} onChange={() => setTokenFormat(f.id)} />
                  {f.label}
                </label>
              ))}
            </div>
          </fieldset>
          <label htmlFor="mt-token-text" className="sr-only">
            Exported tokens
          </label>
          <textarea id="mt-token-text" readOnly rows={8} className="w-full text-left font-mono text-sm" value={exportAs(tokenSet, tokenFormat)} />
          <div>
            <button type="button" className="btn-secondary" onClick={() => copy(exportAs(tokenSet, tokenFormat))}>
              Copy the tokens
            </button>
          </div>
        </div>
      </section>

      {/* ---------- Handoff ---------- */}
      <section className={SECTION} aria-labelledby="mt-export">
        <h2 id="mt-export">Developer handoff</h2>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
          {mode === "ad" ? (
            <fieldset className="min-w-0">
              <legend>What to export</legend>
              <div className="flex flex-col items-center gap-2 sm:flex-row sm:flex-wrap">
                <label className="flex items-center gap-2 font-normal">
                  <input type="radio" name="mt-scope" checked={scope === "ad"} onChange={() => setScope("ad")} />
                  The whole ad (every layer)
                </label>
                <label className="flex items-center gap-2 font-normal">
                  <input type="radio" name="mt-scope" checked={scope === "one"} onChange={() => setScope("one")} />
                  Only the {editingWhat}
                </label>
              </div>
            </fieldset>
          ) : null}
          <fieldset className="min-w-0">
            <legend>Format</legend>
            <div className="grid grid-cols-1 gap-1 sm:grid-cols-2 lg:grid-cols-3">
              {MOTION_EXPORT_FORMATS.map((f) => (
                <label key={f.id} className="flex items-center justify-center gap-2 font-normal sm:justify-start">
                  <input type="radio" name="mt-format" checked={format === f.id} onChange={() => { setFormat(f.id); setExportStatus(""); }} />
                  {f.label}
                </label>
              ))}
            </div>
          </fieldset>
          {!(mode === "ad" && scope === "ad") && format !== "swiftui" && format !== "compose" ? (
            <div className="grid grid-cols-1 gap-1">
              <label htmlFor="mt-class">Class name of the element</label>
              <input id="mt-class" type="text" className="font-mono" value={className} placeholder={slugOf(spec.name)} onChange={(e) => setClassName(e.target.value)} />
              {!classOk ? (
                <p role="alert" className="alert m-0">
                  A class name here is lower-case letters, digits and dashes, starting with a letter (like card-hover).
                </p>
              ) : null}
            </div>
          ) : null}
          <div className="flex flex-col items-center gap-3 sm:flex-row sm:flex-wrap">
            <button type="button" className="btn-secondary" disabled={exportText === ""} onClick={() => copy(exportText)}>
              Copy
            </button>
            <button type="button" className="btn-secondary" disabled={exportText === ""} onClick={download}>
              <span className="sm:hidden">Download {exportName.slice(exportName.lastIndexOf(".")).toUpperCase()}</span>
              <span className="hidden sm:inline">Download {exportName}</span>
            </button>
            <span role="status" className="text-sm text-muted">
              {exportStatus}
            </span>
          </div>
          <label htmlFor="mt-export-text" className="sr-only">
            Exported code
          </label>
          <textarea id="mt-export-text" readOnly rows={18} className="w-full text-left font-mono text-sm" value={exportText} />
          <p className="m-0 text-sm text-muted">
            CSS and the JSON spec name the design tokens they use. Web Animations and GSAP pick the phone, tablet or reduced-motion version when they play.
            SwiftUI and Compose use the phone values and take a reduceMotion flag. The GSAP code needs GSAP and its CustomEase plugin, which you add yourself.
          </p>
        </div>
      </section>
    </div>
  );
}
