// Tests for src/lib/admin-inbox.ts: the small shared pieces of an admin "inbox" page. Run with `npm test`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { INBOX_PAGE_SIZE, INBOX_STATUSES, INBOX_STATUS_LABELS, inboxHref, inboxTabLabel, isInboxStatus, parseInboxStatus } from "./admin-inbox.ts";

describe("the states", () => {
  it("are new, read, archived, in the order of the tabs, each with a word", () => {
    assert.deepEqual([...INBOX_STATUSES], ["new", "read", "archived"]);
    assert.deepEqual(INBOX_STATUS_LABELS, { new: "New", read: "Read", archived: "Archived" });
  });

  it("the page size is pinned at 20 (the database functions clamp to 1-100)", () => {
    assert.equal(INBOX_PAGE_SIZE, 20);
  });

  it("isInboxStatus accepts exactly the three and nothing inherited", () => {
    for (const ok of INBOX_STATUSES) assert.equal(isInboxStatus(ok), true, ok);
    for (const bad of ["", "NEW", "unread", "constructor", "toString", "__proto__", null, undefined, 1, ["new"]]) {
      assert.equal(isInboxStatus(bad), false, String(bad));
    }
  });
});

describe("parseInboxStatus (the ?status= of the address)", () => {
  it("returns the state when it is one of the three", () => {
    assert.equal(parseInboxStatus("read"), "read");
    assert.equal(parseInboxStatus("archived"), "archived");
    assert.equal(parseInboxStatus("new"), "new");
  });

  it("falls back to the first tab, 'new', for anything else (the address is typed by anyone)", () => {
    for (const bad of [undefined, "", "READ", "all", "constructor", ["read"], ["read", "archived"]]) {
      assert.equal(parseInboxStatus(bad as string | string[] | undefined), "new", JSON.stringify(bad));
    }
  });
});

describe("inboxTabLabel", () => {
  it("puts the count in brackets after the word, one count per state", () => {
    const counts = { new: 3, read: 0, archived: 12 };
    assert.equal(inboxTabLabel("new", counts), "New (3)");
    assert.equal(inboxTabLabel("read", counts), "Read (0)");
    assert.equal(inboxTabLabel("archived", counts), "Archived (12)");
  });
});

describe("inboxHref", () => {
  const BASE = "/admin/contact";

  it("leaves out the defaults: the 'new' tab and page 1 give the bare address", () => {
    assert.equal(inboxHref(BASE), BASE);
    assert.equal(inboxHref(BASE, { status: "new", page: 1 }), BASE);
    assert.equal(inboxHref(BASE, { page: 0 }), BASE);
  });

  it("writes a non-default tab, a page above 1 (page 2 is the first one written), a notice and an error", () => {
    assert.equal(inboxHref(BASE, { status: "read" }), `${BASE}?status=read`);
    assert.equal(inboxHref(BASE, { status: "archived", page: 2 }), `${BASE}?status=archived&page=2`);
    assert.equal(inboxHref(BASE, { page: 2 }), `${BASE}?page=2`);
    assert.equal(inboxHref(BASE, { notice: "read" }), `${BASE}?notice=read`);
    assert.equal(inboxHref(BASE, { status: "read", error: "gone" }), `${BASE}?status=read&error=gone`);
  });

  it("escapes what it is given (a code can't add a second parameter)", () => {
    assert.equal(inboxHref(BASE, { error: "a&b=c" }), `${BASE}?error=a%26b%3Dc`);
  });

  it("works for another inbox's base address", () => {
    assert.equal(inboxHref("/admin/bugs", { status: "archived" }), "/admin/bugs?status=archived");
  });
});
