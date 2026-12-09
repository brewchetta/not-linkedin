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
  it("accepts exactly six digits, ignoring spaces typed in the middle or around them", () => {
    assert.equal(normalizeOtpCode("123456"), "123456");
    assert.equal(normalizeOtpCode("123 456"), "123456");
    assert.equal(normalizeOtpCode("  123456  "), "123456");
    assert.equal(normalizeOtpCode("000000"), "000000"); // leading zeros are kept (it is text, not a number)
  });

  it("refuses 5 digits and 7 digits (both sides of the length)", () => {
    assert.equal(normalizeOtpCode("12345"), null);
    assert.equal(normalizeOtpCode("1234567"), null);
  });

  it("refuses anything that isn't plain digits", () => {
    for (const value of ["", "      ", "12345a", "abcdef", "123-456", "12.456", "+23456", "１２３４５６", "123456\n7"]) {
      assert.equal(normalizeOtpCode(value), null, JSON.stringify(value));
    }
    assert.equal(normalizeOtpCode(undefined as unknown as string), null);
  });

  it("the policy numbers are pinned: 6 digits, a 10-minute email cookie", () => {
    assert.equal(OTP_CODE_LENGTH, 6);
    assert.equal(OTP_EMAIL_COOKIE_SECONDS, 600);
  });
});

// ---------------------------------------------------------------------------------------------
// Drift checks: places that repeat a value from this feature. If one changes alone, the feature
// breaks quietly (a page signed-out visitors are bounced from, a cookie nobody receives, a code
// length our form rejects, an alert rule that counts an event nobody writes).
const readProjectFile = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

describe("drift: the cookie, pages, config, email template and migration agree", () => {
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

  it("the email Supabase sends contains the CODE and not the sign-in link", () => {
    const config = readProjectFile("supabase/config.jsonc");
    const path = /"magic_link": \{[^}]*"content_path": "\.\/([^"]+)"/.exec(config);
    assert.ok(path, "the magic_link template is not set in config.jsonc");
    const html = readProjectFile(path[1]);
    assert.ok(html.includes("{{ .Token }}"), "the template must show {{ .Token }}, the code");
    // Comments in the file mention the link variable on purpose; look only at the markup.
    const markup = html.replace(/<!--[\s\S]*?-->/g, "");
    assert.ok(!markup.includes("ConfirmationURL"), "the template must not contain a clickable sign-in link");
    assert.ok(html.includes("10 minutes"), "the email says how long the code lasts: keep it equal to otp_expiry (600 seconds)");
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
