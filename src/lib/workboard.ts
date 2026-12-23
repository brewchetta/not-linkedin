// Shared rules for "My board", the private Trello-style work board on every account's own profile
// (migration 0059; cards the site adds itself: 0060). The owner has columns, cards in those columns, and a log of notes on each card.
//
// Why a separate file with no `@/` or `server-only` imports? The Server Actions (validation), the
// client board (optimistic moves, labels) and the tests all need the SAME rules, and plain TypeScript
// can be unit-tested with `npm test` (workboard.test.ts, which also reads migration 0059 to check that
// the limits below equal the database's own).
//
// The database is the real gatekeeper: only the owner can read or change a board, and its CHECKs and
// caps refuse anything this file would refuse. This file gives friendly early answers and fixed messages.
import { cleanLine, cleanParagraphs } from "./clean-text.ts";

// ---------- Limits (each equals a number in migration 0059) ----------
export const MAX_COLUMN_TITLE = 40; // workboard_columns.title check
export const MAX_CARD_TITLE = 120; // workboard_cards.title check
export const MAX_CARD_DESCRIPTION = 2000; // workboard_cards.description check
export const MAX_NOTE = 1000; // workboard_notes.body check
export const MAX_LINK = 500; // workboard_cards.link check
export const MAX_COLUMNS = 12; // workboard_add_column_as refuses the 13th
export const MAX_CARDS = 300; // workboard_add_card_as refuses the 301st (per account, not per column)
export const MAX_NOTES_PER_CARD = 50; // workboard_add_note_as refuses the 51st
// The due date CHECK's range. Wide on purpose: it only stops nonsense like year 0001 or 9999.
export const MIN_DUE_DATE = "2000-01-01";
export const MAX_DUE_DATE = "2100-12-31";

// The columns a new board starts with (workboard_setup_as inserts the same list, in this order).
export const DEFAULT_COLUMNS = ["To do", "In progress", "Waiting", "Done"] as const;

// Priorities, lowest first. The label is always shown as a word, so colour is never the only signal.
export const PRIORITIES = ["low", "medium", "high"] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABELS: Record<Priority, string> = { low: "Low", medium: "Medium", high: "High" };
export function isPriority(value: unknown): value is Priority {
  return typeof value === "string" && (PRIORITIES as readonly string[]).includes(value);
}

// ---------- The board as the page holds it ----------
export type WorkboardCard = {
  id: string;
  columnId: string;
  title: string;
  description: string;
  priority: Priority;
  dueDate: string | null; // YYYY-MM-DD
  link: string | null; // a checked https address
  noteCount: number;
  // Set on a card the site added for the owner (migration 0060), null on one they made by hand.
  source: WorkboardSource | null;
};
export type WorkboardColumn = { id: string; title: string; cards: WorkboardCard[] };
// Columns left to right, and cards in each column top to bottom (the database's `position` order).
export type Workboard = { columns: WorkboardColumn[] };

// ---------- Fixed error codes (an action returns one; the page looks the message up) ----------
export const WORKBOARD_ERRORS = {
  column_title: `Give the column a name of 1 to ${MAX_COLUMN_TITLE} characters.`,
  card_title: `Give the card a title of 1 to ${MAX_CARD_TITLE} characters.`,
  description_long: `The description can be at most ${MAX_CARD_DESCRIPTION.toLocaleString("en-US")} characters.`,
  priority: "Choose Low, Medium or High priority.",
  due_date: "Choose a real due date, or leave it empty.",
  link: `The link must be a full https:// address of at most ${MAX_LINK} characters, or left empty.`,
  note_empty: "Write something before adding a note.",
  note_long: `A note can be at most ${MAX_NOTE.toLocaleString("en-US")} characters.`,
  too_many_columns: `A board can have at most ${MAX_COLUMNS} columns.`,
  too_many_cards: `A board can have at most ${MAX_CARDS} cards. Delete some finished ones first.`,
  too_many_notes: `A card can have at most ${MAX_NOTES_PER_CARD} notes.`,
  not_set_up: "Set up your board first.",
  gone: "That column, card or note is no longer on your board. The page has been refreshed.",
  rate_limited: "Too many changes just now. Please wait a little and try again.",
  not_allowed: "Please sign in again to change your board.",
  failed: "Sorry, something went wrong. Please try again.",
} as const;
export type WorkboardErrorCode = keyof typeof WORKBOARD_ERRORS;

// Looks a code up. `Object.hasOwn` keeps "constructor" or "__proto__" from passing as a code.
export function workboardError(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(WORKBOARD_ERRORS, code)
    ? WORKBOARD_ERRORS[code as WorkboardErrorCode]
    : null;
}

// Turns a database error code from the 0059 functions into one of ours. A cap (54000) means a different
// thing for each kind of write, so the caller says which cap it would be.
export function workboardErrorFromDb(
  dbCode: string | undefined,
  capError: "too_many_columns" | "too_many_cards" | "too_many_notes" | "failed" = "failed",
): WorkboardErrorCode {
  switch (dbCode) {
    case "42501":
      return "not_allowed";
    case "54000":
      return capError;
    case "22P02": // an id that isn't a uuid (our own check runs first, so this is a backstop)
      return "gone";
    default:
      // 23514 (a CHECK) can't happen after our own parsing; if it does, it is a bug, not the user's fault.
      return "failed";
  }
}

// ---------- Parsing what the browser sent ----------
export type Parsed<T> = { ok: true; value: T } | { ok: false; error: WorkboardErrorCode };

// Characters, counted the way Postgres `char_length` counts them (code points, so an emoji is one).
const length = (s: string) => Array.from(s).length;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// An id from the browser: a uuid, or null for anything else (the action then answers "gone").
export function parseId(value: unknown): string | null {
  return typeof value === "string" && UUID.test(value) ? value.toLowerCase() : null;
}

// A drop position: a whole number 0-999 (the database clamps it to the end of the list anyway).
export function parseIndex(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 999 ? value : null;
}

export function parseColumnTitle(value: unknown): Parsed<string> {
  const title = cleanLine(value);
  return title && length(title) <= MAX_COLUMN_TITLE ? { ok: true, value: title } : { ok: false, error: "column_title" };
}

export function parseNote(value: unknown): Parsed<string> {
  const body = cleanParagraphs(value);
  if (!body) return { ok: false, error: "note_empty" };
  return length(body) <= MAX_NOTE ? { ok: true, value: body } : { ok: false, error: "note_long" };
}

// A due date from an <input type="date">: empty means "none"; otherwise a REAL calendar day (so
// 2025-02-30 is refused) inside the database's range. The answer is the same YYYY-MM-DD text.
export function parseDueDate(value: unknown): Parsed<string | null> {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return { ok: true, value: null };
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return { ok: false, error: "due_date" };
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  // Date.UTC rolls an impossible day into a neighbouring month (2025-02-30 becomes March 2, day 00 the
  // last day of January), so a day is real exactly when its month comes back unchanged. Month 13 rolls
  // into the next year, which also changes the month (to January). The year needs no check of its own:
  // the range check below refuses any year Date.UTC would reinterpret.
  const real = new Date(Date.UTC(y, m - 1, d)).getUTCMonth() === m - 1;
  // YYYY-MM-DD text sorts in date order, so plain string comparison checks the range.
  return real && text >= MIN_DUE_DATE && text <= MAX_DUE_DATE ? { ok: true, value: text } : { ok: false, error: "due_date" };
}

// A link: empty means "none". "example.com/jobs" is read as "https://example.com/jobs" for convenience,
// but any OTHER scheme (http:, javascript:, data:, mailto:) is refused: the card shows it as a clickable
// link, so it must be a plain https web address. A user-info part ("https://bank.example@evil.example")
// is refused because it makes a link look like a different site. The stored text is the URL parser's own
// normal form (spaces become %20, the host is lower case), which also satisfies the database CHECK.
export function parseLink(value: unknown): Parsed<string | null> {
  const text = cleanLine(value);
  if (!text) return { ok: true, value: null };
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return { ok: false, error: "link" };
  }
  const ok =
    url.protocol === "https:" &&
    url.hostname.includes(".") &&
    !url.username &&
    !url.password &&
    length(url.href) <= MAX_LINK;
  return ok ? { ok: true, value: url.href } : { ok: false, error: "link" };
}

export type CardFields = {
  title: string;
  description: string;
  priority: Priority;
  dueDate: string | null;
  link: string | null;
};

// The card editor's fields. `get` reads one field (FormData.get, or a stub in the tests).
export function parseCardForm(get: (name: string) => unknown): Parsed<CardFields> {
  const title = cleanLine(get("title"));
  if (!title || length(title) > MAX_CARD_TITLE) return { ok: false, error: "card_title" };
  const description = cleanParagraphs(get("description"));
  if (length(description) > MAX_CARD_DESCRIPTION) return { ok: false, error: "description_long" };
  const priority = get("priority");
  if (!isPriority(priority)) return { ok: false, error: "priority" };
  const due = parseDueDate(get("due_date"));
  if (!due.ok) return due;
  const link = parseLink(get("link"));
  if (!link.ok) return link;
  return { ok: true, value: { title, description, priority, dueDate: due.value, link: link.value } };
}

// ---------- Moving things (the same result the database's renumbering gives) ----------
// The board updates at once when you drop a card, before the server answers ("optimistic"), and these
// pure functions compute that new board. They match workboard_move_card_as / workboard_move_column_as:
// take the item out, then put it at `index` among the OTHERS, where an index past the end means "last".
// If the server refuses, the page throws this board away and reloads the real one.

export function moveCard(board: Workboard, cardId: string, toColumnId: string, index: number): Workboard {
  const card = board.columns.flatMap((c) => c.cards).find((c) => c.id === cardId);
  if (!card || !board.columns.some((c) => c.id === toColumnId)) return board;
  const moved = { ...card, columnId: toColumnId };
  return {
    columns: board.columns.map((column) => {
      const others = column.cards.filter((c) => c.id !== cardId);
      if (column.id !== toColumnId) {
        return others.length === column.cards.length ? column : { ...column, cards: others };
      }
      const at = Math.max(0, Math.min(index, others.length));
      return { ...column, cards: [...others.slice(0, at), moved, ...others.slice(at)] };
    }),
  };
}

export function moveColumn(board: Workboard, columnId: string, index: number): Workboard {
  const column = board.columns.find((c) => c.id === columnId);
  if (!column) return board;
  const others = board.columns.filter((c) => c.id !== columnId);
  const at = Math.max(0, Math.min(index, others.length));
  return { columns: [...others.slice(0, at), column, ...others.slice(at)] };
}

// Where is a card now? Its column and its index in that column, or null if it isn't on the board.
export function findCard(board: Workboard, cardId: string): { columnId: string; index: number } | null {
  for (const column of board.columns) {
    const index = column.cards.findIndex((c) => c.id === cardId);
    if (index !== -1) return { columnId: column.id, index };
  }
  return null;
}

// ---------- Cards the site adds (migration 0060) ----------
// When the owner does something elsewhere (signs up for an event, watches a company...), a database
// trigger adds a card to the top of their first column and marks it with a `source_kind`. The list
// equals the CHECK in 0060 (drift test). `from` is the small tag on the card; `open` names its link.
export const SOURCE_KINDS = [
  "event_attend",
  "event_host",
  "collab",
  "collab_meeting",
  "watch",
  "application",
  "same_day_shift",
  "same_day_job",
  "barter",
  "shortlist",
] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
export const SOURCE_LABELS: Record<SourceKind, { from: string; open: string }> = {
  event_attend: { from: "From the calendar", open: "Open event" },
  event_host: { from: "From the calendar", open: "Open event" },
  collab: { from: "From collabs", open: "Open collab" },
  collab_meeting: { from: "From collabs", open: "Open collab" },
  watch: { from: "From your watchlist", open: "Open company" },
  application: { from: "From jobs", open: "Open job" },
  same_day_shift: { from: "From same-day jobs", open: "Open same-day jobs" },
  same_day_job: { from: "From same-day jobs", open: "Open job" },
  barter: { from: "From Barter", open: "Open Barter" },
  shortlist: { from: "From your shortlist", open: "Open shortlist" },
};
export function isSourceKind(value: unknown): value is SourceKind {
  return typeof value === "string" && (SOURCE_KINDS as readonly string[]).includes(value);
}

// The "Open ..." link is worked out by the database when the board is read (get_my_workboard_links), so
// it follows a renamed handle and disappears when the event is archived or the job is gone. It is drawn
// as an <a href>, so it is re-checked against this short ALLOWLIST of the site's own pages: a path that
// starts with one slash (never "//host", which would leave the site), with ids that are uuids and a
// handle that matches the accounts.handle CHECK. Anything else is dropped, and the card shows no link.
const PATH_UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const SOURCE_PATH = new RegExp(
  `^/(?:happy-hour/(?:t|collab)/${PATH_UUID}|happy-hour/barter|p/[a-z0-9][a-z0-9-]{1,38}|jobs/${PATH_UUID}|same-day(?:/${PATH_UUID})?|shortlist)$`,
);
export function isSourcePath(value: unknown): value is string {
  return typeof value === "string" && SOURCE_PATH.test(value);
}
export type WorkboardSource = { kind: SourceKind; path: string | null };

// ---------- Reading rows from the database ----------
// The loader (workboard-data.ts) reads the owner's rows with their own session; row level security means
// they can only ever be the owner's. They are still re-checked here, like every row this app draws: a
// malformed row is dropped rather than drawn, and the page gets a clean, typed board in display order.

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const order = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER);

// PostgREST answers an embedded count (`workboard_notes(count)`) as `[{ count: n }]`.
function embeddedCount(value: unknown): number {
  const first = Array.isArray(value) ? record(value[0]) : null;
  const n = first?.count;
  return typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : 0;
}

// Columns rows: id, title, position. Card rows: id, column_id, title, description, priority, due_date,
// link, source_kind, position, workboard_notes (the embedded note count). Link rows (optional): card_id,
// path, from get_my_workboard_links. A card whose column is missing is dropped.
export function workboardFromRows(columnRows: unknown, cardRows: unknown, linkRows: unknown = []): Workboard {
  const columns = (Array.isArray(columnRows) ? columnRows : [])
    .map(record)
    .filter((r): r is Record<string, unknown> => !!r && !!parseId(r.id) && !!text(r.title))
    .sort((a, b) => order(a.position) - order(b.position))
    .map((r) => ({ id: parseId(r.id) as string, title: text(r.title) as string, cards: [] as WorkboardCard[] }));
  const byId = new Map(columns.map((c) => [c.id, c]));
  const paths = new Map<string, string>();
  for (const r of (Array.isArray(linkRows) ? linkRows : []).map(record)) {
    const cardId = parseId(r?.card_id);
    if (cardId && isSourcePath(r?.path)) paths.set(cardId, r.path as string);
  }
  const cards = (Array.isArray(cardRows) ? cardRows : [])
    .map(record)
    .filter((r): r is Record<string, unknown> => !!r && !!parseId(r.id) && !!text(r.title) && byId.has(parseId(r.column_id) ?? ""))
    .sort((a, b) => order(a.position) - order(b.position));
  for (const r of cards) {
    const columnId = parseId(r.column_id) as string;
    const due = parseDueDate(r.due_date);
    const link = parseLink(r.link);
    const id = parseId(r.id) as string;
    byId.get(columnId)!.cards.push({
      id,
      columnId,
      title: text(r.title) as string,
      description: text(r.description) ?? "",
      priority: isPriority(r.priority) ? r.priority : "medium",
      dueDate: due.ok ? due.value : null,
      // A link is drawn as a clickable <a>, so it is re-checked as strictly as on the way in (https only).
      link: link.ok ? link.value : null,
      noteCount: embeddedCount(r.workboard_notes),
      // An unknown kind (a newer database than this code) is drawn as an ordinary card.
      source: isSourceKind(r.source_kind) ? { kind: r.source_kind, path: paths.get(id) ?? null } : null,
    });
  }
  return { columns };
}

export type WorkboardNote = { id: string; body: string; createdAt: string };

// Note rows: id, body, created_at. Newest first, the way the card editor lists them.
export function notesFromRows(rows: unknown): WorkboardNote[] {
  return (Array.isArray(rows) ? rows : [])
    .map(record)
    .filter((r): r is Record<string, unknown> => !!r && !!parseId(r.id) && !!text(r.body) && !!text(r.created_at))
    .map((r) => ({ id: parseId(r.id) as string, body: text(r.body) as string, createdAt: text(r.created_at) as string }))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

// ---------- Drag and drop ----------
// Where does a dropped card go? `over` is what it was dropped on: another card (it takes that card's place,
// pushing it down, the way a sortable list behaves) or a column's empty space (it goes to the bottom).
// The answer's `index` is among the OTHER cards of that column, exactly what moveCard and the database
// expect. Null means "nothing to do": dropped on itself, on something unknown, or right where it already is.
export type DropOver = { kind: "card"; id: string } | { kind: "column"; id: string };
export function dropTarget(board: Workboard, cardId: string, over: DropOver): { columnId: string; index: number } | null {
  const from = findCard(board, cardId);
  if (!from) return null;
  let target: { columnId: string; index: number } | null = null;
  if (over.kind === "column") {
    const column = board.columns.find((c) => c.id === over.id);
    if (column) target = { columnId: column.id, index: column.cards.filter((c) => c.id !== cardId).length };
  } else if (over.id !== cardId) {
    target = findCard(board, over.id);
  }
  if (!target || (target.columnId === from.columnId && target.index === from.index)) return null;
  return target;
}

// ---------- Showing a due date ----------
// "Jan 15, 2027" from "2027-01-15". Built from the text itself, NOT through `Date` and the viewer's time
// zone: a date-only value has no time zone, and `new Date("2027-01-15")` is midnight UTC, which is still
// January 14 in New York. Doing it by hand also gives the server and the browser the same text, so the
// page never shows a hydration mismatch.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function formatDueDate(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const month = match ? MONTHS[Number(match[2]) - 1] : undefined;
  return match && month ? `${month} ${Number(match[3])}, ${match[1]}` : date;
}
