// Paging rules for the search page ("show 10 results at a time").
//
// Why this is its own file: the maths (which rows is page 3? how many pages are there? what if
// someone types ?page=-5 or ?page=abc into the address bar?) is easy to get subtly wrong, so it
// lives here as small pure functions that Node can unit-test (no `server-only` or `@/` imports).
// The search page only calls them.
//
// Page numbers start at 1 (people say "page 1", not "page 0") and live in the URL as `?page=2`, so
// a page can be bookmarked, shared and used with the browser's back button. Page 1 has no
// `page` in its URL at all, which keeps the default address clean.

// How many results one page shows. The project owner asked for 10.
export const PAGE_SIZE = 10;

// The biggest page number we believe. The URL is typed by the visitor, so `?page=99999999999999999999`
// must not turn into a huge database offset. 6 digits (999,999 pages = ~10 million results) is far
// more than this site will ever have.
const MAX_PAGE_DIGITS = 6;

// Turns whatever `?page=` held into a safe page number (1 or more, a whole number).
// Next gives query values as `string | string[] | undefined` (`?page=1&page=2` is an array), so
// anything that is not one plain run of digits (empty, "abc", "-3", "2.5", "1e3", an array) means page 1.
export function parsePage(raw: string | string[] | undefined): number {
  if (typeof raw !== "string") return 1;
  if (!new RegExp(`^\\d{1,${MAX_PAGE_DIGITS}}$`).test(raw)) return 1;
  const n = Number(raw);
  return n >= 1 ? n : 1; // "0" and "000" are not real pages
}

// How many pages `total` results need. Zero results still counts as 1 page (an empty page 1), so
// "Page 1 of 1" never reads "Page 1 of 0".
export function totalPages(total: number, pageSize: number = PAGE_SIZE): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

// Keeps a page number inside 1..totalPages (used when the URL asks for a page that no longer exists,
// e.g. an old bookmark after results were removed).
export function clampPage(page: number, pages: number): number {
  return Math.min(Math.max(1, page), pages);
}

// The row range for one page, as the zero-based, INCLUSIVE `from`/`to` that Supabase's `.range()`
// wants: page 1 = rows 0-9, page 2 = rows 10-19, ...
export function pageRange(page: number, pageSize: number = PAGE_SIZE): { from: number; to: number } {
  const from = (page - 1) * pageSize;
  return { from, to: from + pageSize - 1 };
}

// The link for a search page, built with URLSearchParams so the visitor's text is escaped properly
// (a search for `a&b=c` must not add a second parameter). Empty values and page 1 are left out.
export function searchHref(opts: { q?: string; type?: string; page?: number }): string {
  const params = new URLSearchParams();
  if (opts.q) params.set("q", opts.q);
  if (opts.type) params.set("type", opts.type);
  if (opts.page && opts.page > 1) params.set("page", String(opts.page));
  const qs = params.toString();
  return qs ? `/search?${qs}` : "/search";
}
