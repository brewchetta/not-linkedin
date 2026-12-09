// Tests for src/lib/login-email.ts: the sign-in code email and how it is handed to Resend.
// Run with `npm test`.
//
// Nothing here touches the internet: `stubFetch` (test-helpers.ts) replaces `fetch` for one test.
//
// WHAT WE PROMISE (and test)
// - The email shows the code, says how long it lasts, and has NO link (a scanner that "clicks"
//   links would use the code up).
// - Only a code of exactly eight digits can be put into the HTML (no markup injection).
// - The Resend key travels in the Authorization header only, never in the URL or body.
// - Every way the send can fail (no key, 4xx, 429, 5xx, network error, timeout) comes back as a
//   short fixed reason, never a throw, and the response body is never read (it can echo the
//   recipient's address).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CODE_VALID_MINUTES,
  DEFAULT_FROM_ADDRESS,
  LOGIN_CODE_SUBJECT,
  RESEND_API_URL,
  SEND_TIMEOUT_MS,
  buildLoginCodeEmail,
  sendLoginCodeEmail,
} from "./login-email.ts";
import { fetchCall, jsonResponse, stubFetch } from "./test-helpers.ts";

const KEY = "re_test_key_123";

describe("buildLoginCodeEmail", () => {
  it("shows the code in the HTML and the plain-text version, with the fixed subject", () => {
    const email = buildLoginCodeEmail("04291736");
    assert.equal(email.subject, "Your NotLinkedIn sign-in code");
    assert.ok(email.html.includes(">04291736<"), "the code stands alone in its own element, leading zero kept");
    assert.ok(email.text.includes("04291736"));
  });

  it("says the code lasts 10 minutes (pinned: it must equal Supabase's otp_expiry of 600 seconds)", () => {
    assert.equal(CODE_VALID_MINUTES, 10);
    const email = buildLoginCodeEmail("12345678");
    assert.ok(email.html.includes("expires in 10 minutes"));
    assert.ok(email.text.includes("expires in 10 minutes"));
  });

  it("contains no link at all", () => {
    const email = buildLoginCodeEmail("12345678");
    for (const part of [email.html, email.text]) {
      assert.ok(!/href|https?:\/\/|<a[\s>]/i.test(part), `no link in: ${part}`);
    }
  });

  it("refuses anything but exactly eight digits, so nothing can be injected into the HTML (both sides of the length)", () => {
    const bad = ["", "123456", "1234567", "123456789", "1234567a", "1234 678", "<b>12345", "12345678\n", "１２３４５６７８", "<script>alert(1)</script>"];
    for (const code of bad) {
      assert.throws(() => buildLoginCodeEmail(code), /exactly 8 digits/, JSON.stringify(code));
    }
    assert.doesNotThrow(() => buildLoginCodeEmail("00000000"));
  });
});

describe("sendLoginCodeEmail", () => {
  it("posts one JSON request to Resend with the key in the Authorization header only", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse({ id: "abc" }));
    const result = await sendLoginCodeEmail({ apiKey: KEY, from: "Acme <login@acme.test>", to: "ada@example.com", code: "12345678" });
    assert.deepEqual(result, { ok: true });
    assert.equal(stub.mock.calls.length, 1, "exactly one request");

    const { url, init } = fetchCall(stub);
    assert.equal(url, "https://api.resend.com/emails");
    assert.equal(RESEND_API_URL, "https://api.resend.com/emails");
    assert.equal(init.method, "POST");
    const headers = init.headers as Record<string, string>;
    assert.equal(headers.Authorization, `Bearer ${KEY}`);
    assert.equal(headers["Content-Type"], "application/json");
    assert.ok(!url.includes(KEY), "the key is not in the URL");
    assert.ok(!String(init.body).includes(KEY), "the key is not in the body");
    assert.equal(init.cache, "no-store", "a sign-in code must not be cached");
    assert.ok(init.signal, "a timeout signal is set");

    const body = JSON.parse(String(init.body));
    assert.deepEqual(Object.keys(body).sort(), ["from", "html", "subject", "text", "to"]);
    assert.equal(body.from, "Acme <login@acme.test>");
    assert.deepEqual(body.to, ["ada@example.com"], "exactly one recipient");
    assert.equal(body.subject, LOGIN_CODE_SUBJECT);
    assert.ok(body.html.includes("12345678") && body.text.includes("12345678"));
  });

  it("uses the default sender when none is configured (missing, empty or only spaces)", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse({}));
    for (const from of [undefined, "", "   "]) {
      await sendLoginCodeEmail({ apiKey: KEY, from, to: "ada@example.com", code: "12345678" });
    }
    assert.equal(stub.mock.calls.length, 3);
    for (let i = 0; i < 3; i++) {
      assert.equal(JSON.parse(String(fetchCall(stub, i).init.body)).from, DEFAULT_FROM_ADDRESS, `case ${i}`);
    }
    assert.equal(DEFAULT_FROM_ADDRESS, "NotLinkedIn <onboarding@resend.dev>");
  });

  it("makes no request at all without a key (missing, empty or only spaces)", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse({}));
    for (const apiKey of [undefined, "", "   "]) {
      const result = await sendLoginCodeEmail({ apiKey, from: undefined, to: "ada@example.com", code: "12345678" });
      assert.deepEqual(result, { ok: false, reason: "no_key" }, JSON.stringify(apiKey));
    }
    assert.equal(stub.mock.calls.length, 0);
  });

  it("every HTTP failure comes back as a fixed reason built from the status, never a throw", async (t) => {
    let status = 200;
    stubFetch(t, async () => jsonResponse({ message: "boom for ada@example.com" }, status));
    for (const code of [400, 401, 403, 422, 429, 500, 503]) {
      status = code;
      const result = await sendLoginCodeEmail({ apiKey: KEY, from: undefined, to: "ada@example.com", code: "12345678" });
      assert.deepEqual(result, { ok: false, reason: `status_${code}` }, `HTTP ${code}`);
    }
    status = 200;
    assert.deepEqual(await sendLoginCodeEmail({ apiKey: KEY, from: undefined, to: "ada@example.com", code: "12345678" }), { ok: true });
  });

  it("never reads the response body (it can repeat the recipient's address)", async (t) => {
    const trap = {
      ok: false,
      status: 500,
      json: () => assert.fail("the body must not be read"),
      text: () => assert.fail("the body must not be read"),
      arrayBuffer: () => assert.fail("the body must not be read"),
    };
    stubFetch(t, async () => trap as unknown as Response);
    const result = await sendLoginCodeEmail({ apiKey: KEY, from: undefined, to: "ada@example.com", code: "12345678" });
    assert.deepEqual(result, { ok: false, reason: "status_500" });
  });

  it("a network error or timeout comes back as 'network', and the message (which may hold the address) is dropped", async (t) => {
    stubFetch(t, async () => {
      throw new Error("connect ECONNREFUSED while sending to ada@example.com");
    });
    const result = await sendLoginCodeEmail({ apiKey: KEY, from: undefined, to: "ada@example.com", code: "12345678" });
    assert.deepEqual(result, { ok: false, reason: "network" });
  });

  it("the timeout is 8 seconds (pinned)", () => {
    assert.equal(SEND_TIMEOUT_MS, 8000);
  });

  it("a code that isn't 8 digits (say, the Supabase project issues 6 or 10) is never sent and never throws: 'bad_code'", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse({}));
    for (const code of ["12", "123456", "1234567", "123456789", "<b>12345</b>"]) {
      const result = await sendLoginCodeEmail({ apiKey: KEY, from: undefined, to: "ada@example.com", code });
      assert.deepEqual(result, { ok: false, reason: "bad_code" }, code);
    }
    assert.equal(stub.mock.calls.length, 0);
    // ...while exactly 8 digits is sent (the boundary on both sides).
    assert.deepEqual(await sendLoginCodeEmail({ apiKey: KEY, from: undefined, to: "ada@example.com", code: "12345678" }), { ok: true });
    assert.equal(stub.mock.calls.length, 1);
  });
});
