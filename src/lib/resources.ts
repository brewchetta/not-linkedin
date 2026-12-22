// The list of pages in the "Resources" section (the /resources index draws one card per entry).
//
// Pure data with no framework imports, so a test can check every `href` really is a page.
// To add a resource: add a page under `src/app/resources/<slug>/page.tsx`, then one entry here.

export interface Resource {
  /** The last part of the address: /resources/<slug>. Lower-case letters, digits and dashes. */
  slug: string;
  title: string;
  /** One or two sentences for the card on the index page. */
  description: string;
  /** Who may see this resource. Left out means every signed-in account. "person" means people only and "company" companies only:
   *  the index hides the card from the other kind of account, and the page itself (and its Server Action, if any) refuses them
   *  too (the index is a courtesy, not the lock). */
  audience?: "person" | "company";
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
    slug: "pitch-deck",
    title: "Pitch deck designer",
    description:
      "Describe your company and get a six-slide pitch deck: title, problem, solution, market, traction and the ask. " +
      "Edit the words, add photos if you like, and download a PDF. Decks are temporary and never saved. For people only.",
    audience: "person",
  },
  {
    slug: "design-tools",
    title: "Design tools",
    description:
      "Edit a design system's tokens and watch a sample page update live. Check the contrast of every colour pair " +
      "against our rules, then export CSS variables, design tokens JSON or a Tailwind theme. Import your own to try it.",
  },
  {
    slug: "motion-tools",
    title: "Motion tools",
    description:
      "Animate an ad or a piece of interface with live previews: timing, curves, springs and keyframes for every part. " +
      "Check it for accessibility and hand it over as CSS, JSON, JavaScript, SwiftUI or Compose. For companies only.",
    audience: "company",
  },
];

/** The resources this kind of account may see: everything for everyone, plus the people-only ones for an exact "person"
 *  and the company-only ones for an exact "company". `accountType` is `accounts.account_type`; an unknown or missing value
 *  sees only the resources for everyone, the safe default when the question is "may this account see it?". */
export function resourcesFor(accountType: string | null | undefined): readonly Resource[] {
  return RESOURCES.filter((r) => r.audience === undefined || r.audience === accountType);
}

export const RESOURCES_PATH = "/resources";

/** The address of one resource page. */
export function resourceHref(slug: string): string {
  return `${RESOURCES_PATH}/${slug}`;
}
