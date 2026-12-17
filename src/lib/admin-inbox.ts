// A small shared pattern for admin "inbox" pages: a list of things people sent us (contact messages
// today; bug reports can reuse it), split into three states you move them through.
//
//   new      = nobody on the staff has looked at it yet
//   read     = a staff member has seen it
//   archived = dealt with: kept in the database but out of the way
//
// What is shared here is only the PLAIN pieces that every inbox page needs: the three states and their
// words, how many items a page shows, reading `?status=` / `?page=` safely out of the address, and
// building the address of a tab or page. Each inbox keeps its own table, database functions and Server
// Actions (they differ), so nothing here touches the database.
//
// Same style as moderation.ts / blocked-words.ts: no `server-only` or `@/` imports, so the pages, the
// Server Actions and the unit tests (admin-inbox.test.ts) all share ONE definition.

// The three states, in the order the tabs are drawn.
export const INBOX_STATUSES = ["new", "read", "archived"] as const;
export type InboxStatus = (typeof INBOX_STATUSES)[number];

// The words shown on the tabs (a state is never shown by colour alone).
export const INBOX_STATUS_LABELS: Record<InboxStatus, string> = {
  new: "New",
  read: "Read",
  archived: "Archived",
};

// Items per page. The database functions clamp their page size to 1-100, so this must stay in that range.
export const INBOX_PAGE_SIZE = 20;

export function isInboxStatus(value: unknown): value is InboxStatus {
  return typeof value === "string" && (INBOX_STATUSES as readonly string[]).includes(value);
}

// Reads `?status=` from the address. It is typed by anyone with the link, so anything that is not one of
// the three states (missing, a list, "ARCHIVED", "constructor"...) means the first tab, "new".
export function parseInboxStatus(raw: string | string[] | undefined): InboxStatus {
  return isInboxStatus(raw) ? raw : "new";
}

// The counts of each state, as returned by an inbox's "counts" database function.
export type InboxCounts = Record<InboxStatus, number>;

// "New (3)" / "Read (0)": the tab label with its count.
export function inboxTabLabel(status: InboxStatus, counts: InboxCounts): string {
  return `${INBOX_STATUS_LABELS[status]} (${counts[status]})`;
}

// The address of one tab/page of an inbox, with an optional message. Only non-default parts are written
// ("new" is the default tab and page 1 the default page, so neither appears), which keeps the usual
// address clean and makes links comparable. URLSearchParams escapes everything.
export function inboxHref(
  base: string,
  opts: { status?: InboxStatus; page?: number; error?: string; notice?: string } = {},
): string {
  const params = new URLSearchParams();
  if (opts.status && opts.status !== "new") params.set("status", opts.status);
  if (opts.page && opts.page > 1) params.set("page", String(opts.page));
  if (opts.error) params.set("error", opts.error);
  if (opts.notice) params.set("notice", opts.notice);
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}
