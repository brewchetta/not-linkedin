// The list of pages in the "Resources" section (the /resources index draws one card per entry).
//
// Pure data with no framework imports, so a test can check every `href` really is a page.
// To add a resource: add a page under `src/app/resources/<slug>/page.tsx`, then one entry here. The new page must call
// `mayUseResources()` (src/lib/resources-access.ts) and any Server Action it uses must check `canUseResources`:
// a drift test in resources.test.ts fails if a page forgets.
//
// COMPANIES ONLY (the owner's rule, Dec 23 2026): the whole Resources section is for company accounts. Four locks, from
// courtesy to real:
//   1. the nav bar shows the link to companies only (SiteNav.tsx);
//   2. the index and every resource page show a short "for company accounts" note to anyone else (resources-access.ts);
//   3. every Server Action those pages call re-checks the account type, because anyone signed in can call an action
//      directly, whatever page they are on;
//   4. the one action that WRITES data through an RPC, saving a brand kit, is refused by the database too
//      (`save_brand_kit`, migration 0064), because anyone with the public API key can call an RPC directly.
// The Pitch deck designer used to be here; it is for people only, so it moved to /pitch-deck.

export interface Resource {
  /** The last part of the address: /resources/<slug>. Lower-case letters, digits and dashes. */
  slug: string;
  title: string;
  /** One or two sentences for the card on the index page. */
  description: string;
}

export const RESOURCES: readonly Resource[] = [
  {
    slug: "cost-estimator",
    title: "App feature cost estimator",
    description:
      "Estimate the monthly cost of running an app: hosting, database, email, payments, AI features and more. " +
      "See what to charge per user and how the bill grows from 10 to 10 million users.",
  },
  {
    slug: "brand-kit",
    title: "Brand identity starter kit",
    description:
      "Describe a business in a few lines and get a draft brand: name, tagline, voice notes, a five-colour " +
      "palette and a font pairing. Save up to 3 kits to use in other tools. (In progress.)",
  },
  {
    slug: "ad-generator",
    title: "Social ad generator",
    description:
      "Pick a saved brand kit, describe what you want to advertise and get three ad ideas (headline and button) " +
      "in square, story or wide sizes. Edit them and download a PDF. Ads are temporary and never saved.",
  },
  {
    slug: "social-calendar",
    title: "Social media calendar",
    description:
      "Upload a social media trend report (PDF) and get a 90-day posting plan built around the buyer's journey: " +
      "awareness, consideration, decision and retention. Edit the posts, then download a spreadsheet. Nothing is saved.",
  },
  {
    slug: "design-tools",
    title: "Design tools",
    description:
      "Edit a design system's tokens and watch a sample page update live. Check the contrast of every colour pair " +
      "against our rules, then export CSS variables, design tokens JSON or a Tailwind theme. Import your own to try it.",
  },
];

/** May this kind of account use the Resources section? `accountType` is `accounts.account_type` of the signed-in account.
 *  Only an exact "company" may: a person, a different spelling ("Company"), an empty, unknown or missing value all may not.
 *  Refusing anything we don't recognise is the safe default when the question is "may this account use it?".
 *  The same rule lives in the database for brand kits (`save_brand_kit`, migration 0064), which compares the same exact value. */
export function canUseResources(accountType: string | null | undefined): boolean {
  return accountType === "company";
}


export const RESOURCES_PATH = "/resources";

/** The one sentence every Resources Server Action shows when a non-company calls it (each action's error code `companies_only`
 *  maps to this). One constant, so the pages and the actions can never say it differently. */
export const COMPANIES_ONLY_MESSAGE = "Resources are for company accounts.";

/** The address of one resource page. */
export function resourceHref(slug: string): string {
  return `${RESOURCES_PATH}/${slug}`;
}
