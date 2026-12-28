// Tests for src/lib/social-links.ts: which addresses a company may list for each social site, the messages it sees,
// and a drift test tying the rules to the CHECK constraints in migration 0067.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MAX_SOCIAL_URL_CHARS,
  SOCIAL_ERRORS,
  SOCIAL_PLATFORMS,
  normalizeSocialUrl,
  parseSocialLinks,
  socialErrorCode,
  socialErrorMessage,
  socialErrorPlatform,
  type SocialPlatformKey,
} from "./social-links.ts";

const site = (key: SocialPlatformKey) => SOCIAL_PLATFORMS.find((p) => p.key === key)!;
const facebook = site("facebook");
const x = site("x");

describe("SOCIAL_PLATFORMS", () => {
  it("lists the five sites in profile order, each with its column", () => {
    assert.deepEqual(
      SOCIAL_PLATFORMS.map((p) => [p.key, p.label, p.column]),
      [
        ["facebook", "Facebook", "facebook_url"],
        ["youtube", "YouTube", "youtube_url"],
        ["instagram", "Instagram", "instagram_url"],
        ["tiktok", "TikTok", "tiktok_url"],
        ["x", "X", "x_url"],
      ],
    );
  });

  it("pins the 300-character limit", () => {
    assert.equal(MAX_SOCIAL_URL_CHARS, 300);
  });
});

describe("normalizeSocialUrl: accepted", () => {
  it("treats a blank field as no link", () => {
    assert.deepEqual(normalizeSocialUrl(facebook, ""), { ok: true, url: null });
    assert.deepEqual(normalizeSocialUrl(facebook, "   "), { ok: true, url: null });
  });

  it("keeps a full https address on the site", () => {
    assert.deepEqual(normalizeSocialUrl(facebook, "https://facebook.com/acme"), { ok: true, url: "https://facebook.com/acme" });
  });

  it("adds a missing https:// and trims spaces", () => {
    assert.deepEqual(normalizeSocialUrl(facebook, "  facebook.com/acme "), { ok: true, url: "https://facebook.com/acme" });
  });

  it("upgrades http:// to https://", () => {
    assert.deepEqual(normalizeSocialUrl(facebook, "http://facebook.com/acme"), { ok: true, url: "https://facebook.com/acme" });
  });

  it("accepts the www. and m. versions of the site and lower-cases the host", () => {
    assert.deepEqual(normalizeSocialUrl(facebook, "https://www.facebook.com/acme"), { ok: true, url: "https://www.facebook.com/acme" });
    assert.deepEqual(normalizeSocialUrl(facebook, "https://m.facebook.com/acme"), { ok: true, url: "https://m.facebook.com/acme" });
    assert.deepEqual(normalizeSocialUrl(facebook, "HTTPS://FaceBook.COM/Acme"), { ok: true, url: "https://facebook.com/Acme" });
  });

  it("accepts both of X's domains", () => {
    assert.deepEqual(normalizeSocialUrl(x, "x.com/acme"), { ok: true, url: "https://x.com/acme" });
    assert.deepEqual(normalizeSocialUrl(x, "twitter.com/acme"), { ok: true, url: "https://twitter.com/acme" });
  });

  it("accepts handles with @, as YouTube and TikTok use", () => {
    assert.deepEqual(normalizeSocialUrl(site("youtube"), "youtube.com/@acme"), { ok: true, url: "https://youtube.com/@acme" });
    assert.deepEqual(normalizeSocialUrl(site("tiktok"), "www.tiktok.com/@acme"), { ok: true, url: "https://www.tiktok.com/@acme" });
  });

  it("accepts exactly 300 characters and refuses 301", () => {
    const base = "https://facebook.com/"; // 21 characters
    const at300 = base + "a".repeat(300 - base.length);
    assert.equal(at300.length, 300);
    assert.deepEqual(normalizeSocialUrl(facebook, at300), { ok: true, url: at300 });
    assert.deepEqual(normalizeSocialUrl(facebook, at300 + "a"), { ok: false, error: "too_long" });
  });
});

describe("normalizeSocialUrl: refused, with the reason", () => {
  it("refuses another site in the field", () => {
    assert.deepEqual(normalizeSocialUrl(facebook, "instagram.com/acme"), { ok: false, error: "wrong_site" });
    assert.deepEqual(normalizeSocialUrl(site("instagram"), "facebook.com/acme"), { ok: false, error: "wrong_site" });
  });

  it("refuses look-alike hosts", () => {
    for (const fake of [
      "https://facebook.com.evil.example/acme",
      "https://evilfacebook.com/acme",
      "https://facebook.co/acme",
      "https://login.facebook.com/acme", // only www. and m. are accepted in front
      "https://www.www.facebook.com/acme",
    ]) {
      assert.deepEqual(normalizeSocialUrl(facebook, fake), { ok: false, error: "wrong_site" }, fake);
    }
  });

  it("refuses a port, even on the right host", () => {
    assert.deepEqual(normalizeSocialUrl(facebook, "https://facebook.com:8443/acme"), { ok: false, error: "wrong_site" });
  });

  it("refuses the site's home page with no page after it", () => {
    assert.deepEqual(normalizeSocialUrl(facebook, "facebook.com"), { ok: false, error: "no_page" });
    assert.deepEqual(normalizeSocialUrl(facebook, "https://facebook.com/"), { ok: false, error: "no_page" });
  });

  it("refuses things that aren't web addresses or hide the real host", () => {
    for (const bad of [
      "javascript:alert(1)",
      "ftp://facebook.com/acme",
      "https://user@facebook.com/acme",
      "https://facebook.com/a b",
      "https://facebook.com/a\"onmouseover=x",
      "not a link",
    ]) {
      assert.deepEqual(normalizeSocialUrl(facebook, bad), { ok: false, error: "bad_url" }, bad);
    }
  });
});

describe("parseSocialLinks", () => {
  const form = (values: Record<string, string>) => (field: string) => values[field] ?? "";

  it("returns all five columns, null for blanks", () => {
    assert.deepEqual(parseSocialLinks(form({ facebook_url: "facebook.com/acme", x_url: "x.com/acme" })), {
      ok: true,
      links: {
        facebook_url: "https://facebook.com/acme",
        youtube_url: null,
        instagram_url: null,
        tiktok_url: null,
        x_url: "https://x.com/acme",
      },
    });
  });

  it("stops at the first refused field in profile order", () => {
    assert.deepEqual(parseSocialLinks(form({ youtube_url: "vimeo.com/acme", x_url: "nope" })), {
      ok: false,
      code: "youtube_wrong_site",
    });
  });
});

describe("error codes and messages", () => {
  it("builds a code from the site and the reason", () => {
    assert.equal(socialErrorCode(facebook, "wrong_site"), "facebook_wrong_site");
  });

  it("has a message for every site and reason, plus 'blocked' (21 in all)", () => {
    assert.equal(Object.keys(SOCIAL_ERRORS).length, 5 * 4 + 1);
    assert.equal(
      socialErrorMessage("x_wrong_site"),
      "That address isn't on X. Use your page on x.com or twitter.com, e.g. x.com/yourcompany.",
    );
    assert.equal(socialErrorMessage("tiktok_too_long"), "That TikTok address is too long. The limit is 300 characters.");
    assert.equal(socialErrorMessage("blocked"), "One of your social links contains words that aren't allowed here. Nothing was saved.");
  });

  it("shows nothing for an unknown code or free text from the URL", () => {
    assert.equal(socialErrorMessage("facebook_hacked"), null);
    assert.equal(socialErrorMessage("toString"), null);
    assert.equal(socialErrorMessage(undefined), null);
  });

  it("says which field a code belongs to", () => {
    assert.equal(socialErrorPlatform("instagram_no_page"), "instagram");
    assert.equal(socialErrorPlatform("x_bad_url"), "x");
    assert.equal(socialErrorPlatform("blocked"), null); // not tied to one field
    assert.equal(socialErrorPlatform("x_made_up"), null);
  });
});

describe("drift: migration 0067 has the same rules", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0067_company_social_links.sql", import.meta.url), "utf8");

  it("has a CHECK per column with the same hosts and length limit", () => {
    for (const p of SOCIAL_PLATFORMS) {
      const check = new RegExp(
        `add column ${p.column} text\\s+check \\(char_length\\(${p.column}\\) <= (\\d+)\\s+and ${p.column} ~ '\\^https://\\(\\(www\\|m\\)\\\\\\.\\)\\?\\(([^)]+)\\)/`,
      ).exec(sql);
      assert.ok(check, `no CHECK found for ${p.column}`);
      assert.equal(Number(check[1]), MAX_SOCIAL_URL_CHARS, p.column);
      assert.deepEqual(check[2].split("|").map((h) => h.replaceAll("\\.", ".")), [...p.hosts], p.column);
    }
  });

  it("screens all five columns with the language screen", () => {
    assert.match(sql, /before update of facebook_url, youtube_url, instagram_url, tiktok_url, x_url on companies/);
    assert.match(sql, /using errcode = '22023'/);
  });
});
