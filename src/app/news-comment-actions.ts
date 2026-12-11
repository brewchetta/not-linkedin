"use server";

// Server Actions for comments on the news stories of a company's profile (migration 0022).
//
// Why Server Actions and plain <form>s, not client-side fetches? The project's convention
// (see CLAUDE.md): data changes go through Server Actions, and the forms work even without
// JavaScript. The accordion itself is a native <details>, so after an action we redirect back
// to the profile with `?open=<story id>` and the page renders that story's accordion open.
//
// Where the rules live: the DATABASE decides who may do what (companies can't use an alias,
// banned accounts can't take part, you can't report your own comment, one report per
// person). The actions below add the things the database can't: friendly early validation
// (src/lib/news-comments.ts), per-account rate limits, and security logging.
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget, type BudgetSpec } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { commentErrorFromDb, parseCommentForm, parseOpenStory, parseReportForm, storyHref, type CommentErrorCode } from "@/lib/news-comments";

const str = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim();

// Everything every action needs, checked once:
//   - the caller is signed in (the user id comes from the session, never from the form);
//   - the form names a real COMPANY account. We look its handle up ourselves and use THAT for
//     every redirect, instead of a handle sent from the browser (the same approach as the
//     review actions in actions.ts);
//   - the story id is a well-formed uuid (the database checks that it really exists).
async function commentContext(formData: FormData) {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");

  const { data: company } = await supabase
    .from("accounts")
    .select("id, handle, account_type")
    .eq("id", str(formData, "company_id"))
    .maybeSingle();
  const storyId = parseOpenStory(str(formData, "story_id"));
  if (!company || company.account_type !== "company" || !storyId) redirect("/search");

  return { supabase, user: data.user, handle: company.handle, storyId };
}

// Goes back to the company page with an error message code (see COMMENT_ERRORS).
function back(handle: string, storyId: string, error?: CommentErrorCode): never {
  redirect(storyHref(handle, storyId, { error }));
}

// Spends one use of a per-account budget, or sends the person back with "too often". The
// budget code logs the refusal itself (`budget.account_limited`).
async function allow(spec: BudgetSpec, handle: string, storyId: string) {
  if (!(await takeBudget(spec))) back(handle, storyId, "rate_limited");
}

// ---------- Write a comment ----------
export async function postNewsComment(formData: FormData) {
  const { supabase, user, handle, storyId } = await commentContext(formData);

  const parsed = parseCommentForm((name) => formData.get(name));
  if (!parsed.ok) back(handle, storyId, parsed.error);
  const { body, anonymous } = parsed.value;

  // Checked BEFORE the database call, so a refused post costs nothing (and spam is slowed).
  await allow(perAccountBudget.newsComment(user.id), handle, storyId);

  // One database function does everything in one step: it re-checks that the caller isn't
  // banned, that a company isn't asking for an alias, and that the story is still listed, then
  // creates the alias (if anonymous) and the comment.
  const { error } = await supabase.rpc("create_news_comment", {
    p_story_id: storyId,
    p_body: body,
    p_anonymous: anonymous,
  });
  if (error) {
    const code = commentErrorFromDb(error.code);
    // A banned account trying again, or a company asking for an alias (only possible with a
    // hand-made request, since the form doesn't offer it), is worth a log line. The subject
    // is a fixed label; never the text.
    if (error.code === "NL001" || error.code === "42501") {
      await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "create_news_comment", details: { code: error.code } });
    }
    back(handle, storyId, code);
  }
  // Who wrote it is logged (the log is for admins); the text, alias and story are not.
  await logSecurityEvent({ type: "comment.created", actorId: user.id, details: { anonymous } });

  revalidatePath(`/p/${handle}`);
  back(handle, storyId);
}

// ---------- Delete your own comment ----------
// "Delete" hides it from the site; an admin can still see it (see migration 0022).
export async function deleteNewsComment(formData: FormData) {
  const { supabase, user, handle, storyId } = await commentContext(formData);
  const { error } = await supabase.rpc("delete_my_news_comment", { p_comment_id: str(formData, "comment_id") });
  if (error) back(handle, storyId, commentErrorFromDb(error.code));
  await logSecurityEvent({ type: "comment.deleted", actorId: user.id });
  revalidatePath(`/p/${handle}`);
  back(handle, storyId);
}

// ---------- Likes: switched off for now ----------
// There is deliberately no like action and no like button. The database still has
// `news_comment_likes` and `set_my_comment_like` (migration 0022) so likes can come back later;
// when they do, re-add a `likeNewsComment` action here (budget: perAccountBudget.newsCommentLike).

// ---------- Report spam or offensive content ----------
// The report goes into `news_comment_reports`. A moderation panel will read it later; until
// then the `news_comment_report_queue` view (migration 0022) lists them for an admin.
export async function reportNewsComment(formData: FormData) {
  const { supabase, user, handle, storyId } = await commentContext(formData);

  const parsed = parseReportForm((name) => formData.get(name));
  if (!parsed.ok) back(handle, storyId, parsed.error);

  await allow(perAccountBudget.newsCommentReport(user.id), handle, storyId);

  const { error } = await supabase.rpc("report_news_comment", {
    p_comment_id: str(formData, "comment_id"),
    p_reason: parsed.value.reason,
    p_details: parsed.value.details,
  });
  if (error) back(handle, storyId, commentErrorFromDb(error.code));
  // The reason is logged (two fixed words), not the details the reporter typed.
  await logSecurityEvent({ type: "comment.reported", actorId: user.id, details: { reason: parsed.value.reason } });

  revalidatePath(`/p/${handle}`);
  redirect(storyHref(handle, storyId, { notice: "reported" }));
}
