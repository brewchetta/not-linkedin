// "My signups": the upcoming events the signed-in account signed up for.
//
// PRIVATE: `get_my_signups()` filters on auth.uid() inside the database, so it can only ever return
// this account's own signups.
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { MY_SIGNUPS_HREF, signupErrorMessage, signupNoticeMessage, signupWords, takesSignups } from "@/lib/signups";
import { cancelEventSignup } from "@/app/signup-actions";
import HappyHourColumns from "@/app/_components/HappyHourColumns";
import ShowToast from "@/app/_components/ShowToast";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "My signups" };

type Row = {
  event_id: string;
  event_type: string;
  title: string;
  starts_at: string;
  ends_at: string | null;
  location: string | null;
  is_online: boolean;
};

// Times are shown in US Eastern like the rest of the site.
const when = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" });

export default async function MySignupsPage({ searchParams }: PageProps<"/happy-hour/signups">) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const sp = await searchParams;
  const errorMessage = signupErrorMessage(typeof sp.signup_error === "string" ? sp.signup_error : undefined);
  const noticeMessage = signupNoticeMessage(typeof sp.signup_notice === "string" ? sp.signup_notice : undefined);

  const { data } = await supabase.rpc("get_my_signups");
  const rows = (data ?? []) as Row[];

  return (
    <HappyHourColumns>
      <h1>My signups</h1>
      <p className="text-sm text-muted">
        Upcoming events you signed up for. Only you, the organizer of each event and the site admins can see that you did.
      </p>
      {/* Results of the last action pop up as toasts (Toaster.tsx); each <ShowToast> then removes its code. */}
      <ShowToast kind="error" text={errorMessage} clear={["signup_error"]} />
      <ShowToast kind="notice" text={noticeMessage} clear={["signup_notice"]} />
      {rows.length === 0 && (
        <p>
          Nothing yet. Find a workshop or volunteer shift on <Link href="/happy-hour">Happy Hour</Link>.
        </p>
      )}
      <ul className="mt-4 space-y-4 p-0">
        {rows.map((r) => (
          <li key={r.event_id} className="list-none card p-5">
            <p className="eyebrow m-0 text-muted">{takesSignups(r.event_type) ? signupWords(r.event_type).people : r.event_type}</p>
            <p className="m-0 text-lg font-bold">{r.title}</p>
            <p className="m-0 text-sm text-muted">
              {when(r.starts_at)}
              {r.is_online ? " · online" : r.location ? ` · ${r.location}` : ""}
            </p>
            <form action={cancelEventSignup} className="mt-3">
              <input type="hidden" name="event_id" value={r.event_id} />
              <input type="hidden" name="back" value={MY_SIGNUPS_HREF} />
              <button type="submit" className="btn-secondary min-h-11 text-lg">Cancel my signup<span className="sr-only"> for {r.title}</span></button>
            </form>
          </li>
        ))}
      </ul>
    </HappyHourColumns>
  );
}
