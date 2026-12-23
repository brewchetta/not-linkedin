// Reads the signed-in account's OWN board ("My board", migration 0059) for its profile page.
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
export type MyWorkboard = { status: "ready"; board: Workboard } | { status: "not_set_up" } | { status: "error" };

export async function loadMyWorkboard(): Promise<MyWorkboard> {
  const supabase = await createClient();
  // The three reads don't depend on each other, so they run at the same time. Named columns, never `*`.
  const [boardRes, columnsRes, cardsRes] = await Promise.all([
    supabase.from("workboards").select("owner_id").maybeSingle(),
    supabase.from("workboard_columns").select("id, title, position").order("position"),
    // `workboard_notes(count)` asks PostgREST for each card's number of notes without sending the notes
    // themselves (they are loaded only when a card is opened, see loadWorkboardNotes).
    supabase
      .from("workboard_cards")
      .select("id, column_id, title, description, priority, due_date, link, position, workboard_notes(count)")
      .order("position"),
  ]);
  if (boardRes.error || columnsRes.error || cardsRes.error) return { status: "error" };
  if (!boardRes.data) return { status: "not_set_up" };
  return { status: "ready", board: workboardFromRows(columnsRes.data, cardsRes.data) };
}
