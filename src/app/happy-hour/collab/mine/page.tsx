// "My collabs and invites" (migration 0055): the invites waiting for my answer (Accept / Decline), the
// collab projects I'm in, and the switch "don't send me collab invites".
//
// Server Component. get_my_collab_invites / get_my_collabs / get_my_collab_settings answer for the
// signed-in caller only (they read auth.uid() inside Postgres), so nobody can read another person's inbox.
import Link from "next/link";
import HappyHourColumns from "../../../_components/HappyHourColumns";
import { BackLink } from "../../../_components/Breadcrumb";
import { respondCollabInvite, saveCollabInviteSetting, saveCollabReminderSetting } from "../../../collab-actions";
import { REMINDER_EMAIL_NOTE, REMINDER_LEAD_HOURS, eventNotice } from "@/lib/collab-calendar";
import {
  COLLABS_CATEGORY_HREF,
  NEW_COLLAB_HREF,
  collabError,
  collabHref,
  collabNotice,
  memberCountLabel,
} from "@/lib/collab";
import { boardTime, firstParam, getViewer } from "../../shared";
import ShowToast from "@/app/_components/ShowToast";

export const metadata = { title: "My collabs and invites" };

type Invite = {
  invite_id: string;
  project_id: string;
  title: string;
  inviter_handle: string | null;
  inviter_name: string | null;
  note: string | null;
  created_at: string;
};
type MyCollab = { id: string; title: string; status: "open" | "closed"; role: "owner" | "member"; member_count: number; pending_invites: number };

export default async function MyCollabsPage({ searchParams }: PageProps<"/happy-hour/collab/mine">) {
  const query = await searchParams;
  const { supabase, isCompany } = await getViewer();
  const error = collabError(firstParam(query.error));
  const notice = collabNotice(firstParam(query.notice));

  const header = (
    <>
      <p className="relative z-10 m-0">
        <BackLink href={COLLABS_CATEGORY_HREF}>Collabs</BackLink>
      </p>
      <h1 className="mt-4 max-sm:!text-[1.75rem]">My collabs and invites</h1>
      {/* Results of the last action pop up as toasts (Toaster.tsx); each <ShowToast> then removes its code. */}
      <ShowToast kind="error" text={error} clear={["error"]} />
      <ShowToast kind="notice" text={notice} clear={["notice"]} />
    </>
  );

  if (isCompany) {
    return (
      <HappyHourColumns>
        {header}
        <p className="max-w-2xl">Collab projects are for people. Company accounts can read them but can&apos;t start or join one.</p>
      </HappyHourColumns>
    );
  }

  const [{ data: inviteRows }, { data: collabRows }, { data: settingRows }, { data: emailRows }] = await Promise.all([
    supabase.rpc("get_my_collab_invites"),
    supabase.rpc("get_my_collabs"),
    supabase.rpc("get_my_collab_settings"),
    // Owner-only (migration 0035): the caller's own email topics. No row = off (opt-in).
    supabase.rpc("get_my_email_preferences"),
  ]);
  const remindersOn = ((emailRows ?? []) as { topic: string; subscribed: boolean }[]).some((r) => r.topic === "collab_reminders" && r.subscribed);
  const reminderNotice = eventNotice(firstParam(query.event_notice));
  const invites = (inviteRows ?? []) as Invite[];
  const collabs = (collabRows ?? []) as MyCollab[];
  const invitesOff = Boolean(((settingRows ?? []) as { invites_off: boolean }[])[0]?.invites_off);

  return (
    <HappyHourColumns>
      {header}

      <section aria-labelledby="inbox-heading" className="mt-6">
        <h2 id="inbox-heading" className="text-2xl">Invites for you</h2>
        {invites.length === 0 ? (
          <p>No invites waiting. When a collab invites you, it shows up here.</p>
        ) : (
          <ul className="m-0 grid list-none grid-cols-1 gap-4 p-0">
            {invites.map((inv) => (
              <li key={inv.invite_id} className="card m-0 grid grid-cols-1 gap-3 p-4">
                <p className="m-0">
                  <Link href={collabHref(inv.project_id)} className="font-bold">{inv.title}</Link>
                  <span className="block text-sm text-fg-soft">
                    {inv.inviter_name && inv.inviter_handle ? (
                      <>From <Link href={`/p/${inv.inviter_handle}`}>{inv.inviter_name}</Link> · </>
                    ) : null}
                    {boardTime(inv.created_at)}
                  </span>
                </p>
                {/* The note was screened by the database when it was sent; React escapes it like any text. */}
                {inv.note && <blockquote className="callout m-0">{inv.note}</blockquote>}
                <form action={respondCollabInvite} className="flex flex-wrap gap-3">
                  <input type="hidden" name="invite_id" value={inv.invite_id} />
                  <input type="hidden" name="project_id" value={inv.project_id} />
                  <button type="submit" name="answer" value="accept" className="btn">Accept and join</button>
                  <button type="submit" name="answer" value="decline" className="btn-secondary">Decline</button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="mine-heading" className="mt-10">
        <h2 id="mine-heading" className="text-2xl">My collab projects</h2>
        <p className="mt-0">
          <Link href={NEW_COLLAB_HREF} className="btn">Start a collab project</Link>
        </p>
        {collabs.length === 0 ? (
          <p>You&apos;re not in any collab projects yet.</p>
        ) : (
          <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0">
            {collabs.map((c) => (
              <li key={c.id} className="card m-0 p-4">
                <Link href={collabHref(c.id)} className="font-bold">{c.title}</Link>
                <span className="block text-sm text-fg-soft">
                  {c.role === "owner" ? "You started this" : "Member"} · {memberCountLabel(Number(c.member_count))}
                  {c.status === "closed" && " · Closed"}
                  {c.role === "owner" && Number(c.pending_invites) > 0 && ` · ${c.pending_invites} ${Number(c.pending_invites) === 1 ? "invite" : "invites"} waiting`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section id="reminders" aria-labelledby="reminders-heading" className="card mt-10 p-5">
        <h2 id="reminders-heading" className="mt-0 text-2xl">Collab event reminders</h2>
        <p className="mt-0 max-w-2xl">
          Your collab events of the coming week are always listed in the &ldquo;Your collab events&rdquo; box on Happy Hour pages. You
          can also get an email each morning about events starting in the next {REMINDER_LEAD_HOURS} hours (one email per event, at
          most).
        </p>
        <p className="mt-0 max-w-2xl text-sm text-fg-soft">{REMINDER_EMAIL_NOTE}</p>
        <ShowToast kind="notice" text={reminderNotice} clear={["event_notice"]} />
        <form action={saveCollabReminderSetting} className="grid grid-cols-1 gap-3">
          <label className="flex items-center gap-2">
            <input type="checkbox" name="collab_reminders" defaultChecked={remindersOn} />
            <span>Email me reminders about my collab events</span>
          </label>
          <div>
            <button type="submit" className="btn-secondary">Save</button>
          </div>
        </form>
      </section>

      <section aria-labelledby="setting-heading" className="card mt-10 p-5">
        <h2 id="setting-heading" className="mt-0 text-2xl">Collab invites</h2>
        <p className="mt-0 max-w-2xl">
          Collabs looking for skills can find you by the skills on your profile and invite you. Turn this off and you won&apos;t
          appear when they scout, and nobody can send you a new invite. Only you can see this setting.
        </p>
        <form action={saveCollabInviteSetting} className="grid grid-cols-1 gap-3">
          <label className="flex items-center gap-2">
            <input type="checkbox" name="invites_off" defaultChecked={invitesOff} />
            <span>Don&apos;t send me collab invites</span>
          </label>
          <div>
            <button type="submit" className="btn-secondary">Save</button>
          </div>
        </form>
      </section>
    </HappyHourColumns>
  );
}
