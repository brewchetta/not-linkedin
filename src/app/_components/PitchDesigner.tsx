"use client";

// The Pitch deck designer (Resources > Pitch deck): pick a look (a saved brand kit or a built-in theme), write a short brief, and
// get a six-slide deck to edit and download as a PDF. NOTHING IS SAVED: the page says so, and the deck lives only in React state.
//
// THE PARTS
//   - the look picker: a saved kit (read on the server, private to the account) or one of the built-in themes. The look is used only
//     here in the browser, to colour the slides, so choosing another one redraws the deck without asking Claude again.
//   - the brief form: posts to the `generatePitchDeck` Server Action (which checks the session, that the account is a person, the budget,
//     and asks Claude). Only the brief's words are sent to the server (and from there to Anthropic).
//   - the result (PitchResults): the slides, their editable words, optional photos and the PDF button.
import Link from "next/link";
import { useActionState, useState } from "react";
import { generatePitchDeck } from "../pitch-actions";
import {
  MAX_PITCH_ASK,
  MAX_PITCH_COMPANY,
  MAX_PITCH_MARKET,
  MAX_PITCH_PROBLEM,
  MAX_PITCH_SOLUTION,
  MAX_PITCH_TONE,
  MAX_PITCH_TRACTION,
  MAX_PITCH_WHAT,
  PITCH_FIELDS,
  PITCH_TEMPORARY_NOTE,
  PITCH_THEMES,
} from "@/lib/pitch-formats";
import { pitchErrorMessage, type PitchState } from "@/lib/pitch-copy";
import type { SavedKit } from "@/lib/brand-kit-store";
import type { BrandKit } from "@/lib/creative-brief";
import PitchResults from "./PitchResults";

const IDLE: PitchState = { status: "idle" };

// A text box with its live character count, so a person sees the limit before the server refuses.
function Count({ value, max }: { value: string; max: number }) {
  return (
    <span className="text-sm text-fg-soft">
      {Array.from(value).length} of {max} characters
    </span>
  );
}

export default function PitchDesigner({ savedKits }: { savedKits: SavedKit[] }) {
  const [state, generate, pending] = useActionState(generatePitchDeck, IDLE);

  // Which look: "saved:<id>" or "theme:<id>". Starts on the first saved kit if there is one, else the first theme.
  const [source, setSource] = useState<string>(savedKits.length > 0 ? `saved:${savedKits[0].id}` : `theme:${PITCH_THEMES[0].id}`);
  const kit: BrandKit =
    savedKits.find((k) => `saved:${k.id}` === source)?.kit ?? PITCH_THEMES.find((t) => `theme:${t.id}` === source)?.kit ?? PITCH_THEMES[0].kit;

  // The brief fields are controlled so a refusal can keep what was typed and the counts update as the person types.
  const [company, setCompany] = useState(savedKits.length > 0 ? savedKits[0].kit.name : "");
  const [what, setWhat] = useState("");
  const [problem, setProblem] = useState("");
  const [solution, setSolution] = useState("");
  const [market, setMarket] = useState("");
  const [traction, setTraction] = useState("");
  const [ask, setAsk] = useState("");
  const [tone, setTone] = useState("");

  return (
    <>
      <form action={generate} className="card mt-8 grid max-w-5xl gap-6 p-5" aria-busy={pending}>
        <fieldset className="grid gap-3">
          <legend className="eyebrow max-sm:mx-auto max-sm:text-center">Look (colours and fonts)</legend>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Use this look</span>
            <select
              className="w-full min-w-0"
              value={source}
              onChange={(e) => {
                setSource(e.target.value);
                // Choosing a saved kit offers its name as the company name (still editable); a theme leaves what was typed.
                const picked = savedKits.find((k) => `saved:${k.id}` === e.target.value);
                if (picked) setCompany(picked.kit.name);
              }}
            >
              {savedKits.map((k) => (
                <option key={k.id} value={`saved:${k.id}`}>
                  Saved kit: {k.kit.name}
                </option>
              ))}
              {PITCH_THEMES.map((t) => (
                <option key={t.id} value={`theme:${t.id}`}>
                  Theme: {t.label}
                </option>
              ))}
            </select>
          </label>
          <span className="flex" aria-hidden="true">
            {kit.palette.map((c) => (
              <span key={c.role} className="h-8 flex-1 border border-line/30" style={{ backgroundColor: c.hex }} />
            ))}
          </span>
          <p className="eyebrow m-0 text-muted">
            {kit.fonts.heading} + {kit.fonts.body}
            {savedKits.length === 0 && (
              <>
                {" "}
                · You have no saved kits yet. <Link href="/resources/brand-kit">Make one on the Brand kit page</Link> to use your own colours and fonts.
              </>
            )}
          </p>
        </fieldset>

        <fieldset className="grid gap-4">
          <legend className="eyebrow max-sm:mx-auto max-sm:text-center">The basics</legend>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Company name</span>
            <input name={PITCH_FIELDS.company} type="text" required maxLength={MAX_PITCH_COMPANY} value={company} onChange={(e) => setCompany(e.target.value)} />
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">What does it do?</span>
            <textarea name={PITCH_FIELDS.what} required rows={2} maxLength={MAX_PITCH_WHAT} value={what} onChange={(e) => setWhat(e.target.value)} placeholder="For example: an app that helps small bakeries plan their weekly baking and cut waste" />
            <Count value={what} max={MAX_PITCH_WHAT} />
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">What problem does it solve?</span>
            <textarea name={PITCH_FIELDS.problem} required rows={2} maxLength={MAX_PITCH_PROBLEM} value={problem} onChange={(e) => setProblem(e.target.value)} placeholder="For example: small bakeries throw away a fifth of what they bake because they guess demand" />
            <Count value={problem} max={MAX_PITCH_PROBLEM} />
          </label>
        </fieldset>

        {/* All optional. The AI is told to use only what is written here and never to invent a number, so leave a box empty
            rather than guess: an empty box gives a plain, figure-free slide. */}
        <fieldset className="grid gap-4">
          <legend className="eyebrow max-sm:mx-auto max-sm:text-center">More detail (optional)</legend>
          <p className="m-0 text-fg-soft">The AI only uses what you write here and never makes up numbers. Leave a box empty rather than guess.</p>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">How does it solve it?</span>
            <textarea name={PITCH_FIELDS.solution} rows={2} maxLength={MAX_PITCH_SOLUTION} value={solution} onChange={(e) => setSolution(e.target.value)} />
            <Count value={solution} max={MAX_PITCH_SOLUTION} />
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Customers and market</span>
            <textarea name={PITCH_FIELDS.market} rows={2} maxLength={MAX_PITCH_MARKET} value={market} onChange={(e) => setMarket(e.target.value)} />
            <Count value={market} max={MAX_PITCH_MARKET} />
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Traction so far (real facts only)</span>
            <textarea name={PITCH_FIELDS.traction} rows={2} maxLength={MAX_PITCH_TRACTION} value={traction} onChange={(e) => setTraction(e.target.value)} placeholder="For example: 12 bakeries in a six-month pilot" />
            <Count value={traction} max={MAX_PITCH_TRACTION} />
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">What are you asking for?</span>
            <textarea name={PITCH_FIELDS.ask} rows={2} maxLength={MAX_PITCH_ASK} value={ask} onChange={(e) => setAsk(e.target.value)} />
            <Count value={ask} max={MAX_PITCH_ASK} />
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Tone</span>
            <input name={PITCH_FIELDS.tone} type="text" maxLength={MAX_PITCH_TONE} value={tone} onChange={(e) => setTone(e.target.value)} />
          </label>
        </fieldset>

        {state.status === "error" && (
          <p role="alert" className="alert m-0">
            {pitchErrorMessage(state.error) ?? "Sorry, that didn't work. Please try again."}
          </p>
        )}
        <div className="grid gap-2">
          <button type="submit" className="btn w-fit" disabled={pending}>
            {pending ? "Writing…" : "Write my deck"}
          </button>
          <p className="eyebrow m-0 text-muted">{PITCH_TEMPORARY_NOTE}</p>
        </div>
      </form>

      {/* Keyed on the answer, so a new answer starts fresh edits. The slides use the look chosen NOW, so changing it above
          redraws them without asking Claude again. */}
      {state.status === "done" && <PitchResults key={JSON.stringify(state.slides)} kit={kit} slides={state.slides} company={state.brief.company} brief={state.brief} />}
    </>
  );
}
