// The Happy Hour community calendar: a month grid of events (workshops, volunteering, office hours,
// collabs, career events), with filters by type, industry and skill.
//
// A Server Component (the interactive month grid is the CalendarBoard client component). Everything is in the address (`?month=2026-12&type=workshop&skill=SQL`), so
// it works without JavaScript, the back button works and a filtered view can be bookmarked. The
// filter form is a plain GET form for the same reason.
//
// Data comes from get_calendar_events (migration 0032): it only returns events whose discussion
// thread is visible, and tells each viewer only their OWN reminder state (never who else follows an event).
import Link from "next/link";
import { MY_SIGNUPS_HREF } from "@/lib/signups";
import {
  NEW_EVENT_HREF,
  SKILL_ALERT_NOTE,
  calendarErrorMessage,
  calendarNoticeMessage,
  calendarQueryArgs,
  parseFilters,
  parseMonthParam,
  type CalendarEvent,
} from "@/lib/calendar";
import CalendarBoard from "../../_components/CalendarBoard";
import { saveSkillAlertOptIn } from "../../calendar-actions";
import { getViewer } from "../shared";
import { annotateGoing } from "../../signup-data";
import HappyHourColumns from "@/app/_components/HappyHourColumns";
import { Breadcrumb } from "../../_components/Breadcrumb";
import ShowToast from "@/app/_components/ShowToast";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Community calendar" };

export default async function CalendarPage({ searchParams }: PageProps<"/happy-hour/calendar">) {
  const query = await searchParams;
  const { supabase, isCompany } = await getViewer();

  const now = new Date();
  const month = parseMonthParam(query.month, now);
  const filters = parseFilters(query);

  // The first month is fetched here on the server (so the page arrives complete); later months are
  // fetched by the client component through the loadCalendarMonth Server Action.
  const { data } = await supabase.rpc("get_calendar_events", calendarQueryArgs(month, filters));
  // One extra query marks the events the viewer signed up for (they rise to the top of each day and the list).
  const events = await annotateGoing((data ?? []) as CalendarEvent[]);

  // The private skill-alert opt-in is for people only (companies have no people row). Read through the owner-only RPC.
  let skillAlerts = false;
  if (!isCompany) {
    const { data: flag } = await supabase.rpc("get_my_notify_skill_events");
    skillAlerts = flag === true;
  }

  const error = calendarErrorMessage(typeof query.error === "string" ? query.error : undefined);
  const notice = calendarNoticeMessage(typeof query.notice === "string" ? query.notice : undefined);

  return (
    <HappyHourColumns>
      <Breadcrumb className="relative z-10 m-0" items={[{ label: "Happy Hour", href: "/happy-hour" }, { label: "Calendar" }]} />
      <h1 className="mt-4">Community calendar</h1>
      <p>
        Workshops, volunteering, office hours and more. Every event has its own discussion thread on the board. Times are US Eastern.
      </p>
      <p className="m-0">
        <Link href={NEW_EVENT_HREF} className="btn">Add an event</Link>
        <Link href={MY_SIGNUPS_HREF} className="ml-4">My signups</Link>
      </p>

      {/* Results of the last action pop up as toasts (Toaster.tsx); each <ShowToast> then removes its code. */}
      <ShowToast kind="error" text={error} clear={["error"]} />
      <ShowToast kind="notice" text={notice} clear={["notice"]} />

      {/* The filters, month switcher, grid and list live in a Client Component so that clicking
          Previous / Next redraws the calendar in place instead of reloading the page. */}
      <CalendarBoard initialMonth={month} initialEvents={events} filters={filters} />

      {/* The private opt-in. People only: only they have skills to match. */}
      {!isCompany && (
        <form action={saveSkillAlertOptIn} className="card mt-10 max-w-2xl space-y-2 p-5">
          <h2 className="m-0 text-2xl">Events that match your skills</h2>
          <label className="flex items-center gap-2">
            <input type="checkbox" name="notify_skill_events" defaultChecked={skillAlerts} /> Tell me about new events that match my skills
          </label>
          <p className="m-0 text-sm text-muted">{SKILL_ALERT_NOTE}</p>
          <button type="submit" className="btn">Save</button>
        </form>
      )}
    </HappyHourColumns>
  );
}
