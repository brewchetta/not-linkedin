// Pitch deck designer (a Resource): write a short brief, get a six-slide deck (title, problem, solution, market, traction, ask) to edit,
// and download it as a PDF. Decks are NEVER saved (the page says so); only brand kits can be saved (Resources > Brand kit).
//
// FOR PEOPLE ONLY (the owner's rule, Dec 21 2026): a company account sees a short explanation instead of the tool. This page check is a
// courtesy; the real rule is in the Server Action (`src/app/pitch-actions.ts`), which re-checks the account type, because anyone
// signed in can call an action directly. The Resources index also hides the card from companies (`audience` in src/lib/resources.ts).
//
// The page is a thin Server Component: the interactive form and the result live in the PitchDesigner client component, the rules in
// `src/lib/pitch-copy.ts` / `pitch-layout.ts` / `pdf-image.ts`, and the Claude call in the Server Action. The page reads the account's
// saved kits on the server (`loadSavedKits`, limited to the owner by row level security).
//
// Signed-out visitors never get here: `src/proxy.ts` redirects every page except login to /login.
import Link from "next/link";
import { redirect } from "next/navigation";
import PitchDesigner from "../../_components/PitchDesigner";
import { createClient } from "@/lib/supabase/server";
import { perAccountBudget } from "@/lib/api-limits";
import { PITCH_TEMPORARY_NOTE } from "@/lib/pitch-formats";
import { UNSPLASH_LICENSE_URL, UNSPLASH_NOTE } from "@/lib/ad-photo";
import { loadSavedKits } from "@/lib/saved-kits";
import { Breadcrumb } from "../../_components/Breadcrumb";

export const metadata = { title: "Pitch deck designer" };

// The hourly limit, read from the same place the server enforces it (the id is irrelevant: only the number is used), so this note can
// never say a different number than the limit. The same for photo searches.
const HOURLY_LIMIT = perAccountBudget.pitchGenerate("-").limit;
const PHOTO_LIMIT = perAccountBudget.unsplash("-").limit;

export default async function PitchDeckPage() {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  // Only a person may use this tool: anything but exactly "person" (a company, a missing row) gets the explanation.
  const { data: account } = await supabase.from("accounts").select("account_type").eq("id", auth.user.id).maybeSingle();
  if (account?.account_type !== "person") {
    return (
      <div className="pitch-deck">
        <Breadcrumb className="eyebrow mb-4 mt-0 text-muted" items={[{ label: "Resources", href: "/resources" }, { label: "Pitch deck" }]} />
        <h1>Pitch deck designer</h1>
        <p>This tool is for people. Company accounts can&apos;t use it.</p>
      </div>
    );
  }

  const savedKits = await loadSavedKits();
  return (
    // `.pitch-deck` (globals.css) gives this page, and only this page, sans-serif text at 16px, like the ad generator.
    <div className="pitch-deck">
      <Breadcrumb className="eyebrow mb-4 mt-0 text-muted" items={[{ label: "Resources", href: "/resources" }, { label: "Pitch deck" }]} />
      <h1>Pitch deck designer</h1>
      <p>
        Tell us about your company and get a six-slide pitch deck (title, problem, solution, market, traction and the ask), drawn in your
        brand kit&apos;s colours and fonts or one of our themes. Edit the words, then download the deck as a PDF.
      </p>
      {/* A heads-up for small screens only (`md:hidden`: it disappears from tablet width up, where it would be pointless). The deck's options
          are many, so they are easiest to use with more room. */}
      <p role="note" className="alert-notice md:hidden">
        This tool works best on a tablet or a larger screen. You can use it on a phone, but there is more to scroll through.
      </p>
      {/* Privacy + honesty notes, up front: what we send, what we keep, and that AI can be wrong. */}
      <ul className="grid max-w-6xl gap-3">
        <li>
          <strong>{PITCH_TEMPORARY_NOTE}</strong>
        </li>
        <li>
          What you type in the brief is sent to Anthropic (the company behind Claude) to write the slides. Your brand kit&apos;s colours and fonts
          stay in your browser. Don&apos;t include anything private or confidential.
        </li>
        <li>
          The words are written by AI and can be wrong. We tell it never to make up numbers, but check every slide, and make sure it only says
          things that are true about your company before you show it to anyone.
        </li>
        <li>You can write decks up to {HOURLY_LIMIT} times an hour.</li>
        <li>
          Pictures are optional. Search for photos on Unsplash, or add a picture from your computer, and write the copyright or credit line that is
          printed under it. What you type in a photo search is sent to Unsplash, and its photos load from Unsplash&apos;s servers. Pictures from your
          computer stay in your browser: we don&apos;t upload or save them, and they are not sent to Anthropic. You can search for photos up to{" "}
          {PHOTO_LIMIT} times an hour.
        </li>
        <li>
          {UNSPLASH_NOTE}{" "}
          <a href={UNSPLASH_LICENSE_URL} target="_blank" rel="noopener noreferrer">
            Unsplash License
          </a>
        </li>
        <li>
          The slides are pictures: the PDF is not editable text. To keep your colours and fonts for next time, save a kit on the{" "}
          <Link href="/resources/brand-kit">Brand kit page</Link> (up to 3, private to you).
        </li>
      </ul>
      <PitchDesigner savedKits={savedKits} />
    </div>
  );
}
