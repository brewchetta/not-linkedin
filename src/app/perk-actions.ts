"use server";
// Server Actions for a company's benefits and perks (table `company_perks`, migration 0040).
//
// WHY A SERVER ACTION AND NOT A DIRECT BROWSER CALL: the form posts here, we check who is signed in, check
// the text with the shared rules (src/lib/perks.ts), take a rate-limit budget, and only then write.
//
// NO ADMIN CLIENT: like `education`, the company writes with its OWN session, so row level security
// (company_id = auth.uid() on insert and delete; migration 0040) is the real protection. A person who calls
// this action by hand gets a refused insert (the foreign key points at `companies`), which is logged.
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { isUuid } from "@/lib/security-log";
import { parsePerkForm, perkErrorFromDb } from "@/lib/perks";

// Sends the company back to the perks section of its edit page with a fixed error CODE (never free text).
function perkError(code: string): never {
  redirect(`/profile/edit?perk_error=${code}#perks`);
}

async function requireUser() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  return { supabase, user: data.user };
}

export async function addCompanyPerk(formData: FormData) {
  const { supabase, user } = await requireUser();
  const parsed = parsePerkForm(formData);
  if (!parsed.ok) perkError(parsed.error);

  // Budget BEFORE the write, so a refused attempt writes nothing.
  if (!(await takeBudget(perAccountBudget.perkChange(user.id)))) perkError("rate_limited");

  const { error } = await supabase.from("company_perks").insert({ company_id: user.id, ...parsed.value });
  if (error) {
    // Normal problems (already listed, list full) are just messages. Anything that looks like a refusal by
    // the database (a person's id fails the foreign key: 23503; no privilege / RLS: 42501) means someone
    // is calling the action by hand, which is worth a log line (a fixed subject, no values).
    if (error.code === "23503" || error.code === "42501") {
      await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "perk.insert", details: { code: error.code } });
    }
    perkError(perkErrorFromDb(error.code));
  }
  await logSecurityEvent({ type: "perk.added", actorId: user.id });
  revalidatePath("/profile/edit");
  revalidatePath("/p/[handle]", "page");
  redirect("/profile/edit?saved=1#perks");
}

export async function deleteCompanyPerk(formData: FormData) {
  const { supabase, user } = await requireUser();
  const id = String(formData.get("id") ?? "");
  // A malformed id can't match anything; refusing it early also keeps junk out of the query.
  if (!isUuid(id)) redirect("/profile/edit#perks");
  if (!(await takeBudget(perAccountBudget.perkChange(user.id)))) perkError("rate_limited");

  // `.select("id")` returns the rows really deleted: RLS hides other companies' rows, so a delete that
  // touches nothing is a stale page (already removed in another tab) or someone aiming at another
  // company's row. We can't tell which, so it is logged as a weak signal (`access.denied` only alerts
  // after 5 per hour from one account).
  const { data: deleted } = await supabase.from("company_perks").delete().eq("id", id).select("id");
  if (deleted && deleted.length > 0) {
    await logSecurityEvent({ type: "perk.removed", actorId: user.id });
  } else {
    await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "perk.delete" });
  }
  revalidatePath("/profile/edit");
  revalidatePath("/p/[handle]", "page");
  redirect("/profile/edit#perks");
}
