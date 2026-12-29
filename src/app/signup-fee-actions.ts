"use server";

// The company signup fee (migration 0068): the "Pay with Stripe" button on /signup/pay.
//
// WHY A SERVER ACTION: creating a Stripe Checkout Session needs our SECRET key, which must never reach the browser.
// The action checks who is asking, creates the session on Stripe, remembers its id, and sends the browser to Stripe's
// own hosted payment page. Card details are typed on Stripe's page, never on ours.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { requestOrigin } from "@/lib/workboard-oauth";
import { createSignupCheckout } from "@/lib/stripe-server";
import { checkStoredPayment } from "@/lib/signup-fee-server";
import { PAY_PATH } from "@/lib/signup-fee";

export async function startSignupCheckout() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  const accountId = data.user.id;

  // Only an account whose fee is still due may start a payment. signup_fee_due() answers for the caller only, from
  // the database (not from anything the browser sent). Paid companies, exempt companies and people are sent on.
  const { data: due, error: dueError } = await supabase.rpc("signup_fee_due");
  if (dueError) redirect(`${PAY_PATH}?error=unavailable`);
  if (due !== true) redirect("/profile/edit");

  // Already started? Check the stored session first, so a second press (or a second tab) never makes the company
  // pay twice: a paid one unlocks the account, an unfinished one is reopened instead of replaced.
  const existing = await checkStoredPayment(accountId);
  if (existing.kind === "paid") redirect("/profile/edit?fee=paid");
  if (existing.kind === "open") redirect(existing.url);
  if (existing.kind === "unavailable") redirect(`${PAY_PATH}?error=unavailable`);

  // Each press creates a Stripe session, an outside call: one company's budget first, then Stripe's (inside
  // createSignupCheckout). Both fail closed.
  if (!(await takeBudget(perAccountBudget.signupCheckout(accountId)))) redirect(`${PAY_PATH}?error=rate_limited`);

  // Where Stripe sends the browser back: SITE_URL in production, otherwise the address this request came in on
  // (requestOrigin accepts only a plain host, so a forged Host header can't make it point elsewhere).
  const h = await headers();
  const origin = requestOrigin(process.env.SITE_URL, (name) => h.get(name));
  const admin = createAdminClient();
  if (!origin || !admin) redirect(`${PAY_PATH}?error=unavailable`);

  const session = await createSignupCheckout(accountId, origin);
  if (!session) redirect(`${PAY_PATH}?error=unavailable`);

  // Remember THIS session as the company's. The return page accepts only the stored id, so a session id from
  // someone else's purchase can't be used to unlock this account. Written with the admin client because members
  // have no privilege on company_signup_fees at all; `.eq("status", "due")` never touches a paid row.
  const { error } = await admin
    .from("company_signup_fees")
    .update({ checkout_session_id: session.id })
    .eq("account_id", accountId)
    .eq("status", "due");
  if (error) redirect(`${PAY_PATH}?error=unavailable`);

  await logSecurityEvent({ type: "billing.checkout_started", actorId: accountId });
  // redirect() to another site is fine from a Server Action: the browser simply follows it to Stripe.
  redirect(session.url);
}
