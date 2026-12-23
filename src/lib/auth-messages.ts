// Fixed messages for signing in (/login), entering an emailed code (/login/verify) and signing up (/signup).
//
// WHY THIS FILE EXISTS: these three pages used to put the message ITSELF in the address
// (`/login?error=Invalid%20login%20credentials`) and print whatever was there. Anyone could send a victim a link
// like `/login?error=Your account is locked. Call 555-0100` and our own page would show those words. Now the
// Server Actions redirect with a SHORT CODE (`?error=bad_credentials`) and the pages look it up here; an unknown code
// shows nothing (`lookupCode` in toast.ts, with `Object.hasOwn`). Supabase's own error text is never shown either:
// its error CODE is mapped to one of ours below.
//
// Kept free of `server-only` and `@/` imports so the Node test runner can import it (src/lib/auth-messages.test.ts).
import { lookupCode } from "./toast.ts";

// The sentence for "too many tries", shared by all three pages (the wording the actions used before).
const TOO_MANY_ATTEMPTS = "Too many attempts. Please wait a few minutes and try again.";

export const LOGIN_ERRORS = {
  rate_limited: TOO_MANY_ATTEMPTS,
  enter_email: "Enter a valid email address.",
  codes_unavailable: "Sign-in codes are not available right now. Please clock in with your password.",
  bad_credentials: "That email and password don't match. Please try again.",
  unconfirmed: "Please confirm your email address first, using the link we emailed you.",
  failed: "Clocking in didn't work just now. Please try again.",
} as const;
export type LoginErrorCode = keyof typeof LOGIN_ERRORS;

export const VERIFY_ERRORS = {
  enter_code: "Enter the 8-digit code from the email.",
  rate_limited: TOO_MANY_ATTEMPTS,
  code_failed: "That code didn't work. It may be wrong or expired. Request a new one and try again.",
} as const;
export type VerifyErrorCode = keyof typeof VERIFY_ERRORS;

export const SIGNUP_ERRORS = {
  rate_limited: TOO_MANY_ATTEMPTS,
  taken: "An account with that email already exists. Try clocking in instead.",
  weak_password: "That password is too weak. Please choose a longer one.",
  invalid_email: "Enter a valid email address.",
  failed: "We couldn't create the account. The handle may already be taken, or a field is invalid. Please check and try again.",
} as const;
export type SignupErrorCode = keyof typeof SIGNUP_ERRORS;

// Page-side lookups: a value from the URL in, a fixed sentence (or null) out.
export const loginErrorMessage = (code: unknown) => lookupCode(LOGIN_ERRORS, code);
export const verifyErrorMessage = (code: unknown) => lookupCode(VERIFY_ERRORS, code);
export const signupErrorMessage = (code: unknown) => lookupCode(SIGNUP_ERRORS, code);

/**
 * A failed password sign-in, as one of our codes. `code` is Supabase Auth's error code (`error.code`), which may be
 * missing on older servers. Anything we don't recognise becomes the generic "failed", never Supabase's text.
 */
export function signInErrorCode(code: string | null | undefined): LoginErrorCode {
  if (code === "invalid_credentials") return "bad_credentials";
  if (code === "email_not_confirmed") return "unconfirmed";
  if (code === "over_request_rate_limit") return "rate_limited";
  return "failed";
}

/** A failed sign-up, as one of our codes (same idea as signInErrorCode). */
export function signUpErrorCode(code: string | null | undefined): SignupErrorCode {
  if (code === "user_already_exists" || code === "email_exists") return "taken";
  if (code === "weak_password") return "weak_password";
  if (code === "email_address_invalid") return "invalid_email";
  if (code === "over_request_rate_limit") return "rate_limited";
  return "failed";
}
