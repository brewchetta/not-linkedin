import Link from "next/link";
import { createClient } from "@/lib/supabase/server";

export default async function SearchPage({ searchParams }: PageProps<"/search">) {
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const type = sp.type === "person" || sp.type === "company" ? sp.type : "";

  const supabase = await createClient();
  let query = supabase
    .from("accounts")
    .select("handle, display_name, account_type")
    .order("display_name")
    .limit(50);
  if (type) query = query.eq("account_type", type);
  if (q) {
    // strip characters that have meaning in PostgREST filter syntax / LIKE patterns
    const safe = q.replace(/[%_,()*\\]/g, " ").trim();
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
          <li key={r.handle}>
            <Link href={`/p/${r.handle}`}>{r.display_name}</Link> ({r.account_type}) @{r.handle}
          </li>
        ))}
      </ul>
      {results?.length === 0 && <p>No results.</p>}
    </>
  );
}
