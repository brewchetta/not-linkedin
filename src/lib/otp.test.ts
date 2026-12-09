// Tests for src/lib/otp.ts: cleaning the typed email and code for "Email me a code" sign-in, masking
// the email, and the drift checks that keep the numbers here equal to the ones in the migration, the
// Supabase config and the pages. Run with `npm test`.
//
// Every expected value below is written out by hand (the length limits are counted in comments).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
  MAX_EMAIL_LENGTH,
  OTP_CODE_LENGTH,
  OTP_EMAIL_COOKIE,
  OTP_EMAIL_COOKIE_PATH,
  OTP_EMAIL_COOKIE_SECONDS,
  maskEmail,
  normalizeOtpCode,
  normalizeOtpEmail,
} from "./otp.ts";
import { CODE_VALID_MINUTES } from "./login-email.ts";
import { SECURITY_EVENT_TYPES } from "./security-log.ts";

describe("normalizeOtpEmail", () => {
  it("trims and lower-cases, so capitals and stray spaces can't dodge a limit", () => {
    assert.equal(normalizeOtpEmail("ada@example.com"), "ada@example.com");
    assert.equal(normalizeOtpEmail("  Ada@Example.COM  "), "ada@example.com");
    assert.equal(normalizeOtpEmail("ada+jobs@mail.example.co.uk"), "ada+jobs@mail.example.co.uk");
    assert.equal(normalizeOtpEmail("first.last@example.com"), "first.last@example.com");
  });

  it("refuses text that cannot be an email address", () => {
    const junk = [
      "", "   ", "ada", "ada@", "@example.com", "ada@example", "ada@@example.com", "a@b@example.com",
      "ada example@example.com", "ada@exa mple.com", "ada@.com", "ada@example.", "ada@example..com",
      "ada@example.com\\n", // a backslash and an n (not a line break)
      "ada@example.com, bob@example.com", "ada@example.com;bob@example.com", "<ada>@example.com",
      "(ada)@example.com", "\"ada\"@example.com", "ada@exam_ple.com", "ada@example.com/path", "ada@-",
    ];
    for (const value of junk) assert.equal(normalizeOtpEmail(value), null, JSON.stringify(value));
    assert.equal(normalizeOtpEmail("ada@example.com\nbob@example.com"), null, "two addresses split by a line break");
    assert.equal(normalizeOtpEmail(undefined as unknown as string), null);
  });

  it("length: 254 characters is the longest accepted, 255 is refused", () => {
    // "a" * 64 + "@" (1) + domain: "b" * 63 + "." (1) + "b" * 63 + "." (1) + "com" (3) ... build exactly 254 and 255.
    const domainOf = (length: number) => {
      // labels of 60 letters separated by dots, then a final "com"; pad the first label to hit the length exactly.
      const rest = ".com";
      return "b".repeat(length - rest.length) + rest; // one long label: fine for OUR rule, Supabase decides the rest
    };
    const local = "a".repeat(64); // 64 characters
    const at254 = `${local}@${domainOf(254 - 64 - 1)}`; // 64 + 1 + 189 = 254
    const at255 = `${local}@${domainOf(255 - 64 - 1)}`; // 64 + 1 + 190 = 255
    assert.equal(at254.length, 254);
    assert.equal(at255.length, 255);
    assert.equal(MAX_EMAIL_LENGTH, 254);
    assert.equal(normalizeOtpEmail(at254), at254);
    assert.equal(normalizeOtpEmail(at255), null);
  });

  it("a megabyte of input is refused quickly", () => {
    assert.equal(normalizeOtpEmail("a".repeat(1_000_000) + "@example.com"), null);
  });
});

describe("maskEmail", () => {
  it("shows the first letter and the domain only", () => {
    assert.equal(maskEmail("ada@example.com"), "a•••@example.com");
    assert.equal(maskEmail("x@y.io"), "x•••@y.io");
  });

  it("does not reveal the rest of the name", () => {
    assert.ok(!maskEmail("ada.lovelace@example.com").includes("lovelace"));
    assert.ok(!maskEmail("ada.lovelace@example.com").includes("da"));
  });

  it("masks everything when there is no usable address (it never echoes odd input)", () => {
    for (const value of [null, undefined, "", "no-at-sign", "@example.com"]) assert.equal(maskEmail(value), "•••", String(value));
  });
});

describe("normalizeOtpCode", () => {
  it("accepts exactly eight digits, ignoring spaces typed in the middle or around them", () => {
    assert.equal(normalizeOtpCode("12345678"), "12345678");
    assert.equal(normalizeOtpCode("1234 5678"), "12345678");
    assert.equal(normalizeOtpCode("  12345678  "), "12345678");
    assert.equal(normalizeOtpCode("00000000"), "00000000"); // leading zeros are kept (it is text, not a number)
  });

  it("refuses 7 digits and 9 digits (both sides of the length), and the old 6-digit length", () => {
    assert.equal(normalizeOtpCode("1234567"), null);
    assert.equal(normalizeOtpCode("123456789"), null);
    assert.equal(normalizeOtpCode("123456"), null);
  });

  it("refuses anything that isn't plain digits", () => {
    for (const value of ["", "        ", "1234567a", "abcdefgh", "1234-5678", "1234.5678", "+2345678", "１２３４５６７８", "12345678\n9"]) {
      assert.equal(normalizeOtpCode(value), null, JSON.stringify(value));
    }
    assert.equal(normalizeOtpCode(undefined as unknown as string), null);
  });

  it("the policy numbers are pinned: 8 digits, a 10-minute email cookie", () => {
    assert.equal(OTP_CODE_LENGTH, 8);
    assert.equal(OTP_EMAIL_COOKIE_SECONDS, 600);
  });
});

// ---------------------------------------------------------------------------------------------
// Drift checks: places that repeat a value from this feature. If one changes alone, the feature
// breaks quietly (a page signed-out visitors are bounced from, a cookie nobody receives, a code
// length our form rejects, an alert rule that counts an event nobody writes).
const readProjectFile = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

describe("drift: the cookie, pages, config, email and migrations agree", () => {
  it("the cookie path is a real page (a Server Action posts to the page it is on, so that's where the cookie must go)", () => {
    assert.equal(OTP_EMAIL_COOKIE_PATH, "/login/verify");
    assert.ok(existsSync(new URL("../app/login/verify/page.tsx", import.meta.url)), "src/app/login/verify/page.tsx");
    assert.ok(OTP_EMAIL_COOKIE.length > 0);
  });

  it("signed-out visitors may open the code page (it is in PUBLIC_PATHS of the proxy)", () => {
    const proxy = readProjectFile("src/lib/supabase/proxy.ts");
    const list = /const PUBLIC_PATHS = \[([^\]]*)\]/.exec(proxy);
    assert.ok(list, "PUBLIC_PATHS not found");
    assert.ok(list[1].includes(`"${OTP_EMAIL_COOKIE_PATH}"`), `PUBLIC_PATHS is ${list[1]}`);
  });

  it("the Supabase config sends codes as long as the form accepts, valid for as long as the cookie lives", () => {
    const config = readProjectFile("supabase/config.jsonc");
    const email = /"email": \{[\s\S]*?"otp_length": (\d+),[\s\S]*?"otp_expiry": (\d+),/.exec(config);
    assert.ok(email, "auth.email otp settings not found in config.jsonc");
    assert.equal(Number(email[1]), OTP_CODE_LENGTH, "auth.email.otp_length must equal OTP_CODE_LENGTH");
    assert.equal(Number(email[2]), OTP_EMAIL_COOKIE_SECONDS, "auth.email.otp_expiry must equal OTP_EMAIL_COOKIE_SECONDS");
  });

  it("the email we send says the code lasts as long as Supabase keeps it valid (600 seconds), and Resend is the only sender", () => {
    // The wording lives in login-email.ts (CODE_VALID_MINUTES, pinned in login-email.test.ts); here we
    // check it against the config file's otp_expiry, the number Supabase really enforces.
    const config = readProjectFile("supabase/config.jsonc");
    const expiry = /"otp_expiry": (\d+)/.exec(config);
    assert.ok(expiry, "otp_expiry not found");
    assert.equal(CODE_VALID_MINUTES * 60, Number(expiry[1]), "the email's '10 minutes' must equal otp_expiry");
    // Supabase must NOT also be set up to send the code email (a leftover template or SMTP block
    // would mean two emails, or a code-less link email, going out).
    const markup = config.replace(/\/\/.*$/gm, "");
    assert.ok(!/"magic_link"/.test(markup), "no magic_link template should be configured: our server sends the email");
    assert.ok(!existsSync(new URL("../../supabase/templates/magic_link.html", import.meta.url)), "the old template file is gone");
  });

  it("migration 0019: login_account_exists is a security definer function only the service role may run", () => {
    const sql = readProjectFile("supabase/migrations/0019_login_account_exists.sql");
    const code = sql.replace(/--.*$/gm, ""); // look only at the SQL, not the comments
    assert.ok(/create or replace function login_account_exists\(p_email text\)/.test(code));
    assert.ok(/security definer/.test(code), "must run with its owner's rights to read auth.users");
    assert.ok(/set search_path = ''/.test(code), "must pin search_path (a security definer function without it can be hijacked)");
    assert.ok(/revoke execute on function login_account_exists\(text\) from public, anon, authenticated;/.test(code), "must revoke the default execute grant");
    assert.ok(/grant execute on function login_account_exists\(text\) to service_role;/.test(code));
    assert.ok(!/grant execute[^;]*\b(anon|authenticated|public)\b/.test(code), "must not be granted to anyone but the service role");
    // The action calls it by this exact name and parameter.
    const action = readProjectFile("src/app/otp-actions.ts");
    assert.ok(action.includes('rpc("login_account_exists", { p_email: email })'), "otp-actions.ts must call it by this name and parameter");
  });

  it("migration 0018's alert rules only count event types the app actually writes, and group by columns that exist", () => {
    const sql = readProjectFile("supabase/migrations/0018_otp_security_events.sql");
    const types = [...sql.matchAll(/array\['([^\]]*)'\]/g)].flatMap((m) => m[1].split(/'\s*,\s*'/));
    assert.ok(types.length >= 4, `found ${types.length} event types in the rules`);
    for (const type of types) assert.ok(type in SECURITY_EVENT_TYPES, `${type} is not in SECURITY_EVENT_TYPES`);
    const groups = new Set([...sql.matchAll(/null, '([a-z_]+)', \d+, \d+, '(?:warn|critical)'/g)].map((m) => m[1]));
    assert.deepEqual([...groups].sort(), ["email_hash", "ip_hash"], "0018 may only group by columns 0015 already has");
  });
});
