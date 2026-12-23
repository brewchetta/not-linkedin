"use client";
// "Estimate travel time" for ONE on-site same-day bid, for a worker who switched travel estimates on.
//
// WHY A CLIENT COMPONENT: the answer comes back from the Server Action through React's useActionState
// and is shown right here, once. It is never stored (not in the database, not in the address), because
// Mapbox's terms don't say Directions results may be kept. Reloading the page forgets it; pressing
// again asks Mapbox again.
//
// What is sent to Mapbox, and when, is decided on the server (estimateSameDayTravel in
// src/app/same-day-actions.ts): this component only says which bid and how the worker would travel.
import { useActionState } from "react";
import { estimateSameDayTravel, type TravelState } from "../same-day-actions";
import { MAPBOX_DISCLAIMER, MAPBOX_TERMS_URL, TRAVEL_MODES, travelError } from "@/lib/travel-estimate";

export default function TravelEstimate({ bidId }: { bidId: string }) {
  const [state, action, pending] = useActionState<TravelState, FormData>(estimateSameDayTravel, null);
  // Only this bid's answer (each card has its own component, but be strict anyway).
  const mine = state && state.bidId === bidId ? state : null;
  const id = `travel-${bidId}`;

  return (
    // Extra room above and below (owner, Dec 2026), so the block stands apart from the map and skills around it.
    <div className="grid grid-cols-1 gap-2 py-4">
      <form action={action} className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="bid_id" value={bidId} />
        <div className="grid grid-cols-1 gap-1">
          <label htmlFor={`${id}-mode`} className="eyebrow text-muted">Travel by</label>
          <select id={`${id}-mode`} name="mode" defaultValue="driving">
            {Object.entries(TRAVEL_MODES).map(([value, m]) => (
              // "by car" -> "Car": the labels read as choices here.
              <option key={value} value={value}>
                {m.label.replace(/^(by|on) /, "").replace(/^./, (c) => c.toUpperCase())}
              </option>
            ))}
          </select>
        </div>
        {/* Not a `.btn` with a display utility (CLAUDE.md); the plain secondary style fits beside a select. */}
        <button type="submit" className="btn-secondary" disabled={pending} aria-describedby={`${id}-note`}>
          {pending ? "Estimating…" : "Estimate travel time"}
        </button>
      </form>
      {/* A polite live region: screen readers hear the answer when it arrives, without being interrupted. */}
      <p className="m-0" aria-live="polite">
        {mine && "sentence" in mine && <strong>{mine.sentence}</strong>}
        {mine && "error" in mine && <span className="alert m-0 inline-block">{travelError(mine.error)}</span>}
      </p>
      <p id={`${id}-note`} className="m-0 text-sm text-fg-soft">
        Sends your rounded area (about 5 km) and the job ZIP&apos;s centre to Mapbox. {MAPBOX_DISCLAIMER}{" "}
        <a href={MAPBOX_TERMS_URL} target="_blank" rel="noopener noreferrer">
          Mapbox terms
        </a>
      </p>
    </div>
  );
}
