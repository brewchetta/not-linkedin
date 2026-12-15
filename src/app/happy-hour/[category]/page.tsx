// One Happy Hour category: its threads, most recently active first, 20 to a page.
//
// The page number is `?page=N` in the address (so it works without JavaScript and with the back
// button), parsed and clamped with the same helpers as /search (src/lib/pagination.ts).
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  BOARD_HOME,
  THREADS_PER_PAGE,
  authorLabel,
  boardErrorMessage,
  boardNoticeMessage,
  categoryHref,
  newThreadHref,
  parseCategorySlug,
  replyCountLabel,
  threadHref,
  type CategoryRow,
  type ThreadRow,
} from "@/lib/board";
import { CHAT_HISTORY_LIMIT, isChatRoom, parseChatMessage, type ChatMessage } from "@/lib/board-chat";
import BoardChat from "../../_components/BoardChat";
import { clampPage, pageRange, parsePage, totalPages } from "@/lib/pagination";
import { boardTime, firstParam, getViewer } from "../shared";

export default async function CategoryPage({ params, searchParams }: PageProps<"/happy-hour/[category]">) {
  const { category: rawSlug } = await params;
  const query = await searchParams;
  const slug = parseCategorySlug(rawSlug);
  if (!slug) notFound();

  const { supabase, isCompany, name } = await getViewer();
  const { data: categoryData } = await supabase.rpc("get_board_categories");
  const category = ((categoryData ?? []) as CategoryRow[]).find((c) => c.slug === slug);
  if (!category) notFound();

  const page = parsePage(query.page);
  const { from } = pageRange(page, THREADS_PER_PAGE);
  const { data: threadData } = await supabase.rpc("get_board_threads", {
    p_category_slug: slug,
    p_limit: THREADS_PER_PAGE,
    p_offset: from,
  });
  const threads = (threadData ?? []) as ThreadRow[];

  // The total is on every row. A page past the end (an old bookmark) has no rows, so we ask for
  // the first row to learn the total and send the visitor to the real last page.
  if (threads.length === 0 && page > 1) {
    const { data: first } = await supabase.rpc("get_board_threads", { p_category_slug: slug, p_limit: 1, p_offset: 0 });
    const total = Number(first?.[0]?.total_count ?? 0);
    redirect(categoryHref(slug, { page: clampPage(page, totalPages(total, THREADS_PER_PAGE)) }));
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

  const error = boardErrorMessage(firstParam(query.error));
  const notice = boardNoticeMessage(firstParam(query.notice));

  return (
    <>
      <p className="relative z-10 m-0">
        <Link href={BOARD_HOME}>← Happy Hour</Link>
      </p>
      <h1 className="mt-4">{category.name}</h1>
      <p className="max-w-2xl">{category.description}</p>

      {error && <p role="alert" className="alert-punk">{error}</p>}
      {notice && <p role="status" className="tag">{notice}</p>}

      <div className="my-6">
        {category.can_start ? (
          <Link href={newThreadHref(slug)} className="btn-punk [--shadow:var(--color-signal)]">
            Start a thread
          </Link>
        ) : (
          <p className="m-0 text-sm text-muted">Only staff can start threads here. Everyone can reply.</p>
        )}
      </div>

      {chat && isChatRoom(slug) && <BoardChat room={slug} initial={chat} viewerIsCompany={isCompany} viewerName={name} />}

      <h2 className="text-3xl">Threads</h2>
      {threads.length === 0 ? (
        <p>No threads yet. {category.can_start && "Be the first to start one."}</p>
      ) : (
        <ul className="m-0 list-none space-y-4 p-0">
          {threads.map((t) => {
            const opener = authorLabel({
              isAnonymous: t.opener_is_anonymous,
              alias: t.opener_alias,
              name: t.opener_name,
              handle: t.opener_handle,
            });
            return (
              <li key={t.thread_id} className="panel p-5">
                <h2 className="m-0 text-2xl">
                  <Link href={threadHref(t.thread_id)}>{t.title}</Link>
                </h2>
                <p className="label-mono mb-0 mt-2 text-muted">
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
          {page > 1 ? <Link href={categoryHref(slug, { page: page - 1 })}>← Previous</Link> : <span className="text-muted">← Previous</span>}
          <span className="label-mono text-muted">
            Page {page} of {pages}
          </span>
          {page < pages ? <Link href={categoryHref(slug, { page: page + 1 })}>Next →</Link> : <span className="text-muted">Next →</span>}
        </nav>
      )}
    </>
  );
}
