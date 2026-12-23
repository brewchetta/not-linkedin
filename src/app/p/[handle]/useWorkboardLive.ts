"use client";
// Keeps "My board" up to date on screen when something ELSE changes it: an AI assistant over MCP, the site's
// automatic cards, or the owner in another tab. Every few seconds, while the tab is visible, it asks
// GET /api/workboard/revision for the board's change counter (migration 0062); when that is ahead of the
// board on screen, it refreshes the page (`router.refresh()`), which re-renders the Server Components with
// the database's board without a full reload. The rules (interval, back-off, "is it ahead?") are in
// src/lib/workboard-live.ts.
//
// NEVER UNDER THE OWNER'S HANDS: while `paused` (a card is being dragged, a change is saving, or the card
// editor is open) a refresh would swap the board out from under them, so it waits and refreshes as soon as
// they are done.
//
// QUIET WHEN HIDDEN: a background tab doesn't poll at all; coming back to it checks at once.
//
// Returns a short message for a screen-reader status region when the board was refreshed this way, so a
// change that appears by itself is announced, not only seen (WCAG 4.1.3 Status messages).
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { needsRefresh, nextDelay, parseRevision, POLL_MS } from "@/lib/workboard-live";

const UPDATED = "Your board was updated with changes made elsewhere.";

export function useWorkboardLive(revision: number, paused: boolean): string {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  // Refs, not state: the polling loop reads the latest values without restarting on every render.
  const shown = useRef(revision);
  const pausedRef = useRef(paused);
  const waiting = useRef(false); // a change was seen while paused

  // `router`, `startTransition` and `setMessage` never change, so this function is made once.
  const refresh = useCallback(() => {
    waiting.current = false;
    startTransition(() => router.refresh());
    setMessage(UPDATED);
  }, [router]);

  // A new board from the server (after a refresh, or the owner's own edit) is the new baseline.
  useEffect(() => {
    shown.current = revision;
  }, [revision]);

  // Once the owner is done, catch up with anything seen meanwhile.
  useEffect(() => {
    pausedRef.current = paused;
    if (!paused && waiting.current) refresh();
  }, [paused, refresh]);

  // The message is cleared after a few seconds so the next update is announced again.
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(""), 4_000);
    return () => clearTimeout(timer);
  }, [message]);

  useEffect(() => {
    let delay = POLL_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let inFlight = false; // one check at a time, even if the tab is shown again mid-request

    async function check() {
      timer = undefined;
      if (stopped || inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      let latest: number | null = null;
      try {
        const res = await fetch("/api/workboard/revision", { cache: "no-store", headers: { Accept: "application/json" } });
        if (res.ok) latest = parseRevision(await res.json());
      } catch {
        // Offline or the server is away: try again later, more slowly.
      } finally {
        inFlight = false;
      }
      if (stopped) return;
      delay = nextDelay(delay, latest !== null);
      if (needsRefresh(shown.current, latest)) {
        if (pausedRef.current) waiting.current = true;
        else refresh();
      }
      timer = setTimeout(check, delay);
    }

    // Coming back to the tab checks at once; leaving it lets the current wait run out without a new one.
    function onVisibility() {
      if (document.visibilityState === "visible" && timer === undefined && !inFlight) void check();
    }

    timer = setTimeout(check, delay);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refresh]);

  return message;
}
