// Brand identity starter kit (a Resource): a short brief plus a few guided choices (and, optionally, inspiration files) makes a draft that you can
// edit, preview, export and, if you like, SAVE (up to 3 kits per account, private to you, usable in the Ad generator).
//
// The page is a thin Server Component: the interactive form and the result live in the BrandKitForm client
// component, the rules in `src/lib/creative-brief.ts`, the Claude call in the Server Action
// (`src/app/creative-actions.ts`), and saving in `src/app/brand-kit-actions.ts` (migration 0048). The page reads the
// account's saved kits on the server (`loadSavedKits`, limited to the owner by row level security).
//
// Signed-out visitors never get here: `src/proxy.ts` redirects every page except login to /login.
//
// COMPANIES ONLY, like all of Resources (the owner's rule, Dec 23 2026): anyone else sees a short note instead of the tool
// (`mayUseResources`, src/lib/resources-access.ts). The Server Actions behind it check again, because they can be called directly.
import BrandKitForm from "../../_components/BrandKitForm";
import SavedKitList from "../../_components/SavedKitList";
import { perAccountBudget } from "@/lib/api-limits";
import { MAX_SAVED_KITS } from "@/lib/brand-kit-store";
import { loadSavedKits } from "@/lib/saved-kits";
import { Breadcrumb } from "../../_components/Breadcrumb";
import ResourcesForCompanies from "../../_components/ResourcesForCompanies";
import { mayUseResources } from "@/lib/resources-access";

export const metadata = { title: "Brand identity starter kit" };

// The hourly limit, read from the same place the server enforces it (the id is irrelevant: only the number is used),
// so this note can never say a different number than the limit.
const HOURLY_LIMIT = perAccountBudget.creativeGenerate("-").limit;
// The same for "Check this name" (its own, lower limit: each check can run paid web searches).
const NAME_CHECK_LIMIT = perAccountBudget.nameCheck("-").limit;

export default async function BrandKitPage() {
  if (!(await mayUseResources())) return <ResourcesForCompanies title="Brand identity starter kit" />;
  const saved = await loadSavedKits();
  return (
    // `.brand-kit` (globals.css) gives this page, and only this page, sans-serif text at 16px, like the design tools page.
    // The preview and the font samples opt out with `.keep-font`, because they show the kit's own fonts.
    <div className="brand-kit">
      <Breadcrumb className="eyebrow m-0 text-muted" items={[{ label: "Resources", href: "/resources" }, { label: "Brand kit" }]} />
      <h1>Brand identity starter kit</h1>
      <p className="max-w-3xl">
        Describe a business in a sentence, then (if you like) click a few choices for its mood, personality and colours,
        and get a starting point for its brand: a name, a tagline, voice notes, a five-colour palette and a font
        pairing. No files needed, though you can add a few images or PDFs for inspiration. It is a draft to edit, not
        a finished identity.
      </p>
      {/* Privacy + honesty notes, up front: what we send, what we keep, and that AI can be wrong. */}
      <ul className="max-w-3xl">
        <li>
          What you type, the choices you click, and any images or PDFs you attach for inspiration are sent to Anthropic
          (the company behind Claude) to write the draft. Don&apos;t include anything private.
        </li>
        <li>
          We don&apos;t save your brief, your choices or your files. The kit is only kept if you choose &ldquo;Save this
          kit&rdquo;: up to {MAX_SAVED_KITS} saved kits per account, stored privately (only you can see them) until you delete
          them. If you leave this page without saving, the kit is gone, so save or export what you want to keep.
        </li>
        <li>
          You can make up to {HOURLY_LIMIT} requests an hour. A new kit and each &ldquo;Another palette&rdquo; click count
          as one request each.
        </li>
        <li>
          The draft is made by AI and can be wrong or too similar to something that already exists. Check the name
          before you use it: the &ldquo;Check this name&rdquo; button under the name looks in our company list, in domain
          names, on Wikipedia and on the web. That button sends only the name and the industry you picked to Anthropic,
          saves nothing, and counts against its own limit of {NAME_CHECK_LIMIT} checks an hour. It is a quick look, not a
          trademark search.
        </li>
      </ul>
      <SavedKitList kits={saved} />
      <BrandKitForm savedCount={saved.length} />
    </div>
  );
}
