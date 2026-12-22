// One collab project (Happy Hour, migration 0055): its detailed description, the skills it wants, its
// members and its discussion thread. Members of an OPEN project also get:
//   * "Scout for skills": find people who have the skills (the project's own, or ones typed in) and
//     invite them. Any member can invite, not only the owner.
//   * the invites they are waiting on (the owner sees all of them), with Withdraw.
// The owner can edit, close or reopen the project and remove members; other members can leave.
//
// Server Component. Everything goes through `security definer` database functions that check the
// caller (members only for scouting and invites, the owner for edits), so this page only draws what
// they return and hides buttons that would be refused anyway.
//
// The scout search is a GET form (LiveSearch, submit only: no search on every keystroke, because each
// search spends the `collabScout` budget). It runs only when the address says `scout=1`, so simply
// opening the page costs nothing.
import Link from "next/link";
import { notFound } from "next/navigation";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget } from "@/lib/api-limits";
import {
  COLLABS_CATEGORY_HREF,
  MAX_COLLAB_SKILLS,
  MAX_INVITE_NOTE,
  MY_COLLABS_HREF,
  SCOUT_PAGE_SIZE,
  collabError,
  collabHref,
  collabNotice,
  editCollabHref,
  memberCountLabel,
  parseCollabId,
  scoutSkillsFromQuery,
  scoutSummary,
  type CollabProject,
  type ScoutPerson,
} from "@/lib/collab";
import { threadHref } from "@/lib/board";
import { monthWindow, parseMonthParam } from "@/lib/calendar";
import { agendaWindow, eventError, eventNotice, type CollabEventRow } from "@/lib/collab-calendar";
import CollabCalendar, { CollabAgenda, todayKeyNow } from "../../../_components/CollabCalendar";
import Avatar from "../../../_components/Avatar";
import { BackLink } from "../../../_components/Breadcrumb";
import ConfirmAction from "../../../_components/ConfirmAction";
import HappyHourColumns from "../../../_components/HappyHourColumns";
import { LiveResults, LiveSearch, LiveSearchForm } from "../../../_components/LiveSearch";
import RichText from "../../../_components/RichText";
import {
  leaveCollab,
  removeCollabMember,
  sendCollabInvite,
  setCollabStatus,
  withdrawCollabInvite,
} from "../../../collab-actions";
import { boardTime, firstParam, getViewer } from "../../shared";

// The tab title is the project's title (WCAG 2.4.2).
export async function generateMetadata({ params }: PageProps<"/happy-hour/collab/[id]">) {
  const { id: rawId } = await params;
  const id = parseCollabId(rawId);
  if (!id) return { title: "Collab project" };
  const { supabase } = await getViewer();
  const { data } = await supabase.rpc("get_collab", { p_project_id: id });
  return { title: ((data ?? []) as CollabProject[])[0]?.title ?? "Collab project" };
}

type PendingInvite = { invite_id: string; handle: string; display_name: string; inviter_name: string | null; created_at: string };

export default async function CollabPage({ params, searchParams }: PageProps<"/happy-hour/collab/[id]">) {
  const { id: rawId } = await params;
  const query = await searchParams;
  const id = parseCollabId(rawId);
  if (!id) notFound();

  const { supabase, user } = await getViewer();
  const { data } = await supabase.rpc("get_collab", { p_project_id: id });
  const project = ((data ?? []) as CollabProject[])[0];
  if (!project) notFound();

  const open = project.status === "open";
  const canScout = project.is_member && open;
  const error = collabError(firstParam(query.error));
  const notice = collabNotice(firstParam(query.notice));
  // True when the page was opened at the scout panel (a scout search, or back from inviting someone).
  const inScout = canScout && firstParam(query.scout) === "1";

  // ---- Scouting (members of an open project, and only when asked for) ----
  const typedSkills = scoutSkillsFromQuery(query.skills);
  const scoutSkills = typedSkills.length > 0 ? typedSkills : project.skills;
  let scouted: ScoutPerson[] | null = null;
  let scoutError: string | null = null;
  if (inScout) {
    if (scoutSkills.length === 0) {
      scoutError = collabError("no_skills");
    } else if (!(await takeBudget(perAccountBudget.collabScout(user.id)))) {
      // Fail closed: no search, the usual "too many requests" words.
      scoutError = collabError("rate_limited");
    } else {
      const { data: rows, error: rpcError } = await supabase.rpc("collab_scout", {
        p_project_id: id,
        p_skill_names: scoutSkills,
        p_limit: SCOUT_PAGE_SIZE,
        p_offset: 0,
      });
      if (rpcError) scoutError = collabError("failed");
      else scouted = (rows ?? []) as ScoutPerson[];
    }
  }

  // ---- The collab calendar (migration 0056): members only, the database returns nothing to anyone else ----
  const now = new Date();
  const month = parseMonthParam(query.month, now);
  let monthEvents: CollabEventRow[] = [];
  let agenda: CollabEventRow[] = [];
  if (project.is_member) {
    const grid = monthWindow(month);
    const ahead = agendaWindow(now);
    const [{ data: monthRows }, { data: agendaRows }] = await Promise.all([
      supabase.rpc("get_collab_events", { p_project_id: id, p_from: grid.from, p_to: grid.to }),
      supabase.rpc("get_collab_events", { p_project_id: id, p_from: ahead.from, p_to: ahead.to }),
    ]);
    monthEvents = (monthRows ?? []) as CollabEventRow[];
    agenda = (agendaRows ?? []) as CollabEventRow[];
  }

  // ---- Invites I can see (owner: all; another member: the ones I sent) ----
  let invites: PendingInvite[] = [];
  if (project.is_member) {
    const { data: rows } = await supabase.rpc("get_collab_invites", { p_project_id: id });
    invites = (rows ?? []) as PendingInvite[];
  }

  return (
    <HappyHourColumns>
      <p className="relative z-10 m-0">
        <BackLink href={COLLABS_CATEGORY_HREF}>Collabs</BackLink>
      </p>
      <h1 className="mt-4 text-3xl leading-[1.1] sm:text-5xl">{project.title}</h1>
      <p className="eyebrow m-0 mt-3 text-muted">
        {/* Said in words, not only by style: a closed project takes no new members. */}
        {!open && <span className="tag mr-2">Closed</span>}
        Started by <Link href={`/p/${project.owner_handle}`}>{project.owner_name}</Link> · {boardTime(project.created_at)} ·{" "}
        {memberCountLabel(project.members.length)}
      </p>

      {/* After a scout or an invite the page jumps to the scout panel, so the message is shown THERE (where the
          person is looking); otherwise at the top. */}
      {!inScout && error && <p role="alert" className="alert mt-4">{error}</p>}
      {!inScout && notice && <p role="status" className="tag mt-4">{notice}</p>}

      <div className="mt-6 flex flex-wrap gap-3">
        {project.thread_id && (
          <Link href={threadHref(project.thread_id)} className="btn-secondary">Discussion thread</Link>
        )}
        {project.is_member && <Link href={MY_COLLABS_HREF} className="btn-secondary">My collabs and invites</Link>}
        {project.is_owner && <Link href={editCollabHref(id)} className="btn-secondary">Edit project</Link>}
      </div>

      <section aria-labelledby="about-heading" className="card mt-8 p-5">
        <h2 id="about-heading" className="mt-0 text-2xl">About this collab</h2>
        <RichText markdown={project.description} />
      </section>

      <section aria-labelledby="skills-heading" className="mt-8">
        <h2 id="skills-heading" className="text-2xl">Skills it&apos;s looking for</h2>
        {project.skills.length === 0 ? (
          <p>No skills listed yet.</p>
        ) : (
          <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
            {project.skills.map((s) => (
              <li key={s} className="tag m-0">{s}</li>
            ))}
          </ul>
        )}
      </section>

      <section id="members" aria-labelledby="members-heading" className="mt-8">
        <h2 id="members-heading" className="text-2xl">Members</h2>
        <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2">
          {project.members.map((m) => (
            <li key={m.handle} className="card m-0 flex flex-wrap items-center gap-3 p-3">
              <Avatar url={m.avatar_url} name={m.display_name} size="sm" />
              <span className="min-w-0 flex-1">
                <Link href={`/p/${m.handle}`}>{m.display_name}</Link>
                {m.role === "owner" && <span className="tag ml-2">Owner</span>}
              </span>
              {project.is_owner && m.role === "member" && (
                <ConfirmAction
                  action={removeCollabMember}
                  label="Remove"
                  warning={`${m.display_name} will no longer be a member of this collab. You can invite them again later.`}
                  confirmLabel={`Yes, remove ${m.display_name}`}
                >
                  <input type="hidden" name="project_id" value={id} />
                  <input type="hidden" name="handle" value={m.handle} />
                </ConfirmAction>
              )}
            </li>
          ))}
        </ul>
        {project.is_member && !project.is_owner && (
          <div className="mt-4">
            <ConfirmAction
              action={leaveCollab}
              label="Leave this collab"
              warning="You'll no longer be a member. To come back, a member will need to invite you again."
              confirmLabel="Yes, leave the collab"
            >
              <input type="hidden" name="project_id" value={id} />
            </ConfirmAction>
          </div>
        )}
        {project.is_owner && (
          <div className="mt-4">
            {open ? (
              <ConfirmAction
                action={setCollabStatus}
                label="Close this collab"
                warning="Nobody new can join a closed collab, scouting stops, and every invite still waiting is withdrawn. Members stay, and you can reopen it later."
                confirmLabel="Yes, close the collab"
              >
                <input type="hidden" name="project_id" value={id} />
                <input type="hidden" name="status" value="closed" />
              </ConfirmAction>
            ) : (
              <form action={setCollabStatus}>
                <input type="hidden" name="project_id" value={id} />
                <input type="hidden" name="status" value="open" />
                <button type="submit" className="btn-secondary">Reopen this collab</button>
              </form>
            )}
          </div>
        )}
      </section>

      {project.is_member && (
        <CollabCalendar
          projectId={id}
          month={month}
          todayKey={todayKeyNow()}
          monthEvents={monthEvents}
          agenda={agenda}
          error={eventError(firstParam(query.event_error))}
          notice={eventNotice(firstParam(query.event_notice))}
        />
      )}

      {/* The bottom row (owner, Dec 22 2026): "Coming up", "Scout for skills" and the waiting invites side by side,
          3 columns on desktops (xl), 2 on tablets (md), stacked on phones. Each is drawn only when it applies
          (members; an open project; invites waiting), and the grid simply holds fewer boxes then. `items-start`
          keeps a short box from stretching to the height of a tall neighbour; `min-w-0` lets a column shrink. */}
      {project.is_member && (
        <div className="mt-10 grid grid-cols-1 items-start gap-6 md:grid-cols-2 xl:grid-cols-3">
          <CollabAgenda projectId={id} agenda={agenda} month={month} />

          {canScout && (
            <section id="scout" aria-labelledby="scout-heading" className="card min-w-0 p-5">
              <h2 id="scout-heading" className="mt-0 text-2xl">Scout for skills</h2>
              <p className="mt-0 max-w-2xl">
                Find people who list these skills on their profile, then invite them. Leave the box empty to use the skills this
                collab is looking for. People who turned collab invites off don&apos;t show up.
              </p>
              <LiveSearch>
                <LiveSearchForm action={collabHref(id)} aria-label="Scout for skills" className="flex flex-wrap items-end gap-3">
                  <input type="hidden" name="scout" value="1" />
                  <label className="grid min-w-0 flex-1 grid-cols-1 gap-1">
                    <span className="font-bold">Skills (up to {MAX_COLLAB_SKILLS}, separated by commas)</span>
                    <input name="skills" defaultValue={typedSkills.join(", ")} placeholder={project.skills.join(", ")} />
                  </label>
                  <button type="submit" className="btn">Scout</button>
                </LiveSearchForm>

                <LiveResults summary={scouted ? `${scouted.length} people found` : undefined}>
                  {inScout && error && <p role="alert" className="alert mt-4">{error}</p>}
                  {inScout && notice && <p role="status" className="tag mt-4">{notice}</p>}
                  {scoutError && <p role="alert" className="alert mt-4">{scoutError}</p>}
                  {scouted && (
                    <>
                      <p className="mt-4">{scoutSummary(scoutSkills, typedSkills.length === 0)}</p>
                      {scouted.length === 0 ? (
                        <p>Nobody with those skills can be invited right now. Try other skills.</p>
                      ) : (
                        <ul className="m-0 grid list-none grid-cols-1 gap-4 p-0">
                          {scouted.map((p) => (
                            <li key={p.handle} className="card m-0 grid grid-cols-1 gap-3 p-4">
                              <div className="flex items-center gap-3">
                                <Avatar url={p.avatar_url} name={p.display_name} size="sm" />
                                <span className="min-w-0">
                                  <Link href={`/p/${p.handle}`} className="font-bold">{p.display_name}</Link>
                                  {p.headline && <span className="block text-sm text-fg-soft">{p.headline}</span>}
                                </span>
                              </div>
                              <p className="m-0 flex flex-wrap gap-2">
                                <span className="sr-only">Matching skills:</span>
                                {p.skills.map((s) => <span key={s} className="tag">{s}</span>)}
                              </p>
                              {p.invited ? (
                                <p className="m-0 text-sm"><span className="tag-quiet px-1">Already invited</span></p>
                              ) : (
                                <form action={sendCollabInvite} className="grid grid-cols-1 gap-2">
                                  <input type="hidden" name="project_id" value={id} />
                                  <input type="hidden" name="handle" value={p.handle} />
                                  <input type="hidden" name="skills" value={typedSkills.join(",")} />
                                  <label className="grid grid-cols-1 gap-1">
                                    <span className="text-sm">Note to {p.display_name} (optional)</span>
                                    <input name="note" maxLength={MAX_INVITE_NOTE} />
                                  </label>
                                  <div>
                                    {/* Short visible word so the button fits a narrow card; the name is still in the
                                        accessible name, so a screen reader hears "Invite Ada Lovelace", not five "Invite"s. */}
                                    <button type="submit" className="btn">
                                      Invite<span className="sr-only"> {p.display_name}</span>
                                    </button>
                                  </div>
                                </form>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}
                </LiveResults>
              </LiveSearch>
            </section>
          )}

          {project.is_member && invites.length > 0 && (
            <section id="invites" aria-labelledby="invites-heading" className="min-w-0">
              <h2 id="invites-heading" className="mt-0 text-2xl">Invites waiting for an answer</h2>
              <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0">
                {invites.map((inv) => (
                  <li key={inv.invite_id} className="card m-0 flex flex-wrap items-center gap-3 p-3">
                    <span className="min-w-0 flex-1">
                      <Link href={`/p/${inv.handle}`}>{inv.display_name}</Link>
                      <span className="block text-sm text-fg-soft">
                        Invited {inv.inviter_name ? `by ${inv.inviter_name} ` : ""}on {boardTime(inv.created_at)}
                      </span>
                    </span>
                    <form action={withdrawCollabInvite}>
                      <input type="hidden" name="project_id" value={id} />
                      <input type="hidden" name="invite_id" value={inv.invite_id} />
                      <button type="submit" className="btn-secondary">Withdraw</button>
                    </form>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </HappyHourColumns>
  );
}
