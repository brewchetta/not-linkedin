// The one place that talks to Stripe (the company signup fee, migration 0068). Server only: it holds the secret key.
//
// SANDBOX ONLY: createStripe() returns null unless STRIPE_SECRET_KEY is a TEST key (sk_test_...). A missing key, or a
// live key pasted by mistake, makes payments "unavailable"; it never takes real money and never fakes a success.
//
// Every call first takes the whole-app Stripe budget (CLAUDE.md "Outside calls"): if the budget is used up, or a
// call fails, these return null and the caller shows a fixed "not available" message. Failures are logged as
// external.failed with subject "stripe" (no card data ever reaches us: Stripe's hosted page collects it).
import "server-only";
import Stripe from "stripe";
import { takeBudget } from "@/lib/api-budget";
import { SHARED_BUDGETS } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { checkoutSessionParams, isTestSecretKey, type CheckoutSessionLike } from "@/lib/signup-fee";

function createStripe(): Stripe | null {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!isTestSecretKey(key)) return null;
  // The fetch-based HTTP client (instead of Node's http module) works the same on Vercel and locally.
  return new Stripe(key!, { httpClient: Stripe.createFetchHttpClient(), maxNetworkRetries: 1 });
}

// Creates a hosted Checkout Session for one company's $5 fee. Returns its id and the Stripe page to send the
// browser to, or null if payments are unavailable right now.
export async function createSignupCheckout(accountId: string, siteUrl: string): Promise<{ id: string; url: string } | null> {
  const stripe = createStripe();
  if (!stripe || !(await takeBudget(SHARED_BUDGETS.stripeRequests))) return null;
  try {
    const session = await stripe.checkout.sessions.create(checkoutSessionParams(accountId, siteUrl));
    return session.url ? { id: session.id, url: session.url } : null;
  } catch {
    // The error text could carry request details, so only the fact of the failure is logged.
    await logSecurityEvent({ type: "external.failed", actorId: accountId, subject: "stripe" });
    return null;
  }
}

// Reads a Checkout Session back from Stripe, so the server sees what Stripe says happened, not what the browser
// claims. Returns only the fields validatePaidSession checks, or null if Stripe can't be asked.
export async function getCheckoutSession(
  sessionId: string,
  accountId: string,
): Promise<(CheckoutSessionLike & { url: string | null }) | null> {
  const stripe = createStripe();
  if (!stripe || !(await takeBudget(SHARED_BUDGETS.stripeRequests))) return null;
  try {
    const s = await stripe.checkout.sessions.retrieve(sessionId);
    return {
      id: s.id,
      client_reference_id: s.client_reference_id,
      status: s.status,
      payment_status: s.payment_status,
      amount_total: s.amount_total,
      currency: s.currency,
      livemode: s.livemode,
      // Stripe's payment page for this session, while it is still open (null once complete or expired).
      url: s.url,
    };
  } catch {
    await logSecurityEvent({ type: "external.failed", actorId: accountId, subject: "stripe" });
    return null;
  }
}
