// "Your collab events": the in-app reminder of collab calendar events (migration 0056), in the side
// column of every Happy Hour page. It lists the viewer's collab events of the next UPCOMING_PANEL_DAYS
// days, soonest first, each linking to its collab's calendar. Drawn only when there is something to
// show, so people in no collab (or with a quiet week) don't get an empty box.
//
// Purely presentational: `HappyHourColumns` hands it the rows (loadMyCollabEvents in signup-data.ts).
// PRIVATE: the rows come from get_my_upcoming_collab_events, which only returns events of projects the
// viewer is a member of.
import Link from "next/link";
import { formatEventWhen } from "@/lib/calendar";
import { MY_COLLABS_HREF } from "@/lib/collab";
import { UPCOMING_PANEL_DAYS, collabEventHref, type UpcomingCollabEvent } from "@/lib/collab-calendar";

export default function MyCollabEventsPanel({ rows }: { rows: UpcomingCollabEvent[] }) {
  if (rows.length === 0) return null;
  return (
    <aside aria-labelledby="my-collab-events-heading" className="card p-4">
      <h2 id="my-collab-events-heading" className="m-0 text-2xl">Your collab events</h2>
      <p className="m-0 mt-1 text-sm text-fg-soft">The next {UPCOMING_PANEL_DAYS} days</p>
      <ul className="m-0 mt-3 list-none space-y-3 p-0">
        {rows.map((r) => (
          <li key={r.event_id} className="m-0">
            <Link href={collabEventHref(r.project_id, r.event_id)} className="font-bold">
              {r.title}
            </Link>
            <span className="block text-sm">{formatEventWhen(r.starts_at, r.ends_at)}</span>
            <span className="block text-sm text-fg-soft">{r.project_title}</span>
          </li>
        ))}
      </ul>
      <p className="mb-0 mt-3 text-sm">
        <Link href={`${MY_COLLABS_HREF}#reminders`}>Reminder emails</Link>
      </p>
    </aside>
  );
}
