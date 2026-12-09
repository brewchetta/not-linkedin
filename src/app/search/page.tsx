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
      <h1>Search</h1>
      <form>
        <input name="q" defaultValue={q} placeholder="Search people and companies" />{" "}
        <select name="type" defaultValue={type}>
          <option value="">Everyone</option>
          <option value="person">People</option>
          <option value="company">Companies</option>
        </select>{" "}
        <button type="submit">Search</button>
      </form>
      <ul>
        {results?.map((r) => (
          // flex lines the small photo up with the text; list-none/ pl-0 drops the bullet.
          <li key={r.handle} className="flex list-none items-center gap-3 py-1 pl-0">
            <Avatar url={r.avatar_url} name={r.display_name} size="sm" />
            <span>
              <Link href={`/p/${r.handle}`}>{r.display_name}</Link> ({r.account_type}) @{r.handle}
            </span>
          </li>
        ))}
      </ul>
      {results?.length === 0 && <p>No results.</p>}
    </>
  );
}
