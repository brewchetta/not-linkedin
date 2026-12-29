// The Happy Hour thread search box (migration 0043: search_board_threads).
//
// A LiveSearchForm (a real <form method="get"> that, with JavaScript, navigates in place instead of reloading
// the page; see LiveSearch.tsx). Submitting goes to /happy-hour/search?q=...&category=... (a Server Component
// that asks the database). It searches on submit only, not per keystroke: this box also sits on the board's
// front and category pages, where typing-as-you-go would navigate away from the page mid-word. It is a
// read, not a write, so nothing here changes any data. The browser's `maxLength` is only a
// convenience: the results page and the database re-check the length and the words themselves.
//
// `category` (optional) narrows the search to one category: the category pages pass their own
// slug, the front page passes nothing (search everywhere). `defaultValue` refills the box on the
// results page. `id` keeps the label/input pair unique when two boxes are ever on one page.
import { MAX_SEARCH_LENGTH, SEARCH_PATH } from "@/lib/board";
import { LiveSearchForm } from "./LiveSearch";

export default function BoardSearchForm({
  category,
  categoryName,
  defaultValue = "",
  id = "board-search",
}: {
  category?: string | null;
  categoryName?: string | null;
  defaultValue?: string;
  id?: string;
}) {
  return (
    // `max-w-3xl` (48rem; was 2xl, 42rem): a little longer box (owner, Dec 29 2026), on every page that uses this form.
    <LiveSearchForm action={SEARCH_PATH} role="search" className="flex max-w-3xl flex-col items-stretch gap-5 sm:flex-row sm:gap-3 sm:flex-wrap sm:items-end">
      {/* Phones (owner, Dec 18 2026): the form is one column, so the search box takes the FULL width and the
          Search button sits under it (`items-stretch` also makes the button full width). From `sm` up the box
          and button share a row as before. */}
      <div className="min-w-0 sm:flex-1">
        <label htmlFor={id} className="eyebrow mb-3 block text-muted sm:mb-0">
          {category && categoryName ? `Search ${categoryName}` : "Search all threads"}
        </label>
        <input
          id={id}
          type="search"
          name="q"
          defaultValue={defaultValue}
          maxLength={MAX_SEARCH_LENGTH}
          placeholder="Words in a title or a post"
          className="search-field w-full"
        />
      </div>
      {category && <input type="hidden" name="category" value={category} />}
      {/* Phones: a smaller button that only takes the width of its label (`self-start` stops the column stretching it; the `max-sm:!` rules beat the per-side button styles: 44px tall is the tap-target floor, text 14px is the text floor). Normal size from `sm` up. */}
      <button type="submit" className="btn self-start max-sm:!min-h-11 max-sm:!px-4 max-sm:!text-sm sm:self-auto">
        Search
      </button>
    </LiveSearchForm>
  );
}
