// Server-side steps of the company signup fee (migration 0068) shared by the pay page, its Server Action and the
// return route, so all three decide "has this company paid?" in exactly the same way.
import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { logSecurityEvent } from "@/lib/security-events";
import { getCheckoutSession } from "@/lib/stripe-server";
import { validatePaidSession } from "@/lib/signup-fee";

// What we found when we checked the company's stored Checkout Session with Stripe:
//   paid         Stripe confirms it and we have now marked the fee paid (or it already was)
//   open         an unfinished session: send the company back to `url` instead of making a new one
//   none         nothing usable stored (no session yet, expired, cancelled): a new session is needed
//   unavailable  we couldn't ask (no admin client, no Stripe key, budget used up, Stripe error)
//   rejected     Stripe answered, but the session fails our checks (logged; treated like `none` by callers)
export type PaymentCheck =
  | { kind: "paid" }
  | { kind: "open"; url: string }
  | { kind: "none" }
  | { kind: "unavailable" }
  | { kind: "rejected" };

// Reads the company's fee row (admin client: members have no privilege on the table), asks Stripe about the stored
// session, and marks the fee paid only when validatePaidSession accepts it. Never trusts anything from the browser:
// the session id comes from OUR table, not from the URL.
export async function checkStoredPayment(accountId: string): Promise<PaymentCheck> {
  const admin = createAdminClient();
  if (!admin) return { kind: "unavailable" };
  const { data: fee, error } = await admin
    .from("company_signup_fees")
    .select("status, checkout_session_id")
    .eq("account_id", accountId)
    .maybeSingle();
  if (error) return { kind: "unavailable" };
  // No row = an exempt company (it existed before the fee) or a person: nothing to pay.
  if (!fee || fee.status === "paid") return { kind: "paid" };
  if (!fee.checkout_session_id) return { kind: "none" };

  const session = await getCheckoutSession(fee.checkout_session_id, accountId);
  if (!session) return { kind: "unavailable" };
  if (session.status === "open" && session.url && session.client_reference_id === accountId && !session.livemode) {
    return { kind: "open", url: session.url };
  }
  if (session.status === "expired") return { kind: "none" };

  const verdict = validatePaidSession(session, { accountId, storedSessionId: fee.checkout_session_id });
  if (!verdict.ok) {
    // The fixed reason word only: never the session id or anything Stripe sent.
    await logSecurityEvent({ type: "billing.fee_rejected", actorId: accountId, details: { reason: verdict.reason } });
    return { kind: "rejected" };
  }

  // Mark it paid. `.eq("status", "due")` makes this a no-op if a second tab got here first, and `.select()` tells us
  // whether THIS call was the one that changed it, so the "paid" event is logged once.
  const { data: updated, error: updateError } = await admin
    .from("company_signup_fees")
    .update({ status: "paid", paid_at: new Date().toISOString() })
    .eq("account_id", accountId)
    .eq("status", "due")
    .select("account_id");
  if (updateError) return { kind: "unavailable" };
  if (updated && updated.length > 0) await logSecurityEvent({ type: "billing.fee_paid", actorId: accountId });
  return { kind: "paid" };
}
