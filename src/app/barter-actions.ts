"use server";
// Server Actions for Barter / Trade in Happy Hour (migration 0051).
//
// WHY SERVER ACTIONS: the forms post here, we check who is signed in, clean the input with the
// shared rules (src/lib/barter.ts, geo.ts, zip-lookup.ts), take a rate-limit budget, and only then
// call the database. The real rules (people only, opted in, grid rounding, no readable swipes) live
// in the database functions, because anyone with the public API key can call those directly.
//
// NO ADMIN CLIENT: everything runs with the person's OWN session through `security definer`
// functions that check `auth.uid()` inside Postgres, and the barter tables have no grants at all.
//
// WHERE THE LOCATION COMES FROM: the ZIP a person types is turned into a point HERE, from a table
// bundled with the app (src/lib/zip-lookup.ts). No outside geocoder is called, so nobody learns
// where a member lives, and the database rounds the point to a 5 km grid before saving it.
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget } from "@/lib/api-limits";
import { isUuid } from "@/lib/security-log";
import { parseRadius } from "@/lib/geo";
import { lookupZip, parseZip } from "@/lib/zip-lookup";
import {
  barterHref,
  parseSkillList,
  parseSkillName,
  parseView,
  wantResultError,
  type BarterErrorCode,
} from "@/lib/barter";

async function requireUser() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  return { supabase, user: data.user };
}

// Where to send the person back to: the dashboard with the search they had (radius, skills, view)
// so a button press doesn't lose it. Those values come from hidden form fields, so they are
// re-parsed (never trusted) before they go back into an address.
function backTo(formData: FormData, extra: { error?: BarterErrorCode; notice?: "on" | "off" | "matched" } = {}): never {
  redirect(
    barterHref({
      radius: parseRadius(formData.get("radius")),
      skills: parseSkillList(formData.get("skills")),
      view: parseView(formData.get("view")),
      ...extra,
    }),
  );
}

// Switch Barter / Trade on or off, and save the ZIP the person is in.
export async function saveBarterSettings(formData: FormData) {
  const { supabase, user } = await requireUser();
  const wantOn = formData.get("barter_opt_in") === "on";
  const zipText = String(formData.get("zip") ?? "").trim();

  // Turning it on needs a location. A blank ZIP is fine only when one is already saved (the
  // database keeps it); a typed ZIP must be a real US ZIP we know.
  let lat: number | null = null;
  let lng: number | null = null;
  if (wantOn && zipText !== "") {
    const point = parseZip(zipText) ? lookupZip(zipText) : null;
    if (!point) backTo(formData, { error: "zip" });
    lat = point.lat;
    lng = point.lng;
  }

  if (!(await takeBudget(perAccountBudget.barterProfile(user.id)))) backTo(formData, { error: "rate_limited" });

  const { data: ok, error } = await supabase.rpc("set_my_barter", { opt_in: wantOn, p_lat: lat, p_lng: lng });
  // `false` means the database refused: a company, a disabled account, or switching on with no
  // location at all. The database already logged `access.denied` where it applies.
  if (error || ok !== true) backTo(formData, { error: wantOn && !error ? "zip" : "not_allowed" });

  revalidatePath("/happy-hour/barter");
  backTo(formData, { notice: wantOn ? "on" : "off" });
}

// Add one skill to "skills I'm looking for".
export async function addBarterWant(formData: FormData) {
  const { supabase, user } = await requireUser();
  const name = parseSkillName(formData.get("name"));
  if (!name) backTo(formData, { error: "invalid" });
  if (!(await takeBudget(perAccountBudget.barterProfile(user.id)))) backTo(formData, { error: "rate_limited" });

  const { data, error } = await supabase.rpc("add_my_barter_want", { p_name: name });
  const code = error ? "failed" : wantResultError(data);
  revalidatePath("/happy-hour/barter");
  backTo(formData, code ? { error: code } : {});
}

// Remove one skill from the list.
export async function removeBarterWant(formData: FormData) {
  const { supabase, user } = await requireUser();
  const skillId = String(formData.get("skill_id") ?? "");
  // A malformed id can't match anything; refusing it early keeps junk out of the call.
  if (!isUuid(skillId)) backTo(formData);
  if (!(await takeBudget(perAccountBudget.barterProfile(user.id)))) backTo(formData, { error: "rate_limited" });

  const { error } = await supabase.rpc("remove_my_barter_want", { p_skill_id: skillId });
  revalidatePath("/happy-hour/barter");
  backTo(formData, error ? { error: "failed" } : {});
}

// ---------- Swiping ----------
// The answer the swipe deck (a client component) gets back. `matched` is true only when the other
// person had already said yes; a one-sided yes looks exactly like a pass, on purpose.
export type SwipeResult = { ok: boolean; matched: boolean; error?: BarterErrorCode };

// Records one yes / pass. Shared by the deck (called directly from the browser) and the list view
// (a form). `handle` comes from a card the server rendered, but it is still checked here.
export async function swipeBarter(handle: string, choice: string): Promise<SwipeResult> {
  const { supabase, user } = await requireUser();
  if (typeof handle !== "string" || !/^[A-Za-z0-9_.-]{1,60}$/.test(handle) || (choice !== "yes" && choice !== "pass")) {
    return { ok: false, matched: false, error: "failed" };
  }
  if (!(await takeBudget(perAccountBudget.barterSwipe(user.id)))) return { ok: false, matched: false, error: "rate_limited" };

  const { data, error } = await supabase.rpc("barter_swipe", { target_handle: handle, p_choice: choice });
  if (error) return { ok: false, matched: false, error: "failed" };
  // No revalidatePath here: the deck keeps its own list of cards while the person swipes, and the
  // matches section refreshes when the page is next loaded.
  return { ok: true, matched: data === true };
}

// The list view's Yes / Pass buttons: a plain form, so it works without JavaScript.
export async function swipeFromList(formData: FormData) {
  const result = await swipeBarter(String(formData.get("handle") ?? ""), String(formData.get("choice") ?? ""));
  revalidatePath("/happy-hour/barter");
  if (!result.ok) backTo(formData, { error: result.error ?? "failed" });
  backTo(formData, result.matched ? { notice: "matched" } : {});
}

// "Show me the people I passed on again": clears only this person's own passes.
export async function resetBarterPasses(formData: FormData) {
  const { supabase, user } = await requireUser();
  if (!(await takeBudget(perAccountBudget.barterProfile(user.id)))) backTo(formData, { error: "rate_limited" });
  const { error } = await supabase.rpc("reset_my_barter_passes");
  revalidatePath("/happy-hour/barter");
  backTo(formData, error ? { error: "failed" } : {});
}
