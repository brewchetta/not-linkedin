// The comments accordion under one news story (see CompanyStock.tsx, "Recent stories").
//
// Collapsed, it shows only the number of comments ("3 comments"); opened, it shows the
// comments, report / delete buttons and a form to write one (likes are switched off for now).
//
// Why a native <details> instead of a client component with state? Everything here is
// rendered on the SERVER with the data already loaded, so the accordion works without
// JavaScript, and every button is a plain <form> bound to a Server Action
// (src/app/news-comment-actions.ts). The one catch: after an action the page is re-rendered
// and a <details> would snap shut, so the actions redirect back with `?open=<story id>` and
// the page passes `open` here for that story.
//
// What readers see of each author: the real name (linked to their profile) when the author
// chose to be named, or a generated alias (e.g. "Quiet Falcon 41") when they didn't. Nothing
// here can reveal who is behind an alias: the data comes from get_news_comments()
// (migration 0022), which never returns the author of an anonymous comment.
import Link from "next/link";
import {
  MAX_COMMENT_LENGTH,
  MAX_COMMENTS_SHOWN,
  MAX_REPORT_DETAILS_LENGTH,
  REPORT_REASONS,
  commentAuthorLabel,
  commentCountLabel,
  type CommentRow,
  type StoryComments,
} from "@/lib/news-comments";
import { deleteNewsComment, postNewsComment, reportNewsComment } from "../news-comment-actions";

// Comment times are shown in US Eastern, like the rest of the news card, and passed explicitly
// because this runs on the SERVER, whose own time zone could be anything.
const commentTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

// A small button that looks like a link-with-a-border, so a row of them reads as actions and
// not as poster-sized yellow buttons. (`li button` in globals.css adds a left margin; ml-0 resets it.)
const SMALL_BUTTON =
  "ml-0 cursor-pointer border-2 border-bone bg-transparent px-2 py-0.5 font-mono text-xs font-bold normal-case tracking-normal text-bone hover:bg-bone hover:text-ink";

export type NewsCommentsProps = {
  storyId: string;
  companyId: string; // the company whose page this is (the actions use it to find their way back)
  data: StoryComments;
  // Whether the VIEWER is a company account: companies comment under their own name only, so
  // they don't get the alias checkbox (the database refuses it anyway).
  viewerIsCompany: boolean;
  viewerName: string;
  // Keep the accordion open (it is the story the person just acted on).
  open: boolean;
  // Messages for the story the person just acted on (already looked up from fixed codes).
  error: string | null;
  notice: string | null;
};

export default function NewsComments({ storyId, companyId, data, viewerIsCompany, viewerName, open, error, notice }: NewsCommentsProps) {
  const { total, comments } = data;
  return (
    // `id` is the anchor the actions redirect to (#story-<id>), so the page scrolls back to here.
    // `group` lets the arrow in the summary flip when the accordion is open (`group-open:`).
    // This sits at the bottom of the story card that CompanyStock.tsx draws; the comments
    // themselves are shifted right (ml-4) under the count.
    <details id={`story-${storyId}`} open={open} className="group mt-4 scroll-mt-6">
      <summary className="flex cursor-pointer list-none items-center gap-2 font-mono text-base font-bold [&::-webkit-details-marker]:hidden">
        {/* Both arrows are decorative: the words next to them say what the control is. */}
        <span aria-hidden className="group-open:hidden">▸</span>
        <span aria-hidden className="hidden group-open:inline">▾</span>
        {commentCountLabel(total)}
      </summary>

      <div className="ml-4 mt-3 space-y-2.5">
        {/* role="alert" / "status" make screen readers announce the message when the page reloads. */}
        {error && <p role="alert" className="alert-punk m-0">{error}</p>}
        {notice && <p role="status" className="tag m-0">{notice}</p>}

        {comments.length > 0 && (
          <ul className="m-0 list-none space-y-2.5 p-0">
            {comments.map((c) => (
              <CommentItem key={c.id} comment={c} storyId={storyId} companyId={companyId} />
            ))}
          </ul>
        )}
        {total > comments.length && (
          <p className="m-0 text-sm text-muted">
            Showing the newest {MAX_COMMENTS_SHOWN} of {total} comments.
          </p>
        )}

        {/* The form stays folded away behind a button, so a story with many comments isn't
            followed by a big empty box. A nested <details>, so it needs no JavaScript. */}
        <details>
          <summary className="inline-block cursor-pointer bg-acid px-4 py-2 font-mono text-base font-bold text-ink">
            Add a comment
          </summary>
          <form action={postNewsComment} className="mt-3 space-y-2">
            <Hidden storyId={storyId} companyId={companyId} />
            <label htmlFor={`comment-${storyId}`} className="label-mono block text-muted">
              Your comment
            </label>
            <textarea
              id={`comment-${storyId}`}
              name="body"
              required
              rows={3}
              maxLength={MAX_COMMENT_LENGTH}
              className="w-full"
            />
            {viewerIsCompany ? (
              <p className="m-0 text-sm text-muted">Companies comment under their own name: this will appear as {viewerName}.</p>
            ) : (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="anonymous" />
                Post under a random alias instead of my name ({viewerName})
              </label>
            )}
            <button type="submit" className={SMALL_BUTTON}>
              Post comment
            </button>
          </form>
        </details>
      </div>
    </details>
  );
}

// The two ids every form sends. The server re-checks both (a real company, a story that exists).
function Hidden({ storyId, companyId }: { storyId: string; companyId: string }) {
  return (
    <>
      <input type="hidden" name="story_id" value={storyId} />
      <input type="hidden" name="company_id" value={companyId} />
    </>
  );
}

function CommentItem({ comment: c, storyId, companyId }: { comment: CommentRow; storyId: string; companyId: string }) {
  const author = commentAuthorLabel(c);
  return (
    // A lighter block (bone at 10% over the story card) with no border: it is set apart from the
    // story card by its fill alone.
    <li className="bg-bone/10 px-4 py-3.5">
      <p className="label-mono m-0 text-muted">
        {author.handle ? (
          <Link href={`/p/${author.handle}`}>{author.name}</Link>
        ) : (
          <span className="text-bone">{author.name}</span>
        )}
        {/* Say it in words, not only by style: an alias is not a verified name. */}
        {c.is_anonymous && <span className="tag-quiet ml-2 px-1">alias</span>}
        {c.author_type === "company" && <span className="tag ml-2">Company</span>}
        {c.is_mine && <span className="ml-2">(you)</span>}
        {" · "}
        {commentTime.format(new Date(c.created_at))}
      </p>
      {/* whitespace-pre-wrap keeps the author's line breaks; React escapes the text itself, so
          nothing a commenter writes can run as HTML or script. */}
      <p className="m-0 mt-1.5 text-base leading-relaxed whitespace-pre-wrap break-words">{c.body}</p>

      {/* Likes are switched off for now (see "News comments" in CLAUDE.md): the database still
          has the tables and functions, but there is no button, no count and no Server Action. */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {c.is_mine ? (
          <form action={deleteNewsComment}>
            <Hidden storyId={storyId} companyId={companyId} />
            <input type="hidden" name="comment_id" value={c.id} />
            <button type="submit" className={SMALL_BUTTON}>
              Delete
            </button>
          </form>
        ) : (
          <ReportForm commentId={c.id} storyId={storyId} companyId={companyId} />
        )}
      </div>
    </li>
  );
}

// "Report" opens a tiny form: why (spam or offensive) and optional details. Reports go to the
// moderators (an admin panel is planned); the reporter never learns what happened to them.
function ReportForm({ commentId, storyId, companyId }: { commentId: string; storyId: string; companyId: string }) {
  return (
    <details>
      <summary className="inline-block cursor-pointer border-2 border-bone px-2 py-0.5 font-mono text-xs font-bold text-bone">
        Report
      </summary>
      <form action={reportNewsComment} className="mt-2 space-y-2 border-2 border-bone p-3">
        <Hidden storyId={storyId} companyId={companyId} />
        <input type="hidden" name="comment_id" value={commentId} />
        <label htmlFor={`reason-${commentId}`} className="label-mono block text-muted">
          Why are you reporting this?
        </label>
        <select id={`reason-${commentId}`} name="reason" required defaultValue="">
          <option value="" disabled>
            Choose a reason
          </option>
          {REPORT_REASONS.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
        <label htmlFor={`details-${commentId}`} className="label-mono block text-muted">
          Anything else we should know? (optional)
        </label>
        <input id={`details-${commentId}`} name="details" maxLength={MAX_REPORT_DETAILS_LENGTH} className="w-full" />
        <button type="submit" className={SMALL_BUTTON}>
          Send report
        </button>
      </form>
    </details>
  );
}
