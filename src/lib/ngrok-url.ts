// Pure helpers for `npm run ngrok` (scripts/ngrok.ts): picking our tunnel's public address out of
// ngrok's local API answer, and checking that an address really is an ngrok one before we copy it
// into a GitHub variable. No framework imports (no `server-only`, no `@/`), so `npm test` can test
// it. The script itself (starting ngrok, calling `gh`) is not unit-tested: it only moves these
// values between programs.

// ngrok's own domains (the same list as `allowedDevOrigins` in next.config.ts). A free address
// looks like https://7c71-71-167-43-182.ngrok-free.app
const NGROK_HOST = /^[a-z0-9-]+\.ngrok(?:-free)?\.(?:app|dev|io)$/;

// "Is this a plain https ngrok address, with nothing but an optional trailing slash after it?"
// The address is about to become the APP_URL variable the scheduled workflow sends its secret
// to, so anything else (another host, a look-alike such as ngrok-free.app.evil.test, http, a
// path, a query, user-info like https://ngrok-free.app@evil.test) must be refused, not "fixed".
export function isNgrokAppUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    NGROK_HOST.test(url.hostname) &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    (url.pathname === "/" || url.pathname === "") &&
    url.search === "" &&
    url.hash === ""
  );
}

// Reads ngrok's local API answer (GET http://127.0.0.1:4040/api/tunnels) and returns the public
// https address with the trailing slash removed, or null when there is no usable one yet (ngrok is
// still starting, the answer has another shape, or the address isn't an ngrok one).
// `port` is the local port our tunnel must forward to, so a second tunnel someone else started
// for a different app is never picked by mistake.
export function pickTunnelUrl(apiAnswer: unknown, port: number): string | null {
  if (typeof apiAnswer !== "object" || apiAnswer === null) return null;
  const tunnels = (apiAnswer as { tunnels?: unknown }).tunnels;
  if (!Array.isArray(tunnels)) return null;
  for (const tunnel of tunnels) {
    if (typeof tunnel !== "object" || tunnel === null) continue;
    const { public_url: publicUrl, config } = tunnel as { public_url?: unknown; config?: { addr?: unknown } };
    if (!isNgrokAppUrl(publicUrl)) continue;
    // ngrok reports where the tunnel forwards as e.g. "http://localhost:3000".
    const addr = typeof config?.addr === "string" ? config.addr : "";
    if (!addr.endsWith(`:${port}`)) continue;
    return publicUrl.replace(/\/$/, "");
  }
  return null;
}
