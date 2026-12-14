"use server";

// Server Actions for one-click event signups (migration 0033): sign up, cancel, and the
// organizer's open/close switch.
//
// Why Server Actions and plain <form>s? Project convention: data changes go through Server
// Actions and the buttons work without JavaScript. After an action we redirect back to the page the
// form was on (`back` hidden field, checked by safeBackPath so it can't be an open redirect), with a
// fixed `?signup_error=<code>` / `?signup_notice=<code>` that the page turns into words.
//
// Where the rules live: the DATABASE decides (capacity under a row lock, closed, over, banned, own
// event). The actions add what it can't: early shape checks, per-account rate limits and security
// logging. The user id always comes from the session, never from the form.
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import {
  MY_SIGNUPS_HREF,
  parseEventId,
  safeBackPath,
  signupErrorFromDb,
  withSignupResult,
  type SignupErrorCode,
  type SignupNotice,
} from "@/lib/signups";

const str = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim();

// A signed-in caller, or off to /login.
async function signedIn() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  return { supabase, user: data.user };
}

// Fresh data everywhere signups are shown (the calendar, the event pages, "My signups").
function refresh() {
  revalidatePath("/happy-hour", "layout");
}

// Common start: who is asking, which event, where to go back to.
async function begin(formData: FormData) {
  const { supabase, user } = await signedIn();
  const back = safeBackPath(str(formData, "back"), MY_SIGNUPS_HREF);
  const eventId = parseEventId(str(formData, "event_id"));
  const fail = (error: SignupErrorCode): never => redirect(withSignupResult(back, { error }));
  const done = (notice: SignupNotice): never => {
    refresh();
    return redirect(withSignupResult(back, { notice }));
  };
  if (!eventId) fail("gone");
  return { supabase, user, eventId: eventId as string, fail, done };
}

// A refused write is worth a log line when it looks like more than a typo (a banned account trying
// again, a request the buttons can't produce). The subject is a fixed label.
async function logRefusal(userId: string, subject: string, dbCode: string | undefined) {
  if (dbCode === "NL001" || dbCode === "42501") {
    await logSecurityEvent({ type: "access.denied", actorId: userId, subject, details: { code: dbCode } });
  }
}

// ---------- Sign up (the one click) ----------
export async function signUpForEvent(formData: FormData) {
  const { supabase, user, eventId, fail, done } = await begin(formData);

  // Checked BEFORE the database call, so a refused click costs nothing.
  if (!(await takeBudget(perAccountBudget.signupChange(user.id)))) fail("rate_limited");

  const { data: isNew, error } = await supabase.rpc("signup_for_event", { p_event_id: eventId });
  if (error) {
    await logRefusal(user.id, "signup_for_event", error.code);
    fail(signupErrorFromDb(error.code));
  }
  // The actor only: never which event (a signup list is private).
  if (isNew) await logSecurityEvent({ type: "signup.created", actorId: user.id });
  done(isNew ? "signed_up" : "already");
}

// ---------- Cancel ----------
export async function cancelEventSignup(formData: FormData) {
  const { supabase, user, eventId, fail, done } = await begin(formData);
  if (!(await takeBudget(perAccountBudget.signupChange(user.id)))) fail("rate_limited");

  const { error } = await supabase.rpc("cancel_my_signup", { p_event_id: eventId });
  if (error) fail(signupErrorFromDb(error.code));
  await logSecurityEvent({ type: "signup.cancelled", actorId: user.id });
  done("cancelled");
}

// ---------- Organizer: stop / resume taking signups ----------
export async function setSignupsClosed(formData: FormData) {
  const { supabase, user, eventId, fail, done } = await begin(formData);
  // The form sends the state it WANTS ("1" = closed), so a double click is harmless.
  const closed = str(formData, "closed") === "1";
  if (!(await takeBudget(perAccountBudget.signupOrganizer(user.id)))) fail("rate_limited");

  const { error } = await supabase.rpc("set_event_signups_closed", { p_event_id: eventId, p_closed: closed });
  if (error) {
    await logRefusal(user.id, "set_event_signups_closed", error.code);
    fail(signupErrorFromDb(error.code));
  }
  await logSecurityEvent({ type: "signup.closed_changed", actorId: user.id, details: { closed } });
  done(closed ? "closed" : "reopened");
}
