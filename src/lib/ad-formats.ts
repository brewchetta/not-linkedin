// The fixed lists and limits of the Social ad generator (Resources > Ad generator): the three ad sizes, how many
// variants, and how long each piece of text may be.
//
// WHY one small file of numbers: the SAME limits are used in four places (the form's `maxLength`, the server's brief
// check, the validator for Claude's answer, the tool's JSON Schema) and in the canvas layout. Keeping them here means
// a limit can never be changed in one place and forgotten in another (ad-copy.test.ts pins every number as a literal).
//
// No framework imports, no network, no clock (Node's test runner loads it).

// The ad sizes, in pixels. `where` is the plain-words use, shown on the form and given to the model (OUR words for
// an id from OUR list: the model never sees a size the person typed).
//   square: the common feed-post size on most networks (1:1).
//   story:  full-screen vertical (9:16) for Stories and Reels.
//   wide:   the landscape link-preview / banner size (about 1.91:1).
export const AD_FORMATS = [
  { id: "square", label: "Square", width: 1080, height: 1080, where: "a feed post" },
  { id: "story", label: "Story", width: 1080, height: 1920, where: "a full-screen vertical Story or Reel" },
  { id: "wide", label: "Wide", width: 1200, height: 628, where: "a wide link post or banner" },
] as const;

export type AdFormat = (typeof AD_FORMATS)[number];
export type AdFormatId = AdFormat["id"];
export const AD_FORMAT_IDS: readonly string[] = AD_FORMATS.map((f) => f.id);

// The format with this id, or undefined (so a made-up id from a hand-made request finds nothing).
export function adFormatById(id: unknown): AdFormat | undefined {
  return AD_FORMATS.find((f) => f.id === id);
}

// How many variants Claude writes, and the most that can go into one PDF (a page each).
export const AD_VARIANT_COUNT = 3;
export const MAX_PDF_PAGES = 3;

// The brief (what the person types). Only the brand name and the offer are required.
export const MAX_AD_BRAND = 40; // the same limit as a brand kit's name
export const MAX_AD_OFFER = 200;
export const MAX_AD_AUDIENCE = 100;
export const MAX_AD_TONE = 100;

// The optional MARKETING BASICS. They give the model real material (instead of leaving it to invent an angle), and the
// prompt tells it to use only what is written here.
//   USP:     the unique selling proposition: what makes this different from the alternatives.
//   benefit: what the customer GETS (the result for them), as opposed to what the business does.
//   proof:   a fact the person can back up ("4.9 stars from 300 reviews", "family-run since 1982"). It is the person's own
//            claim: we pass it on as written and never ask the model to make one up.
export const MAX_AD_USP = 150;
export const MAX_AD_BENEFIT = 150;
export const MAX_AD_PROOF = 100;

// What the ad is for. A fixed list so the model never receives free text for it: the id is the person's choice, `words` are
// OUR words for it, and `label` is what the form shows. "" (nothing chosen) is allowed and means "no goal given".
export const AD_GOALS = [
  { id: "awareness", label: "Get noticed", words: "make people aware of the brand" },
  { id: "visit", label: "Get visits or enquiries", words: "get people to visit or get in touch" },
  { id: "signup", label: "Get sign-ups", words: "get people to sign up or subscribe" },
  { id: "sale", label: "Make a sale", words: "get people to buy" },
] as const;

export type AdGoal = (typeof AD_GOALS)[number];
export type AdGoalId = AdGoal["id"];

// The goal with this id, or undefined (so a made-up id from a hand-made request finds nothing).
export function adGoalById(id: unknown): AdGoal | undefined {
  return AD_GOALS.find((g) => g.id === id);
}

// The copy (what Claude writes and the person may edit). Counted in whole characters (code points).
export const MIN_AD_HEADLINE = 3;
export const MAX_AD_HEADLINE = 60;
export const MIN_AD_CTA = 2;
export const MAX_AD_CTA = 24;
export const MAX_AD_ANGLE = 40; // a few words on the approach ("Save time", "Social proof"); shown on the card, not on the ad

// The reminder that ads are never kept, shown on the page and again beside the download button. One sentence in one
// place, so the two can't drift apart (a test pins that it says "temporary" and mentions the PDF).
export const AD_TEMPORARY_NOTE = "Ads are temporary. We don't save them. When you leave this page they are gone, so download the PDF to keep them.";

// The names of the form fields (the page's <input name="...">).
export const AD_FIELDS = {
  brand: "brand",
  offer: "offer",
  usp: "usp",
  benefit: "benefit",
  proof: "proof",
  audience: "audience",
  tone: "tone",
  goal: "goal",
  format: "format",
} as const;
