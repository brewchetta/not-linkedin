// Find an account by (part of) its handle or display name, to look at its posts and reports, or to
// disable it. The search is a live-search GET form (`?q=`): results update as you type without a page reload,
// it still works without JavaScript, and the result can be bookmarked. The database matches with position(), not LIKE, so punctuation is just text.
import Link from "next/link";
import { adminAccountHref, adminUsersHref, parseAdminSearch, type SearchRow } from "@/lib/moderation";
import { createClient } from "@/lib/supabase/server";
import { firstParam } from "../../happy-hour/shared";
import { LiveResults, LiveSearch, LiveSearchForm } from "../../_components/LiveSearch";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Admin: users" };

export default async function AdminUsersPage({ searchParams }: PageProps<"/admin/users">) {
  const query = await searchParams;
  const q = parseAdminSearch(firstParam(query.q));

  let results: SearchRow[] = [];
  if (q) {
    const supabase = await createClient();
    const { data } = await supabase.rpc("admin_search_accounts", { p_query: q });
    results = (data ?? []) as SearchRow[];
  }

  return (
    <>
      <h2 className="mt-0">Find an account</h2>
      <LiveSearch>
      <LiveSearchForm action={adminUsersHref()} typing className="flex max-w-xl flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <label htmlFor="admin-q" className="eyebrow block text-muted">
            Handle or name
          </label>
          <input id="admin-q" name="q" defaultValue={q} maxLength={80} className="search-field w-full" />
        </div>
        <button type="submit" className="btn">
          Search
        </button>
      </LiveSearchForm>

      {/* `summary` is read out by screen readers when the results change in place (see LiveResults). */}
      <LiveResults summary={q ? (results.length === 0 ? "No accounts found" : `${results.length} ${results.length === 1 ? "account" : "accounts"}`) : undefined}>
      {q && results.length === 0 && <p className="mt-6">No accounts match “{q}”.</p>}
      {results.length > 0 && (
        <ul className="m-0 mt-6 list-none space-y-3 p-0">
          {results.map((a) => (
            <li key={a.account_id} className="card p-4">
              <Link href={adminAccountHref(a.account_id)} className="text-xl">{a.display_name}</Link>{" "}
              <span className="eyebrow text-muted">@{a.handle} · {a.account_type}</span>
              {a.is_disabled && <span className="tag ml-2">Disabled</span>}
            </li>
          ))}
          {results.length === 20 && <li className="text-sm text-muted">Showing the first 20. Type more of the name to narrow it down.</li>}
        </ul>
      )}
      </LiveResults>
      </LiveSearch>
    </>
  );
}
