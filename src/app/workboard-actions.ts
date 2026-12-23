"use server";
// Server Actions for "My board" (migrations 0059 and 0060), the private Trello-style board on your own profile:
// set it up, then add, rename, move and delete columns, cards and notes, and switch automatic cards on or off.
//
// WHY SERVER ACTIONS AND NOT DIRECT BROWSER CALLS: the board calls these with plain values. Each one checks
// who is signed in, re-checks the input with the SAME rules the page uses (src/lib/workboard.ts), takes a
// rate-limit budget, and only then writes. The database is the real protection though: anyone with the
// public API key can call the `*_workboard*` functions directly, so "only your own board", the shapes and
// the caps are all enforced in Postgres. Nothing here ever names an owner: the database takes it from the
// session (`auth.uid()`).
//
// NO ADMIN CLIENT: every call runs with the person's OWN session, so row level security applies to reads.
//
// NOTHING PRIVATE IS LOGGED: setting up a board logs `workboard.created` (the actor only). A refusal logs
// `access.denied` with a fixed subject such as "workboard.move_card", never a title, note or id. Ordinary
// edits and moves are not logged at all; they would only be noise in the security log.
//
// WHAT THEY RETURN: a small result the board uses to keep or roll back what it already drew (it moves a card
// on screen at once, before the server answers). `revalidatePath` makes Next send the fresh board with the
// answer, so after every write the page shows exactly what the database holds.
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import {
  notesFromRows,
  parseCardForm,
  parseColumnTitle,
  parseId,
  parseIndex,
  parseNote,
  workboardErrorFromDb,
  type WorkboardErrorCode,
  type WorkboardNote,
} from "@/lib/workboard";

export type WorkboardResult = { status: "done"; id?: string } | { status: "error"; error: WorkboardErrorCode };
type CapError = "too_many_columns" | "too_many_cards" | "too_many_notes";

async function requireUser() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  // The proxy already redirects signed-out visitors, but a Server Action can be called directly, so check again.
  if (!data.user) redirect("/login");
  return { supabase, user: data.user };
}

// The board lives on /p/<handle>. Revalidating the route pattern refreshes whichever handle is open.
function refreshBoard() {
  revalidatePath("/p/[handle]", "page");
}

const fail = (error: WorkboardErrorCode): WorkboardResult => ({ status: "error", error });

// The shared second half of every write: budget, the database function, and reading its answer.
// `op` is a fixed word for the log subject ("workboard.<op>"), never user text.
async function write(op: string, fn: string, args: Record<string, unknown>, cap?: CapError): Promise<WorkboardResult> {
  const { supabase, user } = await requireUser();

  // Budget BEFORE the write, so a refused attempt writes nothing.
  if (!(await takeBudget(perAccountBudget.workboardWrite(user.id)))) return fail("rate_limited");

  const { data, error } = await supabase.rpc(fn, args);
  if (error) {
    const code = workboardErrorFromDb(error.code, cap);
    // No privilege means someone calling by hand without a session: worth a log line (fixed subject, the
    // database's code only). A cap is an ordinary message, not an alarm.
    if (code === "not_allowed") {
      await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: `workboard.${op}`, details: { code: error.code ?? null } });
    }
    return fail(code);
  }
  // `false` or `null` is the database's "not on your board". That is a stale page (deleted in another tab)
  // or someone aiming at another account's ids; we can't tell which, so it is logged as a weak signal and
  // the page refreshes either way.
  if (data === false || data === null) {
    await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: `workboard.${op}` });
    refreshBoard();
    return fail("gone");
  }
  refreshBoard();
  return typeof data === "string" ? { status: "done", id: data } : { status: "done" };
}

// ---------- The board ----------

// "Set up my board": creates the board with its default columns. Pressing it twice is harmless (the
// database answers false the second time, which here just means "already there").
export async function setupWorkboard(): Promise<WorkboardResult> {
  const { supabase, user } = await requireUser();
  if (!(await takeBudget(perAccountBudget.workboardWrite(user.id)))) return fail("rate_limited");
  const { data, error } = await supabase.rpc("setup_workboard");
  if (error) {
    const code = workboardErrorFromDb(error.code);
    if (code === "not_allowed") await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "workboard.setup" });
    return fail(code);
  }
  if (data === true) await logSecurityEvent({ type: "workboard.created", actorId: user.id });
  refreshBoard();
  return { status: "done" };
}

// ---------- Columns ----------

export async function addWorkboardColumn(title: unknown): Promise<WorkboardResult> {
  const parsed = parseColumnTitle(title);
  if (!parsed.ok) return fail(parsed.error);
  // Null from the database here means the board isn't set up (there is no other owner to aim at).
  const result = await write("add_column", "add_workboard_column", { p_title: parsed.value }, "too_many_columns");
  return result.status === "error" && result.error === "gone" ? fail("not_set_up") : result;
}

export async function renameWorkboardColumn(id: unknown, title: unknown): Promise<WorkboardResult> {
  const columnId = parseId(id);
  if (!columnId) return fail("gone");
  const parsed = parseColumnTitle(title);
  if (!parsed.ok) return fail(parsed.error);
  return write("rename_column", "rename_workboard_column", { p_id: columnId, p_title: parsed.value });
}

export async function moveWorkboardColumn(id: unknown, index: unknown): Promise<WorkboardResult> {
  const columnId = parseId(id);
  const at = parseIndex(index);
  if (!columnId || at === null) return fail("gone");
  return write("move_column", "move_workboard_column", { p_id: columnId, p_index: at });
}

export async function deleteWorkboardColumn(id: unknown): Promise<WorkboardResult> {
  const columnId = parseId(id);
  if (!columnId) return fail("gone");
  return write("delete_column", "delete_workboard_column", { p_id: columnId });
}

// ---------- Cards ----------

// `fields` is the card editor's values as a plain object: title, description, priority, due_date, link.
function readFields(fields: unknown) {
  const source = fields && typeof fields === "object" ? (fields as Record<string, unknown>) : {};
  // `Object.hasOwn` so a name like "constructor" can't read something off the object's prototype.
  return parseCardForm((name) => (Object.hasOwn(source, name) ? source[name] : null));
}

export async function addWorkboardCard(columnId: unknown, fields: unknown): Promise<WorkboardResult> {
  const column = parseId(columnId);
  if (!column) return fail("gone");
  const parsed = readFields(fields);
  if (!parsed.ok) return fail(parsed.error);
  const v = parsed.value;
  return write(
    "add_card",
    "add_workboard_card",
    { p_column: column, p_title: v.title, p_description: v.description, p_priority: v.priority, p_due: v.dueDate, p_link: v.link },
    "too_many_cards",
  );
}

export async function updateWorkboardCard(id: unknown, fields: unknown): Promise<WorkboardResult> {
  const cardId = parseId(id);
  if (!cardId) return fail("gone");
  const parsed = readFields(fields);
  if (!parsed.ok) return fail(parsed.error);
  const v = parsed.value;
  return write("update_card", "update_workboard_card", {
    p_id: cardId, p_title: v.title, p_description: v.description, p_priority: v.priority, p_due: v.dueDate, p_link: v.link,
  });
}

// Drag and drop, the keyboard, and the editor's column picker all end here. `index` is the card's new
// place among the OTHER cards of the target column (0 = top; past the end = bottom).
export async function moveWorkboardCard(id: unknown, columnId: unknown, index: unknown): Promise<WorkboardResult> {
  const cardId = parseId(id);
  const column = parseId(columnId);
  const at = parseIndex(index);
  if (!cardId || !column || at === null) return fail("gone");
  return write("move_card", "move_workboard_card", { p_id: cardId, p_column: column, p_index: at });
}

export async function deleteWorkboardCard(id: unknown): Promise<WorkboardResult> {
  const cardId = parseId(id);
  if (!cardId) return fail("gone");
  return write("delete_card", "delete_workboard_card", { p_id: cardId });
}

// ---------- Notes ----------

// Notes are read only when a card is opened, so the board itself stays small. A READ, so no budget and
// no log: row level security already limits it to the caller's own notes, and a card that isn't theirs
// simply has none.
export async function loadWorkboardNotes(cardId: unknown): Promise<WorkboardNote[]> {
  const card = parseId(cardId);
  if (!card) return [];
  const { supabase } = await requireUser();
  const { data, error } = await supabase
    .from("workboard_notes")
    .select("id, body, created_at")
    .eq("card_id", card)
    .order("created_at", { ascending: false });
  return error ? [] : notesFromRows(data);
}

export async function addWorkboardNote(cardId: unknown, body: unknown): Promise<WorkboardResult> {
  const card = parseId(cardId);
  if (!card) return fail("gone");
  const parsed = parseNote(body);
  if (!parsed.ok) return fail(parsed.error);
  return write("add_note", "add_workboard_note", { p_card: card, p_body: parsed.value }, "too_many_notes");
}

export async function deleteWorkboardNote(id: unknown): Promise<WorkboardResult> {
  const noteId = parseId(id);
  if (!noteId) return fail("gone");
  return write("delete_note", "delete_workboard_note", { p_id: noteId });
}

// ---------- Automatic cards (migration 0060) ----------

// The "Add things I do to my board" switch. When it is on, signing up for an event, joining a collab,
// watching a company and the like add a card (database triggers, see 0060). Only `true` or `false` is
// sent; anything else is refused before the database is asked.
export async function setWorkboardAutoAdd(on: unknown): Promise<WorkboardResult> {
  if (typeof on !== "boolean") return fail("gone");
  return write("auto_add", "set_workboard_auto_add", { p_on: on });
}
