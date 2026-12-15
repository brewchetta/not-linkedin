"use client";

// The brief form of the brand identity starter kit. The result is shown by KitEditor (editable, with export: Stage 3);
// Stage 4 will draw the kit applied to a logo, card and hero.
//
// Why a Client Component? `useActionState` gives us the Server Action's answer and a "pending" flag without
// a page reload, so the person sees "Making your kit..." and keeps what they typed. Everything here is a
// convenience: the Server Action re-checks every field (the browser can't be trusted).
import { useActionState, useState } from "react";
import { generateBrandKit } from "../creative-actions";
import KitEditor from "./KitEditor";
import { INSPIRATION_ACCEPT, INSPIRATION_FIELD, MAX_INSPIRATION_FILES, inspirationErrorMessage, precheckPicks } from "@/lib/inspiration-files";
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
  // A quick problem message for the picked files, shown before anything is uploaded (the server checks again).
  const [pickProblem, setPickProblem] = useState<string | null>(null);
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
        <label className="grid gap-1">
          <span className="label-mono">Inspiration (optional): up to {MAX_INSPIRATION_FILES} images or PDFs</span>
          <input
            name={INSPIRATION_FIELD}
            type="file"
            multiple
            accept={INSPIRATION_ACCEPT}
            onChange={(e) => {
              const code = precheckPicks(Array.from(e.target.files ?? []));
              setPickProblem(code ? (inspirationErrorMessage(code) ?? null) : null);
            }}
          />
          <span className="text-sm text-muted">
            Mood boards, photos, a competitor&apos;s look, a style guide. The AI uses them for feeling, not to copy. Files are
            sent to Anthropic with your brief and are not kept. Choose them again if you retry.
          </span>
        </label>
        {pickProblem && (
          <p role="alert" className="alert-punk m-0">
            {pickProblem}
          </p>
        )}
        <button type="submit" className="btn-punk w-fit" disabled={pending || pickProblem !== null}>
          {pending ? "Making your kit…" : "Generate kit"}
        </button>
        {state.status === "error" && (
          <p role="alert" className="alert-punk m-0">
            {generateErrorMessage(state.error)}
          </p>
        )}
      </form>

      {/* The key restarts the editor (and drops edits) whenever a NEW kit arrives. */}
      {state.status === "done" && <KitEditor key={JSON.stringify(state.kit)} kit={state.kit} brief={state.values} />}
    </>
  );
}
