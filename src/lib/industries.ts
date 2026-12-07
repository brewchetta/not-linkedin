// Suggested industries, shown as autocomplete in the edit-profile forms (via an
// HTML <datalist>). People can still type anything; the list just nudges
// everyone toward the same spelling, so more profiles share the same industry
// (and, for companies, the same cached Unsplash photo).
//
// A plain file (not inside a "use client" component) so Server Components and
// Client Components can both import the real array.

// The longest industry text we accept (the database enforces the same number: migration
// 0014). An industry becomes an Unsplash search and a row in the photo cache, so without
// a limit someone could create unlimited junk rows. Real industry names are far shorter.
export const MAX_INDUSTRY_LENGTH = 80;

export const INDUSTRIES = [
  "Software", "Healthcare", "Finance", "Education", "Manufacturing", "Retail",
  "Construction", "Hospitality", "Transportation", "Energy", "Media",
  "Agriculture", "Real estate", "Legal", "Nonprofit", "Government", "Science",
  "Arts and design", "Telecommunications", "Aerospace",
];
