// "All my hosted events": every upcoming event the signed-in account organizes (up to 100), each with its
// signup status and a link to its organizer-only roster. This is where the side panel's "See all" goes.
//
// PRIVATE: `get_my_hosted_events()` filters on organizer = auth.uid() inside the database.
import Link from "next/link";
import { EVENT_TYPES, dateKeyInZone, formatEventWhen, isEventType, CALENDAR_HOME, NEW_EVENT_HREF } from "@/lib/calendar";
import { dayHref } from "@/lib/calendar-day";
import { hostedPanel, hostedStatus } from "@/lib/hosting";
import { rosterHref } from "@/lib/signups";
import { getViewer } from "../shared";
import { loadMyHostedEvents } from "../../signup-data";
import HappyHourColumns from "@/app/_components/HappyHourColumns";
import { Breadcrumb } from "../../_components/Breadcrumb";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Your hosted events" };

export default async function HostedEventsPage() {
  await getViewer(); // signed in, or off to /login
  const rows = await loadMyHostedEvents();
  // The same ordering as the panel, with no cap: `rows.length` is the limit (the database already caps at 100).
  const { shown } = hostedPanel(rows, Math.max(rows.length, 1));
  return (
    <HappyHourColumns>
      <Breadcrumb className="relative z-10 m-0" items={[{ label: "Happy Hour", href: "/happy-hour" }, { label: "Hosted events" }]} />
      <h1 className="mt-4">Your hosted events</h1>
      <p className="text-sm text-muted">
        Upcoming events you organize. Only you (and site admins) can see who signed up.
      </p>
      {shown.length === 0 ? (
        <p>
          You aren&apos;t hosting an upcoming event. <Link href={NEW_EVENT_HREF}>Add an event</Link> on the <Link href={CALENDAR_HOME}>calendar</Link>.
        </p>
      ) : (
        <ul className="m-0 mt-6 list-none space-y-4 p-0">
          {shown.map((r) => {
            const day = dateKeyInZone(r.starts_at);
            const status = hostedStatus(r);
            return (
              <li key={r.event_id} className="card m-0 p-4">
                <p className="eyebrow m-0 text-muted">
                  <span className="tag mr-2">{isEventType(r.event_type) ? EVENT_TYPES[r.event_type].label : "Event"}</span>
                  {formatEventWhen(r.starts_at, r.ends_at)}
                </p>
                <h2 className="m-0 mt-1 text-2xl">
                  <Link href={day ? `${dayHref(day)}#event-${r.event_id}` : CALENDAR_HOME}>{r.title}</Link>
                </h2>
                {status && <p className="m-0 mt-1">{status}</p>}
                {status && (
                  <p className="m-0 mt-1 text-sm">
                    <Link href={rosterHref(r.event_id)}>See who signed up<span className="sr-only"> for {r.title}</span></Link>
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </HappyHourColumns>
  );
}
