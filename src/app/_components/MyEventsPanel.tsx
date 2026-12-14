// The "Your upcoming events" side panel of the Happy Hour area: the next events the viewer signed up
// for (at most 10, soonest first), each linking to its day on the calendar, a "see all" link when there
// are more, and a friendly empty state. Purely presentational: the Happy Hour layout hands it the rows,
// so this file asks the database nothing (see src/app/signup-data.ts for the one query).
//
// PRIVATE: the rows are the viewer's own signups (get_my_signups filters on auth.uid()); this shows
// nothing about anyone else.
import Link from "next/link";
import { EVENT_TYPES, dateKeyInZone, isEventType, CALENDAR_HOME } from "@/lib/calendar";
import { dayHref } from "@/lib/calendar-day";
import { MY_EVENTS_PANEL_LIMIT, panelEvents, panelWhen, seeAllLabel, type SignupRow } from "@/lib/going";
import { MY_SIGNUPS_HREF } from "@/lib/signups";

export default function MyEventsPanel({ rows }: { rows: SignupRow[] }) {
  const { shown, total, hasMore } = panelEvents(rows, MY_EVENTS_PANEL_LIMIT);
  return (
    // `panel` = black box, bone border, hard offset shadow (no blur), like the rest of the site.
    <aside aria-labelledby="my-events-heading" className="panel p-4">
      <h2 id="my-events-heading" className="m-0 text-2xl">Your upcoming events</h2>
      {shown.length === 0 ? (
        <p className="mb-0 mt-3 text-sm">
          You haven&apos;t signed up for anything yet. Browse the <Link href={CALENDAR_HOME}>calendar</Link> and press Sign up on a
          workshop or volunteer shift.
        </p>
      ) : (
        <ul className="m-0 mt-3 list-none space-y-3 p-0">
          {shown.map((r) => {
            const day = dateKeyInZone(r.starts_at);
            // The link goes to the event inside its day view; without a readable date, to the calendar.
            const href = day ? `${dayHref(day)}#event-${r.event_id}` : CALENDAR_HOME;
            return (
              <li key={r.event_id} className="m-0 border-t-2 border-bone/30 pt-3 first:border-t-0 first:pt-0">
                <Link href={href} className="font-bold">{r.title}</Link>
                <p className="label-mono m-0 mt-1 text-muted">
                  {isEventType(r.event_type) ? EVENT_TYPES[r.event_type].label : "Event"} · {panelWhen(r.starts_at)}
                </p>
              </li>
            );
          })}
        </ul>
      )}
      {hasMore && (
        <p className="mb-0 mt-4">
          <Link href={MY_SIGNUPS_HREF}>{seeAllLabel(total)}</Link>
        </p>
      )}
    </aside>
  );
}
