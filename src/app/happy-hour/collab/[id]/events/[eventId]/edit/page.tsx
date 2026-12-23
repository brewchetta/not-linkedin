// Edit one collab calendar event (migration 0056). Only the person who added it (while still a member)
// or the collab's owner may: get_collab_event_for_edit returns no row to anyone else, and then this page
// sends them back to the calendar. update_collab_event checks the same rule again when they save.
import { notFound, redirect } from "next/navigation";
import HappyHourColumns from "../../../../../../_components/HappyHourColumns";
import { BackLink } from "../../../../../../_components/Breadcrumb";
import { EventFields } from "../../../../../../_components/CollabCalendar";
import { updateCollabEvent } from "../../../../../../collab-actions";
import { parseCollabId } from "@/lib/collab";
import { collabCalendarHref, eventError, isoToEasternLocal } from "@/lib/collab-calendar";
import { firstParam, getViewer } from "../../../../../shared";
import ShowToast from "@/app/_components/ShowToast";

export const metadata = { title: "Edit collab event" };

type EditableEvent = { id: string; project_id: string; title: string; starts_at: string; ends_at: string | null; location: string | null; details: string | null };

export default async function EditCollabEventPage({ params, searchParams }: PageProps<"/happy-hour/collab/[id]/events/[eventId]/edit">) {
  const { id: rawId, eventId: rawEventId } = await params;
  const query = await searchParams;
  const id = parseCollabId(rawId);
  const eventId = parseCollabId(rawEventId);
  if (!id || !eventId) notFound();

  const { supabase } = await getViewer();
  const { data } = await supabase.rpc("get_collab_event_for_edit", { p_event_id: eventId });
  const event = ((data ?? []) as EditableEvent[])[0];
  // Not allowed, gone, or an event of a different project than the address says.
  if (!event || event.project_id !== id) redirect(collabCalendarHref(id, { error: "not_allowed" }));
  const error = eventError(firstParam(query.event_error));

  return (
    <HappyHourColumns>
      <p className="relative z-10 m-0">
        <BackLink href={collabCalendarHref(id)}>Collab calendar</BackLink>
      </p>
      <h1 className="mt-4 max-sm:!text-[1.75rem]">Edit event</h1>
      {/* A refused change pops up as an error toast (Toaster.tsx), then the code leaves the address. */}
      <ShowToast kind="error" text={error} clear={["event_error"]} />
      <EventFields
        action={updateCollabEvent}
        projectId={id}
        eventId={eventId}
        submitLabel="Save event"
        initial={{
          title: event.title,
          startsAt: isoToEasternLocal(event.starts_at),
          endsAt: isoToEasternLocal(event.ends_at),
          location: event.location ?? "",
          details: event.details ?? "",
        }}
      />
    </HappyHourColumns>
  );
}
