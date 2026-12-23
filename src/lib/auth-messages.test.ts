// Tests for src/lib/auth-messages.ts: the fixed messages for /login, /login/verify and /signup. Run with `npm test`.
//
// The most important promise here: a crafted `?error=<sentence>` link shows NOTHING. These pages used to print the
// address's text as it was. The drift tests at the bottom read the Server Action files as text, so a redirect that
// goes back to putting a sentence (or Supabase's error.message) in the URL fails the build.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  LOGIN_ERRORS,
  SIGNUP_ERRORS,
  VERIFY_ERRORS,
  loginErrorMessage,
  signInErrorCode,
  signUpErrorCode,
  signupErrorMessage,
  verifyErrorMessage,
} from "./auth-messages.ts";

const CRAFTED = "Your account is locked. Call 555-0100 to unlock it.";

describe("looking up codes from the URL", () => {
  it("each page shows its known codes", () => {
    assert.equal(loginErrorMessage("rate_limited"), "Too many attempts. Please wait a few minutes and try again.");
    assert.equal(loginErrorMessage("bad_credentials"), "That email and password don't match. Please try again.");
    assert.equal(verifyErrorMessage("code_failed"), "That code didn't work. It may be wrong or expired. Request a new one and try again.");
    assert.equal(signupErrorMessage("taken"), "An account with that email already exists. Try clocking in instead.");
  });
  it("a crafted sentence shows nothing on any of the three pages", () => {
    assert.equal(loginErrorMessage(CRAFTED), null);
    assert.equal(verifyErrorMessage(CRAFTED), null);
    assert.equal(signupErrorMessage(CRAFTED), null);
  });
  it("the OLD free-text messages (what an old link or bookmark carries) show nothing either", () => {
    assert.equal(loginErrorMessage("Invalid login credentials"), null);
    assert.equal(loginErrorMessage("Too many attempts. Please wait a few minutes and try again."), null);
  });
  it("prototype keys, arrays and missing values show nothing", () => {
    assert.equal(loginErrorMessage("constructor"), null);
    assert.equal(signupErrorMessage("__proto__"), null);
    assert.equal(verifyErrorMessage(["code_failed"]), null);
    assert.equal(loginErrorMessage(undefined), null);
  });
  it("a code from one page is not valid on another", () => {
    assert.equal(verifyErrorMessage("bad_credentials"), null);
    assert.equal(loginErrorMessage("code_failed"), null);
    assert.equal(signupErrorMessage("enter_email"), null);
  });
});

describe("signInErrorCode", () => {
  it("maps the Supabase codes we know", () => {
    assert.equal(signInErrorCode("invalid_credentials"), "bad_credentials");
    assert.equal(signInErrorCode("email_not_confirmed"), "unconfirmed");
    assert.equal(signInErrorCode("over_request_rate_limit"), "rate_limited");
  });
  it("anything else, or no code at all, is the generic 'failed'", () => {
    assert.equal(signInErrorCode("unexpected_failure"), "failed");
    assert.equal(signInErrorCode(null), "failed");
    assert.equal(signInErrorCode(undefined), "failed");
  });
});

describe("signUpErrorCode", () => {
  it("maps the Supabase codes we know", () => {
    assert.equal(signUpErrorCode("user_already_exists"), "taken");
    assert.equal(signUpErrorCode("email_exists"), "taken");
    assert.equal(signUpErrorCode("weak_password"), "weak_password");
    assert.equal(signUpErrorCode("email_address_invalid"), "invalid_email");
    assert.equal(signUpErrorCode("over_request_rate_limit"), "rate_limited");
  });
  it("anything else (a taken handle surfaces as a database error) is 'failed'", () => {
    assert.equal(signUpErrorCode("unexpected_failure"), "failed");
    assert.equal(signUpErrorCode(undefined), "failed");
  });
  it("every code it can return has a message", () => {
    for (const code of ["user_already_exists", "weak_password", "email_address_invalid", "over_request_rate_limit", "x"]) {
      assert.ok(Object.hasOwn(SIGNUP_ERRORS, signUpErrorCode(code)), code);
    }
    for (const code of ["invalid_credentials", "email_not_confirmed", "over_request_rate_limit", "x"]) {
      assert.ok(Object.hasOwn(LOGIN_ERRORS, signInErrorCode(code)), code);
    }
  });
});

describe("drift: the actions redirect with codes from these tables, never a sentence", () => {
  const actions = readFileSync(new URL("../app/actions.ts", import.meta.url), "utf8");
  const otp = readFileSync(new URL("../app/otp-actions.ts", import.meta.url), "utf8");

  it("no login, verify or signup redirect encodes free text", () => {
    for (const [name, text] of [["actions.ts", actions], ["otp-actions.ts", otp]] as const) {
      assert.doesNotMatch(text, /\/(login|signup)(\/verify)?\?error=\$\{encodeURIComponent/, name);
      assert.doesNotMatch(text, /error\.message/, `${name} must never pass Supabase's message on`);
    }
  });
  it("every code in otp-actions.ts's LOGIN / VERIFY maps is in the matching table", () => {
    for (const [name, table] of [["LOGIN", LOGIN_ERRORS], ["VERIFY", VERIFY_ERRORS]] as const) {
      const block = otp.match(new RegExp(`const ${name} = \\{([^}]*)\\}`))?.[1] ?? "";
      const codes = [...block.matchAll(/: "(\w+)"/g)].map((m) => m[1]);
      assert.equal(codes.length, 3, `${name} map found with its three codes`);
      for (const code of codes) assert.ok(Object.hasOwn(table, code), `${name}: ${code}`);
    }
  });
  it("every literal ?error= code in actions.ts for /login or /signup is in the table", () => {
    for (const m of actions.matchAll(/"\/(login|signup)\?error=(\w+)"/g)) {
      const table = m[1] === "login" ? LOGIN_ERRORS : SIGNUP_ERRORS;
      assert.ok(Object.hasOwn(table, m[2]), `${m[1]}: ${m[2]}`);
    }
  });
});
