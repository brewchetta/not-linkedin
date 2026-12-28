// One Happy Hour thread: its header (a user's title, or the news story it discusses), the posts,
// 25 to a page, and a reply form.
//
// Every button is a plain <form> bound to a Server Action (src/app/board-actions.ts), so this
// works without JavaScript. What readers see of each author: the real name (linked to the
// profile) when the author chose to be named, or a generated alias (e.g. "Quiet Falcon 41")
// when they didn't. Nothing here can reveal who is behind an alias: the data comes from
// get_board_posts() (migration 0027), which never returns the author of an anonymous post.
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  ARCHIVE_NOTE,
  ARCHIVE_THREAD_NOTE,
  ARCHIVED_TAG,
  ARCHIVED_THREAD_NOTE,
  BOARD_HOME,
  MAX_REPORT_DETAILS_LENGTH,
  POSTS_PER_PAGE,
  REPORT_REASONS,
  authorLabel,
  boardErrorMessage,
  boardNoticeMessage,
  categoryHref,
  parseBoardId,
  threadHref,
  type PostRow,
  type ThreadHeader,
} from "@/lib/board";
import { calendarErrorMessage, calendarNoticeMessage, type CalendarEvent } from "@/lib/calendar";
import { clampPage, pageRange, parsePage, totalPages } from "@/lib/pagination";
import EventBox from "../../../_components/EventBox";
import BoardComposer from "../../../_components/BoardComposer";
import { COLLAB_ALIAS_NOTE, collabHref } from "@/lib/collab";
import BoardStoryCard, { companiesForTicker } from "../../../_components/BoardStoryCard";
import { createClient } from "@/lib/supabase/server";
import { archiveBoardPost, replyToThread, reportBoardPost } from "../../../board-actions";
import { boardTime, firstParam, getViewer } from "../../shared";
import HappyHourColumns from "@/app/_components/HappyHourColumns";
import { Breadcrumb } from "../../../_components/Breadcrumb";
import ShowToast from "@/app/_components/ShowToast";

// A small button that looks like a link-with-a-border (`li button` in globals.css adds a left
// margin; ml-0 resets it).
const SMALL_BUTTON =
  "ml-0 cursor-pointer border-2 border-line bg-transparent px-2 py-0.5 font-mono text-xs font-bold normal-case tracking-normal text-fg hover:bg-raised hover:text-fg";

// The tab title is the thread's title (WCAG 2.4.2). get_board_thread returns no row for an unknown or archived
// thread, in which case the page itself 404s and the title here is just a generic fallback.
export async function generateMetadata({ params }: PageProps<"/happy-hour/t/[id]">) {
  const { id: rawId } = await params;
  const threadId = parseBoardId(rawId);
  if (!threadId) return { title: "Thread" };
  const supabase = await createClient();
  const { data } = await supabase.rpc("get_board_thread", { p_thread_id: threadId });
  const header = ((data ?? []) as ThreadHeader[])[0];
  return { title: header?.title ?? "Thread" };
}


export default async function ThreadPage({ params, searchParams }: PageProps<"/happy-hour/t/[id]">) {
  const { id: rawId } = await params;
  const query = await searchParams;
  const threadId = parseBoardId(rawId);
  if (!threadId) notFound();

  const { supabase, isCompany, name } = await getViewer();

  // No row = unknown, or archived (hidden from everyone but kept in the database).
  const { data: headerData } = await supabase.rpc("get_board_thread", { p_thread_id: threadId });
  const header = ((headerData ?? []) as ThreadHeader[])[0];
  if (!header) notFound();

  const page = parsePage(query.page);
  const { from } = pageRange(page, POSTS_PER_PAGE);
  const { data: postData } = await supabase.rpc("get_board_posts", {
    p_thread_id: threadId,
    p_limit: POSTS_PER_PAGE,
    p_offset: from,
  });
  const posts = (postData ?? []) as PostRow[];

  // A page past the end (an old bookmark, or after posts were archived): go to the real last page.
  if (posts.length === 0 && page > 1) {
    const { data: first } = await supabase.rpc("get_board_posts", { p_thread_id: threadId, p_limit: 1, p_offset: 0 });
    const total = Number(first?.[0]?.total_count ?? 0);
    redirect(threadHref(threadId, { page: clampPage(page, totalPages(total, POSTS_PER_PAGE)) }));
  }
  const total = Number(posts[0]?.total_count ?? 0);
  const pages = totalPages(total, POSTS_PER_PAGE);

  const companies = header.story_id ? await companiesForTicker(supabase, header.story_ticker) : [];
  const error = boardErrorMessage(firstParam(query.error));
  const notice = boardNoticeMessage(firstParam(query.notice));
  // A problem with a report (e.g. "you already reported that post"), shown at the top.
  const reportError = boardErrorMessage(firstParam(query.report_error));

  // If this thread belongs to a calendar event (migration 0032), show the event's details and its
  // reminder button above the posts. An ordinary thread simply has no row.
  const { data: eventData } = await supabase.rpc("get_calendar_events", {
    p_from: null, p_to: null, p_types: null, p_industry: null, p_skill: null, p_thread_id: threadId,
  });
  const calendarEvent = ((eventData ?? []) as CalendarEvent[])[0];
  const calendarError = calendarErrorMessage(firstParam(query.calendar_error));
  const calendarNotice = calendarNoticeMessage(firstParam(query.calendar_notice));

  // If this thread is a collab project's discussion (migration 0055), link back to the project. An
  // ordinary thread has no row. Collab members are listed by NAME on the project page, so the reply
  // form below also warns that an alias in a small project's thread is easy to see through.
  const { data: collabData } = await supabase.rpc("get_collab_for_thread", { p_thread_id: threadId });
  const collab = ((collabData ?? []) as { id: string; title: string }[])[0];

  return (
    <HappyHourColumns>
      {/* relative z-10 keeps the links above the heading, in case its big letters ever reach up. */}
      <Breadcrumb className="relative z-10 m-0" items={[{ label: "Happy Hour", href: BOARD_HOME }, { label: header.category_name, href: categoryHref(header.category_slug) }]} />
      {/* Thread titles can be up to 120 characters (events: 60), so they use a smaller size than the global h1
          (5.5rem, line-height 0.9, whose capitals stick out above the line and covered the links). */}
      <h1 className="mt-4 text-2xl leading-[1.1] sm:text-4xl">{header.title}</h1>
      {/* An Archived thread (nobody posted for 90 days, migration 0043) is still readable: it says
          so in words, and a reply brings it back to the live list. */}
      {header.is_archived && (
        <p role="status" className="m-0 mt-3 max-w-3xl text-base">
          <span className="tag mr-2">{ARCHIVED_TAG}</span>
          {ARCHIVED_THREAD_NOTE}
        </p>
      )}

      {collab && (
        <p className="card mb-6 mt-4 max-w-3xl p-4">
          <span className="tag mr-2">Collab project</span>
          This is the discussion thread for <Link href={collabHref(collab.id)}>{collab.title}</Link>. The project page has the full
          description, its members and the skills it is looking for.
        </p>
      )}

      {/* The story spans the same width as a post below it (owner, Dec 17 2026): no max-width on this box. */}
      {header.story_id && header.story_url && (
        <div className="mb-6">
          <BoardStoryCard
            story={{
              title: header.title,
              url: header.story_url,
              source: header.story_source,
              summary: header.story_summary,
              ticker: header.story_ticker,
              archived: Boolean(header.story_archived),
            }}
            companies={companies}
          />
        </div>
      )}

      {/* Results of the last action pop up as toasts (Toaster.tsx); each <ShowToast> then removes its code. The
          reply form's `?error` is shown the same way, by BoardComposer below. */}
      <ShowToast kind="error" text={calendarError} clear={["calendar_error"]} />
      <ShowToast kind="notice" text={calendarNotice} clear={["calendar_notice"]} />
      {calendarEvent && <EventBox
          event={calendarEvent}
          from="thread"
          signupError={firstParam(query.signup_error)}
          signupNotice={firstParam(query.signup_notice)}
        />}

      <ShowToast kind="notice" text={notice} clear={["notice"]} />
      <ShowToast kind="error" text={reportError} clear={["report_error"]} />

      {posts.length === 0 ? (
        <p>No posts yet. Be the first to reply.</p>
      ) : (
        <ul className="m-0 list-none space-y-4 p-0">
          {posts.map((p) => {
            const author = authorLabel({ isAnonymous: p.is_anonymous, alias: p.alias, name: p.author_name, handle: p.author_handle });
            return (
              // `id` is the anchor a reply redirects to (#post-<id>); scroll-mt keeps it clear of the top.
              <li key={p.post_id} id={`post-${p.post_id}`} className="card scroll-mt-6 p-5">
                <p className="eyebrow m-0 text-muted">
                  {author.handle ? <Link href={`/p/${author.handle}`}>{author.name}</Link> : <span className="text-fg">{author.name}</span>}
                  {/* Say it in words, not only by style: an alias is not a verified name. */}
                  {p.is_anonymous && <span className="tag-quiet ml-2 px-1">alias</span>}
                  {p.author_type === "company" && <span className="tag ml-2">Company</span>}
                  {p.is_mine && <span className="ml-2">(you)</span>}
                  {p.is_opening && <span className="tag ml-2">First post</span>}
                  {" · "}
                  {boardTime(p.created_at)}
                </p>
                {/* whitespace-pre-wrap keeps the author's line breaks; React escapes the text itself,
                    so nothing a poster writes can run as HTML or script. */}
                <p className="m-0 mt-2 whitespace-pre-wrap break-words text-base leading-relaxed">{p.body}</p>
                {/* Report: only on other people's posts. A <details> opens the form without JavaScript. */}
                {!p.is_mine && (
                  <details className="mt-3">
                    <summary className="eyebrow cursor-pointer text-muted">Report this post</summary>
                    <form action={reportBoardPost} className="mt-2 max-w-xl space-y-2">
                      <input type="hidden" name="post_id" value={p.post_id} />
                      <input type="hidden" name="thread_id" value={threadId} />
                      <input type="hidden" name="page" value={String(page)} />
                      <label className="eyebrow block text-muted" htmlFor={`report-reason-${p.post_id}`}>
                        Why?
                      </label>
                      <select id={`report-reason-${p.post_id}`} name="reason" required defaultValue="">
                        <option value="" disabled>
                          Pick a reason
                        </option>
                        {Object.entries(REPORT_REASONS).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                      <label className="eyebrow block text-muted" htmlFor={`report-details-${p.post_id}`}>
                        Anything we should know? (optional)
                      </label>
                      <textarea id={`report-details-${p.post_id}`} name="details" rows={3} maxLength={MAX_REPORT_DETAILS_LENGTH} className="w-full" />
                      <p className="m-0 text-sm text-muted">Only the site admins see reports. They can see who wrote the post, even if it uses an alias.</p>
                      <button type="submit" className={SMALL_BUTTON}>
                        Send report
                      </button>
                    </form>
                  </details>
                )}
                {p.is_mine && (
                  <form action={archiveBoardPost} className="mt-3 flex flex-wrap items-center gap-3">
                    <input type="hidden" name="post_id" value={p.post_id} />
                    <input type="hidden" name="thread_id" value={threadId} />
                    <input type="hidden" name="page" value={String(page)} />
                    <input type="hidden" name="category" value={header.category_slug} />
                    <button type="submit" className={SMALL_BUTTON}>
                      Archive
                    </button>
                    <span className="text-sm text-muted">{p.is_opening ? ARCHIVE_THREAD_NOTE : ARCHIVE_NOTE}</span>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {pages > 1 && (
        <nav aria-label="Pages" className="mt-8 flex items-center gap-4">
          {page > 1 ? <Link href={threadHref(threadId, { page: page - 1 })}>← Previous</Link> : <span className="text-muted">← Previous</span>}
          <span className="eyebrow text-muted">
            Page {page} of {pages}
          </span>
          {page < pages ? <Link href={threadHref(threadId, { page: page + 1 })}>Next →</Link> : <span className="text-muted">Next →</span>}
        </nav>
      )}

      <h2 className="mt-10 text-3xl">Reply</h2>
      {collab && <p className="max-w-3xl">{COLLAB_ALIAS_NOTE}</p>}
      <div className="max-w-3xl">
        <BoardComposer
          action={replyToThread}
          hidden={{ thread_id: threadId }}
          submitLabel="Post reply"
          textLabel="Your reply"
          viewerIsCompany={isCompany}
          viewerName={name}
          error={error}
          anchorId="reply"
        />
      </div>
    </HappyHourColumns>
  );
}
