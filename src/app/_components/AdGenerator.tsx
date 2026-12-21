"use client";

// The Social ad generator (Resources > Ad generator): pick a brand kit, write a short brief, pick a size, and get three
// ads to edit and download as a PDF. NOTHING IS SAVED: the page says so, and the ads live only in React state.
//
// THE PARTS
//   - the kit picker: a saved kit (read on the server, private to the account), the built-in starter kit, or a
//     brand-kit.json file from the Brand kit page. A file is read IN THE BROWSER and checked with the same validator as
//     everything else (`parseKitFile`); it is never uploaded anywhere.
//   - the brief form: posts to the `generateAdCopy` Server Action (which checks the session and the budget and asks Claude).
//   - the result (AdResults): the ads, their editable words and the PDF button.
// The kit is used only here in the browser, to colour the ads, so choosing another kit redraws the ads without asking
// Claude again. Only the brief's words are sent to the server (and from there to Anthropic).
import Link from "next/link";
import { useActionState, useState } from "react";
import { generateAdCopy } from "../ad-actions";
import {
  AD_FIELDS,
  AD_FORMATS,
  AD_GOALS,
  AD_TEMPORARY_NOTE,
  MAX_AD_AUDIENCE,
  MAX_AD_BENEFIT,
  MAX_AD_BRAND,
  MAX_AD_OFFER,
  MAX_AD_PROOF,
  MAX_AD_TONE,
  MAX_AD_USP,
} from "@/lib/ad-formats";
import { adErrorMessage, type AdState } from "@/lib/ad-copy";
import { MAX_KIT_FILE_CHARS, STARTER_KIT, kitFileErrorMessage, parseKitFile, type SavedKit } from "@/lib/brand-kit-store";
import type { BrandKit } from "@/lib/creative-brief";
import AdResults from "./AdResults";

const IDLE: AdState = { status: "idle" };

// A kit's voice notes as a starting "tone" for the brief: as many WHOLE notes, joined with "; ", as fit the tone limit
// (a note is never cut in the middle of a word). The person can edit it.
function toneFromKit(kit: BrandKit): string {
  let tone = "";
  for (const note of kit.voice) {
    const next = tone === "" ? note : `${tone}; ${note}`;
    if (Array.from(next).length > MAX_AD_TONE) break;
    tone = next;
  }
  // The first note alone can be longer than the limit: then cut it rather than start with nothing.
  return tone === "" ? Array.from(kit.voice[0] ?? "").slice(0, MAX_AD_TONE).join("") : tone;
}

// What to show in the brand-name box for a kit: its name, except the starter kit (whose name is a placeholder).
function brandFromKit(kit: BrandKit, isStarter: boolean): string {
  return isStarter ? "" : kit.name;
}

export default function AdGenerator({ savedKits }: { savedKits: SavedKit[] }) {
  const [state, generate, pending] = useActionState(generateAdCopy, IDLE);

  // Which kit: "starter", "file", or "saved:<id>". Starts on the first saved kit if there is one.
  const [source, setSource] = useState<string>(savedKits.length > 0 ? `saved:${savedKits[0].id}` : "starter");
  const [fileKit, setFileKit] = useState<BrandKit | null>(null);
  const [fileProblem, setFileProblem] = useState<string | null>(null);

  const kit: BrandKit =
    source === "file" && fileKit !== null
      ? fileKit
      : (savedKits.find((k) => `saved:${k.id}` === source)?.kit ?? STARTER_KIT);

  // The brief fields are controlled so choosing a kit can fill the brand name and tone (both stay editable).
  const first = savedKits.length > 0 ? savedKits[0].kit : STARTER_KIT;
  const [brand, setBrand] = useState(brandFromKit(first, first === STARTER_KIT));
  const [offer, setOffer] = useState("");
  const [usp, setUsp] = useState("");
  const [benefit, setBenefit] = useState("");
  const [proof, setProof] = useState("");
  const [goal, setGoal] = useState("");
  const [audience, setAudience] = useState("");
  const [tone, setTone] = useState(toneFromKit(first));
  const [format, setFormat] = useState<string>(AD_FORMATS[0].id);

  function chooseKit(next: string, nextKit: BrandKit) {
    setSource(next);
    setBrand(brandFromKit(nextKit, nextKit === STARTER_KIT));
    setTone(toneFromKit(nextKit));
  }

  // Reads the chosen file in the browser. A file far bigger than any kit is refused before it is read.
  async function onFile(file: File | undefined) {
    setFileProblem(null);
    if (!file) return;
    if (file.size > MAX_KIT_FILE_CHARS * 4) {
      setFileProblem(kitFileErrorMessage("too_big") ?? "That file is too big.");
      return;
    }
    const result = parseKitFile(await file.text());
    if (!result.ok) {
      setFileProblem(kitFileErrorMessage(result.error) ?? "That file isn't a brand kit.");
      return;
    }
    setFileKit(result.kit);
    chooseKit("file", result.kit);
  }

  return (
    <>
      <form action={generate} className="card mt-8 grid max-w-5xl gap-6 p-5" aria-busy={pending}>
        {/* Phones (owner, Dec 18 2026): every legend below is centred on the fieldset line (`mx-auto text-center`), and the fieldsets no longer carry `min-w-0` (so they keep the browser default minimum width). */}
        <fieldset className="grid gap-3">
          <legend className="eyebrow max-sm:mx-auto max-sm:text-center">Brand kit (colours and fonts)</legend>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Use this kit</span>
            <select className="w-full min-w-0"
              value={source}
              onChange={(e) => {
                const value = e.target.value;
                const picked = value === "file" ? fileKit : value === "starter" ? STARTER_KIT : (savedKits.find((k) => `saved:${k.id}` === value)?.kit ?? null);
                if (picked) chooseKit(value, picked);
              }}
            >
              {savedKits.map((k) => (
                <option key={k.id} value={`saved:${k.id}`}>
                  Saved: {k.kit.name}
                </option>
              ))}
              <option value="starter">Starter colours (a plain example)</option>
              {fileKit !== null && <option value="file">From file: {fileKit.name}</option>}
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
                · You have no saved kits yet. <Link href="/resources/brand-kit">Make one on the Brand kit page</Link> and save it, or load a file below.
              </>
            )}
          </p>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Or load a brand-kit.json file (read in your browser, not uploaded)</span>
            <input type="file" className="w-full min-w-0" accept=".json,application/json" onChange={(e) => onFile(e.target.files?.[0])} />
          </label>
          {fileProblem && (
            <p role="alert" className="alert m-0">
              {fileProblem}
            </p>
          )}
        </fieldset>

        <fieldset className="grid gap-4">
          <legend className="eyebrow max-sm:mx-auto max-sm:text-center">What is the ad for?</legend>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Brand name</span>
            <input name={AD_FIELDS.brand} type="text" required maxLength={MAX_AD_BRAND} value={brand} onChange={(e) => setBrand(e.target.value)} />
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">What do you want to advertise?</span>
            <textarea
              name={AD_FIELDS.offer}
              required
              rows={3}
              maxLength={MAX_AD_OFFER}
              value={offer}
              onChange={(e) => setOffer(e.target.value)}
              placeholder="For example: a neighbourhood bakery's new sourdough subscription, delivered weekly"
            />
            <span className="text-sm text-fg-soft">
              {Array.from(offer).length} of {MAX_AD_OFFER} characters. Only say what is true: the AI won&apos;t invent prices or offers.
            </span>
          </label>
        </fieldset>

        {/* The marketing basics: all optional, all plain text the person can edit. The server turns them into lines of the
            brief (between the DATA markers); the goal is an id from OUR list. The AI is told to use only what is written here. */}
        <fieldset className="grid gap-4">
          <legend className="eyebrow max-sm:mx-auto max-sm:text-center">Marketing basics (optional)</legend>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">What makes you different? (your USP)</span>
            <textarea
              name={AD_FIELDS.usp}
              rows={2}
              maxLength={MAX_AD_USP}
              value={usp}
              onChange={(e) => setUsp(e.target.value)}
              placeholder="For example: every loaf is baked the morning it is delivered, never the day before"
            />
            <span className="text-sm text-fg-soft">
              {Array.from(usp).length} of {MAX_AD_USP} characters. Your unique selling proposition: the one thing you do that others
              don&apos;t, or do better.
            </span>
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">What does the customer get?</span>
            <textarea
              name={AD_FIELDS.benefit}
              rows={2}
              maxLength={MAX_AD_BENEFIT}
              value={benefit}
              onChange={(e) => setBenefit(e.target.value)}
              placeholder="For example: fresh bread without a trip to the shop"
            />
            <span className="text-sm text-fg-soft">
              {Array.from(benefit).length} of {MAX_AD_BENEFIT} characters. The result for them, not what you do.
            </span>
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Proof you can back up</span>
            <input name={AD_FIELDS.proof} type="text" maxLength={MAX_AD_PROOF} value={proof} onChange={(e) => setProof(e.target.value)} placeholder="For example: 4.9 stars from 300 neighbours" />
            <span className="text-sm text-fg-soft">
              {Array.from(proof).length} of {MAX_AD_PROOF} characters. Used exactly as you write it, so only add what is true.
            </span>
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Who is it for?</span>
            <input name={AD_FIELDS.audience} type="text" maxLength={MAX_AD_AUDIENCE} value={audience} onChange={(e) => setAudience(e.target.value)} />
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Tone</span>
            <input name={AD_FIELDS.tone} type="text" maxLength={MAX_AD_TONE} value={tone} onChange={(e) => setTone(e.target.value)} />
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">What should the ad get people to do?</span>
            <select name={AD_FIELDS.goal} className="w-full min-w-0" value={goal} onChange={(e) => setGoal(e.target.value)}>
              <option value="">No goal chosen</option>
              {AD_GOALS.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.label}
                </option>
              ))}
            </select>
          </label>
        </fieldset>

        <fieldset className="grid gap-2">
          <legend className="eyebrow max-sm:mx-auto max-sm:text-center">Ad size</legend>
          {AD_FORMATS.map((f) => (
            <label key={f.id} className="flex items-center gap-2">
              <input type="radio" name={AD_FIELDS.format} value={f.id} checked={format === f.id} onChange={() => setFormat(f.id)} />
              <span>
                {f.label}, {f.width} × {f.height}: {f.where}
              </span>
            </label>
          ))}
        </fieldset>

        {state.status === "error" && (
          <p role="alert" className="alert m-0">
            {adErrorMessage(state.error) ?? "Sorry, that didn't work. Please try again."}
          </p>
        )}
        <div className="grid gap-2">
          <button type="submit" className="btn w-fit" disabled={pending}>
            {pending ? "Writing…" : "Write my ads"}
          </button>
          <p className="eyebrow m-0 text-muted">{AD_TEMPORARY_NOTE}</p>
        </div>
      </form>

      {/* Keyed on the answer, so a new answer starts fresh edits. The ads use the kit chosen NOW, so changing the kit
          above redraws them without asking Claude again. */}
      {state.status === "done" && <AdResults key={JSON.stringify(state.variants)} kit={kit} variants={state.variants} formatId={state.brief.format} />}
    </>
  );
}
