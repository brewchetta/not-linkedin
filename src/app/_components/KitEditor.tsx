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
import { useState } from "react";
import {
  FONT_PAIRINGS,
  checkSwatches,
  kitTextContrast,
  type BrandKit,
} from "@/lib/creative-brief";
import { draftFromKit, editErrorMessage, kitFromDraft, pairingById, toCssVariables, toJson, type KitDraft } from "@/lib/kit-export";

// `<input type="color">` only accepts a full #rrggbb value, so a half-typed hex falls back to black for the picker.
const FULL_HEX = /^#[0-9a-fA-F]{6}$/;

export default function KitEditor({ kit }: { kit: BrandKit }) {
  const [draft, setDraft] = useState<KitDraft>(() => draftFromKit(kit));
  const checked = kitFromDraft(draft);

  const setColor = (index: number, patch: Partial<KitDraft["palette"][number]>) =>
    setDraft((d) => ({ ...d, palette: d.palette.map((c, i) => (i === index ? { ...c, ...patch } : c)) }));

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
        <h3 className="m-0">Palette</h3>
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

      <div>
        <h3 className="m-0">Fonts</h3>
        <label className="mt-2 grid max-w-md gap-1">
          <span className="label-mono">Pairing</span>
          <select value={draft.fontId} onChange={(e) => setDraft({ ...draft, fontId: e.target.value })}>
            {FONT_PAIRINGS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.heading} + {p.body}
              </option>
            ))}
          </select>
        </label>
        <p className="label-mono m-0 mt-2 text-muted">{pairingById(draft.fontId)?.feel}</p>
      </div>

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
