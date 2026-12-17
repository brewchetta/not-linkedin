// Server-side reads of the viewer's OWN event signups, shared by the Happy Hour frame (`HappyHourColumns`, the side panel)
// and the calendar pages (month and day view).
//
// One query: the existing RPC `get_my_signups()` (migration 0033) filters on auth.uid() inside the
// database, so it can only return the caller's own upcoming, visible signups (at most 100). It is
// wrapped in React's `cache()` so that the layout and the page that sit on the same request share ONE
// answer instead of asking twice.
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import type { CalendarEvent } from "@/lib/calendar";
import { goingIdSet, markGoing, type SignupRow } from "@/lib/going";
import type { HostedRow } from "@/lib/hosting";

// The viewer's upcoming signups, or [] when signed out or on any error (the panel and the
// highlighting are extras: the calendar must still work without them).
export const loadMySignups = cache(async (): Promise<SignupRow[]> => {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return [];
  const { data, error } = await supabase.rpc("get_my_signups");
  if (error) return [];
  return (data ?? []) as SignupRow[];
});

// Marks each calendar event `i_am_going` for the viewer, using the one query above (not one per event).
export async function annotateGoing(events: CalendarEvent[]): Promise<CalendarEvent[]> {
  return markGoing(events, goingIdSet(await loadMySignups()));
}

// The upcoming events the viewer ORGANIZES, with signup counts (RPC `get_my_hosted_events()`, migration
// 0037: organizer = auth.uid() inside the database, so only the caller's own events come back; at most
// 100; counts only, never who signed up). `cache()` shares one answer between the layout and the page.
// Returns [] when signed out, on any error, or when the function doesn't exist yet (a database that
// hasn't had migration 0037): the section is an extra and simply isn't drawn then.
export const loadMyHostedEvents = cache(async (): Promise<HostedRow[]> => {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return [];
  const { data, error } = await supabase.rpc("get_my_hosted_events");
  if (error) return [];
  return (data ?? []) as HostedRow[];
});
