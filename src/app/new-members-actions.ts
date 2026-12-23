"use server";

// Server Action for the "New members" spotlight opt-in (migration 0065).
//
// Why a Server Action: the form on /profile/edit posts here, the action runs on the server with the person's own
// session, and the page is re-rendered with the new value. No client JavaScript is needed, and the form still
// works with JavaScript off.
//
// The action itself decides nothing about privacy. `set_my_spotlight()` is a `security definer` function that
// only ever changes the CALLER's own row (auth.uid()), refuses companies (no `people` row) and logs the change
// in the database. The column has no user privileges at all, so this RPC is the only way to change it, whether
// the call comes from this action or straight from the public API.
//
// No budget is taken (takeBudget is for paid or outside calls, see CLAUDE.md "Outside calls"): this is one
// cheap UPDATE on the person's own row, like saving the rest of the profile form.

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";

export async function saveSpotlightSetting(formData: FormData) {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");

  // A checkbox sends "on" when ticked and nothing at all when not, so anything but "on" means off.
  const on = formData.get("spotlight_opt_in") === "on";
  const { data: ok, error } = await supabase.rpc("set_my_spotlight", { p_on: on });

  // The strip on /search reads the opt-in, so both pages are refreshed.
  revalidatePath("/profile/edit");
  revalidatePath("/search");
  // `saved=1` shows the page's existing "Saved." notice (a fixed text, never anything from the URL), which sits at
  // the top of the page, so success lands there (no #spotlight jump that would scroll the notice out of view). A
  // refusal (only possible for a company, which never sees this form, or a database error) goes back to the
  // switch without it, and the checkbox then shows the value that is really stored.
  redirect(error || ok !== true ? "/profile/edit#spotlight" : "/profile/edit?saved=1");
}
