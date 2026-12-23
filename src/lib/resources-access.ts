// Who may use the Resources section, asked on the server: companies only (the owner's rule, Dec 23 2026).
// The rule itself is the pure `canUseResources` in src/lib/resources.ts (tested there); this file only reads the account type
// that rule needs, for the two kinds of callers:
//   - `mayUseResources()` for the PAGES (Server Components): they show a short note instead of the tool when it says no.
//   - `accountMayUseResources(supabase, userId)` for the SERVER ACTIONS: each action already has a client and the signed-in user,
//     so it passes them in, checks this BEFORE it spends anything (budget, Claude, outside calls), and refuses with a fixed code.
//
// WHY CHECK IN EVERY PAGE AND EVERY ACTION, NOT ONLY HIDE THE NAV LINK? Anyone can type an address, and a Server Action can be called
// directly by anyone signed in, whatever page they are on. A hidden link is a courtesy; these checks are the lock.
// WHY NOT IN src/proxy.ts? The proxy runs on every request to every page; checking the account type there would add a database
// query to all of them for the sake of one section.
//
// `server-only` (it reads the session cookie), so Node's test runner can't import it; the drift tests in resources.test.ts check
// that every page and action calls it.
import "server-only";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { canUseResources } from "@/lib/resources";

type ServerClient = Awaited<ReturnType<typeof createClient>>;

/** Does this signed-in account have `account_type` exactly "company"? Read with the caller's own session (row level security lets
 *  an account read its own row), never from anything the visitor sent. A missing row or a failed read gives `false`: refuse. */
export async function accountMayUseResources(supabase: ServerClient, userId: string): Promise<boolean> {
  const { data } = await supabase.from("accounts").select("account_type").eq("id", userId).maybeSingle();
  return canUseResources(data?.account_type);
}

/** For a Resources page: may the signed-in visitor see the tool? A signed-out visitor is sent to /login (the proxy already does
 *  that, but a page must not rely on running behind it). */
export async function mayUseResources(): Promise<boolean> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  return accountMayUseResources(supabase, data.user.id);
}
