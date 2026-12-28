// /workboard/connect: let an AI assistant (Claude, or any MCP client) manage "My board". The owner makes a
// personal access token here, pastes it into their AI client, and can see when each token was last used
// and revoke it (migration 0061; the server is src/app/api/mcp/route.ts).
//
// PRIVATE: the token list is read with the owner's own session; row level security on `workboard_tokens`
// (owner_id = auth.uid()) means it can only ever be this account's tokens, and the `token_hash` column has
// no SELECT grant at all, so it is never named here.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import ConfirmAction from "../../_components/ConfirmAction";
import CreateTokenForm from "./CreateTokenForm";
import { revokeWorkboardOAuthGrant, revokeWorkboardToken } from "../../workboard-token-actions";
import { claudeCodeCommand, mcpEndpoint, tokenError } from "@/lib/workboard-mcp";
import ShowToast from "@/app/_components/ShowToast";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Connect an AI assistant to My board" };

type TokenRow = {
  id: string;
  label: string;
  can_write: boolean;
  token_hint: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string;
  revoked_at: string | null;
};

type AppRow = { id: string; client_name: string; can_write: boolean; created_at: string; last_used_at: string | null };

// Dates in the site's calendar time zone, like the rest of the site.
const DAY = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "America/New_York" });
const day = (iso: string) => DAY.format(new Date(iso));

export default async function ConnectBoardPage({ searchParams }: PageProps<"/workboard/connect">) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  // Fixed codes set by the Server Actions; anything else from the URL is ignored.
  const { error, notice } = await searchParams;
  const errorMessage = tokenError(typeof error === "string" ? error : undefined);
  const revoked = notice === "revoked";
  const disconnected = notice === "disconnected";

  // Named columns, never token_hash (it has no SELECT grant). Newest first. Personal tokens only: an app
  // connected through OAuth sign-in gets a new access token every hour (`grant_id` set); those are listed
  // below as one connected app each instead.
  const [{ data, error: readError }, { data: grantData, error: grantError }] = await Promise.all([
    supabase
      .from("workboard_tokens")
      .select("id, label, can_write, token_hint, created_at, last_used_at, expires_at, revoked_at")
      .is("grant_id", null)
      .order("created_at", { ascending: false }),
    // Connected apps (migration 0063), never the refresh hash (no SELECT grant). Live ones only.
    supabase
      .from("workboard_oauth_grants")
      .select("id, client_name, can_write, created_at, last_used_at")
      .is("revoked_at", null)
      .order("created_at", { ascending: false }),
  ]);
  const rows = (data ?? []) as TokenRow[];
  const apps = (grantData ?? []) as AppRow[];
  // One clock reading for the whole page, so the two lists agree.
  const now = new Date();
  const live = rows.filter((t) => !t.revoked_at && Date.parse(t.expires_at) > now.getTime());
  const old = rows.filter((t) => !live.includes(t));

  const h = await headers();
  const endpoint = mcpEndpoint(process.env.SITE_URL, h.get("host"), h.get("x-forwarded-proto"));

  return (
    <>
      <h1>Connect an AI assistant</h1>
      <p>
        Let an AI assistant such as Claude read and change My board (on your own profile) for you: &ldquo;add a card
        to follow up with Acme on Friday&rdquo;, &ldquo;what&apos;s overdue?&rdquo;. It works with any assistant that
        supports MCP (the Model Context Protocol). The assistant can only reach your own board, nothing else on
        NotLinkedIn, and it asks you before it deletes anything.
      </p>
      {/* Results of the last action pop up as toasts (Toaster.tsx); each <ShowToast> then removes its code from the address. */}
      <ShowToast kind="error" text={errorMessage} clear={["error"]} />
      <ShowToast
        kind="notice"
        text={revoked ? "Token revoked. It stopped working at once." : disconnected ? "App disconnected. It lost access at once." : null}
        clear={["notice"]}
      />

      <h2>Connect Claude Desktop or claude.ai</h2>
      {endpoint ? (
        <p>
          No token needed: in Claude, open <strong>Settings &gt; Connectors &gt; Add custom connector</strong>, paste{" "}
          <code className="break-all">{endpoint}</code>, and press Connect. You&apos;ll be asked to sign in here and
          choose what the app may do. (This needs the site&apos;s public address; it doesn&apos;t work with a
          localhost address.)
        </p>
      ) : (
        <p>The server address isn&apos;t available on this site yet.</p>
      )}

      <h2>Connected apps</h2>
      {grantError && <p role="alert" className="alert">Your connected apps couldn&apos;t be loaded. Please reload the page.</p>}
      {!grantError && apps.length === 0 && <p>No apps are connected through sign-in.</p>}
      {apps.length > 0 && (
        <ul className="grid grid-cols-1 gap-4 p-0">
          {apps.map((a) => (
            <li key={a.id} className="card grid list-none grid-cols-1 gap-2 p-4">
              <p className="m-0 font-semibold">{a.client_name}</p>
              <p className="m-0 text-sm text-fg-soft">
                {a.can_write ? "Read and change" : "Read only"} · connected {day(a.created_at)} ·{" "}
                {a.last_used_at ? `last signed in ${day(a.last_used_at)}` : "not used yet"}
              </p>
              <ConfirmAction
                action={revokeWorkboardOAuthGrant}
                label="Disconnect"
                warning="This app loses access to your board at once. To use it again you'll connect it again from the app."
                confirmLabel="Yes, disconnect this app"
              >
                <input type="hidden" name="grant_id" value={a.id} />
              </ConfirmAction>
            </li>
          ))}
        </ul>
      )}

      <h2>Or use a personal token</h2>
      <p>
        Claude Code can also sign in like Claude Desktop (add the server without a header, then run <code>/mcp</code>).
        A token suits other MCP clients and scripts, or when you&apos;d rather not sign in.
      </p>

      <CreateTokenForm endpoint={endpoint} />

      <h2>How to connect with a token</h2>
      {endpoint ? (
        <ol className="grid grid-cols-1 gap-2">
          <li>Make a token above and copy it.</li>
          <li>
            In Claude Code, run this with your token in place of <code>YOUR_TOKEN</code>:
            <code className="mt-2 block break-all">{claudeCodeCommand(endpoint, "YOUR_TOKEN")}</code>
          </li>
          <li>
            In another MCP client, add a remote (HTTP) server with the address <code className="break-all">{endpoint}</code> and
            the header <code>Authorization: Bearer YOUR_TOKEN</code>.
          </li>
        </ol>
      ) : (
        <p>The server address isn&apos;t available on this site yet.</p>
      )}

      <h2>Your tokens</h2>
      {readError && <p role="alert" className="alert">Your tokens couldn&apos;t be loaded. Please reload the page.</p>}
      {!readError && live.length === 0 && <p>You have no working tokens.</p>}
      {live.length > 0 && (
        <ul className="grid grid-cols-1 gap-4 p-0">
          {live.map((t) => (
            <li key={t.id} className="card grid list-none grid-cols-1 gap-2 p-4">
              <p className="m-0 font-semibold">{t.label}</p>
              <p className="m-0 text-sm text-fg-soft">
                {t.can_write ? "Read and change" : "Read only"} · ends in &hellip;{t.token_hint} · made {day(t.created_at)} ·{" "}
                {t.last_used_at ? `last used ${day(t.last_used_at)}` : "never used"} · works until {day(t.expires_at)}
              </p>
              <ConfirmAction
                action={revokeWorkboardToken}
                label="Revoke"
                warning="Any assistant using this token loses access to your board at once. This cannot be undone, but you can make a new token."
                confirmLabel="Yes, revoke this token"
              >
                <input type="hidden" name="token_id" value={t.id} />
              </ConfirmAction>
            </li>
          ))}
        </ul>
      )}
      {old.length > 0 && (
        <details className="mt-4">
          <summary>Revoked and expired tokens ({old.length})</summary>
          <ul className="mt-2 grid grid-cols-1 gap-1">
            {old.map((t) => (
              <li key={t.id} className="text-sm">
                {t.label} (&hellip;{t.token_hint}): {t.revoked_at ? `revoked ${day(t.revoked_at)}` : `expired ${day(t.expires_at)}`}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
