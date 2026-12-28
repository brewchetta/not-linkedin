// One Happy Hour category: its threads, most recently active first, 20 to a page.
//
// The page number is `?page=N` in the address (so it works without JavaScript and with the back
// button), parsed and clamped with the same helpers as /search (src/lib/pagination.ts).
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  ARCHIVED_TAG,
  ARCHIVED_VIEW,
  BOARD_HOME,
  THREADS_PER_PAGE,
  TRENDING_WINDOW_DAYS,
  archivedCountLabel,
  authorLabel,
  boardErrorMessage,
  boardNoticeMessage,
  categoryHref,
  newThreadHref,
  parseCategorySlug,
  replyCountLabel,
  splitTrending,
  threadHref,
  type CategoryRow,
  type ThreadRow,
} from "@/lib/board";
import { COLLABS_ON_CATEGORY_PAGE, MY_COLLABS_HREF, NEW_COLLAB_HREF, collabHref, memberCountLabel, type CollabListRow } from "@/lib/collab";
import { CHAT_HISTORY_LIMIT, isChatRoom, parseChatMessage, type ChatMessage } from "@/lib/board-chat";
import { createClient } from "@/lib/supabase/server";
import BoardChat from "../../_components/BoardChat";
import BoardSearchForm from "../../_components/BoardSearchForm";
import HappyHourColumns from "../../_components/HappyHourColumns";
import { clampPage, pageRange, parsePage, totalPages } from "@/lib/pagination";
import { boardTime, firstParam, getViewer } from "../shared";
import { BackLink } from "../../_components/Breadcrumb";
import ShowToast from "@/app/_components/ShowToast";

// The tab title is the category's name (WCAG 2.4.2), looked up from the same list the page uses.
export async function generateMetadata({ params }: PageProps<"/happy-hour/[category]">) {
  const { category: rawSlug } = await params;
  const slug = parseCategorySlug(rawSlug);
  if (!slug) return { title: "Happy Hour" };
  const supabase = await createClient();
  const { data } = await supabase.rpc("get_board_categories");
  const category = ((data ?? []) as CategoryRow[]).find((c) => c.slug === slug);
  return { title: category?.name ?? "Happy Hour" };
}


export default async function CategoryPage({ params, searchParams }: PageProps<"/happy-hour/[category]">) {
  const { category: rawSlug } = await params;
  const query = await searchParams;
  const slug = parseCategorySlug(rawSlug);
  if (!slug) notFound();

  const { supabase, isCompany, name } = await getViewer();
  const { data: categoryData } = await supabase.rpc("get_board_categories");
  const category = ((categoryData ?? []) as CategoryRow[]).find((c) => c.slug === slug);
  if (!category) notFound();

  // `?view=archived` lists the category's Archived (inactive for 90 days) threads instead of the
  // live ones (migration 0043). Anything else in `view` means the normal list.
  const archived = firstParam(query.view) === ARCHIVED_VIEW;
  const archivedCount = Number(category.archived_count ?? 0);

  const page = parsePage(query.page);
  const { from } = pageRange(page, THREADS_PER_PAGE);
  const { data: threadData } = await supabase.rpc("get_board_threads", {
    p_category_slug: slug,
    p_limit: THREADS_PER_PAGE,
    p_offset: from,
    p_archived: archived,
  });
  const threads = (threadData ?? []) as ThreadRow[];

  // The total is on every row. A page past the end (an old bookmark) has no rows, so we ask for
  // the first row to learn the total and send the visitor to the real last page.
  if (threads.length === 0 && page > 1) {
    const { data: first } = await supabase.rpc("get_board_threads", { p_category_slug: slug, p_limit: 1, p_offset: 0, p_archived: archived });
    const total = Number(first?.[0]?.total_count ?? 0);
    redirect(categoryHref(slug, { archived, page: clampPage(page, totalPages(total, THREADS_PER_PAGE)) }));
  }
  const total = Number(threads[0]?.total_count ?? 0);
  const pages = totalPages(total, THREADS_PER_PAGE);

  // Venting, Coworking and Collabs also have a live chat room (migration 0039). Its recent history is
  // loaded here, on the server, so the room is readable before the browser starts listening.
  let chat: ChatMessage[] | null = null;
  if (isChatRoom(slug)) {
    const { data: rows } = await supabase.rpc("get_board_chat", { p_room: slug, p_limit: CHAT_HISTORY_LIMIT });
    chat = ((rows ?? []) as unknown[]).map((row) => parseChatMessage(row)).filter((m): m is ChatMessage => m !== null);
  }

  // Live-chat categories (Venting, Coworking, Collabs) show the chat on the LEFT and the top trending threads on
  // the RIGHT, with the rest of the threads below (owner, Dec 17 2026). Only on the first page of the LIVE list:
  // later pages and the Archived list are plain lists. `chat` is only loaded for chat rooms.
  const showTrending = chat !== null && !archived && page === 1;
  const { trending, rest } = showTrending ? splitTrending(threads, new Date()) : { trending: [], rest: threads };
  const listed = showTrending ? rest : threads;

  // Collabs also lists its open collab PROJECTS (migration 0055): a project has members, wanted skills and
  // its own thread here. Only on the live list, not the Archived one.
  let collabs: CollabListRow[] = [];
  if (slug === "collabs" && !archived) {
    const { data } = await supabase.rpc("list_collabs", { p_skill: null, p_limit: COLLABS_ON_CATEGORY_PAGE, p_offset: 0 });
    collabs = (data ?? []) as CollabListRow[];
  }

  const error = boardErrorMessage(firstParam(query.error));
  const notice = boardNoticeMessage(firstParam(query.notice));

  // The back link, heading, intro and search/start box span the whole width; the two columns (the live chat and
  // thread list | the side panels) start BELOW them, so "Your upcoming events" lines up with the first section.
  const header = (
    <div className="mb-6">
      <p className="relative z-10 m-0">
        <BackLink href={BOARD_HOME}>Happy Hour</BackLink>
      </p>
      {/* Phones (owner, Dec 18 2026): a smaller heading so long names such as "Announcements" fit the screen; `!` beats the per-side h1 size. */}
      <h1 className="mt-4 max-sm:!text-[1.75rem]">{category.name}</h1>
      <p>{category.description}</p>
      {/* Barter / Trade (migration 0051): the matching dashboard that goes with this category's threads. */}
      {slug === "barter-swap" && (
        <p className="max-w-2xl">
          Want to find someone near you with a skill you need? <Link href="/happy-hour/barter">Open Barter / Trade</Link> to search by distance and swipe.
        </p>
      )}

      {/* Results of the last action pop up as toasts (Toaster.tsx); each <ShowToast> then removes its code. */}
      <ShowToast kind="error" text={error} clear={["error"]} />
      <ShowToast kind="notice" text={notice} clear={["notice"]} />

      {slug === "collabs" && !archived && <CollabProjects collabs={collabs} canStart={!isCompany} />}

      <div className="mt-6 space-y-4">
        <BoardSearchForm category={slug} categoryName={category.name} />
        {category.can_start ? (
          <Link href={newThreadHref(slug)} className="btn">
            Start a thread
          </Link>
        ) : (
          <p className="m-0 text-sm text-muted">Only staff can start threads here. Everyone can reply.</p>
        )}
      </div>
    </div>
  );

  return (
    <HappyHourColumns header={header}>
      {chat && isChatRoom(slug) && (
        // Side by side from the `xl` breakpoint (the content column is too narrow for two panels any earlier, next to
        // the side panels); stacked below that. With no trending list (page 2, Archived) the chat takes the full width.
        <div className={`mb-8 grid gap-6 ${showTrending ? "xl:grid-cols-2 xl:items-start" : ""}`}>
          <BoardChat room={slug} initial={chat} viewerIsCompany={isCompany} viewerName={name} />
          {showTrending && <TrendingThreads threads={trending} />}
        </div>
      )}

      <h2 className="mt-0 text-2xl sm:text-3xl">{archived ? "Archived threads" : showTrending ? "More threads" : "Threads"}</h2>
      {/* Threads nobody has posted in for 90 days move to their own list: still readable and
          searchable, and a new reply brings them back. */}
      <p className="mt-0 text-sm">
        {archived ? (
          <>
            Nobody has posted in these for 90 days. You can still read them, and a reply brings a thread back to the live list.{" "}
            <Link href={categoryHref(slug)}>← Back to live threads</Link>
          </>
        ) : archivedCount > 0 ? (
          <Link href={categoryHref(slug, { archived: true })}>{archivedCountLabel(archivedCount)}</Link>
        ) : null}
      </p>
      {threads.length === 0 ? (
        <p>{archived ? "No archived threads." : <>No threads yet. {category.can_start && "Be the first to start one."}</>}</p>
      ) : listed.length === 0 ? (
        <p>Every live thread is in the trending list above.</p>
      ) : (
        <ul className="m-0 list-none space-y-4 p-0">
          {listed.map((t) => {
            const opener = authorLabel({
              isAnonymous: t.opener_is_anonymous,
              alias: t.opener_alias,
              name: t.opener_name,
              handle: t.opener_handle,
            });
            return (
              <li key={t.thread_id} className="card p-5">
                {/* h3, not h2: the thread titles sit UNDER the "Threads" / "Trending threads" h2 above, so a screen reader's
                    heading outline reads as a tree instead of a flat run of equals (WCAG 1.3.1). */}
                <h3 className="m-0 text-2xl">
                  <Link href={threadHref(t.thread_id)}>{t.title}</Link>
                </h3>
                <p className="eyebrow mb-0 mt-2 text-muted">
                  {archived && <span className="tag mr-2">{ARCHIVED_TAG}</span>}
                  {t.story_id ? (
                    <>
                      <span className="tag mr-2">News story</span>
                      {t.story_source}
                    </>
                  ) : (
                    <>
                      {opener.name}
                      {/* Say it in words, not only by style: an alias is not a verified name. */}
                      {t.opener_is_anonymous && <span className="tag-quiet ml-2 px-1">alias</span>}
                      {t.opener_type === "company" && <span className="tag ml-2">Company</span>}
                    </>
                  )}
                  {" · "}
                  {replyCountLabel(Number(t.reply_count))}
                  {" · latest "}
                  {boardTime(t.last_post_at)}
                </p>
              </li>
            );
          })}
        </ul>
      )}

      {pages > 1 && (
        <nav aria-label="Pages" className="mt-8 flex items-center gap-4">
          {page > 1 ? <Link href={categoryHref(slug, { archived, page: page - 1 })}>← Previous</Link> : <span className="text-muted">← Previous</span>}
          <span className="eyebrow text-muted">
            Page {page} of {pages}
          </span>
          {page < pages ? <Link href={categoryHref(slug, { archived, page: page + 1 })}>Next →</Link> : <span className="text-muted">Next →</span>}
        </nav>
      )}
    </HappyHourColumns>
  );
}

/**
 * The "Trending threads" card next to the live chat: the most replied-to threads with a post in the last
 * TRENDING_WINDOW_DAYS days (the rule is `splitTrending` in src/lib/board.ts). Plain links, works without JavaScript.
 */
function TrendingThreads({ threads }: { threads: ThreadRow[] }) {
  return (
    <section aria-labelledby="trending-heading" className="card p-4 sm:p-5">
      <h2 id="trending-heading" className="m-0 text-2xl">Trending threads</h2>
      <p className="m-0 mt-2 text-sm text-muted">The most replied-to threads with a post in the last {TRENDING_WINDOW_DAYS} days.</p>
      {threads.length === 0 ? (
        <p className="mb-0 mt-4">Nothing is trending yet. Start a thread, or reply to one.</p>
      ) : (
        <ol className="m-0 mt-4 list-none space-y-3 p-0">
          {threads.map((t) => (
            <li key={t.thread_id} className="m-0 border-t-2 border-line/30 pt-3 first:border-t-0 first:pt-0">
              <Link href={threadHref(t.thread_id)} className="font-bold">{t.title}</Link>
              <p className="eyebrow m-0 mt-1 text-muted">
                {replyCountLabel(Number(t.reply_count))}
                {" · latest "}
                {boardTime(t.last_post_at)}
              </p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/**
 * The "Collab projects" card on the Collabs category page (migration 0055): start one, open your inbox, and the
 * newest open projects with the skills they want. Companies can read projects but not start or join them (people
 * only; the database refuses them too), so they get no Start button.
 */
function CollabProjects({ collabs, canStart }: { collabs: CollabListRow[]; canStart: boolean }) {
  return (
    <section aria-labelledby="collab-projects-heading" className="card mt-6 p-4 sm:p-5">
      <h2 id="collab-projects-heading" className="m-0 text-2xl">Collab projects</h2>
      <p className="m-0 mt-2 max-w-2xl">
        Start a project, say which skills it needs, then scout for people who have them and invite them to join.
      </p>
      {canStart && (
        <p className="m-0 mt-4 flex flex-wrap gap-3">
          <Link href={NEW_COLLAB_HREF} className="btn">Start a collab project</Link>
          <Link href={MY_COLLABS_HREF} className="btn-secondary">My collabs and invites</Link>
        </p>
      )}
      {collabs.length === 0 ? (
        <p className="mb-0 mt-4">No open collab projects yet.</p>
      ) : (
        <ul className="m-0 mt-4 list-none space-y-3 p-0">
          {collabs.map((c) => (
            <li key={c.id} className="m-0 border-t-2 border-line/30 pt-3 first:border-t-0 first:pt-0">
              <Link href={collabHref(c.id)} className="font-bold">{c.title}</Link>
              <p className="eyebrow m-0 mt-1 text-muted">
                {c.owner_name} · {memberCountLabel(Number(c.member_count))}
              </p>
              {c.skills.length > 0 && (
                <p className="m-0 mt-2 flex flex-wrap gap-2">
                  <span className="sr-only">Looking for:</span>
                  {c.skills.map((s) => <span key={s} className="tag">{s}</span>)}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
