"use server";
// The consent page's answer (/oauth/authorize, migration 0063): the signed-in member allows an AI app onto
// "My board", or denies it. Either way they are sent back to the app's own redirect URI.
//
// NOTHING FROM THE FORM IS TRUSTED: the hidden fields are re-read with the same rules as the page
// (parseAuthorizeRequest), the client and redirect URI are looked up again, and the database makes the code
// for the CALLER only (`workboard_caller()`), checking the redirect URI and PKCE challenge once more. A member
// can choose read-only even if the app asked to change the board, but never more than the app asked for.
//
// WHY A REDIRECT TO ANOTHER SITE IS SAFE HERE: only to a redirect URI the app registered (and the database
// matched), never to anything taken from the URL alone; `redirectWith` adds our answer as query parameters.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { mcpResource, parseAuthorizeRequest, redirectMatches, redirectWith, requestOrigin } from "@/lib/workboard-oauth";

const CONNECT_PATH = "/workboard/connect";

export async function answerOAuthRequest(formData: FormData): Promise<void> {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  const user = auth.user;

  const h = await headers();
  const origin = requestOrigin(process.env.SITE_URL, (name) => h.get(name));
  if (!origin) redirect(`${CONNECT_PATH}?error=failed`);

  const field = (name: string) => {
    const value = formData.get(name);
    return typeof value === "string" ? value : undefined;
  };
  const parsed = parseAuthorizeRequest(
    {
      response_type: "code",
      code_challenge_method: "S256",
      client_id: field("client_id"),
      redirect_uri: field("redirect_uri"),
      code_challenge: field("code_challenge"),
      state: field("state") || undefined,
      scope: field("scope") || undefined,
    },
    mcpResource(origin),
  );
  if (!parsed.ok) redirect(`${CONNECT_PATH}?error=failed`);
  const req = parsed.value;

  // The client and redirect URI must still match a registration before we send the member anywhere.
  const { data: client } = await supabase.rpc("get_workboard_oauth_client", { p_client_id: req.clientId });
  const registered = (client as { redirect_uris?: unknown } | null)?.redirect_uris;
  if (!Array.isArray(registered) || !redirectMatches(registered as string[], req.redirectUri)) redirect(`${CONNECT_PATH}?error=failed`);

  if (field("decision") !== "allow") {
    redirect(redirectWith(req.redirectUri, { error: "access_denied", state: req.state, iss: origin }));
  }

  if (!(await takeBudget(perAccountBudget.workboardToken(user.id)))) redirect(`${CONNECT_PATH}?error=rate_limited`);
  // Read-only unless the app asked to change the board AND the member chose to allow it.
  const canWrite = req.wantsWrite && field("access") === "write";
  const { data: code, error } = await supabase.rpc("create_workboard_oauth_code", {
    p_client_id: req.clientId,
    p_redirect_uri: req.redirectUri,
    p_code_challenge: req.codeChallenge,
    p_can_write: canWrite,
  });
  if (error || typeof code !== "string") {
    if (error?.code === "54000") redirect(`${CONNECT_PATH}?error=too_many_apps`);
    await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "workboard.oauth_authorize", details: { code: error?.code ?? null } });
    redirect(`${CONNECT_PATH}?error=failed`);
  }
  // The actor and the kind only: never the app's name, client id or the code.
  await logSecurityEvent({ type: "workboard.oauth_granted", actorId: user.id, details: { can_write: canWrite } });
  revalidatePath(CONNECT_PATH);
  redirect(redirectWith(req.redirectUri, { code, state: req.state, iss: origin }));
}
