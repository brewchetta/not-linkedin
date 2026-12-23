// The rules for keeping "My board" up to date on screen while something ELSE changes it: an AI assistant
// over MCP (migration 0061), the site's automatic cards (0060), or the owner in another tab or device.
//
// HOW: migration 0062 keeps a change counter, `workboards.revision`, that a trigger bumps on every column,
// card or note change. The open board asks GET /api/workboard/revision for it every few seconds while the
// tab is visible (src/app/p/[handle]/useWorkboardLive.ts) and refreshes the page when it went up. This file
// holds the pure decisions (how often, how to read the answer, when to refresh) so `npm test` can check them.
//
// WHY POLLING (and not a live connection): one tiny read every few seconds for an open page is cheap, needs
// no extra service, and goes through the same session and row level security as the page itself.

// How often an open, visible board asks. Short enough that an assistant's edit shows up while you watch.
export const POLL_MS = 5_000;
// After failures (offline, signed out, server trouble) it waits longer each time, up to this.
export const MAX_POLL_MS = 60_000;

// Reads the route's answer `{ "revision": <whole number >= 0> }`. Anything else (an HTML login page after a
// redirect, an error body, a huge or negative number) is null: "no answer", never a reason to refresh.
export function parseRevision(body: unknown): number | null {
  if (typeof body !== "object" || body === null) return null;
  const revision = (body as Record<string, unknown>).revision;
  return typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0 ? revision : null;
}

// The wait before the next check: the normal interval after an answer, doubling after each failure.
export function nextDelay(current: number, ok: boolean): number {
  return ok ? POLL_MS : Math.min(Math.max(current, POLL_MS) * 2, MAX_POLL_MS);
}

// Refresh only when the database is AHEAD of what is drawn. Equal means nothing changed; behind can happen
// for a moment after the owner's own edit, whose fresh board is already on its way.
export function needsRefresh(shown: number, latest: number | null): boolean {
  return latest !== null && latest > shown;
}
