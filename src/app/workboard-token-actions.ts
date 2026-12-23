"use server";
// Server Actions for /workboard/connect: make and revoke the personal access tokens an AI assistant uses
// to manage "My board" over MCP (migration 0061, src/app/api/mcp/route.ts).
//
// WHY SERVER ACTIONS: each one checks who is signed in, re-checks the form with the same rules as the
// database (src/lib/workboard-mcp.ts), takes a budget, and logs. The database is still the real gate:
// `create_workboard_token` takes the owner from the session (`auth.uid()`), makes the token itself from
// random bytes, and stores only its hash; anyone calling it directly with the public API key gets the
// same rules. NO ADMIN CLIENT: both calls run with the person's own session.
//
// WHY THE NEW TOKEN IS RETURNED, NOT PUT IN THE URL: a token in a URL would end up in browser history,
// server logs and Referer headers. It goes straight back to the form (useActionState), is shown once,
// and is never stored anywhere readable.
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { parseId } from "@/lib/workboard";
import { parseTokenForm, TOKEN_PATTERN, type TokenErrorCode } from "@/lib/workboard-mcp";

const CONNECT_PATH = "/workboard/connect";

export type CreateTokenState =
  | { status: "idle" }
  | { status: "created"; token: string; canWrite: boolean }
  | { status: "error"; error: TokenErrorCode };

async function requireUser() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  // The proxy already redirects signed-out visitors, but a Server Action can be called directly.
  if (!data.user) redirect("/login");
  return { supabase, user: data.user };
}

export async function createWorkboardToken(_prev: CreateTokenState, formData: FormData): Promise<CreateTokenState> {
  const { supabase, user } = await requireUser();
  const form = parseTokenForm((name) => formData.get(name));
  if (!form.ok) return { status: "error", error: form.error };
  if (!(await takeBudget(perAccountBudget.workboardToken(user.id)))) return { status: "error", error: "rate_limited" };

  const { data, error } = await supabase.rpc("create_workboard_token", {
    p_label: form.value.label,
    p_can_write: form.value.canWrite,
    p_days: form.value.days,
  });
  if (error) return { status: "error", error: error.code === "54000" ? "too_many" : "failed" };
  // The database made the token; check its shape before showing it, so a surprise never reaches the page.
  if (typeof data !== "string" || !TOKEN_PATTERN.test(data)) return { status: "error", error: "failed" };

  // The actor and the kind only: NEVER the token, its hint or its label.
  await logSecurityEvent({ type: "workboard.token_created", actorId: user.id, details: { can_write: form.value.canWrite } });
  revalidatePath(CONNECT_PATH);
  return { status: "created", token: data, canWrite: form.value.canWrite };
}

// Disconnects an AI app that was allowed in through OAuth sign-in (migration 0063): its refresh token and every
// access token it holds stop working at once. The database only revokes the CALLER's own connections.
export async function revokeWorkboardOAuthGrant(formData: FormData): Promise<void> {
  const { supabase, user } = await requireUser();
  const id = parseId(formData.get("grant_id"));
  if (!id) redirect(`${CONNECT_PATH}?error=failed`);
  if (!(await takeBudget(perAccountBudget.workboardToken(user.id)))) redirect(`${CONNECT_PATH}?error=rate_limited`);

  const { data, error } = await supabase.rpc("revoke_workboard_oauth_grant", { p_id: id });
  if (error) redirect(`${CONNECT_PATH}?error=failed`);
  if (data === true) await logSecurityEvent({ type: "workboard.oauth_revoked", actorId: user.id });
  revalidatePath(CONNECT_PATH);
  redirect(`${CONNECT_PATH}?notice=disconnected`);
}

export async function revokeWorkboardToken(formData: FormData): Promise<void> {
  const { supabase, user } = await requireUser();
  const id = parseId(formData.get("token_id"));
  if (!id) redirect(`${CONNECT_PATH}?error=failed`);
  if (!(await takeBudget(perAccountBudget.workboardToken(user.id)))) redirect(`${CONNECT_PATH}?error=rate_limited`);

  const { data, error } = await supabase.rpc("revoke_workboard_token", { p_id: id });
  if (error) redirect(`${CONNECT_PATH}?error=failed`);
  // False = not theirs or already revoked; either way there is nothing more to do, so it is not an error.
  if (data === true) await logSecurityEvent({ type: "workboard.token_revoked", actorId: user.id });
  revalidatePath(CONNECT_PATH);
  redirect(`${CONNECT_PATH}?notice=revoked`);
}
