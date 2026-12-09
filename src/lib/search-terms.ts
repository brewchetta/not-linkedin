// Cleans free text before it is put into a database search.
//
// Why this exists: we build searches like `name.ilike.%<text>%` and hand them to PostgREST (the
// layer between our code and Postgres). Several characters have a meaning there: `,` separates
// filters, `(` `)` group them, `"` quotes a value, `%` `_` `*` are wildcards in LIKE patterns, and
// `\` escapes. If we left them in, a search for `a,id.neq.0` could add an extra filter of the
// caller's choosing. So we replace them with spaces.
//
// It used to live inside the search page; it is now shared by the search page and the chatbot's
// look-up tools, so the rule exists in exactly ONE place (a test pins it). No `server-only` or `@/`
// imports, so Node can unit-test it.

// Longest search text we use. Anything longer is cut: nobody searches for a 500-letter name, and
// it keeps database patterns small.
export const MAX_SEARCH_TERM_LENGTH = 80;

export function safeSearchTerm(raw: string): string {
  return raw
    .replace(/[%_,()*\\"]/g, " ") // characters with a special meaning in filters (see above)
    .replace(/\s+/g, " ") // one space between words (also folds newlines and tabs)
    .trim()
    .slice(0, MAX_SEARCH_TERM_LENGTH)
    .trim(); // cutting can leave a trailing space
}
