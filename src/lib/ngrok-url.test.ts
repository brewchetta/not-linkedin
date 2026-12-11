// Tests for src/lib/ngrok-url.ts: which ngrok address we are willing to copy into the APP_URL
// GitHub variable. Run with `npm test`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isNgrokAppUrl, pickTunnelUrl } from "./ngrok-url.ts";

const ADDRESS = "https://7c71-71-167-43-182.ngrok-free.app";

// What ngrok's local API returns, trimmed to the fields we read.
function api(...tunnels: { public_url: unknown; addr: unknown }[]) {
  return { tunnels: tunnels.map((t) => ({ public_url: t.public_url, config: { addr: t.addr } })) };
}

describe("isNgrokAppUrl", () => {
  it("accepts plain https ngrok addresses, with or without a trailing slash", () => {
    for (const url of [
      ADDRESS,
      `${ADDRESS}/`,
      "https://abc.ngrok-free.dev",
      "https://abc.ngrok.app",
      "https://abc.ngrok.dev",
      "https://abc.ngrok.io",
    ]) {
      assert.equal(isNgrokAppUrl(url), true, url);
    }
  });

  it("refuses other hosts, look-alikes, http, paths, queries, ports and user-info", () => {
    const refused = [
      "http://abc.ngrok-free.app", // not https
      "https://abc.ngrok-free.app.evil.test", // look-alike: ngrok's domain is only a prefix
      "https://evilngrok-free.app", // no dot before the domain
      "https://ngrok-free.app", // the bare domain has no tunnel label
      "https://abc.example.com",
      "https://abc.ngrok-free.app/path",
      "https://abc.ngrok-free.app/?x=1",
      "https://abc.ngrok-free.app/#frag",
      "https://abc.ngrok-free.app:8443",
      "https://ngrok-free.app@evil.test", // user-info trick: the real host is evil.test
      "https://abc.ngrok-free.app@evil.test",
      "https://user@abc.ngrok-free.app", // user-info on a REAL ngrok host
      "https://user:secret@abc.ngrok-free.app",
      "abc.ngrok-free.app",
      "",
      "not a url",
    ];
    for (const url of refused) assert.equal(isNgrokAppUrl(url), false, JSON.stringify(url));
    for (const notText of [null, undefined, 42, {}, []]) assert.equal(isNgrokAppUrl(notText), false);
  });
});

describe("pickTunnelUrl", () => {
  it("returns the https address of the tunnel that forwards to our port, without the trailing slash", () => {
    assert.equal(pickTunnelUrl(api({ public_url: `${ADDRESS}/`, addr: "http://localhost:3000" }), 3000), ADDRESS);
    assert.equal(pickTunnelUrl(api({ public_url: ADDRESS, addr: "http://localhost:3000" }), 3000), ADDRESS);
  });

  it("ignores a tunnel that forwards to another port, and a port that only ends with our digits", () => {
    assert.equal(pickTunnelUrl(api({ public_url: ADDRESS, addr: "http://localhost:4000" }), 3000), null);
    assert.equal(pickTunnelUrl(api({ public_url: ADDRESS, addr: "http://localhost:13000" }), 3000), null, "13000 is not 3000");
    assert.equal(pickTunnelUrl(api({ public_url: ADDRESS, addr: "http://localhost:30000" }), 3000), null);
  });

  it("skips unusable tunnels and keeps looking", () => {
    const answer = api(
      { public_url: "http://abc.ngrok-free.app", addr: "http://localhost:3000" }, // plain http twin
      { public_url: "https://abc.evil.test", addr: "http://localhost:3000" },
      { public_url: ADDRESS, addr: "http://localhost:3000" },
    );
    assert.equal(pickTunnelUrl(answer, 3000), ADDRESS);
  });

  it("returns null while ngrok has no tunnel yet, or when the answer has another shape", () => {
    for (const answer of [{ tunnels: [] }, {}, null, undefined, "x", 5, { tunnels: "no" }, { tunnels: [null, 1, "a"] }]) {
      assert.equal(pickTunnelUrl(answer, 3000), null, JSON.stringify(answer));
    }
    assert.equal(pickTunnelUrl({ tunnels: [{ public_url: ADDRESS }] }, 3000), null, "no config.addr");
  });
});
