// Brand identity starter kit (a Resource) — STAGE 2: the form works and shows a read-only draft.
//
// The page is a thin Server Component: the interactive form and the result live in the BrandKitForm client
// component, the rules in `src/lib/creative-brief.ts`, and the Claude call in the Server Action
// (`src/app/creative-actions.ts`). Later stages add an editable result and export (Stage 3) and a brand preview (Stage 4).
//
// Signed-out visitors never get here: `src/proxy.ts` redirects every page except login to /login.
import Link from "next/link";
import BrandKitForm from "../../_components/BrandKitForm";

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
      {/* Privacy + honesty notes, up front: what we send, what we keep, and that AI can be wrong. */}
      <ul className="max-w-2xl">
        <li>
          What you type here is sent to Anthropic (the company behind Claude) to write the draft. Don&apos;t include
          anything private.
        </li>
        <li>We don&apos;t save your brief or the kit. If you leave this page, they are gone.</li>
        <li>
          The draft is made by AI and can be wrong or too similar to something that already exists. Check the name
          before you use it.
        </li>
      </ul>
      <BrandKitForm />
    </>
  );
}
