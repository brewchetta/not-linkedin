// The "Your hosted events" section of the Happy Hour side panel: the upcoming events the viewer
// ORGANIZES (a person or a company), soonest first, at most 10, each with its signup status in words
// ("12 / 20 signed up · full") and a link to its organizer-only roster. Purely presentational: the
// Happy Hour layout hands it the rows (src/app/signup-data.ts holds the one query).
//
// DESIGN CHOICE: the section is drawn ONLY when the person hosts at least one upcoming event. Most
// people host nothing, and an always-present "you host nothing" box above the list they care about
// would be clutter; someone who wants to start hosting finds "Add an event" on the calendar.
//
// PRIVATE: the rows are the viewer's own events and counts only; the roster link leads to a page the
// database only fills for the organizer (and admins).
import Link from "next/link";
import { EVENT_TYPES, dateKeyInZone, isEventType, CALENDAR_HOME } from "@/lib/calendar";
import { dayHref } from "@/lib/calendar-day";
import { panelWhen } from "@/lib/going";
import { HOSTED_PANEL_LIMIT, hostedPanel, hostedStatus, seeAllHostedLabel, type HostedRow } from "@/lib/hosting";
import { HOSTED_HREF, rosterHref } from "@/lib/signups";

export default function MyHostedPanel({ rows }: { rows: HostedRow[] }) {
  const { shown, total, hasMore } = hostedPanel(rows, HOSTED_PANEL_LIMIT);
  if (shown.length === 0) return null;
  return (
    <aside aria-labelledby="my-hosted-heading" className="panel p-4">
      <h2 id="my-hosted-heading" className="m-0 text-2xl">Your hosted events</h2>
      <ul className="m-0 mt-3 list-none space-y-3 p-0">
        {shown.map((r) => {
          const day = dateKeyInZone(r.starts_at);
          const href = day ? `${dayHref(day)}#event-${r.event_id}` : CALENDAR_HOME;
          const status = hostedStatus(r);
          return (
            <li key={r.event_id} className="m-0 border-t-2 border-bone/30 pt-3 first:border-t-0 first:pt-0">
              <Link href={href} className="font-bold">{r.title}</Link>
              <p className="label-mono m-0 mt-1 text-muted">
                {isEventType(r.event_type) ? EVENT_TYPES[r.event_type].label : "Event"} · {panelWhen(r.starts_at)}
              </p>
              {/* The status is words ("full", "closed"), not colour. */}
              {status && <p className="m-0 mt-1 text-sm">{status}</p>}
              {status && (
                <p className="m-0 mt-1 text-sm">
                  <Link href={rosterHref(r.event_id)}>See who signed up</Link>
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {hasMore && (
        <p className="mb-0 mt-4">
          <Link href={HOSTED_HREF}>{seeAllHostedLabel(total)}</Link>
        </p>
      )}
    </aside>
  );
}
