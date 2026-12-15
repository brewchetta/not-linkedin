// Brand identity starter kit (a Resource) — STAGE 0 SCAFFOLD.
//
// This stage is only the page shell: the brief form is drawn so we can agree on the fields, but it
// is not connected to anything yet (no Server Action, no Claude call, no stored data).
// Later stages add: the pure brief/kit rules (Stage 1), the Server Action with budgets (Stage 2),
// the editable output and export (Stage 3) and the brand preview (Stage 4).
//
// WHY a Server Component? There is nothing interactive yet, so no client JavaScript is needed.
// Signed-out visitors never get here: `src/proxy.ts` redirects every page except login to /login.
import Link from "next/link";

export const metadata = { title: "Brand identity starter kit | NotLinkedIn" };

export default function BrandKitPage() {
  return (
    <>
      <p className="label-mono m-0 text-muted">
        <Link href="/resources">Resources</Link> / Brand kit
      </p>
      <h1>Brand identity starter kit</h1>
      <p className="max-w-2xl">
        Describe a business in a few lines and get a starting point for its brand: a name, a tagline, voice notes, a
        five-colour palette and a font pairing. It is a draft to edit, not a finished identity.
      </p>

      {/* Not wired up yet: the fieldset is disabled so nothing can be submitted. */}
      <form className="panel mt-8 grid max-w-2xl gap-4 p-5" aria-describedby="brand-kit-status">
        <fieldset disabled className="m-0 grid gap-4 border-0 p-0">
          <label className="grid gap-1">
            <span className="label-mono">What does the business do?</span>
            <textarea name="what" rows={3} />
          </label>
          <label className="grid gap-1">
            <span className="label-mono">Who is it for?</span>
            <textarea name="audience" rows={2} />
          </label>
          <label className="grid gap-1">
            <span className="label-mono">Tone words (for example: warm, blunt, playful)</span>
            <input name="tone" type="text" />
          </label>
          <label className="grid gap-1">
            <span className="label-mono">Things to avoid</span>
            <input name="avoid" type="text" />
          </label>
          <button type="submit" className="btn-punk">
            Generate kit
          </button>
        </fieldset>
        <p id="brand-kit-status" className="tag m-0 w-fit">
          Coming next: this form is not connected yet.
        </p>
      </form>
    </>
  );
}
