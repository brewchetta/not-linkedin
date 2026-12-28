// "Add an event" form for the community calendar. A plain <form> bound to the `createEvent` Server
// Action (src/app/calendar-actions.ts): one submit creates the board thread (in the category that
// matches the event type), the event, and its skills.
import {
  CALENDAR_HOME,
  EVENT_TYPES,
  EVENT_TYPE_KEYS,
  MAX_EVENT_CAPACITY,
  MAX_EVENT_DESCRIPTION_LENGTH,
  MAX_EVENT_INDUSTRY_LENGTH,
  MAX_EVENT_LOCATION_LENGTH,
  MAX_EVENT_SKILLS,
  MAX_EVENT_TITLE_LENGTH,
  calendarErrorMessage,
  isEventType,
} from "@/lib/calendar";
import { createEvent } from "../../../calendar-actions";
import { firstParam, getViewer } from "../../shared";
import HappyHourColumns from "@/app/_components/HappyHourColumns";
import { BackLink } from "../../../_components/Breadcrumb";
import ShowToast from "@/app/_components/ShowToast";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Add an event" };

export default async function NewEventPage({ searchParams }: PageProps<"/happy-hour/calendar/new">) {
  const query = await searchParams;
  await getViewer(); // signed-in only (the database refuses anyone else anyway)
  const error = calendarErrorMessage(firstParam(query.error));
  const preset = firstParam(query.type);
  const presetType = isEventType(preset) ? preset : "workshop";

  return (
    <HappyHourColumns>
      <p className="relative z-10 m-0">
        <BackLink href={CALENDAR_HOME}>Calendar</BackLink>
      </p>
      <h1 className="mt-4">Add an event</h1>
      <form action={createEvent} className="card max-w-2xl space-y-4 p-5">
        {/* A refused event pops up as an error toast (Toaster.tsx), then the code leaves the address. */}
        <ShowToast kind="error" text={error} clear={["error"]} />
        <p className="m-0 text-sm text-muted">
          Your event is posted under your own name (not an alias) and gets a discussion thread on the board. Times are US Eastern.
        </p>

        <div>
          <label htmlFor="ev-type" className="eyebrow block text-muted">What kind of event?</label>
          <select id="ev-type" name="event_type" defaultValue={presetType} required>
            {EVENT_TYPE_KEYS.map((key) => (
              <option key={key} value={key}>{EVENT_TYPES[key].label}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="ev-title" className="eyebrow block text-muted">Title</label>
          <input id="ev-title" name="title" required maxLength={MAX_EVENT_TITLE_LENGTH} className="w-full" />
        </div>
        <div>
          <label htmlFor="ev-desc" className="eyebrow block text-muted">Description (also the first post of the thread)</label>
          <textarea id="ev-desc" name="description" required rows={6} maxLength={MAX_EVENT_DESCRIPTION_LENGTH} className="w-full" />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="ev-start" className="eyebrow block text-muted">Starts</label>
            <input id="ev-start" name="starts_at" type="datetime-local" required className="w-full" />
          </div>
          <div>
            <label htmlFor="ev-end" className="eyebrow block text-muted">Ends (optional)</label>
            <input id="ev-end" name="ends_at" type="datetime-local" className="w-full" />
          </div>
        </div>
        <div>
          <label htmlFor="ev-location" className="eyebrow block text-muted">Where (optional)</label>
          <input id="ev-location" name="location" maxLength={MAX_EVENT_LOCATION_LENGTH} className="w-full" />
          <label className="mt-2 flex items-center gap-2">
            <input type="checkbox" name="is_online" /> It happens online
          </label>
        </div>
        <div>
          <label htmlFor="ev-industry" className="eyebrow block text-muted">Industry (optional)</label>
          <input id="ev-industry" name="industry" maxLength={MAX_EVENT_INDUSTRY_LENGTH} className="w-full" />
        </div>
        <div>
          <label htmlFor="ev-skills" className="eyebrow block text-muted">Skills it covers (optional, separate with commas, up to {MAX_EVENT_SKILLS})</label>
          <input id="ev-skills" name="skills" placeholder="SQL, Public speaking" className="w-full" />
        </div>
        <div>
          <label htmlFor="ev-cap" className="eyebrow block text-muted">Places (optional, leave empty for no limit)</label>
          <input id="ev-cap" name="capacity" type="number" min={1} max={MAX_EVENT_CAPACITY} inputMode="numeric" className="w-full" />
        </div>
        <button type="submit" className="btn">Add event</button>
      </form>
    </HappyHourColumns>
  );
}
