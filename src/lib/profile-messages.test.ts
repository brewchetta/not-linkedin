// Tests for src/lib/profile-messages.ts: /profile/edit's `?error=` and `?ticker_error=` codes. Run with `npm test`.
// The page used to print those values as they were; now a crafted sentence must show nothing.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PROFILE_ERRORS, TICKER_ERRORS, profileErrorMessage, tickerErrorMessage } from "./profile-messages.ts";

describe("profileErrorMessage / tickerErrorMessage", () => {
  it("known codes give their sentences", () => {
    assert.equal(profileErrorMessage("avatar_type"), "Photos must be JPG, PNG or WebP images.");
    assert.equal(profileErrorMessage("settings_limited"), "You've changed your stock ticker or industry too many times today. Nothing was saved. Please try again tomorrow.");
    assert.equal(tickerErrorMessage("invalid"), "That doesn't look like a stock ticker. Use 1-12 letters or digits, e.g. XEL or BRK.A.");
  });
  it("the size limit in the message is the 2 MB rule", () => {
    assert.equal(profileErrorMessage("avatar_too_big"), "That photo is too big. The limit is 2 MB.");
  });
  it("a crafted sentence, an old free-text message or a prototype key shows nothing", () => {
    assert.equal(profileErrorMessage("Your profile was suspended. Email us your password."), null);
    assert.equal(profileErrorMessage("Photos must be JPG, PNG or WebP images."), null);
    assert.equal(tickerErrorMessage("That doesn't look like a stock ticker."), null);
    assert.equal(profileErrorMessage("constructor"), null);
    assert.equal(tickerErrorMessage(undefined), null);
  });
  it("the two tables don't share codes", () => {
    assert.equal(profileErrorMessage("invalid"), null);
    assert.equal(tickerErrorMessage("avatar_type"), null);
  });
});

describe("drift: actions.ts sends only codes from these tables to /profile/edit", () => {
  const actions = readFileSync(new URL("../app/actions.ts", import.meta.url), "utf8");
  it("no /profile/edit redirect encodes free text into error or ticker_error", () => {
    assert.doesNotMatch(actions, /\/profile\/edit\?(error|ticker_error)=\$\{encodeURIComponent/);
  });
  it("every avatarError(...) and literal code is in the table", () => {
    const codes = [
      ...[...actions.matchAll(/avatarError\("(\w+)"\)/g)].map((m) => ["error", m[1]]),
      ...[...actions.matchAll(/"\/profile\/edit\?(error|ticker_error)=(\w+)"/g)].map((m) => [m[1], m[2]]),
    ];
    assert.ok(codes.length >= 9, `found ${codes.length} codes`);
    for (const [param, code] of codes) {
      assert.ok(Object.hasOwn(param === "error" ? PROFILE_ERRORS : TICKER_ERRORS, code), `${param}=${code}`);
    }
  });
});
