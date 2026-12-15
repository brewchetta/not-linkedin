"use client";

// The brief form and the READ-ONLY result of the brand identity starter kit (Stage 2).
// Stage 3 makes the result editable and adds export; Stage 4 draws the kit applied to a logo, card and hero.
//
// Why a Client Component? `useActionState` gives us the Server Action's answer and a "pending" flag without
// a page reload, so the person sees "Making your kit..." and keeps what they typed. Everything here is a
// convenience: the Server Action re-checks every field (the browser can't be trusted).
import { useActionState } from "react";
import { generateBrandKit } from "../creative-actions";
import {
  BRIEF_FIELDS,
  MAX_AUDIENCE_LENGTH,
  MAX_AVOID_LENGTH,
  MAX_TONE_LENGTH,
  MAX_WHAT_LENGTH,
  generateErrorMessage,
  type GenerateState,
} from "@/lib/creative-brief";

const IDLE: GenerateState = { status: "idle" };
const EMPTY = { what: "", audience: "", tone: "", avoid: "" };

export default function BrandKitForm() {
  const [state, generate, pending] = useActionState(generateBrandKit, IDLE);
  // After an error or a result the form is refilled with what the person typed (React resets a form after an
  // action, so the values come back through `defaultValue`; the `key` makes them apply to the new state).
  const values = state.status === "idle" ? EMPTY : state.values;
  const formKey = state.status === "idle" ? "idle" : JSON.stringify(values);

  return (
    <>
      <form key={formKey} action={generate} className="panel mt-8 grid max-w-2xl gap-4 p-5" aria-busy={pending}>
        <label className="grid gap-1">
          <span className="label-mono">What does the business do?</span>
          <textarea name={BRIEF_FIELDS.what} rows={3} required maxLength={MAX_WHAT_LENGTH} defaultValue={values.what} />
        </label>
        <label className="grid gap-1">
          <span className="label-mono">Who is it for?</span>
          <textarea name={BRIEF_FIELDS.audience} rows={2} required maxLength={MAX_AUDIENCE_LENGTH} defaultValue={values.audience} />
        </label>
        <label className="grid gap-1">
          <span className="label-mono">Tone words (optional, for example: warm, blunt, playful)</span>
          <input name={BRIEF_FIELDS.tone} type="text" maxLength={MAX_TONE_LENGTH} defaultValue={values.tone} />
        </label>
        <label className="grid gap-1">
          <span className="label-mono">Things to avoid (optional)</span>
          <input name={BRIEF_FIELDS.avoid} type="text" maxLength={MAX_AVOID_LENGTH} defaultValue={values.avoid} />
        </label>
        <button type="submit" className="btn-punk w-fit" disabled={pending}>
          {pending ? "Making your kit…" : "Generate kit"}
        </button>
        {state.status === "error" && (
          <p role="alert" className="alert-punk m-0">
            {generateErrorMessage(state.error)}
          </p>
        )}
      </form>

      {state.status === "done" && <KitResult state={state} />}
    </>
  );
}

// The finished kit, read-only for now. Contrast is shown in WORDS ("Pass" / "Low contrast"), never by colour alone.
function KitResult({ state }: { state: Extract<GenerateState, { status: "done" }> }) {
  const { kit, swatches, textContrast } = state;
  return (
    <section aria-labelledby="kit-heading" className="mt-10 grid max-w-3xl gap-6">
      <div>
        <p className="tag m-0 w-fit">AI generated: check it before you use it</p>
        <h2 id="kit-heading" className="mb-0 mt-3">
          {kit.name}
        </h2>
        <p className="mt-1 text-xl">{kit.tagline}</p>
      </div>

      <div>
        <h3 className="m-0">Voice</h3>
        <ul>
          {kit.voice.map((note, i) => (
            <li key={i}>{note}</li>
          ))}
        </ul>
      </div>

      <div>
        <h3 className="m-0">Palette</h3>
        <ul className="m-0 mt-3 grid list-none gap-3 p-0 sm:grid-cols-5">
          {kit.palette.map((color, i) => {
            const check = swatches[i];
            return (
              <li key={color.role} className="panel p-0">
                {/* The swatch. The label on it uses whichever of ink / bone reads better, chosen by code. */}
                <div
                  className={`on-light flex h-20 items-end p-2 label-mono ${check.bestText === "ink" ? "text-ink" : "text-bone"}`}
                  style={{ backgroundColor: color.hex }}
                >
                  {color.hex}
                </div>
                <div className="p-2">
                  <p className="m-0 font-bold">{color.name}</p>
                  <p className="label-mono m-0 text-muted">{color.role}</p>
                  <p className="label-mono m-0">
                    {check.bestText} text {check.ratio.toFixed(1)}:1 · {check.passes ? "Pass" : "Low contrast"}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
        <p className="label-mono mt-3">
          Text on background {textContrast.ratio.toFixed(1)}:1 · {textContrast.passes ? "Pass" : "Low contrast: pick a darker text or lighter background"}
        </p>
      </div>

      <div>
        <h3 className="m-0">Fonts</h3>
        <p className="m-0">
          Headings: <strong>{kit.fonts.heading}</strong> · Body: <strong>{kit.fonts.body}</strong>
        </p>
        <p className="label-mono m-0 text-muted">{kit.fonts.feel}</p>
      </div>
    </section>
  );
}
