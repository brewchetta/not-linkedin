// The GUIDED CHOICES of the brand kit's brief: the fixed lists behind the select boxes, mood chips, personality
// scales and colour chips on /resources/brand-kit.
//
// WHY this file exists: the first version of the kit let people attach pictures and PDFs as "inspiration", which
// meant files went to Anthropic and the flow leaned on them. Now a kit is made from TEXT and CHOICES only. A person
// who doesn't know how to describe a brand can still say "warm, a bit playful, blue-ish, not too serious" by
// clicking, and the model gets those preferences as clean, structured words.
//
// WHY every choice is an `id` from a list WE wrote (never free text from the browser):
//   - The browser can send anything, so the server re-checks each value against these lists (creative-brief.ts).
//   - An id from our list can never carry markup or an instruction aimed at the model, and the words the model
//     sees ("Warm", "Leaning playful") come from OUR labels, not from the request.
//   - The labels and sample colours are shared by the form (what to draw) and the prompt (what to say), so they
//     cannot drift apart.
//
// Pure data and tiny pure helpers: no framework imports, no network, so Node's test runner and the
// Client Component form can both import it.

export type Option = { id: string; label: string };

// ---------- Lists with one id each ----------

// What kind of business it is. A hint for the model, never required: "" means "not sure / something else".
export const BRIEF_INDUSTRIES: readonly Option[] = [
  { id: "food-drink", label: "Food and drink" },
  { id: "retail", label: "Shops and retail" },
  { id: "health-wellness", label: "Health and wellness" },
  { id: "beauty-fashion", label: "Beauty and fashion" },
  { id: "sports-fitness", label: "Sports and fitness" },
  { id: "tech", label: "Technology and software" },
  { id: "creative-media", label: "Creative, media and entertainment" },
  { id: "education", label: "Education and training" },
  { id: "professional-services", label: "Professional services" },
  { id: "finance", label: "Finance and insurance" },
  { id: "trades-construction", label: "Trades, building and home services" },
  { id: "real-estate", label: "Real estate" },
  { id: "travel-hospitality", label: "Travel and hospitality" },
  { id: "manufacturing", label: "Manufacturing and industry" },
  { id: "nonprofit", label: "Nonprofit and community" },
];

// Who pays. Another hint: a business selling to businesses sounds different from one selling to shoppers.
export const BRIEF_CUSTOMERS: readonly Option[] = [
  { id: "consumers", label: "Everyday people (shoppers, families)" },
  { id: "businesses", label: "Other businesses" },
  { id: "institutions", label: "Schools, nonprofits or government" },
  { id: "mix", label: "A mix of these" },
];

// Mood words to tick (up to MAX_MOODS). Chosen so they don't repeat the ends of the four personality scales below.
export const BRIEF_MOODS: readonly Option[] = [
  { id: "warm", label: "Warm" },
  { id: "calm", label: "Calm" },
  { id: "energetic", label: "Energetic" },
  { id: "trustworthy", label: "Trustworthy" },
  { id: "elegant", label: "Elegant" },
  { id: "rugged", label: "Rugged" },
  { id: "minimal", label: "Minimal" },
  { id: "cozy", label: "Cozy" },
  { id: "techy", label: "Techy" },
  { id: "handmade", label: "Handmade" },
  { id: "youthful", label: "Youthful" },
  { id: "adventurous", label: "Adventurous" },
  { id: "luxurious", label: "Luxurious" },
  { id: "earthy", label: "Earthy" },
  { id: "witty", label: "Witty" },
  { id: "caring", label: "Caring" },
];

// Colour FAMILIES a person can like or want to avoid. `sample` is only the dot drawn on the chip; it is data about
// the colour, not a colour of the site's own design (so it is the one place a hex is written next to a label).
// The label always sits beside the dot, so the family is never shown by colour alone.
export type ColorFamily = Option & { sample: string };
export const BRIEF_COLOR_FAMILIES: readonly ColorFamily[] = [
  { id: "red", label: "Red", sample: "#c62828" },
  { id: "orange", label: "Orange", sample: "#e65100" },
  { id: "yellow", label: "Yellow", sample: "#f9c900" },
  { id: "green", label: "Green", sample: "#2e7d32" },
  { id: "teal", label: "Teal", sample: "#00796b" },
  { id: "blue", label: "Blue", sample: "#1565c0" },
  { id: "purple", label: "Purple", sample: "#6a1b9a" },
  { id: "pink", label: "Pink", sample: "#d81b60" },
  { id: "brown", label: "Brown", sample: "#6d4c41" },
  { id: "neutral", label: "Black, white or grey", sample: "#757575" },
];

// Where the colour picker sits before the person touches it (a calm mid blue). It is ONLY a starting position:
// the picker's value is ignored unless the "start from a colour I like" box is ticked (creative-brief.ts).
export const DEFAULT_SEED_COLOR = "#336699";

// How many of each a person may pick. More than this is REFUSED (not cut): the person chose them on purpose.
export const MAX_MOODS = 5;
export const MAX_LIKED_COLORS = 3;
export const MAX_AVOIDED_COLORS = 3;

// ---------- The personality scales ----------
//
// Four "this or that" dials. Each runs 1..5 and 3 is the middle: "no leaning, you choose". The form starts every
// dial on 3, so a person who touches nothing still gets a valid brief (a one-sentence brief still works).

export type ScaleId = "playful_serious" | "classic_modern" | "understated_bold" | "everyday_premium";

export type Scale = { id: ScaleId; low: string; high: string };

export const BRIEF_SCALES: readonly Scale[] = [
  { id: "playful_serious", low: "Playful", high: "Serious" },
  { id: "classic_modern", low: "Classic", high: "Modern" },
  { id: "understated_bold", low: "Understated", high: "Bold" },
  { id: "everyday_premium", low: "Everyday", high: "Premium" },
];

export const SCALE_MIN = 1;
export const SCALE_MAX = 5;
export const SCALE_DEFAULT = 3; // the middle: "no preference"

export type Scales = Record<ScaleId, number>;

// A fresh set of dials, all in the middle.
export function defaultScales(): Scales {
  return { playful_serious: SCALE_DEFAULT, classic_modern: SCALE_DEFAULT, understated_bold: SCALE_DEFAULT, everyday_premium: SCALE_DEFAULT };
}

// The form field name for a scale's radio buttons.
export function scaleFieldName(id: ScaleId): string {
  return `scale_${id}`;
}

// A dial position in words, for the model and for the screen ("Leaning playful", "Very serious", "Balanced").
// Words rather than bare numbers, so the position is never only a number or only a colour.
export function scaleWords(scale: Scale, value: number): string {
  if (value === SCALE_DEFAULT) return "balanced (no preference)";
  if (value === SCALE_MIN) return `very ${scale.low.toLowerCase()}`;
  if (value === SCALE_MAX) return `very ${scale.high.toLowerCase()}`;
  return value < SCALE_DEFAULT ? `leaning ${scale.low.toLowerCase()}` : `leaning ${scale.high.toLowerCase()}`;
}

// ---------- Small lookups ----------

// Is this value the id of one of the options? Strings only (a hand-made request could send anything).
export function isOptionId(options: readonly Option[], value: unknown): value is string {
  return typeof value === "string" && options.some((o) => o.id === value);
}

// The label for an id, or null for an unknown id.
export function optionLabel(options: readonly Option[], id: string): string | null {
  return options.find((o) => o.id === id)?.label ?? null;
}
