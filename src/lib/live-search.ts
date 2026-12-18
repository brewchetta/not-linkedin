// Pure helpers for the "live search" forms (no `server-only` / `@/` imports so Node's test runner can load them).
//
// A live search form never reloads the page: its fields are turned into the SAME address a plain GET form
// would have produced (`/search?q=ada&type=company`) and Next.js's client router fetches that page's
// server-rendered result in the background and swaps it in. Because the address is identical, the page still
// works with JavaScript off, can be bookmarked, and the Back button behaves.

// How long to wait after the last keystroke before asking the server (milliseconds). Short enough to feel
// instant, long enough that typing a word is one request, not one per letter.
export const LIVE_SEARCH_DEBOUNCE_MS = 300;

// Builds `action?name=value&...` from form fields.
//  - Empty and whitespace-only values are left out, so an empty box gives the clean address `/search`,
//    exactly like a bare page visit (and matches what the pages treat as "no filter").
//  - Text is trimmed; the server pages trim and re-validate everything anyway (this is convenience, not security).
//  - Repeated names (a row of checkboxes all called `type`) are all kept, in order.
//  - Files (never present in these forms) are skipped.
export function searchUrl(action: string, entries: Iterable<[string, unknown]>): string {
  const params = new URLSearchParams();
  for (const [name, value] of entries) {
    if (typeof value !== "string") continue;
    const text = value.trim();
    if (text === "") continue;
    params.append(name, text);
  }
  const query = params.toString();
  return query ? `${action}?${query}` : action;
}
