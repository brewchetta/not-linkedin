import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { safeSearchTerm } from "@/lib/search-terms";
import Avatar from "../_components/Avatar";

export default async function SearchPage({ searchParams }: PageProps<"/search">) {
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const type = sp.type === "person" || sp.type === "company" ? sp.type : "";

  const supabase = await createClient();
  let query = supabase
    .from("accounts")
    .select("handle, display_name, account_type, avatar_url")
    .order("display_name")
    .limit(50);
  if (type) query = query.eq("account_type", type);
  if (q) {
    // strip characters that have meaning in PostgREST filter syntax / LIKE patterns
    // (the same rule the chatbot's look-up tools use, see src/lib/search-terms.ts)
    const safe = safeSearchTerm(q);
    if (safe) query = query.or(`display_name.ilike.%${safe}%,handle.ilike.%${safe}%`);
  }
  const { data: results } = await query;

  return (
    <>
      <p className="label-mono mb-3 text-acid">Find your people</p>
      <h1>Search</h1>
      {/* A plain GET form (no JavaScript): the text and filter go into the URL as ?q=...&type=...
          and this page reads them back above. The labels are visually hidden (`sr-only`) because the
          placeholder and options already say what each control is, but screen readers still need them. */}
      <form className="mb-12 flex flex-wrap items-center gap-4">
        <label htmlFor="search-q" className="sr-only">
          Search people and companies
        </label>
        <input id="search-q" name="q" defaultValue={q} placeholder="Search people and companies" className="min-w-64 flex-1" />
        <label htmlFor="search-type" className="sr-only">
          Show
        </label>
        <select id="search-type" name="type" defaultValue={type}>
          <option value="">Everyone</option>
          <option value="person">People</option>
          <option value="company">Companies</option>
        </select>
        <button type="submit" className="btn-punk [--shadow:var(--color-signal)]">
          Search
        </button>
      </form>
      {/* One row per result: photo, big name, and a tag saying person or company. Hovering a row
          lifts it and shows a hard yellow shadow, like the job cards on /matches. */}
      <ul className="m-0 grid list-none gap-6 p-0 sm:grid-cols-2">
        {results?.map((r) => (
          <li key={r.handle}>
            <Link
              href={`/p/${r.handle}`}
              className="flex items-center gap-4 border-4 border-bone bg-ink p-4 text-bone no-underline transition hover:-translate-x-1 hover:-translate-y-1 hover:text-bone hover:shadow-[8px_8px_0_var(--color-acid)]"
            >
              <Avatar url={r.avatar_url} name={r.display_name} size="md" />
              <span className="min-w-0">
                <span className="block truncate font-display text-3xl uppercase leading-none">{r.display_name}</span>
                <span className="mt-2 flex flex-wrap items-center gap-2">
                  <span className="tag">{r.account_type}</span>
                  <span className="label-mono text-muted">@{r.handle}</span>
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {results?.length === 0 && <p className="text-lg text-muted">No results. Try fewer words.</p>}
    </>
  );
}
