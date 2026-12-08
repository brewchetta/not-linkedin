// Small helpers shared by the unit tests in src/lib. This file is NOT a test itself: the
// `npm test` glob only picks up `*.test.ts`, so nothing here runs on its own.
//
// Only helpers that were being copied between test files live here. Anything used by a single
// test file stays in that file, next to the tests that use it.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";

// "Is `actual` equal to `expected`, give or take rounding error?" Floating point arithmetic is
// not exact (0.1 + 0.2 is 0.30000000000000004), so numbers that come out of a calculation
// should not be compared with `===`. The failure message shows both numbers.
export function assertClose(actual: number, expected: number, message = "", tolerance = 1e-9): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${message ? `${message}: ` : ""}expected ${expected}, got ${actual} (tolerance ${tolerance})`,
  );
}

// A fake `Response` carrying JSON, like the ones the outside APIs send back.
export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

// Replaces the real `fetch` with `respond` for the length of ONE test. `t.mock` is Node's built-in
// test mocking: the real `fetch` is put back automatically when the test ends, so nothing leaks
// into other tests. Returns the stub so the test can inspect what was sent (see `fetchCall`).
export function stubFetch(t: TestContext, respond: (url: string, init: RequestInit) => Promise<Response>) {
  return t.mock.method(globalThis, "fetch", (async (url: string, init: RequestInit) => respond(String(url), init)) as typeof fetch);
}

// What the `index`-th call to a stubbed `fetch` was given (0 = the first call).
export function fetchCall(stub: { mock: { calls: { arguments: unknown[] }[] } }, index = 0): { url: string; init: RequestInit } {
  const [url, init] = stub.mock.calls[index].arguments as [string, RequestInit];
  return { url: String(url), init: init ?? {} };
}

// The URLs of every call made to a stubbed `fetch`, in order.
export function fetchedUrls(stub: { mock: { calls: { arguments: unknown[] }[] } }): string[] {
  return stub.mock.calls.map((call) => String(call.arguments[0]));
}
