// /oauth/authorize: the consent page of the board's OAuth sign-in (migration 0063). An AI app such as Claude
// Desktop sends the member here; they see which app is asking and what it would be able to do, and press
// "Allow" or "Deny" (src/app/oauth-actions.ts). A signed-out member is sent to sign in first and brought back
// here afterwards (src/lib/supabase/proxy.ts).
//
// A BROKEN REQUEST IS EXPLAINED HERE, NEVER REDIRECTED: until the client and its redirect URI are confirmed,
// sending the member anywhere would make this page an open redirect.
//
// THE APP'S NAME IS ITS OWN CLAIM: anyone can register an app called anything (the language screen only stops
// abuse), so the page says the name is unverified and shows the site the member will be sent back to.
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { answerOAuthRequest } from "../../oauth-actions";
import { AUTHORIZE_ERRORS, mcpResource, parseAuthorizeRequest, redirectMatches, requestOrigin, type AuthorizeErrorCode } from "@/lib/workboard-oauth";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Connect an AI app to My board" };

function Problem({ code }: { code: AuthorizeErrorCode }) {
  return (
    <>
      <h1>Connect an AI app</h1>
      <p role="alert" className="alert">{AUTHORIZE_ERRORS[code]}</p>
      <p>
        You can also connect with a token on <Link href="/workboard/connect">Connect an AI assistant</Link>.
      </p>
    </>
  );
}

// Where the member will be sent back to, as a short host name ("claude.ai", or "this computer" for an app such
// as Claude Code that listens on localhost).
function destination(redirectUri: string): string {
  const host = new URL(redirectUri).hostname;
  return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(host) ? "an app on this computer" : host;
}

export default async function AuthorizePage({ searchParams }: PageProps<"/oauth/authorize">) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const h = await headers();
  const origin = requestOrigin(process.env.SITE_URL, (name) => h.get(name));
  if (!origin) return <Problem code="request" />;
  const parsed = parseAuthorizeRequest(await searchParams, mcpResource(origin));
  if (!parsed.ok) return <Problem code={parsed.error} />;
  const req = parsed.value;

  const { data } = await supabase.rpc("get_workboard_oauth_client", { p_client_id: req.clientId });
  const client = data as { client_name?: unknown; redirect_uris?: unknown } | null;
  if (typeof client?.client_name !== "string" || !Array.isArray(client.redirect_uris) || !redirectMatches(client.redirect_uris as string[], req.redirectUri)) {
    return <Problem code="client" />;
  }

  return (
    <>
      <h1>Connect an AI app to My board</h1>
      <section className="card grid max-w-2xl grid-cols-1 gap-4 p-5" aria-labelledby="consent-heading">
        <h2 id="consent-heading" className="m-0">
          &ldquo;{client.client_name}&rdquo; wants to use your board
        </h2>
        <p className="m-0 text-fg-soft">
          That is the name the app gave itself; we can&apos;t check it. After you choose, you&apos;ll go back to{" "}
          <strong>{destination(req.redirectUri)}</strong>. Only allow apps you started connecting yourself.
        </p>
        <ul className="m-0 grid grid-cols-1 gap-1">
          <li>It can only reach <strong>My board</strong>: nothing else on NotLinkedIn, and nobody else&apos;s data.</li>
          <li>You can disconnect it at any time on <Link href="/workboard/connect">Connect an AI assistant</Link>.</li>
        </ul>
        <form action={answerOAuthRequest} className="grid grid-cols-1 gap-3">
          <input type="hidden" name="client_id" value={req.clientId} />
          <input type="hidden" name="redirect_uri" value={req.redirectUri} />
          <input type="hidden" name="code_challenge" value={req.codeChallenge} />
          <input type="hidden" name="state" value={req.state ?? ""} />
          <input type="hidden" name="scope" value={req.wantsWrite ? "board:read board:write" : "board:read"} />
          {req.wantsWrite ? (
            <fieldset className="m-0 grid grid-cols-1 gap-2 border-0 p-0">
              <legend className="mb-2">What may it do?</legend>
              <label className="flex items-center gap-2">
                <input type="radio" name="access" value="write" defaultChecked /> Read and change my board
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="access" value="read" /> Only read my board
              </label>
            </fieldset>
          ) : (
            <p className="m-0">It asked to <strong>read</strong> your board only.</p>
          )}
          <div className="flex flex-wrap gap-3">
            <button type="submit" name="decision" value="allow" className="btn">
              Allow
            </button>
            <button type="submit" name="decision" value="deny" className="btn-secondary">
              Deny
            </button>
          </div>
        </form>
      </section>
    </>
  );
}
