// Tests for src/lib/moderation-email.ts (the moderation emails and the test-mode rerouting).
// Run with `npm test`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_EXCERPT_LENGTH,
  MODERATION_EMAIL_CONFIG,
  buildAccountDisabledEmail,
  buildPostRemovedEmail,
  excerpt,
  pickRecipient,
} from "./moderation-email.ts";

const removed = (over: Partial<Parameters<typeof buildPostRemovedEmail>[0]> = {}) =>
  buildPostRemovedEmail({
    displayName: "Pat Poster",
    handle: "poster-test",
    postBody: "BUY CHEAP WATCHES now",
    threadTitle: "Looking for collaborators",
    reasons: ["spam"],
    note: null,
    rerouted: true,
    ...over,
  });

describe("test-mode rerouting (pinned with a literal)", () => {
  it("everything goes to chett@nobledesktop.com for now", () => {
    assert.equal(MODERATION_EMAIL_CONFIG.rerouteTo, "chett@nobledesktop.com");
  });

  it("while rerouting, the real address is never looked up", async () => {
    let looked = 0;
    const got = await pickRecipient(async () => { looked++; return "real@example.com"; }, { rerouteTo: "test@example.com" });
    assert.deepEqual(got, { to: "test@example.com", rerouted: true });
    assert.equal(looked, 0, "no lookup in test mode");
  });

  it("without a reroute it uses the real address, trimmed, if it looks like one", async () => {
    const got = await pickRecipient(async () => "  real@example.com ", { rerouteTo: null });
    assert.deepEqual(got, { to: "real@example.com", rerouted: false });
  });

  it("without a reroute, a missing or odd address means: do not send", async () => {
    for (const bad of [null, "", "   ", "no-at-sign", "a@b", "two words@x.com", `${"a".repeat(250)}@x.com`]) {
      assert.equal(await pickRecipient(async () => bad, { rerouteTo: null }), null, String(bad));
    }
  });

  it("an address of exactly 254 characters passes, 255 does not", async () => {
    const at = (n: number) => `${"a".repeat(n - "@x.co".length)}@x.co`;
    assert.equal(at(254).length, 254);
    assert.ok(await pickRecipient(async () => at(254), { rerouteTo: null }));
    assert.equal(await pickRecipient(async () => at(255), { rerouteTo: null }), null);
  });
});

describe("excerpt", () => {
  it("folds whitespace and leaves short text alone", () => {
    assert.equal(excerpt("  a \n\n b\tc  "), "a b c");
  });

  it("exactly 300 characters stay whole; 301 are cut to 300 plus an ellipsis", () => {
    assert.equal(MAX_EXCERPT_LENGTH, 300);
    assert.equal(excerpt("x".repeat(300)), "x".repeat(300));
    assert.equal(excerpt("x".repeat(301)), `${"x".repeat(300)}…`);
  });

  it("counts whole characters, never splitting an emoji", () => {
    const cut = excerpt("😀".repeat(5), 3);
    assert.equal(cut, "😀😀😀…");
  });
});

describe("the post-removed email", () => {
  it("says what was removed, where, and why (reasons as words, then the admin's note)", () => {
    const e = removed({ reasons: ["spam", "harassment"], note: "Repeated advertising." });
    assert.equal(e.subject, "[TEST] Your post on NotLinkedIn was removed");
    for (const body of [e.html, e.text]) {
      assert.match(body, /Hi Pat Poster,/);
      assert.match(body, /Looking for collaborators/);
      assert.match(body, /BUY CHEAP WATCHES now/);
      assert.match(body, /Spam or advertising; Harassment or bullying/);
      assert.match(body, /Repeated advertising\./);
      assert.match(body, /We keep a copy/);
    }
  });

  it("with no reasons and no note it still gives a reason", () => {
    const e = removed({ reasons: [], note: null });
    assert.match(e.text, /decided it should not stay up/);
  });

  it("the reasons come out in the order given and only as the form's wording", () => {
    const e = removed({ reasons: ["other", "spam"] });
    assert.match(e.text, /Something else; Spam or advertising/);
    assert.doesNotMatch(e.text, /\bother\b.*\bspam\b/, "no raw keys leak");
  });

  it("test mode: subject prefix and a banner naming the handle, never an address", () => {
    const e = removed({ rerouted: true });
    assert.match(e.subject, /^\[TEST\] /);
    assert.match(e.text, /TEST MODE: .*rerouted.*@poster-test/);
    assert.match(e.html, /TEST MODE/);
    assert.doesNotMatch(e.html + e.text, /@[a-z0-9.-]+\.(com|org|test|example)/i, "no email address appears");
  });

  it("not rerouted: no banner and no prefix", () => {
    const e = removed({ rerouted: false });
    assert.equal(e.subject, "Your post on NotLinkedIn was removed");
    assert.doesNotMatch(e.html + e.text, /TEST MODE/);
  });

  it("never mentions a reporter, and escapes everything from outside", () => {
    const e = removed({
      displayName: `<img src=x onerror=alert(1)>`,
      postBody: `<script>alert("hi")</script> & more`,
      threadTitle: `"><b>bold</b>`,
      note: `<a href="javascript:evil()">click</a>`,
    });
    assert.doesNotMatch(e.html, /<script>|<img|<b>|<a href="javascript/);
    assert.match(e.html, /&lt;script&gt;/);
    assert.match(e.html, /&amp; more/);
    assert.doesNotMatch(e.html + e.text, /reporter|reported by|@reporter/i);
  });

  it("a long post is cut, and a long thread title is cut at 120 characters", () => {
    const e = removed({ postBody: "p".repeat(400), threadTitle: "t".repeat(130) });
    assert.match(e.text, new RegExp(`> p{300}…`));
    assert.doesNotMatch(e.text, /p{301}/);
    assert.match(e.text, new RegExp(`"t{120}"`));
  });

  it("the footer link is only used when it is https", () => {
    assert.match(removed({ siteUrl: "https://notlinkedin.example/" }).html, /href="https:\/\/notlinkedin\.example\/"/);
    assert.doesNotMatch(removed({ siteUrl: "javascript:alert(1)" }).html, /javascript:/);
    assert.doesNotMatch(removed({ siteUrl: "http://plain.example" }).html, /plain\.example/);
  });

  it("no greeting name falls back to a plain 'Hi,'", () => {
    assert.match(removed({ displayName: null }).text, /^.*\nHi,\n/m);
    assert.match(removed({ displayName: "  " }).text, /\nHi,\n/);
  });
});

describe("the account-disabled email", () => {
  it("gives the admin's reason and says what changes", () => {
    const e = buildAccountDisabledEmail({ displayName: "Pat", handle: "poster-test", reason: "Posted spam under an alias.", rerouted: true });
    assert.equal(e.subject, "[TEST] Your NotLinkedIn account was disabled");
    for (const body of [e.html, e.text]) {
      assert.match(body, /Posted spam under an alias\./);
      assert.match(body, /can no longer sign in, post or report/);
    }
    assert.match(e.text, /@poster-test/);
  });

  it("escapes the reason and has no test banner when not rerouted", () => {
    const e = buildAccountDisabledEmail({ displayName: "Pat", handle: "p", reason: `<b>"x"</b>`, rerouted: false });
    assert.match(e.html, /&lt;b&gt;&quot;x&quot;&lt;\/b&gt;/);
    assert.equal(e.subject, "Your NotLinkedIn account was disabled");
    assert.doesNotMatch(e.html + e.text, /TEST MODE/);
  });
});
