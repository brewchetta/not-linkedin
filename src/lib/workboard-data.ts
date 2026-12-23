// Reads the signed-in account's OWN board ("My board", migrations 0059 and 0060) for its profile page.
//
// `server-only`: it reads with the visitor's session cookie. NO ADMIN CLIENT: row level security
// (`owner_id = auth.uid()` on every workboard table) means these queries can only ever return the
// caller's own board, whatever the code asks for. The profile page only calls this when the visitor is
// looking at their own profile, but even if it were called on someone else's page it would return the
// VISITOR's board, never the profile owner's.
import "server-only";
import { createClient } from "@/lib/supabase/server";
import { workboardFromRows, type Workboard } from "@/lib/workboard";

// "not_set_up": the account has never pressed "Set up my board" (no `workboards` row yet).
// "error": a read failed; the page says so instead of drawing an empty board the owner might mistake
// for lost cards.
// `autoAdd`: the owner's "Add things I do to my board" switch (migration 0060).
// `revision`: the board's change counter at the moment it was read (migration 0062, see useWorkboardLive).
export type MyWorkboard =
  | { status: "ready"; board: Workboard; autoAdd: boolean; revision: number }
  | { status: "not_set_up" }
  | { status: "error" };

export async function loadMyWorkboard(): Promise<MyWorkboard> {
  const supabase = await createClient();
  // The four reads don't depend on each other, so they run at the same time. Named columns, never `*`.
  const [boardRes, columnsRes, cardsRes, linksRes] = await Promise.all([
    // `revision` (migration 0062) is the board's change counter: the page polls it to notice edits made elsewhere.
    supabase.from("workboards").select("owner_id, auto_add, revision").maybeSingle(),
    supabase.from("workboard_columns").select("id, title, position").order("position"),
    // `workboard_notes(count)` asks PostgREST for each card's number of notes without sending the notes
    // themselves (they are loaded only when a card is opened, see loadWorkboardNotes).
    supabase
      .from("workboard_cards")
      .select("id, column_id, title, description, priority, due_date, link, source_kind, position, workboard_notes(count)")
      .order("position"),
    // Where each automatic card's "Open ..." link goes (0060). A security definer function that answers for
    // auth.uid()'s own cards only; workboardFromRows re-checks every path against an allowlist.
    supabase.rpc("get_my_workboard_links"),
  ]);
  if (boardRes.error || columnsRes.error || cardsRes.error) return { status: "error" };
  if (!boardRes.data) return { status: "not_set_up" };
  // A failed link read only loses the links, never the board: the cards are still drawn, without them.
  const links = linksRes.error ? [] : linksRes.data;
  return {
    status: "ready",
    board: workboardFromRows(columnsRes.data, cardsRes.data, links),
    autoAdd: boardRes.data.auto_add !== false,
    revision: typeof boardRes.data.revision === "number" ? boardRes.data.revision : 0,
  };
}
