"use server";

// Server Actions for the Happy Hour posting board (migration 0027): start a thread, reply,
// discuss a news story, and archive your own post.
//
// Why Server Actions and plain <form>s? The project's convention (see CLAUDE.md): data changes go
// through Server Actions, and the forms work even without JavaScript. After an action we redirect,
// and a problem is reported with a fixed `?error=<code>` that the page turns into words (the words
// live in src/lib/board.ts), never with free text in the address.
//
// Where the rules live: the DATABASE decides who may do what (staff-only categories, companies
// can't use an alias, banned accounts can't post). The actions below add what the database can't:
// friendly early validation (src/lib/board.ts), per-account rate limits, and security logging.
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget, type BudgetSpec } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { totalPages, parsePage } from "@/lib/pagination";
import {
  BOARD_HOME,
  POSTS_PER_PAGE,
  boardErrorFromDb,
  categoryHref,
  newThreadHref,
  parseBoardId,
  parseCategorySlug,
  parsePostForm,
  parseReportForm,
  parseThreadForm,
  storyDiscussHref,
  threadHref,
  type BoardErrorCode,
} from "@/lib/board";

// "Go back to where the form was, showing this error." It is declared with an explicit `never`
// return type so TypeScript knows the code after `if (!ok) back(...)` only runs on success.
type Back = (error: BoardErrorCode) => never;

// Tells Next that every Happy Hour page may now show different data. Without this, a reply posted from
// page 1 of a thread redirects to the SAME address (only the #anchor differs), which the browser treats
// as "stay here", so the page would not re-render and the new post would not appear until a reload.
// (Same reason the news-comment actions call revalidatePath.)
function refreshBoard() {
  revalidatePath(BOARD_HOME, "layout");
}

// A form field read as a trimmed string ("" when missing).
const str = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim();

// Everything every action needs first: a signed-in caller. The user id comes from the SESSION,
// never from the form, so nobody can act as someone else.
async function signedIn() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  return { supabase, user: data.user };
}

// A refused write is worth a log line when it looks like more than a typo: a banned account trying
// again, or a request the form can't produce (a company asking for an alias, a non-staff account
// posting in a staff-only category). The subject is a fixed label; never the text.
async function logRefusal(userId: string, subject: string, dbCode: string | undefined) {
  if (dbCode === "NL001" || dbCode === "42501") {
    await logSecurityEvent({ type: "access.denied", actorId: userId, subject, details: { code: dbCode } });
  }
}

// Spends one use of a per-account budget, or sends the person back with "too often" (`back` is
// where to go). The budget code logs the refusal itself (`budget.account_limited`).
async function allow(spec: BudgetSpec, back: Back) {
  if (!(await takeBudget(spec))) back("rate_limited");
}

// After a reply: go to the page of the thread that holds the new post, scrolled to it. The thread
// can have several pages, and a reply lands at the END, so we ask how many posts there are now
// (an RPC is a POST, so Next can't hand back an older answer for it).
async function goToNewPost(supabase: Awaited<ReturnType<typeof createClient>>, threadId: string, postId?: string): Promise<never> {
  const { data } = await supabase.rpc("get_board_posts", { p_thread_id: threadId, p_limit: 1, p_offset: 0 });
  const total = Number(data?.[0]?.total_count ?? 1);
  const page = totalPages(total, POSTS_PER_PAGE); // the last page
  redirect(threadHref(threadId, { page, post: postId }));
}

// ---------- Start a thread ----------
export async function startThread(formData: FormData) {
  const { supabase, user } = await signedIn();

  // The category comes from a hidden field; check its shape before using it in an address.
  const category = parseCategorySlug(str(formData, "category"));
  if (!category) redirect(BOARD_HOME);
  const back: Back = (error) => redirect(newThreadHref(category, error));

  const parsed = parseThreadForm((name) => formData.get(name));
  if (!parsed.ok) back(parsed.error);
  const { title, body, anonymous } = parsed.value;

  // Checked BEFORE the database call, so a refused post costs nothing (and spam is slowed).
  await allow(perAccountBudget.boardThread(user.id), back);

  // One database function does everything in one transaction: it re-checks that the caller isn't
  // banned, that a company isn't asking for an alias, that the category exists and (for a
  // staff-only category) that the caller is staff, then creates the thread and its first post.
  const { data: threadId, error } = await supabase.rpc("create_board_thread", {
    p_category_slug: category,
    p_title: title,
    p_body: body,
    p_anonymous: anonymous,
  });
  if (error || typeof threadId !== "string") {
    await logRefusal(user.id, "create_board_thread", error?.code);
    // No error but no id either: the language screen refused the text (migration 0029). Nothing was saved.
    if (!error) await logSecurityEvent({ type: "board.post_blocked", actorId: user.id, details: { kind: "thread" } });
    back(error ? boardErrorFromDb(error.code) : "blocked");
  }
  // The actor is logged (the log is for admins, who may know who is behind an alias); the title,
  // text and alias are not.
  await logSecurityEvent({ type: "board.thread_created", actorId: user.id, details: { anonymous, category } });
  refreshBoard();
  redirect(threadHref(threadId));
}

// ---------- Reply to a thread ----------
export async function replyToThread(formData: FormData) {
  const { supabase, user } = await signedIn();

  const threadId = parseBoardId(str(formData, "thread_id"));
  if (!threadId) redirect(BOARD_HOME);
  const back: Back = (error) => redirect(threadHref(threadId, { error }));

  const parsed = parsePostForm((name) => formData.get(name));
  if (!parsed.ok) back(parsed.error);
  const { body, anonymous } = parsed.value;

  await allow(perAccountBudget.boardPost(user.id), back);

  const { data: postId, error } = await supabase.rpc("create_board_post", {
    p_thread_id: threadId,
    p_body: body,
    p_anonymous: anonymous,
  });
  if (error) {
    await logRefusal(user.id, "create_board_post", error.code);
    back(boardErrorFromDb(error.code));
  }
  // No error but no id: the language screen refused the text (migration 0029). Nothing was saved.
  if (typeof postId !== "string") {
    await logSecurityEvent({ type: "board.post_blocked", actorId: user.id, details: { kind: "post" } });
    back("blocked");
  }
  await logSecurityEvent({ type: "board.post_created", actorId: user.id, details: { anonymous } });
  refreshBoard();
  await goToNewPost(supabase, threadId, postId);
}

// ---------- Discuss a news story ----------
// The first post on a story creates its thread (in "Current events & news stories"); later posts
// are replies. The database returns the thread's id either way.
export async function discussStory(formData: FormData) {
  const { supabase, user } = await signedIn();

  const storyId = parseBoardId(str(formData, "story_id"));
  if (!storyId) redirect(BOARD_HOME);
  const back: Back = (error) => redirect(storyDiscussHref(storyId, error));

  const parsed = parsePostForm((name) => formData.get(name));
  if (!parsed.ok) back(parsed.error);
  const { body, anonymous } = parsed.value;

  await allow(perAccountBudget.boardPost(user.id), back);

  const { data: threadId, error } = await supabase.rpc("create_board_story_post", {
    p_story_id: storyId,
    p_body: body,
    p_anonymous: anonymous,
  });
  if (error || typeof threadId !== "string") {
    await logRefusal(user.id, "create_board_story_post", error?.code);
    if (!error) await logSecurityEvent({ type: "board.post_blocked", actorId: user.id, details: { kind: "story_post" } });
    back(error ? boardErrorFromDb(error.code) : "blocked");
  }
  await logSecurityEvent({ type: "board.post_created", actorId: user.id, details: { anonymous } });
  refreshBoard();
  await goToNewPost(supabase, threadId);
}

// ---------- Archive your own post ----------
// "Archive" hides the post from every other person but KEEPS it in the database (the page says so
// next to the button). Archiving the opening post of a thread archives the whole thread, so then we
// can't go back to it and return to its category instead.
export async function archiveBoardPost(formData: FormData) {
  const { supabase, user } = await signedIn();

  const postId = parseBoardId(str(formData, "post_id"));
  const threadId = parseBoardId(str(formData, "thread_id"));
  if (!postId || !threadId) redirect(BOARD_HOME);
  // `page` and `category` only decide where we return to; both are shape-checked.
  const page = parsePage(str(formData, "page"));
  const category = parseCategorySlug(str(formData, "category"));

  const { error } = await supabase.rpc("archive_my_board_post", { p_post_id: postId });
  if (error) redirect(threadHref(threadId, { page, error: boardErrorFromDb(error.code) }));
  await logSecurityEvent({ type: "board.post_archived", actorId: user.id });
  refreshBoard();

  // Is the thread still there? (No row means it was archived with its opening post.)
  const { data: header } = await supabase.rpc("get_board_thread", { p_thread_id: threadId });
  if (!header || header.length === 0) {
    redirect(category ? categoryHref(category, { notice: "archived" }) : BOARD_HOME);
  }
  // The page may have shrunk by one post; the thread page clamps an out-of-range page itself.
  redirect(threadHref(threadId, { page, notice: "archived" }));
}

// ---------- Report a post ----------
// Any signed-in member can report someone else's post (spam, inappropriate, harassment, other).
// The report goes into a queue only the site admins can read (migration 0028, see the admin panel
// in src/app/admin-actions.ts). The database refuses your own post, a post that isn't visible and
// a second report on the same post by the same person. We tell the reporter that admins can see who
// wrote the post, so nobody is surprised by that.
export async function reportBoardPost(formData: FormData) {
  const { supabase, user } = await signedIn();

  const postId = parseBoardId(str(formData, "post_id"));
  const threadId = parseBoardId(str(formData, "thread_id"));
  if (!postId || !threadId) redirect(BOARD_HOME);
  const page = parsePage(str(formData, "page"));
  const back: Back = (reportError) => redirect(threadHref(threadId, { page, reportError, post: postId }));

  const parsed = parseReportForm((name) => formData.get(name));
  if (!parsed.ok) back(parsed.error);
  const { reason, details } = parsed.value;

  await allow(perAccountBudget.boardReport(user.id), back);

  const { error } = await supabase.rpc("report_board_post", { p_post_id: postId, p_reason: reason, p_details: details });
  if (error) {
    await logRefusal(user.id, "report_board_post", error.code);
    back(boardErrorFromDb(error.code));
  }
  // The reason is one of four fixed words; nothing the reporter typed, and not which post.
  await logSecurityEvent({ type: "board.post_reported", actorId: user.id, details: { reason } });
  refreshBoard();
  redirect(threadHref(threadId, { page, notice: "reported", post: postId }));
}
