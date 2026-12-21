// The roster of one event: who signed up. ONLY the event's organizer and site admins see names.
//
// Anyone else (or a made-up id) just gets "not found": the database function `get_event_signups`
// returns zero rows to them, so this page is not the lock, the database is. We still show the same
// plain 404 for "no rows because nobody signed up yet" only to people the database says organize
// the event (checked with get_event_signup_info), so a stranger can't tell the two cases apart.
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { parseEventId } from "@/lib/signups";
import Avatar from "@/app/_components/Avatar";
import HappyHourColumns from "@/app/_components/HappyHourColumns";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Who signed up" };

type Person = { handle: string; display_name: string; avatar_url: string | null; account_type: string; signed_up_at: string };

export default async function RosterPage({ params }: PageProps<"/happy-hour/signups/[eventId]">) {
  const { eventId: raw } = await params;
  const eventId = parseEventId(raw);
  if (!eventId) notFound();

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const { data: info } = await supabase.rpc("get_event_signup_info", { p_event_ids: [eventId] });
  const mine = ((info ?? []) as { is_organizer: boolean }[])[0];
  const { data } = await supabase.rpc("get_event_signups", { p_event_id: eventId });
  const people = (data ?? []) as Person[];
  // A non-organizer non-admin gets no rows and is_organizer false: show a plain 404.
  if (!mine?.is_organizer && people.length === 0) notFound();

  return (
    <HappyHourColumns>
      <h1>Who signed up</h1>
      <p className="text-sm text-muted">
        {people.length} {people.length === 1 ? "person" : "people"}. This list is private: only you (the organizer) and the
        site admins can see it.
      </p>
      {people.length === 0 && <p>Nobody has signed up yet.</p>}
      <ul className="mt-4 space-y-3 p-0">
        {people.map((p) => (
          <li key={p.handle} className="list-none card flex items-center gap-3 p-4">
            <Avatar url={p.avatar_url} name={p.display_name} size="sm" />
            <div>
              <Link href={`/p/${p.handle}`} className="font-bold">{p.display_name}</Link>
              <p className="m-0 text-sm text-muted">
                {p.account_type} · signed up {new Date(p.signed_up_at).toLocaleDateString("en-US", { timeZone: "America/New_York", dateStyle: "medium" })}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </HappyHourColumns>
  );
}
