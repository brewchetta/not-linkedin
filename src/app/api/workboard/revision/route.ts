// GET /api/workboard/revision: the signed-in account's own board change counter (migration 0062), which
// the open board polls every few seconds to notice edits made elsewhere (an AI assistant, automatic cards,
// another tab). See src/lib/workboard-live.ts.
//
// WHY A ROUTE HANDLER AND NOT A SERVER ACTION: Next runs a page's Server Actions one at a time, so a poll
// that happened to be in flight would hold up a card move. A plain GET runs on its own.
//
// PRIVATE: it reads with the visitor's own session cookie, and row level security on `workboards`
// (owner_id = auth.uid()) means it can only ever see the caller's own row. Signed out (or no board yet)
// there is no row: 404, the same answer either way. It reveals one number, only to the owner.
import { createClient } from "@/lib/supabase/server";

// Never cached anywhere: a stale counter would hide changes.
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET() {
  const supabase = await createClient();
  const { data, error } = await supabase.from("workboards").select("revision").maybeSingle();
  if (error) return Response.json({ error: "unavailable" }, { status: 503, headers: NO_STORE });
  if (!data) return Response.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  return Response.json({ revision: data.revision }, { headers: NO_STORE });
}
