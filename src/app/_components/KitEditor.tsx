"use client";

// The EDITABLE brand kit and its export buttons (Stage 3 of the brand identity starter kit).
//
// WHY a Client Component: the person types into the fields and sees the contrast badges and the CSS / JSON update
// as they type, with no round trip to the server. NOTHING here is saved or sent anywhere: the kit lives only in
// this component's state, so leaving the page throws it away (the page says so).
//
// WHERE THE RULES ARE: every check lives in `src/lib/kit-export.ts` / `creative-brief.ts` (pure, tested). This file
// only holds the draft text, asks `kitFromDraft` whether it is a valid kit, and shows the answer. If it is not
// valid, the exports are hidden and one plain sentence says what to fix; the person can never copy a broken kit.
import { useEffect, useState, useTransition } from "react";
import {
  FONT_PAIRINGS,
  checkSwatches,
  kitTextContrast,
  generateErrorMessage,
  type BrandKit,
  type Brief,
  type PaletteColor,
} from "@/lib/creative-brief";
import BrandPreview from "./BrandPreview";
import { regeneratePalette } from "../creative-actions";
import { MAX_SAVED_PALETTES, draftFromKit, editErrorMessage, googleFontsUrl, kitFromDraft, restorePalette, savePalette, specimenUrl, toCssVariables, toJson, type KitDraft } from "@/lib/kit-export";

// `<input type="color">` only accepts a full #rrggbb value, so a half-typed hex falls back to black for the picker.
const FULL_HEX = /^#[0-9a-fA-F]{6}$/;

export default function KitEditor({ kit, brief }: { kit: BrandKit; brief: Brief }) {
  const [draft, setDraft] = useState<KitDraft>(() => draftFromKit(kit));
  const checked = kitFromDraft(draft);
  const failedFonts = useGoogleFonts();
  // "Another palette" asks the server (Claude); `pending` is true while we wait, `paletteError` holds a plain sentence.
  const [paletteBusy, startPalette] = useTransition();
  const [paletteError, setPaletteError] = useState<string | null>(null);
  // Palettes you moved away from, newest first, so you can compare and go back. Memory only: nothing is saved.
  const [savedPalettes, setSavedPalettes] = useState<PaletteColor[][]>([]);

  // Sends the brief and the kit AS IT IS NOW (including edits) and swaps in only the palette that comes back.
  // Name, tagline, voice and font are left alone. If the draft is not a valid kit yet there is nothing to send.
  function anotherPalette() {
    const current = kitFromDraft(draft);
    if (!current.ok) {
      setPaletteError("Fix the problem above first, then try another palette.");
      return;
    }
    setPaletteError(null);
    startPalette(async () => {
      const result = await regeneratePalette({ brief, name: current.kit.name, tagline: current.kit.tagline, palette: current.kit.palette });
      if (result.status === "done") {
        // Keep the palette we are leaving (with any edits you made) before swapping in the new one.
        setSavedPalettes((saved) => savePalette(saved, current.kit.palette));
        setDraft((d) => ({ ...d, palette: result.palette }));
      }
      else setPaletteError(generateErrorMessage(result.error) ?? "Sorry, that didn't work. Please try again.");
    });
  }

  const setColor = (index: number, patch: Partial<KitDraft["palette"][number]>) =>
    setDraft((d) => ({ ...d, palette: d.palette.map((c, i) => (i === index ? { ...c, ...patch } : c)) }));

  // Go back to an earlier palette; the one you are leaving is saved in its place.
  function goBackToPalette(index: number) {
    const result = restorePalette(savedPalettes, draft.palette, index);
    if (result === null) return;
    setSavedPalettes(result.saved);
    setDraft((d) => ({ ...d, palette: result.palette }));
    setPaletteError(null);
  }

  return (
    <section aria-labelledby="kit-heading" className="mt-10 grid max-w-3xl gap-8">
      <div>
        <p className="tag m-0 w-fit">AI generated: check it before you use it</p>
        <h2 id="kit-heading" className="mb-0 mt-3">
          Your kit
        </h2>
        <p className="mt-1">Everything below is editable. Changes are checked as you type, and nothing is saved.</p>
      </div>

      <div className="panel grid gap-4 p-5">
        <label className="grid gap-1">
          <span className="label-mono">Name</span>
          <input type="text" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </label>
        <label className="grid gap-1">
          <span className="label-mono">Tagline</span>
          <input type="text" value={draft.tagline} onChange={(e) => setDraft({ ...draft, tagline: e.target.value })} />
        </label>
        <label className="grid gap-1">
          <span className="label-mono">Voice notes (one per line)</span>
          <textarea rows={5} value={draft.voiceText} onChange={(e) => setDraft({ ...draft, voiceText: e.target.value })} />
        </label>
      </div>

      <div>
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="m-0">Palette</h3>
          <button type="button" className="btn-punk btn-ghost" onClick={anotherPalette} disabled={paletteBusy}>
            {paletteBusy ? "Thinking…" : "Another palette"}
          </button>
        </div>
        <p className="label-mono mt-2 text-muted">
          Asks the AI for a different set of colours, using your brief and your current name. It replaces all five colours
          (your attached files are not sent again).
        </p>
        {paletteError && (
          <p role="alert" className="alert-punk m-0 mt-2">
            {paletteError}
          </p>
        )}
        <ul className="m-0 mt-3 grid list-none gap-3 p-0">
          {draft.palette.map((color, i) => {
            // Contrast is only shown when the colour is a real #rrggbb; otherwise the validator message covers it.
            const swatch = FULL_HEX.test(color.hex) ? checkSwatches([color])[0] : null;
            return (
              <li key={color.role} className="panel grid items-center gap-3 p-3 sm:grid-cols-[5rem_1fr_9rem_1fr]">
                <span className="label-mono">{color.role}</span>
                <input
                  type="text"
                  aria-label={`${color.role} colour name`}
                  value={color.name}
                  onChange={(e) => setColor(i, { name: e.target.value })}
                />
                <span className="flex items-center gap-2">
                  <input
                    type="color"
                    aria-label={`${color.role} colour picker`}
                    value={FULL_HEX.test(color.hex) ? color.hex.toLowerCase() : "#000000"}
                    onChange={(e) => setColor(i, { hex: e.target.value })}
                    className="h-10 w-12 shrink-0 p-0"
                  />
                  <input
                    type="text"
                    aria-label={`${color.role} colour value`}
                    value={color.hex}
                    onChange={(e) => setColor(i, { hex: e.target.value })}
                    className="w-full"
                  />
                </span>
                {/* Contrast in WORDS, never by colour alone. */}
                <span className="label-mono">
                  {swatch ? `${swatch.bestText} text ${swatch.ratio.toFixed(1)}:1 · ${swatch.passes ? "Pass" : "Low contrast"}` : "Enter a value like #1a2b3c"}
                </span>
              </li>
            );
          })}
        </ul>
        {checked.ok && (
          <p className="label-mono mt-3">
            {(() => {
              const t = kitTextContrast(checked.kit);
              return `Text on background ${t.ratio.toFixed(1)}:1 · ${t.passes ? "Pass" : "Low contrast: pick a darker text or a lighter background"}`;
            })()}
          </p>
        )}
      </div>

      {savedPalettes.length > 0 && (
        <div>
          <h3 className="m-0">Earlier palettes</h3>
          <p className="label-mono mt-2 text-muted">
            Every time you ask for another palette, the one you leave is kept here (the last {MAX_SAVED_PALETTES}). Not saved
            anywhere: they are gone when you leave the page.
          </p>
          <ul className="m-0 mt-3 grid list-none gap-3 p-0 sm:grid-cols-2">
            <li className="panel grid gap-2 p-3">
              <span className="label-mono">Current</span>
              <PaletteStrip palette={draft.palette} />
            </li>
            {savedPalettes.map((palette, i) => (
              <li key={palette.map((c) => c.hex).join("")} className="panel grid gap-2 p-3">
                <span className="label-mono">Choice {i + 1}</span>
                <PaletteStrip palette={palette} />
                <button type="button" className="btn-punk btn-ghost w-fit" onClick={() => goBackToPalette(i)}>
                  Use this palette
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="m-0">Fonts</h3>
        </div>
        <p className="label-mono mt-2 text-muted">Pick a pairing. If a sample doesn&apos;t load, use the font links under it.</p>
        <ul className="m-0 mt-3 grid list-none gap-3 p-0 sm:grid-cols-2">
          {FONT_PAIRINGS.map((p) => {
            const selected = draft.fontId === p.id;
            return (
              <li key={p.id} className={`panel grid gap-2 p-4 ${selected ? "shadow-[6px_6px_0_var(--color-signal)]" : ""}`}>
                <button
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setDraft({ ...draft, fontId: p.id })}
                  className="m-0 ml-0 grid w-full gap-1 border-0 bg-transparent p-0 text-left text-base normal-case tracking-normal text-bone"
                >
                  {/* The sample uses the kit's own name and tagline (what you typed), in this pairing's fonts. */}
                  <span className="text-3xl leading-tight" style={{ fontFamily: `"${p.heading}", sans-serif` }}>
                    {draft.name || "Your name"}
                  </span>
                  <span style={{ fontFamily: `"${p.body}", sans-serif` }}>{draft.tagline || "Your tagline"}</span>
                  <span className="label-mono">
                    {p.heading} + {p.body} · {selected ? "Selected" : "Select"}
                  </span>
                  {(failedFonts.has(p.heading) || failedFonts.has(p.body)) && (
                    <span className="label-mono">This sample didn&apos;t load: use the font links below.</span>
                  )}
                </button>
                <p className="label-mono m-0 text-muted">{p.feel}</p>
                <p className="label-mono m-0">
                  <a href={specimenUrl(p.heading)} target="_blank" rel="noopener noreferrer">
                    {p.heading}
                  </a>{" "}
                  ·{" "}
                  <a href={specimenUrl(p.body)} target="_blank" rel="noopener noreferrer">
                    {p.body}
                  </a>{" "}
                  (Google Fonts)
                </p>
              </li>
            );
          })}
        </ul>
      </div>

      {checked.ok && (
        <div>
          <h3 className="m-0">Preview</h3>
          <p className="label-mono mt-2 text-muted">
            Your kit applied to a logo, a business card and a web page. A rough mock-up to look at: the contact details are
            placeholders, and the letter in the mark is made from the name&apos;s first letters.
          </p>
          <div className="mt-3">
            <BrandPreview kit={checked.kit} />
          </div>
        </div>
      )}

      {checked.ok ? (
        <Exports kit={checked.kit} />
      ) : (
        <p role="alert" className="alert-punk m-0">
          {editErrorMessage(checked.error)} The export is hidden until this is fixed.
        </p>
      )}
    </section>
  );
}

// Adds one Google Fonts stylesheet per pairing to <head> (once), then asks the browser whether each font really
// loaded. Returns the names of fonts that did NOT, so the card can say so instead of silently showing a fallback.
// WHY an effect and not a <link> in the JSX: this is a plain, explicit "add it to the page" that works the same
// wherever the component is rendered, and it lets us check the result. The font names come from OUR fixed list.
function useGoogleFonts(): Set<string> {
  const [failed, setFailed] = useState<Set<string>>(new Set());
  useEffect(() => {
    let cancelled = false;
    for (const p of FONT_PAIRINGS) {
      const id = `kit-font-${p.id}`;
      if (document.getElementById(id)) continue;
      const link = document.createElement("link");
      link.id = id;
      link.rel = "stylesheet";
      link.href = googleFontsUrl(p);
      document.head.appendChild(link);
    }
    const names: string[] = FONT_PAIRINGS.flatMap((p) => [p.heading, p.body]);
    Promise.all(
      names.map((name) =>
        // `load` resolves with the faces it found: an empty list means no such font was available.
        document.fonts
          .load(`16px "${name}"`)
          .then((faces): string | null => (faces.length > 0 ? null : name))
          .catch(() => name),
      ),
    ).then((results) => {
      if (!cancelled) setFailed(new Set(results.filter((n): n is string => n !== null)));
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return failed;
}

// Five colour blocks in a row, with the hex values and the text-on-background contrast written out, so two palettes
// can be compared side by side. Contrast is in WORDS, never by colour alone.
function PaletteStrip({ palette }: { palette: PaletteColor[] }) {
  const contrast = kitTextContrast({ palette });
  return (
    <div className="grid gap-1">
      <div className="flex">
        {palette.map((c) => (
          <span key={c.role} title={`${c.role}: ${c.name} ${c.hex}`} className="h-10 flex-1 border border-bone/30" style={{ backgroundColor: c.hex }} />
        ))}
      </div>
      <p className="label-mono m-0">{palette.map((c) => c.hex).join(" ")}</p>
      <p className="label-mono m-0 text-muted">
        Text on background {contrast.ratio.toFixed(1)}:1 · {contrast.passes ? "Pass" : "Low contrast"}
      </p>
    </div>
  );
}

// The two exports: copy buttons, download buttons and the text itself in a read-only box (so the person can still
// select and copy by hand if the browser refuses clipboard access).
function Exports({ kit }: { kit: BrandKit }) {
  return (
    <div className="grid gap-6">
      <h3 className="m-0">Export</h3>
      <ExportBox title="CSS variables" text={toCssVariables(kit)} filename="brand-kit.css" mime="text/css" />
      <ExportBox title="JSON" text={toJson(kit)} filename="brand-kit.json" mime="application/json" />
    </div>
  );
}

function ExportBox({ title, text, filename, mime }: { title: string; text: string; filename: string; mime: string }) {
  const [status, setStatus] = useState("");

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("Copied.");
    } catch {
      // No clipboard permission (or an insecure page): tell the person how to do it by hand.
      setStatus("Couldn't copy automatically. Select the text in the box and copy it yourself.");
    }
  }

  // A download made in the browser from the text we already have: nothing goes to a server. The file name is fixed.
  function download() {
    const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <span className="label-mono">{title}</span>
        <button type="button" className="btn-punk btn-ghost" onClick={copy}>
          Copy
        </button>
        <button type="button" className="btn-punk btn-ghost" onClick={download}>
          Download {filename}
        </button>
        <span role="status" className="label-mono">
          {status}
        </span>
      </div>
      <textarea readOnly rows={Math.min(14, text.split("\n").length)} value={text} aria-label={`${title} export`} className="font-mono text-sm" />
    </div>
  );
}
