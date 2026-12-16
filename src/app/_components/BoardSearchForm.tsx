// The Happy Hour thread search box (migration 0043: search_board_threads).
//
// A plain <form method="get">, so it needs no JavaScript and no Server Action: submitting it simply
// loads /happy-hour/search?q=...&category=... (a Server Component that asks the database). It is a
// read, not a write, so nothing here changes any data. The browser's `maxLength` is only a
// convenience: the results page and the database re-check the length and the words themselves.
//
// `category` (optional) narrows the search to one category: the category pages pass their own
// slug, the front page passes nothing (search everywhere). `defaultValue` refills the box on the
// results page. `id` keeps the label/input pair unique when two boxes are ever on one page.
import { MAX_SEARCH_LENGTH, SEARCH_PATH } from "@/lib/board";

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
    <form action={SEARCH_PATH} method="get" role="search" className="flex max-w-2xl flex-wrap items-end gap-3">
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="eyebrow block text-muted">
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
      <button type="submit" className="btn">
        Search
      </button>
    </form>
  );
}
