// Tests for src/lib/email-send.ts: handing one finished email to Resend. Run with `npm test`.
//
// Same promises as login-email.ts (which has the same checks for the sign-in code email):
// the key travels in a header only, nothing is sent without a key, every failure becomes a short
// fixed reason instead of a throw, and the response body is never read. `fetch` is stubbed, so
// nothing touches the internet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { sendResendEmail } from "./email-send.ts";
import { DEFAULT_FROM_ADDRESS, RESEND_API_URL, SEND_TIMEOUT_MS } from "./login-email.ts";
import { fetchCall, jsonResponse, stubFetch } from "./test-helpers.ts";

const KEY = "re_test_key_123";
const EMAIL = { to: "ada@example.com", subject: "Hello", html: "<p>Hi</p>", text: "Hi" };

describe("sendResendEmail", () => {
  it("posts one JSON request with the key in the Authorization header only", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse({ id: "abc" }));
    const result = await sendResendEmail({ apiKey: KEY, from: "Acme <jobs@acme.test>", email: EMAIL });
    assert.deepEqual(result, { ok: true });
    assert.equal(stub.mock.calls.length, 1, "exactly one request");

    const { url, init } = fetchCall(stub);
    assert.equal(url, RESEND_API_URL);
    assert.equal(init.method, "POST");
    const headers = init.headers as Record<string, string>;
    assert.equal(headers.Authorization, `Bearer ${KEY}`);
    assert.equal(headers["Content-Type"], "application/json");
    assert.ok(!url.includes(KEY), "the key is not in the URL");
    assert.ok(!String(init.body).includes(KEY), "the key is not in the body");
    assert.equal(init.cache, "no-store");
    assert.ok(init.signal, "a timeout signal is set");

    const body = JSON.parse(String(init.body));
    assert.deepEqual(Object.keys(body).sort(), ["from", "html", "subject", "text", "to"]);
    assert.equal(body.from, "Acme <jobs@acme.test>");
    assert.deepEqual(body.to, ["ada@example.com"], "exactly one recipient, as a list");
    assert.equal(body.subject, "Hello");
    assert.equal(body.html, "<p>Hi</p>");
    assert.equal(body.text, "Hi");
  });

  it("sends extra headers (the unsubscribe pair) only when given", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse({ id: "abc" }));
    await sendResendEmail({ apiKey: KEY, from: undefined, email: EMAIL });
    assert.ok(!("headers" in JSON.parse(String(fetchCall(stub).init.body))), "no headers key without headers");
    await sendResendEmail({ apiKey: KEY, from: undefined, email: { ...EMAIL, headers: { "List-Unsubscribe": "<https://x.test/u>" } } });
    const body = JSON.parse(String((stub.mock.calls[1].arguments[1] as RequestInit).body));
    assert.deepEqual(body.headers, { "List-Unsubscribe": "<https://x.test/u>" });
  });

  it("uses the default sender when none is configured (missing, empty or only spaces)", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse({}));
    for (const from of [undefined, "", "   "]) await sendResendEmail({ apiKey: KEY, from, email: EMAIL });
    assert.equal(stub.mock.calls.length, 3);
    for (let i = 0; i < 3; i++) {
      assert.equal(JSON.parse(String(fetchCall(stub, i).init.body)).from, DEFAULT_FROM_ADDRESS, `case ${i}`);
    }
  });

  it("makes no request at all without a key (missing, empty or only spaces)", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse({}));
    for (const apiKey of [undefined, "", "   "]) {
      assert.deepEqual(await sendResendEmail({ apiKey, from: undefined, email: EMAIL }), { ok: false, reason: "no_key" }, JSON.stringify(apiKey));
    }
    assert.equal(stub.mock.calls.length, 0);
  });

  it("every HTTP failure comes back as a fixed reason built from the status, never a throw", async (t) => {
    let status = 200;
    stubFetch(t, async () => jsonResponse({ message: "boom for ada@example.com" }, status));
    for (const code of [400, 401, 403, 422, 429, 500, 503]) {
      status = code;
      assert.deepEqual(await sendResendEmail({ apiKey: KEY, from: undefined, email: EMAIL }), { ok: false, reason: `status_${code}` }, `HTTP ${code}`);
    }
  });

  it("never reads the response body (it can repeat the recipient's address)", async (t) => {
    const trap = {
      ok: false,
      status: 500,
      json: () => assert.fail("the body must not be read"),
      text: () => assert.fail("the body must not be read"),
    };
    stubFetch(t, async () => trap as unknown as Response);
    assert.deepEqual(await sendResendEmail({ apiKey: KEY, from: undefined, email: EMAIL }), { ok: false, reason: "status_500" });
  });

  it("a network error or timeout comes back as 'network' and the message (which may hold the address) is dropped", async (t) => {
    stubFetch(t, async () => {
      throw new Error("connect ECONNREFUSED while sending to ada@example.com");
    });
    assert.deepEqual(await sendResendEmail({ apiKey: KEY, from: undefined, email: EMAIL }), { ok: false, reason: "network" });
  });

  it("shares the 8 second timeout with the sign-in email (pinned)", () => {
    assert.equal(SEND_TIMEOUT_MS, 8000);
  });
});
