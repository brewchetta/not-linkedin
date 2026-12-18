// The one-click signup box for an event (migration 0033). Drop it into any page that shows an event:
//
//   <EventSignup eventId={e.id} eventType={e.event_type} startsAt={e.starts_at} endsAt={e.ends_at} back="/happy-hour/calendar" />
//
// An async Server Component: it asks the database itself (`get_event_signup_info`, which runs with the
// VIEWER's session and returns only counts plus facts about the viewer), so the calling page has
// nothing to wire up. Every button is a plain <form> bound to a Server Action, so it works without
// JavaScript. It draws nothing for event types that take no signups (career postings) and nothing
// for a signed-out visitor.
//
// PRIVACY: this box shows a NUMBER ("7 of 10 spots left"), never who signed up. The organizer gets
// a link to the roster page, which the database only fills for the organizer and admins.
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { cancelEventSignup, setSignupsClosed, signUpForEvent } from "../signup-actions";
import {
  NOTE_FOR_REASON,
  describeSpots,
  hasEnded,
  rosterHref,
  signupAction,
  signupErrorMessage,
  signupNoticeMessage,
  signupWords,
  takesSignups,
} from "@/lib/signups";

type Info = {
  event_id: string;
  signup_count: number;
  capacity: number | null;
  closed: boolean;
  signed_up: boolean;
  is_organizer: boolean;
};

export default async function EventSignup({
  eventId,
  eventType,
  startsAt,
  endsAt,
  back,
  error,
  notice,
}: {
  eventId: string;
  eventType: string;
  startsAt: string;
  endsAt: string | null;
  // The page the buttons return to (a simple path on this site; the action re-checks it).
  back: string;
  // Fixed codes from the URL (`signup_error` / `signup_notice`). Unknown codes show nothing.
  error?: string;
  notice?: string;
}) {
  if (!takesSignups(eventType)) return null;
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return null;

  const { data } = await supabase.rpc("get_event_signup_info", { p_event_ids: [eventId] });
  const info = ((data ?? []) as Info[])[0];
  if (!info) return null; // hidden or unknown event

  // Over once the end (or, with no end, the start) has passed: the same rule as the database.
  const ended = hasEnded(startsAt, endsAt, new Date());
  const action = signupAction({
    capacity: info.capacity,
    signupCount: info.signup_count,
    closed: info.closed,
    signedUp: info.signed_up,
    isOrganizer: info.is_organizer,
    ended,
  });
  const words = signupWords(eventType);
  const errorMessage = signupErrorMessage(error);
  const noticeMessage = signupNoticeMessage(notice);
  const hidden = (
    <>
      <input type="hidden" name="event_id" value={eventId} />
      <input type="hidden" name="back" value={back} />
    </>
  );

  return (
    <div className="mt-4" id={`signup-${eventId}`}>
      <p className="eyebrow m-0 text-muted">{describeSpots(eventType, info.capacity, info.signup_count)}</p>

      {action.kind === "signup" && (
        <form action={signUpForEvent} className="mt-2 max-sm:mt-5">
          {hidden}
          <button type="submit" className="btn min-h-11 text-lg">{words.join}</button>
        </form>
      )}
      {/* Phones (owner, Dec 18 2026): more air between the spots line, the "going" tag and the leave button. The cancel form is a
          centred column with a 20px gap (its <br> is hidden there; it is only needed for the block layout from `sm` up). */}
      {action.kind === "cancel" && (
        <form action={cancelEventSignup} className="mt-2 flex flex-col items-center gap-5 max-sm:mt-5 sm:block">
          {hidden}
          <p className="tag m-0 inline-block sm:mb-2">{words.going}</p>
          <br className="hidden sm:inline" />
          <button type="submit" className="btn-secondary min-h-11 text-lg">{words.leave}</button>
        </form>
      )}
      {action.kind === "none" && <p className="m-0 mt-2 text-sm max-sm:mt-5">{NOTE_FOR_REASON[action.reason]}</p>}

      {/* Organizer tools: the roster and the open/close switch. */}
      {info.is_organizer && (
        <div className="mt-3 flex flex-wrap items-center gap-3 max-sm:mt-5">
          <Link href={rosterHref(eventId)} className="text-sm">See who signed up</Link>
          {!ended && (
            <form action={setSignupsClosed}>
              {hidden}
              <input type="hidden" name="closed" value={info.closed ? "0" : "1"} />
              <button type="submit" className="btn-secondary min-h-11 text-base">
                {info.closed ? "Reopen signups" : "Close signups"}
              </button>
            </form>
          )}
        </div>
      )}

      {errorMessage && <p role="alert" className="alert mt-3">{errorMessage}</p>}
      {noticeMessage && <p role="status" className="eyebrow mt-3 text-emphasis">{noticeMessage}</p>}
    </div>
  );
}
