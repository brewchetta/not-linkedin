"use server";

// Server Actions for same-day jobs (migration 0058): a worker's availability and minimum rate, a
// company posting and closing a job, bidding on (and raising or withdrawing a bid for) a worker, and
// the worker accepting or declining.
//
// WHY SERVER ACTIONS: the forms post here, we check who is signed in (from the SESSION, never the
// form), clean the input with the shared rules (src/lib/same-day.ts), take a per-account budget, and
// only then call the database. The real rules (companies post and bid, people answer, the bid floor,
// the timer, the headcount, overlapping shifts) live in the `security definer` database functions,
// because anyone with the public API key can call those directly. These actions add friendly early
// answers, rate limits and logs.
//
// NO ADMIN CLIENT: everything runs with the user's OWN session, and the same-day tables have no grants.
//
// Scouting is not an action: the job page lists available workers when its address says `scout=1`,
// and takes the `sameDayScout` budget itself.
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget, type BudgetSpec } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import {
  SAME_DAY_HOME,
  bidResult,
  parseHandle,
  parseRate,
  parseSameDayId,
  parseSameDayJobForm,
  parseSettingsForm,
  respondResult,
  sameDayErrorFromDb,
  sameDayHref,
  sameDayJobHref,
  type SameDayErrorCode,
} from "@/lib/same-day";

type Back = (error: SameDayErrorCode) => never;

async function signedIn() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  return { supabase, user: data.user };
}

// Spends one use of a per-account budget, or goes back with "too many requests". The budget code
// logs the refusal itself (`budget.account_limited`).
async function allow(spec: BudgetSpec, back: Back) {
  if (!(await takeBudget(spec))) back("rate_limited");
}

// Both pages read from the same functions, so refresh them together.
function refresh() {
  revalidatePath(SAME_DAY_HOME, "layout");
}

// ---------- The worker's availability ----------
export async function saveSameDaySettings(formData: FormData) {
  const { supabase, user } = await signedIn();
  const back: Back = (error) => redirect(sameDayHref({ error, hash: "availability" }));
  const parsed = parseSettingsForm((name) => formData.get(name));
  if (!parsed.ok) back(parsed.error);
  await allow(perAccountBudget.sameDayRespond(user.id), back);

  const { data: result, error } = await supabase.rpc("set_my_same_day_settings", {
    p_available: parsed.value.available,
    p_min_rate_cents: parsed.value.minRateCents,
  });
  if (error) back(sameDayErrorFromDb(error.code));
  if (result === "invalid") back("rate");
  if (result !== "ok") back("not_allowed"); // 'denied': not a person (the database logged it)
  refresh();
  redirect(sameDayHref({ notice: parsed.value.available ? "available" : "unavailable", hash: "availability" }));
}

// ---------- Post a job (company) ----------
export async function createSameDayJob(formData: FormData) {
  const { supabase, user } = await signedIn();
  const back: Back = (error) => redirect(sameDayHref({ error, hash: "post" }));
  // The clock is read here, not trusted from the form; the database checks again with its own clock.
  const parsed = parseSameDayJobForm((name) => formData.get(name), Date.now());
  if (!parsed.ok) back(parsed.error);
  await allow(perAccountBudget.sameDayPost(user.id), back);

  const v = parsed.value;
  const { data: id, error } = await supabase.rpc("create_same_day_job", {
    p_title: v.title,
    p_description: v.description,
    p_rate_cents: v.rateCents,
    p_slots: v.slots,
    p_starts_at: v.startsAt,
    p_ends_at: v.endsAt,
    p_expires_minutes: v.expiresMinutes,
    p_skill_names: v.skills,
  });
  if (error || typeof id !== "string") {
    if (error?.code === "42501") {
      await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "create_same_day_job", details: { code: error.code } });
    }
    // No error and no id: the language screen refused the text (it recorded the attempt). Logged with
    // no text, only that it happened.
    if (!error) await logSecurityEvent({ type: "same_day.blocked", actorId: user.id, details: { kind: "job" } });
    back(error ? sameDayErrorFromDb(error.code) : "blocked");
  }
  refresh();
  // Straight to the job with the worker list open: the next step is to bid.
  redirect(sameDayJobHref(id, { notice: "posted", scout: true, hash: "candidates" }));
}

// ---------- Close a job early (company) ----------
export async function closeSameDayJob(formData: FormData) {
  const { supabase, user } = await signedIn();
  const id = parseSameDayId(String(formData.get("job_id") ?? ""));
  if (!id) redirect(sameDayHref({ error: "gone" }));
  const back: Back = (error) => redirect(sameDayJobHref(id, { error }));
  await allow(perAccountBudget.sameDayPost(user.id), back);

  const { data: ok, error } = await supabase.rpc("close_same_day_job", { p_job_id: id });
  // false: not the owner, no such job, or already closed. One answer, so ids can't be probed.
  if (error || ok !== true) back("gone");
  refresh();
  redirect(sameDayJobHref(id, { notice: "closed" }));
}

// ---------- Bid on a worker, or raise a bid (company) ----------
export async function placeSameDayBid(formData: FormData) {
  const { supabase, user } = await signedIn();
  const id = parseSameDayId(String(formData.get("job_id") ?? ""));
  if (!id) redirect(sameDayHref({ error: "gone" }));
  const back: Back = (error) => redirect(sameDayJobHref(id, { error, scout: true, hash: "candidates" }));
  const handle = parseHandle(formData.get("handle"));
  if (!handle) back("unknown");
  const rate = parseRate(formData.get("rate"));
  if (rate === null) back("rate");
  await allow(perAccountBudget.sameDayBid(user.id), back);

  const { data: result, error } = await supabase.rpc("place_same_day_bid", {
    p_job_id: id,
    p_handle: handle,
    p_rate_cents: rate,
  });
  if (error) back(sameDayErrorFromDb(error.code));
  const outcome = bidResult(result);
  if ("error" in outcome) back(outcome.error);
  refresh();
  redirect(sameDayJobHref(id, { notice: outcome.notice, scout: true, hash: "candidates" }));
}

// ---------- Withdraw a bid (company) ----------
export async function withdrawSameDayBid(formData: FormData) {
  const { supabase, user } = await signedIn();
  const id = parseSameDayId(String(formData.get("job_id") ?? ""));
  if (!id) redirect(sameDayHref({ error: "gone" }));
  const back: Back = (error) => redirect(sameDayJobHref(id, { error, scout: true, hash: "candidates" }));
  const bid = parseSameDayId(String(formData.get("bid_id") ?? ""));
  if (!bid) back("gone");
  await allow(perAccountBudget.sameDayBid(user.id), back);

  const { data: ok, error } = await supabase.rpc("withdraw_same_day_bid", { p_bid_id: bid });
  if (error || ok !== true) back("gone");
  refresh();
  redirect(sameDayJobHref(id, { notice: "withdrawn", scout: true, hash: "candidates" }));
}

// ---------- Accept or decline a bid (the worker) ----------
export async function respondSameDayBid(formData: FormData) {
  const { supabase, user } = await signedIn();
  const back: Back = (error) => redirect(sameDayHref({ error, hash: "bids" }));
  const bid = parseSameDayId(String(formData.get("bid_id") ?? ""));
  if (!bid) back("gone");
  // The two buttons send exactly "accept" or "decline". Anything else (a hand-made request) is refused
  // rather than read as one of them, so a broken form can never decline a job by accident.
  const answer = formData.get("answer");
  if (answer !== "accept" && answer !== "decline") back("failed");
  const accept = answer === "accept";
  await allow(perAccountBudget.sameDayRespond(user.id), back);

  const { data: result, error } = await supabase.rpc("respond_same_day_bid", { p_bid_id: bid, p_accept: accept });
  if (error) back(sameDayErrorFromDb(error.code));
  const outcome = respondResult(result);
  if ("error" in outcome) back(outcome.error);
  refresh();
  redirect(sameDayHref({ notice: outcome.notice, hash: "bids" }));
}
