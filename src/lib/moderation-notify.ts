// Sends the moderation emails (see moderation-email.ts for what they say and the TEST MODE switch).
// Server-only: it uses the service-role client, the Resend key and the shared email budget.
//
// A notification must NEVER undo or block a moderation decision: by the time we get here the post is
// already hidden / the account already disabled. Every function below returns "sent", "failed" or
// "skipped" instead of throwing, the Server Action shows the admin which one it was, and a failure is
// logged as `external.failed` (subject `resend`) with a fixed reason word, never the address or text.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { takeBudget } from "@/lib/api-budget";
import { SHARED_BUDGETS } from "@/lib/api-limits";
import { REPORT_REASONS, type ReportReason } from "@/lib/board";
import { sendResendEmail } from "@/lib/email-send";
import {
  buildAccountDisabledEmail,
  buildPostRemovedEmail,
  pickRecipient,
  type ModerationEmail,
} from "@/lib/moderation-email";
import { logSecurityEvent } from "@/lib/security-events";

export type NoticeOutcome = "sent" | "failed" | "skipped";

// What we need to know about a post BEFORE its reports are resolved (afterwards the open reports
// are closed and we could no longer tell which reasons were behind the decision).
export type PostSnapshot = {
  authorId: string;
  body: string;
  threadTitle: string;
  alreadyHidden: boolean;
  reasons: ReportReason[];
};

// Reads the post with the service role (the admin has already been verified by the caller). Lists
// columns explicitly and returns null on any problem, so a missing piece means "no email", never an
// error on the admin's screen.
export async function readPostSnapshot(admin: SupabaseClient, postId: string): Promise<PostSnapshot | null> {
  const { data: post } = await admin
    .from("board_posts")
    .select("author_id, body, thread_id, hidden_at")
    .eq("id", postId)
    .maybeSingle();
  if (!post) return null;

  const { data: thread } = await admin.from("board_threads").select("title, story_id").eq("id", post.thread_id).maybeSingle();
  let threadTitle = thread?.title ?? null;
  if (!threadTitle && thread?.story_id) {
    // A news-story thread has no title of its own: the story's headline is its title.
    const { data: story } = await admin.from("news_stories").select("title").eq("id", thread.story_id).maybeSingle();
    threadTitle = story?.title ?? null;
  }

  const { data: reports } = await admin.from("board_post_reports").select("reason").eq("post_id", postId).eq("status", "open");
  const given = new Set((reports ?? []).map((r) => r.reason as string));
  // Stable order (the order of the report form), and only words we know.
  const reasons = (Object.keys(REPORT_REASONS) as ReportReason[]).filter((r) => given.has(r));

  return {
    authorId: post.author_id as string,
    body: post.body as string,
    threadTitle: threadTitle ?? "Happy Hour",
    alreadyHidden: post.hidden_at !== null,
    reasons,
  };
}

// The one place an email is actually sent: pick the recipient (rerouted while testing), spend one
// use of the shared email budget, send, log.
async function deliver(
  admin: SupabaseClient,
  args: {
    actorId: string;
    accountId: string;
    kind: "post_removed" | "account_disabled";
    build: (who: { displayName: string | null; handle: string }, rerouted: boolean) => ModerationEmail;
  },
): Promise<NoticeOutcome> {
  try {
    const { data: account } = await admin.from("accounts").select("display_name, handle").eq("id", args.accountId).maybeSingle();
    if (!account) return "skipped";

    // Only runs when NOT rerouting: the real address of the account.
    const recipient = await pickRecipient(async () => {
      const { data } = await admin.auth.admin.getUserById(args.accountId);
      return data.user?.email ?? null;
    });
    if (!recipient) return "skipped";

    // Resend's quota is shared by the whole app; takeBudget logs a refusal itself.
    if (!(await takeBudget(SHARED_BUDGETS.emailsSent))) return "failed";

    const email = args.build({ displayName: account.display_name as string | null, handle: account.handle as string }, recipient.rerouted);
    const sent = await sendResendEmail({
      apiKey: process.env.RESEND_API_KEY,
      from: process.env.RESEND_FROM_EMAIL,
      email: { to: recipient.to, ...email },
    });
    if (!sent.ok) {
      await logSecurityEvent({
        type: "external.failed",
        actorId: args.actorId,
        subject: "resend",
        details: { reason: sent.reason, feature: "moderation" },
      });
      return "failed";
    }
    // The ADMIN is the actor. Details: which email and whether it was rerouted; never the address,
    // the text or who it was about.
    await logSecurityEvent({
      type: "moderation.email_sent",
      actorId: args.actorId,
      details: { kind: args.kind, rerouted: recipient.rerouted },
    });
    return "sent";
  } catch {
    await logSecurityEvent({
      type: "external.failed",
      actorId: args.actorId,
      subject: "moderation_email",
      details: { reason: "exception" },
    });
    return "failed";
  }
}

// "Your post was removed, and why." `note` is what the admin typed when closing the reports.
export function notifyPostRemoved(admin: SupabaseClient, actorId: string, post: PostSnapshot, note: string | null) {
  return deliver(admin, {
    actorId,
    accountId: post.authorId,
    kind: "post_removed",
    build: (who, rerouted) =>
      buildPostRemovedEmail({
        displayName: who.displayName,
        handle: who.handle,
        postBody: post.body,
        threadTitle: post.threadTitle,
        reasons: post.reasons,
        note,
        rerouted,
        siteUrl: process.env.SITE_URL,
      }),
  });
}

// "Your account was disabled, and why." `reason` is the one the admin wrote in the disable form.
export function notifyAccountDisabled(admin: SupabaseClient, actorId: string, accountId: string, reason: string) {
  return deliver(admin, {
    actorId,
    accountId,
    kind: "account_disabled",
    build: (who, rerouted) =>
      buildAccountDisabledEmail({
        displayName: who.displayName,
        handle: who.handle,
        reason,
        rerouted,
        siteUrl: process.env.SITE_URL,
      }),
  });
}
