// Social ad generator (a Resource): pick a brand kit, write a short brief and an ad size, get three ad variants to edit,
// and download them as a PDF. Ads are NEVER saved (the page says so); only brand kits can be saved (Resources > Brand kit).
//
// The page is a thin Server Component: the interactive form and the result live in the AdGenerator client component,
// the rules in `src/lib/ad-copy.ts` / `ad-layout.ts` / `pdf-image.ts`, and the Claude call in the Server Action
// (`src/app/ad-actions.ts`). The page reads the account's saved kits on the server (`loadSavedKits`, limited to the
// owner by row level security).
//
// Signed-out visitors never get here: `src/proxy.ts` redirects every page except login to /login.
//
// COMPANIES ONLY, like all of Resources (the owner's rule, Dec 23 2026): anyone else sees a short note instead of the tool
// (`mayUseResources`, src/lib/resources-access.ts). The ad-writing Server Action (`generateAdCopy`) checks again, because it can be
// called directly. The photo search actions (`ad-image-actions.ts`) are NOT limited to companies: the people-only Pitch deck designer
// uses them too, and they only search Unsplash under each account's own budget, touching no one's data.
import Link from "next/link";
import AdGenerator from "../../_components/AdGenerator";
import { perAccountBudget } from "@/lib/api-limits";
import { AD_TEMPORARY_NOTE } from "@/lib/ad-formats";
import { UNSPLASH_LICENSE_URL, UNSPLASH_NOTE } from "@/lib/ad-photo";
import { loadSavedKits } from "@/lib/saved-kits";
import { Breadcrumb } from "../../_components/Breadcrumb";
import ResourcesForCompanies from "../../_components/ResourcesForCompanies";
import { mayUseResources } from "@/lib/resources-access";

export const metadata = { title: "Social ad generator" };

// The hourly limit, read from the same place the server enforces it (the id is irrelevant: only the number is used),
// so this note can never say a different number than the limit.
const HOURLY_LIMIT = perAccountBudget.adGenerate("-").limit;
// The same for photo searches (Unsplash allows the whole site only 50 calls an hour, so each account gets a small share).
const PHOTO_LIMIT = perAccountBudget.unsplash("-").limit;

export default async function AdGeneratorPage() {
  if (!(await mayUseResources())) return <ResourcesForCompanies title="Social ad generator" />;
  const savedKits = await loadSavedKits();
  return (
    // `.ad-generator` (globals.css) gives this page, and only this page, sans-serif text at 16px, like the design tools page.
    <div className="ad-generator">
      <Breadcrumb className="eyebrow m-0 text-muted" items={[{ label: "Resources", href: "/resources" }, { label: "Ad generator" }]} />
      <h1>Social ad generator</h1>
      <p>
        Tell us what you want to advertise, pick a size, and get three different ads (a headline and a button each), drawn in
        your brand kit&apos;s colours and fonts. Edit the words, then download the ads as a PDF.
      </p>
      {/* Privacy + honesty notes, up front: what we send, what we keep, and that AI can be wrong. */}
      <ul className="grid max-w-6xl gap-3">
        <li>
          <strong>{AD_TEMPORARY_NOTE}</strong>
        </li>
        <li>
          What you type in the brief is sent to Anthropic (the company behind Claude) to write the ads. Your brand kit&apos;s
          colours and fonts stay in your browser. Don&apos;t include anything private.
        </li>
        <li>
          The words are written by AI and can be wrong. Check every ad before you use it, and make sure it only says things
          that are true about your business.
        </li>
        <li>You can write ads up to {HOURLY_LIMIT} times an hour.</li>
        <li>
          Pictures are optional. Search for photos on Unsplash, or add a picture from your computer, and write the copyright or
          credit line that is printed under it. What you type in a photo search is sent to Unsplash, and its photos load from
          Unsplash&apos;s servers. Pictures from your computer stay in your browser: we don&apos;t upload or save them, and they are
          not sent to Anthropic. You can search for photos up to {PHOTO_LIMIT} times an hour.
        </li>
        <li>
          {UNSPLASH_NOTE}{" "}
          <a href={UNSPLASH_LICENSE_URL} target="_blank" rel="noopener noreferrer">
            Unsplash License
          </a>
        </li>
        <li>
          The ads are pictures: the PDF is not editable text. To keep your colours and fonts for next time, save a kit on
          the <Link href="/resources/brand-kit">Brand kit page</Link> (up to 3, private to you).
        </li>
      </ul>
      <AdGenerator savedKits={savedKits} />
    </div>
  );
}
