"use client";

// The brief form of the brand identity starter kit. The result is shown by KitEditor (editable, with export and a
// preview).
//
// A KIT NEEDS ONLY TEXT AND CHOICES. One sentence in the first box is enough; every other control is an optional,
// guided way to say what the person likes (an industry, who the customers are, mood words, four personality dials,
// colour likes and dislikes, a starting colour, a name to keep). Each starts on "no preference", so touching nothing
// is valid. At the end, up to 3 inspiration images or PDFs can be attached as an OPTIONAL extra.
//
// Why a Client Component? `useActionState` gives us the Server Action's answer and a "pending" flag without
// a page reload, so the person sees "Making your kit..." and keeps what they typed. A few controls also keep a little
// state (how many mood chips are ticked, which colours are liked so they can't also be avoided). Everything here is
// a convenience: the Server Action re-checks every field (the browser can't be trusted).
import { useActionState, useState } from "react";
import { generateBrandKit } from "../creative-actions";
import KitEditor from "./KitEditor";
import { INSPIRATION_ACCEPT, INSPIRATION_FIELD, MAX_INSPIRATION_FILES, inspirationErrorMessage, precheckPicks } from "@/lib/inspiration-files";
import {
  BRIEF_COLOR_FAMILIES,
  BRIEF_CUSTOMERS,
  BRIEF_INDUSTRIES,
  BRIEF_MOODS,
  BRIEF_SCALES,
  DEFAULT_SEED_COLOR,
  MAX_AVOIDED_COLORS,
  MAX_LIKED_COLORS,
  MAX_MOODS,
  SCALE_MAX,
  SCALE_MIN,
  scaleFieldName,
  scaleWords,
  type Option,
} from "@/lib/brief-options";
import {
  BRIEF_FIELDS,
  MAX_AUDIENCE_LENGTH,
  MAX_AVOID_LENGTH,
  MAX_NAME_LENGTH,
  MAX_TONE_LENGTH,
  MAX_WHAT_LENGTH,
  emptyBrief,
  generateErrorMessage,
  type Brief,
  type GenerateState,
} from "@/lib/creative-brief";

const IDLE: GenerateState = { status: "idle" };

// `savedCount`: how many kits the account has saved (read on the server by the page), passed on to the kit editor.
export default function BrandKitForm({ savedCount }: { savedCount: number }) {
  const [state, generate, pending] = useActionState(generateBrandKit, IDLE);
  // A quick problem message for the picked files, shown before anything is uploaded (the server checks again).
  const [pickProblem, setPickProblem] = useState<string | null>(null);
  // After an error or a result the form is refilled with what the person typed and ticked (React resets a form after
  // an action, so the values come back through `defaultValue` / initial state; the `key` makes them apply to the new state).
  const values = state.status === "idle" ? emptyBrief() : state.values;
  const formKey = state.status === "idle" ? "idle" : JSON.stringify(values);

  return (
    <>
      {/* WIDE LAYOUT: from `lg` up the form is two columns (see BriefFields for which block goes where). Below `lg` it is
          one column in the same order as before, so a phone is unchanged. Each direct child of this grid is placed
          explicitly, so the DOM order (and so the tab and screen-reader order) never changes.
          `grid-cols-1` is `minmax(0, 1fr)`: without it the single column is `auto`, as wide as its widest field
          (a textarea's default width, 324px), which pushed the form past a 320px screen where the page's sideways
          clipping hid the right-hand end of every field (WCAG 1.4.10 Reflow). */}
      <form key={formKey} action={generate} className="card mt-8 grid max-w-6xl grid-cols-1 gap-6 p-5 lg:grid-cols-2 lg:gap-x-10" aria-busy={pending}>
        <BriefFields values={values} />
        <label className="grid grid-cols-1 gap-1 lg:col-span-2">
          <span className="eyebrow">Inspiration files (optional): up to {MAX_INSPIRATION_FILES} images or PDFs</span>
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
          <span className="text-sm text-fg-soft">
            You do not need any. Mood boards, photos, a competitor&apos;s look, a style guide: the AI uses them for feeling, not to copy.
            Files are sent to Anthropic with your brief and are not kept. Choose them again if you retry.
          </span>
        </label>
        {pickProblem && (
          <p role="alert" className="alert m-0 lg:col-span-2">
            {pickProblem}
          </p>
        )}
        <button type="submit" className="btn w-fit lg:col-span-2" disabled={pending || pickProblem !== null}>
          {pending ? "Making your kit…" : "Generate kit"}
        </button>
        {state.status === "error" && (
          <p role="alert" className="alert m-0 lg:col-span-2">
            {generateErrorMessage(state.error)}
          </p>
        )}
      </form>

      {/* The key restarts the editor (and drops edits) whenever a NEW kit arrives. */}
      {state.status === "done" && <KitEditor key={JSON.stringify(state.kit)} kit={state.kit} brief={state.values} savedCount={savedCount} />}
    </>
  );
}

// All the controls. A separate component INSIDE the keyed form, so its little state (the ticked chips, the colour
// picker) restarts from `values` whenever the form is refilled.
// A NOTE ON `grid-cols-1` ON EVERY `<label className="grid ...">` BELOW AND IN AdGenerator / PitchDesigner: a grid with no
// template has ONE automatic column, which grows to the widest thing inside it (a file picker or a textarea has a
// built-in width of about 320 to 350px). On a 320px phone that column was wider than the screen and the page's sideways
// clipping hid the end of the field. `grid-cols-1` is `minmax(0, 1fr)`: exactly the width available, never more
// (WCAG 1.4.10 Reflow).
function BriefFields({ values }: { values: Brief }) {
  const [moods, setMoods] = useState<string[]>(values.moods);
  const [liked, setLiked] = useState<string[]>(values.likedColors);
  const [avoided, setAvoided] = useState<string[]>(values.avoidedColors);
  const [seedOn, setSeedOn] = useState(values.seedColor !== "");
  const [seedColor, setSeedColor] = useState(values.seedColor || DEFAULT_SEED_COLOR);

  // These blocks are direct children of the form's two-column grid (from `lg`): "what" spans both columns; the left
  // column holds About, Colour and Avoid; the right column holds Personality, which is as tall as the three on the left
  // (`lg:row-span-3`). Placement is by class, not by moving the markup, so the order in the DOM is unchanged.
  return (
    <>
      <label className="grid grid-cols-1 gap-1 lg:col-span-2">
        <span className="eyebrow">What does the business do?</span>
        <textarea
          name={BRIEF_FIELDS.what}
          rows={3}
          required
          maxLength={MAX_WHAT_LENGTH}
          defaultValue={values.what}
          placeholder="For example: a neighbourhood bakery that makes sourdough and sells it from a small shop."
        />
        <span className="text-sm text-fg-soft">One sentence is enough. Everything below is optional: leave it alone and we will choose for you.</span>
      </label>

      <fieldset className="grid min-w-0 content-start gap-4 lg:col-start-1">
        <legend className="eyebrow">About the business</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label="Industry" name={BRIEF_FIELDS.industry} options={BRIEF_INDUSTRIES} value={values.industry} />
          <SelectField label="Who are the customers?" name={BRIEF_FIELDS.customers} options={BRIEF_CUSTOMERS} value={values.customers} />
        </div>
        <label className="grid grid-cols-1 gap-1">
          <span className="eyebrow">More about who it is for</span>
          <input name={BRIEF_FIELDS.audience} type="text" maxLength={MAX_AUDIENCE_LENGTH} defaultValue={values.audience} placeholder="For example: families in the neighbourhood, early risers" />
        </label>
        <label className="grid grid-cols-1 gap-1">
          <span className="eyebrow">Already have a name?</span>
          <input name={BRIEF_FIELDS.name} type="text" maxLength={MAX_NAME_LENGTH} defaultValue={values.name} placeholder="Leave empty and we will suggest one" />
          <span className="text-sm text-fg-soft">If you give one, the kit keeps it exactly as written.</span>
        </label>
      </fieldset>

      <fieldset className="grid min-w-0 content-start gap-4 lg:col-start-2 lg:row-span-3 lg:row-start-2">
        <legend className="eyebrow">Personality</legend>
        <ChipGroup
          label={`Mood words (pick up to ${MAX_MOODS})`}
          name={BRIEF_FIELDS.mood}
          options={BRIEF_MOODS}
          selected={moods}
          onChange={setMoods}
          max={MAX_MOODS}
        />
        <label className="grid grid-cols-1 gap-1">
          <span className="eyebrow">Any other words for the tone?</span>
          <input name={BRIEF_FIELDS.tone} type="text" maxLength={MAX_TONE_LENGTH} defaultValue={values.tone} placeholder="For example: blunt, a little cheeky" />
        </label>
        <div className="grid gap-3">
          <p className="m-0 text-sm text-fg-soft">Move each dial toward the side that fits. Leave it in the middle if you have no preference.</p>
          {BRIEF_SCALES.map((scale) => (
            <fieldset key={scale.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-0 p-0">
              <legend className="sr-only">
                {scale.low} to {scale.high}
              </legend>
              <span className="w-28 text-right text-sm font-bold" aria-hidden="true">
                {scale.low}
              </span>
              <span className="flex items-center gap-4">
                {Array.from({ length: SCALE_MAX - SCALE_MIN + 1 }, (_, i) => SCALE_MIN + i).map((position) => (
                  <input
                    key={position}
                    type="radio"
                    name={scaleFieldName(scale.id)}
                    value={position}
                    defaultChecked={values.scales[scale.id] === position}
                    aria-label={`${scale.low} to ${scale.high}: ${scaleWords(scale, position)}`}
                    className="size-5"
                  />
                ))}
              </span>
              <span className="w-28 text-sm font-bold" aria-hidden="true">
                {scale.high}
              </span>
            </fieldset>
          ))}
        </div>
      </fieldset>

      <fieldset className="grid min-w-0 content-start gap-4 lg:col-start-1">
        <legend className="eyebrow">Colour</legend>
        <ChipGroup
          label={`Colours you like (up to ${MAX_LIKED_COLORS})`}
          name={BRIEF_FIELDS.likeColor}
          options={BRIEF_COLOR_FAMILIES}
          selected={liked}
          onChange={setLiked}
          max={MAX_LIKED_COLORS}
          blocked={avoided}
          blockedNote="You chose this as a colour to avoid"
          dots
        />
        <ChipGroup
          label={`Colours to avoid (up to ${MAX_AVOIDED_COLORS})`}
          name={BRIEF_FIELDS.dislikeColor}
          options={BRIEF_COLOR_FAMILIES}
          selected={avoided}
          onChange={setAvoided}
          max={MAX_AVOIDED_COLORS}
          blocked={liked}
          blockedNote="You chose this as a colour you like"
          dots
        />
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2">
            <input type="checkbox" name={BRIEF_FIELDS.seedOn} checked={seedOn} onChange={(e) => setSeedOn(e.target.checked)} className="size-5" />
            <span className="text-sm font-bold">Start from a colour I already like</span>
          </label>
          {/* Picking a colour ticks the box (a colour input always has SOME value, so the box says whether to use it). */}
          <input
            type="color"
            name={BRIEF_FIELDS.seedColor}
            value={seedColor}
            aria-label="Starting colour"
            onChange={(e) => {
              setSeedColor(e.target.value);
              setSeedOn(true);
            }}
            className="h-9 w-14 cursor-pointer p-0"
          />
          {seedOn && <span className="text-sm text-fg-soft">We will build the palette around {seedColor}.</span>}
        </div>
      </fieldset>

      <label className="grid grid-cols-1 gap-1 lg:col-start-1">
        <span className="eyebrow">Anything to avoid? (optional)</span>
        <input name={BRIEF_FIELDS.avoid} type="text" maxLength={MAX_AVOID_LENGTH} defaultValue={values.avoid} placeholder="For example: puns, anything that looks like a bank" />
      </label>
    </>
  );
}

function SelectField({ label, name, options, value }: { label: string; name: string; options: readonly Option[]; value: string }) {
  return (
    // `min-w-0` + `w-full`: a select is as wide as its longest option unless told otherwise, which pushed the second
    // one out of the card in the two-column row.
    <label className="grid grid-cols-1 min-w-0 gap-1">
      <span className="eyebrow">{label}</span>
      <select name={name} defaultValue={value} className="w-full min-w-0">
        <option value="">Not sure / something else</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

// A group of tick-boxes drawn as chips. A chip is a REAL checkbox (keyboard and screen readers just work) that is
// visually hidden, with two looks drawn next to it: an outlined chip when off and a solid chip with a tick when on, so
// the state is never colour alone. Once `max` are ticked the others are disabled (dashed outline, soft text), and a
// chip in `blocked` is disabled with a reason (so a colour can't be both liked and avoided). The server enforces all of
// this again.
function ChipGroup({
  label,
  name,
  options,
  selected,
  onChange,
  max,
  blocked = [],
  blockedNote,
  dots = false,
}: {
  label: string;
  name: string;
  options: readonly (Option & { sample?: string })[];
  selected: string[];
  onChange: (next: string[]) => void;
  max: number;
  blocked?: string[];
  blockedNote?: string;
  dots?: boolean;
}) {
  return (
    <fieldset className="grid gap-2 border-0 p-0">
      <legend className="mb-1 text-sm font-bold">{label}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => {
          const checked = selected.includes(o.id);
          const isBlocked = blocked.includes(o.id);
          const disabled = isBlocked || (!checked && selected.length >= max);
          const dot = dots && o.sample ? <span aria-hidden="true" className="inline-block size-3 rounded-full border border-line" style={{ backgroundColor: o.sample }} /> : null;
          return (
            <label key={o.id} className={disabled ? "cursor-not-allowed text-fg-soft" : "cursor-pointer"} title={isBlocked ? blockedNote : undefined}>
              <input
                type="checkbox"
                name={name}
                value={o.id}
                checked={checked}
                disabled={disabled}
                onChange={(e) => onChange(e.target.checked ? [...selected, o.id] : selected.filter((id) => id !== o.id))}
                className="peer sr-only"
              />
              {/* The utilities sit on these plain wrappers, not on the .chip elements: the chip classes set their own
                  `display`, which would beat a `hidden` utility put on the same element. */}
              <span className="peer-checked:hidden peer-focus-visible:outline-3 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-fg">
                <span className="chip chip-off">
                  {dot}
                  {o.label}
                </span>
              </span>
              <span className="hidden peer-checked:inline peer-focus-visible:outline-3 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-fg">
                <span className="chip chip-on">
                  <span aria-hidden="true">✓</span>
                  {dot}
                  {o.label}
                </span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
