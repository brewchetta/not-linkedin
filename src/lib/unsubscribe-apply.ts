// Turns one email topic OFF for a person after the signed link has been checked. Server-only: it
// uses the admin client (service role), because the person clicking is not signed in and
// `email_preferences` has no user grants. The CHECK of the link is therefore done HERE, first, so
// no caller can reach the write without it.
import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { logSecurityEvent } from "@/lib/security-events";
import { parseUnsubscribeParams, verifyUnsubscribeToken } from "@/lib/unsubscribe";

export type UnsubscribeResult = "done" | "invalid" | "unavailable";

// "done" = this topic is now off for that person (also when it already was: unsubscribing twice
// is fine). "invalid" = the link is not genuine (wrong, edited or missing parts). "unavailable"
// = we couldn't write (no service key, secret not set, database error): the page tells the
// person to try again, because telling them it worked would be a lie.
export async function applyUnsubscribe(params: { get(name: string): string | null }): Promise<UnsubscribeResult> {
  const parsed = parseUnsubscribeParams(params);
  const secret = process.env.DIGEST_UNSUBSCRIBE_SECRET;
  if (!parsed) return "invalid";
  if (!secret || secret.length < 16) return "unavailable";
  if (!verifyUnsubscribeToken(secret, parsed.personId, parsed.topic, parsed.token)) return "invalid";

  const admin = createAdminClient();
  if (!admin) return "unavailable";
  // Upsert the WANTED state: no row yet -> one is written as "off"; an existing "on" row flips.
  // A deleted account's id fails the foreign key (23503): the link is then simply useless.
  const { error } = await admin
    .from("email_preferences")
    .upsert({ account_id: parsed.personId, topic: parsed.topic, subscribed: false, changed_at: new Date().toISOString() }, { onConflict: "account_id,topic" });
  if (error) {
    await logSecurityEvent({ type: "external.failed", subject: "supabase.unsubscribe", details: { reason: "write_failed" } });
    return error.code === "23503" ? "invalid" : "unavailable";
  }
  await logSecurityEvent({ type: "email.unsubscribed", actorId: parsed.personId, details: { topic: parsed.topic } });
  return "done";
}
