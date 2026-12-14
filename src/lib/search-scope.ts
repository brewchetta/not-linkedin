// Who may search for what on the /search page. No framework imports, so Node's test runner can load it.
//
// THE RULE (project owner's decision, Dec 2026):
//   - a PERSON can search for companies only (they still meet other people's profiles through Happy Hour);
//   - a COMPANY can search for people or companies.
//
// This is a rule about what the search PAGE offers, not a security boundary: the database still lets any
// signed-in user read `accounts` (the board and profile links need that), so nothing here protects data.
// If searching people ever has to be truly forbidden to people, it needs a database change instead.

export type SearchType = "person" | "company" | "";

// The one question the page asks: may this kind of account search for people? Anything that is not
// positively a company (a missing account row, an unknown type) gets the narrower, safer answer.
export function canSearchPeople(accountType: string | null | undefined): boolean {
  return accountType === "company";
}

// The account type filter the page must really use. A company keeps whatever it asked for (everyone,
// people or companies). Everybody else is ALWAYS limited to companies, including when they type
// `?type=person` or `?type=` into the address bar by hand.
export function effectiveSearchType(accountType: string | null | undefined, requested: SearchType): SearchType {
  return canSearchPeople(accountType) ? requested : "company";
}
