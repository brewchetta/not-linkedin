"use client";

// The time left before a same-day offer closes, ticking once a second: "Closes in 1 hr 5 min",
// then "Offer closed". Always words, never colour alone.
//
// WHY A CLIENT COMPONENT: a Server Component renders once, so its "Closes in 12 min" would go stale
// while the page sits open. This is DISPLAY ONLY: the database decides whether a bid can still be
// placed or accepted (same_day_job_state in migration 0058), whatever this says.
//
// `serverNow` is the server's clock at render time, used for the first paint so the server HTML and
// the browser's first render agree (no hydration mismatch). After that the browser's clock ticks.
import { useEffect, useState } from "react";
import { timeLeft } from "@/lib/same-day";

export default function Countdown({ expiresAt, serverNow }: { expiresAt: string; serverNow: number }) {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    // Tick on the browser's own clock (the first tick, one second in, replaces the server's time).
    // Stops once the offer has closed.
    const timer = setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (timeLeft(expiresAt, t).closed) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);

  const { closed, text } = timeLeft(expiresAt, now);
  // role="timer" tells screen readers this changes on its own; it is NOT a live region, so they
  // aren't interrupted every second. They read the current value when they reach it.
  return (
    <span role="timer" className={closed ? "tag tag-quiet" : "tag"}>
      {text}
    </span>
  );
}
