// Fixed messages for /profile/edit's `?error=` and `?ticker_error=` codes.
//
// These used to travel as whole sentences in the address (`?error=That%20photo%20is%20too%20big...`) and the page
// printed them as they were, so a crafted link could make the profile page say anything. Now the Server Actions in
// src/app/actions.ts redirect with a short code and the page looks it up here (`lookupCode`, `Object.hasOwn`); an
// unknown code shows nothing. `error` becomes a toast; `ticker_error` stays inline next to the ticker field, because
// a message tied to one field belongs beside that field.
//
// Kept free of `server-only` and `@/` imports so the Node test runner can import it.
import { lookupCode } from "./toast.ts";
import { MAX_AVATAR_BYTES } from "./avatar.ts";

export const PROFILE_ERRORS = {
  // Profile photo uploads (uploadAvatar / removeAvatar).
  avatar_unconfigured: "Photo uploads aren't configured on this server.",
  avatar_missing: "Please choose a photo to upload.",
  avatar_type: "Photos must be JPG, PNG or WebP images.",
  // The number comes from the same constant the server check uses, so the message can't drift from the rule.
  avatar_too_big: `That photo is too big. The limit is ${MAX_AVATAR_BYTES / (1024 * 1024)} MB.`,
  avatar_upload_failed: "Sorry, the upload failed. Please try again.",
  avatar_save_failed: "Sorry, we couldn't save your photo. Please try again.",
  // savePersonProfile: everything else was saved, only the Unsplash photo change hit its hourly budget.
  photo_limited:
    "Your other changes were saved, but you've changed your photo a lot in the last hour. Please try the photo again later.",
  // saveCompanyProfile: a new ticker or industry triggers outside calls, budgeted per day (security audit F6).
  settings_limited:
    "You've changed your stock ticker or industry too many times today. Nothing was saved. Please try again tomorrow.",
} as const;
export type ProfileErrorCode = keyof typeof PROFILE_ERRORS;

export const TICKER_ERRORS = {
  invalid: "That doesn't look like a stock ticker. Use 1-12 letters or digits, e.g. XEL or BRK.A.",
} as const;
export type TickerErrorCode = keyof typeof TICKER_ERRORS;

export const profileErrorMessage = (code: unknown) => lookupCode(PROFILE_ERRORS, code);
export const tickerErrorMessage = (code: unknown) => lookupCode(TICKER_ERRORS, code);
