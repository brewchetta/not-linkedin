"use server";
// Server Actions for SAVED brand kits (table `brand_kits`, migration 0048): save the kit on screen, delete a saved
// one. A company keeps at most 3, and can use them in the Social ad generator. Only companies may SAVE (Resources are
// companies-only since Dec 23 2026); a person keeps any kits saved before that and may still delete them.
//
// WHY A SERVER ACTION AND NOT A DIRECT BROWSER CALL: the button posts here, we check who is signed in, re-check the
// kit with the SAME validator as Claude's answer (src/lib/brand-kit-store.ts), take a rate-limit budget, and only then
// write. The database is the real protection though: anyone with the public API key can call `save_brand_kit`
// directly, so the shape rules, the cap of 3 and "the owner is always the caller" are all enforced in Postgres.
//
// NO ADMIN CLIENT: both calls run with the person's OWN session. Saving goes through the `save_brand_kit` function
// (the table has no insert grant); deleting is a plain delete that row level security limits to the owner's rows.
//
// NOTHING PRIVATE IS LOGGED: the log records who saved or deleted a kit, never its name, tagline, notes or colours.
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { accountMayUseResources } from "@/lib/resources-access";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { isUuid } from "@/lib/security-log";
import { kitSaveErrorFromDb, kitToRpcArgs, parseKitInput, type KitDeleteState, type KitSaveState } from "@/lib/brand-kit-store";

async function requireUser() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  // The proxy already redirects signed-out visitors, but a Server Action can be called directly, so check again.
  if (!data.user) redirect("/login");
  return { supabase, user: data.user };
}

// Both pages that list kits show the new state straight away.
function refreshKitPages() {
  revalidatePath("/resources/brand-kit");
  revalidatePath("/resources/ad-generator");
}

// Called from the kit editor with the kit on screen (a plain value, not a form).
export async function saveBrandKit(raw: unknown): Promise<KitSaveState> {
  const { supabase, user } = await requireUser();

  // 0. COMPANIES ONLY (Resources are for company accounts, the owner's rule, Dec 23 2026). The page shows anyone else a note
  // instead of the editor, but a Server Action can be called directly, so it is checked here, from the account row, before the
  // budget is taken. This is the friendly lock (a clear message); the real one is in the database: `save_brand_kit` refuses a
  // non-company with 42501 (migration 0064), because the RPC can be called with the public API key without this action at all.
  if (!(await accountMayUseResources(supabase, user.id))) {
    await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "brand_kit.save" });
    return { status: "error", error: "companies_only" };
  }

  // 1. Cheap checks first: a kit that breaks a rule is refused before anything is spent or written.
  const parsed = parseKitInput(raw);
  if (!parsed.ok) return { status: "error", error: "invalid" };

  // 2. Budget BEFORE the write, so a refused attempt writes nothing.
  if (!(await takeBudget(perAccountBudget.brandKitWrite(user.id)))) return { status: "error", error: "rate_limited" };

  // 3. The database function. `owner_id` is always the caller's own id inside Postgres: nothing here names an owner.
  const { data, error } = await supabase.rpc("save_brand_kit", kitToRpcArgs(parsed.kit));
  if (error || typeof data !== "string") {
    const code = kitSaveErrorFromDb(error?.code);
    // A refusal that means someone is calling by hand (no privilege) is worth a log line: a fixed subject, no values.
    // The cap (54000) is an ordinary message, not an alarm.
    if (code === "not_allowed") await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "brand_kit.save", details: { code: error?.code ?? null } });
    return { status: "error", error: code };
  }

  await logSecurityEvent({ type: "brand_kit.saved", actorId: user.id });
  refreshKitPages();
  return { status: "done", id: data };
}

// Called from the saved-kit list with the id of the kit to remove.
// NOT limited to companies, on purpose (the owner's choice, Dec 23 2026): people who saved kits before Resources became
// companies-only keep them, and must always be able to delete their own data. Row level security still limits a delete to the
// caller's own kits, so this opens nothing new.
export async function deleteBrandKit(id: unknown): Promise<KitDeleteState> {
  const { supabase, user } = await requireUser();

  // A malformed id can't match anything; refusing it early also keeps junk out of the query.
  if (typeof id !== "string" || !isUuid(id)) return { status: "error", error: "invalid" };
  if (!(await takeBudget(perAccountBudget.brandKitWrite(user.id)))) return { status: "error", error: "rate_limited" };

  // `.select("id")` returns the rows really deleted: row level security hides other accounts' kits, so a delete that
  // touches nothing is a stale page (already removed in another tab) or someone aiming at another account's kit.
  // We can't tell which, so it is logged as a weak signal, and the person sees the list refresh either way.
  const { data: deleted, error } = await supabase.from("brand_kits").delete().eq("id", id).select("id");
  if (error) return { status: "error", error: "failed" };
  if (deleted && deleted.length > 0) {
    await logSecurityEvent({ type: "brand_kit.deleted", actorId: user.id });
  } else {
    await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "brand_kit.delete" });
  }
  refreshKitPages();
  return { status: "done" };
}
