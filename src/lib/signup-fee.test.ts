// Tests for src/lib/signup-fee.ts: the company signup fee (migration 0068, Stripe sandbox).
// The heart of it is validatePaidSession, which decides whether a Checkout Session read back from Stripe proves that
// THIS company paid. Each rejection reason is tested on both sides of its boundary, starting from a session that
// passes, so a test fails for exactly the reason it names.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FEE_STATUSES,
  PAY_PATH,
  PAY_RETURN_PATH,
  SIGNUP_FEE,
  SIGNUP_FEE_ERRORS,
  checkoutSessionParams,
  feeLabel,
  isSignupFeePath,
  isTestSecretKey,
  isTestSessionId,
  mightBeCompany,
  signupFeeErrorMessage,
  signupFeeNoticeMessage,
  validatePaidSession,
  type CheckoutSessionLike,
} from "./signup-fee.ts";

const ACCOUNT = "11111111-2222-3333-4444-555555555555";
const OTHER = "99999999-8888-7777-6666-555555555555";
const SESSION_ID = "cs_test_a1B2c3D4e5F6g7H8";

// A session that passes every check: the starting point each test changes ONE field of.
const good = (): CheckoutSessionLike => ({
  id: SESSION_ID,
  client_reference_id: ACCOUNT,
  status: "complete",
  payment_status: "paid",
  amount_total: 500,
  currency: "usd",
  livemode: false,
});
const expected = { accountId: ACCOUNT, storedSessionId: SESSION_ID };
const reasonFor = (change: Partial<CheckoutSessionLike>, exp: typeof expected | { accountId: string; storedSessionId: string | null } = expected) => {
  const result = validatePaidSession({ ...good(), ...change }, exp);
  return result.ok ? "ok" : result.reason;
};

describe("the fee", () => {
  it("is $5.00 in US dollars, counted in cents as Stripe does", () => {
    assert.deepEqual(SIGNUP_FEE, { amountCents: 500, currency: "usd" });
    assert.equal(feeLabel(), "$5.00");
  });
});

describe("validatePaidSession", () => {
  it("accepts a complete, paid, $5.00 USD test session that belongs to this company and is the one we stored", () => {
    assert.deepEqual(validatePaidSession(good(), expected), { ok: true });
  });

  it("refuses a session that isn't the one we stored, or when we stored none", () => {
    assert.equal(reasonFor({ id: "cs_test_someoneElsesSession1" }), "not_ours");
    assert.equal(reasonFor({}, { accountId: ACCOUNT, storedSessionId: null }), "not_ours");
    assert.equal(reasonFor({}, { accountId: ACCOUNT, storedSessionId: "" }), "not_ours");
  });

  it("refuses a session paid by (or for) another account, or with no account on it", () => {
    assert.equal(reasonFor({ client_reference_id: OTHER }), "other_account");
    assert.equal(reasonFor({ client_reference_id: null }), "other_account");
  });

  it("refuses a live-mode session: this exercise never accepts real money", () => {
    assert.equal(reasonFor({ livemode: true }), "live_mode");
  });

  it("refuses an open or expired session", () => {
    assert.equal(reasonFor({ status: "open" }), "not_complete");
    assert.equal(reasonFor({ status: "expired" }), "not_complete");
    assert.equal(reasonFor({ status: null }), "not_complete");
  });

  it("refuses a complete session that isn't paid", () => {
    assert.equal(reasonFor({ payment_status: "unpaid" }), "not_paid");
    assert.equal(reasonFor({ payment_status: "no_payment_required" }), "not_paid");
  });

  it("refuses any amount but exactly 500 cents", () => {
    assert.equal(reasonFor({ amount_total: 499 }), "wrong_amount");
    assert.equal(reasonFor({ amount_total: 501 }), "wrong_amount");
    assert.equal(reasonFor({ amount_total: 0 }), "wrong_amount");
    assert.equal(reasonFor({ amount_total: null }), "wrong_amount");
    assert.equal(reasonFor({ amount_total: 500 }), "ok");
  });

  it("refuses any currency but usd", () => {
    assert.equal(reasonFor({ currency: "eur" }), "wrong_currency");
    assert.equal(reasonFor({ currency: "USD" }), "wrong_currency"); // Stripe always sends lower case
    assert.equal(reasonFor({ currency: null }), "wrong_currency");
  });

  it("reports ownership before anything else: someone else's paid session is 'not ours', not 'ok'", () => {
    assert.equal(reasonFor({ id: "cs_test_someoneElsesSession1", client_reference_id: OTHER, livemode: true }), "not_ours");
    assert.equal(reasonFor({ client_reference_id: OTHER, livemode: true, status: "open" }), "other_account");
  });
});

describe("isTestSecretKey: only a sandbox secret key starts payments", () => {
  it("accepts sk_test_ keys", () => {
    assert.equal(isTestSecretKey("sk_test_51AbCdEfGhIjKlMnOp"), true);
  });
  it("refuses live, restricted, publishable, placeholder, empty and missing keys", () => {
    assert.equal(isTestSecretKey("sk_live_51AbCdEfGhIjKlMnOp"), false);
    assert.equal(isTestSecretKey("rk_test_51AbCdEfGhIjKlMnOp"), false);
    assert.equal(isTestSecretKey("pk_test_51AbCdEfGhIjKlMnOp"), false);
    assert.equal(isTestSecretKey("sk_test_your-stripe-sandbox-secret-key"), false); // the .env.local.example placeholder
    assert.equal(isTestSecretKey("sk_test_short"), false);
    assert.equal(isTestSecretKey(""), false);
    assert.equal(isTestSecretKey(undefined), false);
    assert.equal(isTestSecretKey(null), false);
  });
});

describe("isTestSessionId", () => {
  it("accepts a test-mode Checkout Session id", () => {
    assert.equal(isTestSessionId(SESSION_ID), true);
  });
  it("refuses live ids, junk and non-strings", () => {
    assert.equal(isTestSessionId("cs_live_a1B2c3D4e5F6g7H8"), false);
    assert.equal(isTestSessionId("cs_test_short"), false);
    assert.equal(isTestSessionId("cs_test_a1B2c3D4e5/../x"), false);
    assert.equal(isTestSessionId(`cs_test_${"a".repeat(201)}`), false);
    assert.equal(isTestSessionId(`cs_test_${"a".repeat(200)}`), true);
    assert.equal(isTestSessionId(null), false);
    assert.equal(isTestSessionId(["cs_test_a1B2c3D4e5F6g7H8"]), false);
  });
});

describe("checkoutSessionParams", () => {
  it("asks Stripe for one $5.00 USD card payment for this account, returning to our own pages", () => {
    assert.deepEqual(checkoutSessionParams(ACCOUNT, "https://notlinkedin.example/"), {
      mode: "payment",
      allowed_payment_method_types: ["card"],
      client_reference_id: ACCOUNT,
      line_items: [
        {
          quantity: 1,
          price_data: { currency: "usd", unit_amount: 500, product_data: { name: "NotLinkedIn company signup fee" } },
        },
      ],
      success_url: "https://notlinkedin.example/signup/pay/return?session_id={CHECKOUT_SESSION_ID}",
      cancel_url: "https://notlinkedin.example/signup/pay?error=cancelled",
    });
  });
  it("works with or without a trailing slash on the site address", () => {
    assert.equal(checkoutSessionParams(ACCOUNT, "http://localhost:3004").cancel_url, "http://localhost:3004/signup/pay?error=cancelled");
  });
});

describe("the pages an unpaid company may open", () => {
  it("are exactly the payment page and Stripe's return address", () => {
    assert.equal(PAY_PATH, "/signup/pay");
    assert.equal(PAY_RETURN_PATH, "/signup/pay/return");
    assert.equal(isSignupFeePath("/signup/pay"), true);
    assert.equal(isSignupFeePath("/signup/pay/return"), true);
  });
  it("are not anything that merely starts the same", () => {
    for (const path of ["/signup", "/signup/pay/", "/signup/payment", "/signup/pay/return/x", "/profile/edit", "/"]) {
      assert.equal(isSignupFeePath(path), false, path);
    }
  });
});

describe("mightBeCompany (the proxy's hint for whether to ask the database)", () => {
  it("is true only when the token's metadata says company", () => {
    assert.equal(mightBeCompany({ user_metadata: { account_type: "company" } }), true);
    assert.equal(mightBeCompany({ user_metadata: { account_type: "person" } }), false);
    assert.equal(mightBeCompany({ user_metadata: { account_type: "Company" } }), false);
    assert.equal(mightBeCompany({ user_metadata: {} }), false);
    assert.equal(mightBeCompany({ user_metadata: null }), false);
    assert.equal(mightBeCompany({}), false);
    assert.equal(mightBeCompany(null), false);
    assert.equal(mightBeCompany(undefined), false);
  });
});

describe("messages", () => {
  it("turn known codes into fixed sentences and anything else into nothing", () => {
    assert.equal(signupFeeErrorMessage("cancelled"), SIGNUP_FEE_ERRORS.cancelled);
    assert.match(signupFeeErrorMessage("unavailable") ?? "", /not available/);
    assert.match(signupFeeErrorMessage("rate_limited") ?? "", /tomorrow/);
    assert.match(signupFeeErrorMessage("not_confirmed") ?? "", /couldn't confirm/);
    assert.equal(signupFeeErrorMessage("Call 555-0100 to unlock your account"), null);
    assert.equal(signupFeeErrorMessage("toString"), null);
    assert.match(signupFeeNoticeMessage("paid") ?? "", /Payment received/);
    assert.equal(signupFeeNoticeMessage("cancelled"), null);
  });
});

describe("drift: migration 0068 matches this file", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0068_company_signup_fee.sql", import.meta.url), "utf8");

  it("allows exactly the same two statuses", () => {
    assert.match(sql, /check \(status in \('due', 'paid'\)\)/);
    assert.deepEqual([...FEE_STATUSES], ["due", "paid"]);
  });

  it("stores only test-mode session ids, with the same pattern isTestSessionId uses", () => {
    assert.match(sql, /checkout_session_id ~ '\^cs_test_\[A-Za-z0-9\]\{10,200\}\$'/);
  });

  it("gives members no privilege on the table and only the self-only status function", () => {
    assert.match(sql, /revoke all on company_signup_fees from public, anon, authenticated;/);
    assert.match(sql, /revoke execute on function signup_fee_is_due\(uuid\) from public, anon, authenticated;/);
    assert.match(sql, /grant execute on function signup_fee_due\(\) to authenticated;/);
  });
});
