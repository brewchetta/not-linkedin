// The company signup fee (migration 0068): a one-time $5 that a NEW company account pays through Stripe before it
// is fully signed up. People (workers) never pay. Only Stripe's SANDBOX (test mode) is used: no real money moves.
//
// HOW THE PAYMENT IS CONFIRMED (and why this file exists)
//   We send the company to a Stripe-hosted Checkout page. When it is done, Stripe sends the browser back to
//   /signup/pay/return?session_id=cs_test_... . That address is NOT proof of payment: anyone can type it, and a
//   session id from a DIFFERENT purchase (or one still unpaid) would look the same. So the server asks Stripe for
//   that session with our secret key, and `validatePaidSession` below decides whether it really is a completed,
//   paid, $5.00 USD, test-mode session that belongs to THIS company and is the one we created for it. Only then does
//   the server mark the fee paid (with the admin client; members have no privilege on the table).
//
//   "The model proposes, code decides" applies to Stripe too: we never trust a field because it is present, we
//   check every one we rely on, and any surprise is a refusal with a fixed reason code.
//
// Kept free of `server-only` and `@/` imports so the Node test runner can import it (src/lib/signup-fee.test.ts).
import { lookupCode } from "./toast.ts";

// The fee itself. Stripe counts money in the smallest unit (cents), so $5.00 is 500. A test pins 500 as a literal,
// so changing the price here is always a deliberate change to the test too.
export const SIGNUP_FEE = { amountCents: 500, currency: "usd" } as const;

// The two states of a company_signup_fees row (the CHECK in migration 0068 allows exactly these).
export const FEE_STATUSES = ["due", "paid"] as const;

// "Is this a Stripe TEST secret key?" Stripe secret keys start sk_test_ (sandbox) or sk_live_ (real money).
// This exercise must never take real money, so the server refuses to start at all with anything but a test key:
// a live key pasted into .env.local by mistake makes the payment "unavailable", it doesn't charge anyone.
// (Restricted keys, rk_..., are refused too: we only document the one kind of key.)
export function isTestSecretKey(key: string | undefined | null): boolean {
  return typeof key === "string" && /^sk_test_[A-Za-z0-9]{10,}$/.test(key);
}

// The shape of a Stripe Checkout Session id in test mode. Used to reject junk from the return URL before we spend
// a Stripe call on it, and the migration's CHECK uses the same pattern for the stored id.
export function isTestSessionId(id: unknown): id is string {
  return typeof id === "string" && /^cs_test_[A-Za-z0-9]{10,200}$/.test(id);
}

// Only the fields of a Stripe Checkout Session that we look at. The real object (from the stripe SDK) has many
// more; TypeScript accepts it here because it has at least these.
export type CheckoutSessionLike = {
  id: string;
  client_reference_id: string | null;
  status: string | null; // "open" | "complete" | "expired"
  payment_status: string; // "paid" | "unpaid" | "no_payment_required"
  amount_total: number | null;
  currency: string | null;
  livemode: boolean;
};

// Every reason a returned session is refused. Fixed words, so they can go in the security log as they are.
export type SessionRejection =
  | "not_ours" // not the session id we stored for this company (or we stored none)
  | "other_account" // client_reference_id is someone else
  | "live_mode" // a real-money session: never accepted here
  | "not_complete" // still open, or expired
  | "not_paid" // complete but not paid (e.g. a delayed payment method)
  | "wrong_amount"
  | "wrong_currency";

// Decides whether `session` proves that `accountId` paid its signup fee. The checks run in a fixed order and the
// FIRST failure is reported, so a test can pin each reason. Ownership comes first: if the session isn't this
// company's, nothing else about it matters.
export function validatePaidSession(
  session: CheckoutSessionLike,
  expected: { accountId: string; storedSessionId: string | null },
): { ok: true } | { ok: false; reason: SessionRejection } {
  if (!expected.storedSessionId || session.id !== expected.storedSessionId) return { ok: false, reason: "not_ours" };
  if (session.client_reference_id !== expected.accountId) return { ok: false, reason: "other_account" };
  if (session.livemode !== false) return { ok: false, reason: "live_mode" };
  if (session.status !== "complete") return { ok: false, reason: "not_complete" };
  if (session.payment_status !== "paid") return { ok: false, reason: "not_paid" };
  if (session.amount_total !== SIGNUP_FEE.amountCents) return { ok: false, reason: "wrong_amount" };
  if (session.currency !== SIGNUP_FEE.currency) return { ok: false, reason: "wrong_currency" };
  return { ok: true };
}

// What we ask Stripe to create. Built here (not in the Server Action) so a test can check every field without a
// Stripe call. `price_data` describes the $5 inline, so nobody has to create a Product in the Stripe dashboard.
// `client_reference_id` carries the account id to Stripe and back, which validatePaidSession then checks.
// `{CHECKOUT_SESSION_ID}` is a placeholder Stripe itself fills in on the way back.
export function checkoutSessionParams(accountId: string, siteUrl: string) {
  const base = siteUrl.replace(/\/+$/, "");
  return {
    mode: "payment" as const,
    // Cards only. Without this, Stripe also offers methods that settle LATER (bank debits, some wallets), which
    // return a "complete but not yet paid" session, and the company would be sent back unpaid; a card is paid at
    // once. (This is the current name; the older `payment_method_types` is refused by today's Stripe API.)
    allowed_payment_method_types: ["card" as const],
    client_reference_id: accountId,
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: SIGNUP_FEE.currency,
          unit_amount: SIGNUP_FEE.amountCents,
          product_data: { name: "NotLinkedIn company signup fee" },
        },
      },
    ],
    success_url: `${base}/signup/pay/return?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${base}/signup/pay?error=cancelled`,
  };
}

// The pages an UNPAID company may still open: the payment page and the address Stripe sends it back to. The proxy
// (src/lib/supabase/proxy.ts) sends an unpaid company from every other page to PAY_PATH. Exact matches only, so
// "/signup/payment-anything" or "/signup/pay/../profile" are not let through.
export const PAY_PATH = "/signup/pay";
export const PAY_RETURN_PATH = "/signup/pay/return";
export function isSignupFeePath(path: string): boolean {
  return path === PAY_PATH || path === PAY_RETURN_PATH;
}

// "Might this signed-in user be a company?", from the session token alone (no database call). The token carries
// the sign-up metadata, so a company's token says account_type "company". This is only used to SKIP the database
// check for people's requests (most of the traffic): the metadata can be edited by its owner, so it is never
// trusted to let anyone THROUGH. A company that changed it to "person" would dodge only the redirect; the database
// rules in migration 0068 still refuse its job postings, profile edits and board posts.
export function mightBeCompany(claims: unknown): boolean {
  if (typeof claims !== "object" || claims === null) return false;
  const meta = (claims as { user_metadata?: unknown }).user_metadata;
  return typeof meta === "object" && meta !== null && (meta as { account_type?: unknown }).account_type === "company";
}

// "$5.00", for the page. Computed from SIGNUP_FEE so the page can never show a different number from the charge.
export function feeLabel(): string {
  return `$${(SIGNUP_FEE.amountCents / 100).toFixed(2)}`;
}

// ---------- Messages for /signup/pay (short codes in the URL, looked up here; see toast.ts) ----------
export const SIGNUP_FEE_ERRORS = {
  cancelled: "Payment cancelled. Your company account is waiting: pay whenever you're ready.",
  unavailable: "Payments are not available right now. Please try again later.",
  rate_limited: "Too many payment attempts today. Please try again tomorrow.",
  not_confirmed: "We couldn't confirm that payment with Stripe. You have not been charged twice; please try again.",
} as const;
export type SignupFeeErrorCode = keyof typeof SIGNUP_FEE_ERRORS;
export const signupFeeErrorMessage = (code: unknown) => lookupCode(SIGNUP_FEE_ERRORS, code);

export const SIGNUP_FEE_NOTICES = {
  paid: "Payment received. Welcome to NotLinkedIn! Your company account is ready.",
} as const;
export type SignupFeeNoticeCode = keyof typeof SIGNUP_FEE_NOTICES;
export const signupFeeNoticeMessage = (code: unknown) => lookupCode(SIGNUP_FEE_NOTICES, code);
