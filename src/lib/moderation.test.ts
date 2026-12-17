// Tests for src/lib/moderation.ts (the admin panel's pure rules). Run with `npm test`.
//
// Limits are written out as literals on purpose; the "matches the database" tests at the bottom
// read migration 0028 so a change on only one side fails.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ACCOUNT_POSTS_PER_PAGE,
  ADMIN_ERRORS,
  ADMIN_HOME,
  ADMIN_REPORTS,
  ADMIN_NOTICES,
  ADMIN_TABS,
  DISABLED_PER_PAGE,
  FLAG_ACTIONS,
  MAX_NOTE_LENGTH,
  QUEUE_PER_PAGE,
  RESOLVE_ACTIONS,
  adminAccountHref,
  adminErrorFromDb,
  adminErrorMessage,
  adminHref,
  adminNoticeMessage,
  adminUsersHref,
  isFlagAction,
  isResolveAction,
  parseAccountId,
  parseAdminSearch,
  parseAdminTab,
  parseDisableForm,
  parseFlagId,
  parseFlagResolveForm,
  parseResolveForm,
  postStateLabel,
} from "./moderation.ts";

const form = (values: Record<string, unknown>) => (name: string) => values[name] as FormDataEntryValue | null;
const ID = "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d";

describe("the limits (pinned with literals)", () => {
  it("notes are 1000 characters; pages are 10 / 20 / 20 (the database clamps to 50)", () => {
    assert.equal(MAX_NOTE_LENGTH, 1000);
    assert.equal(QUEUE_PER_PAGE, 10);
    assert.equal(DISABLED_PER_PAGE, 20);
    assert.equal(ACCOUNT_POSTS_PER_PAGE, 20);
  });
});

describe("parseResolveForm", () => {
  it("accepts a post id, an action and an optional note (trimmed)", () => {
    const r = parseResolveForm(form({ post_id: ID.toUpperCase(), action: "hide_post", note: "  clear spam  " }));
    assert.ok(r.ok);
    assert.deepEqual(r.value, { postId: ID, action: "hide_post", note: "clear spam" });
    const blank = parseResolveForm(form({ post_id: ID, action: "dismiss", note: "   " }));
    assert.ok(blank.ok);
    assert.equal(blank.value.note, null);
  });

  it("refuses a bad id first, then a bad action, then a long note", () => {
    assert.deepEqual(parseResolveForm(form({ post_id: "nope", action: "bogus" })), { ok: false, error: "gone" });
    assert.deepEqual(parseResolveForm(form({ post_id: ID, action: "bogus" })), { ok: false, error: "bad_action" });
    assert.deepEqual(parseResolveForm(form({ post_id: ID, action: "constructor" })), { ok: false, error: "bad_action" });
    assert.deepEqual(parseResolveForm(form({ post_id: ID, action: "dismiss", note: "n".repeat(1001) })), { ok: false, error: "note_too_long" });
  });

  it("note: exactly 1000 characters pass", () => {
    assert.ok(parseResolveForm(form({ post_id: ID, action: "dismiss", note: "n".repeat(1000) })).ok);
  });

  it("offers exactly two actions", () => {
    assert.deepEqual(Object.keys(RESOLVE_ACTIONS), ["dismiss", "hide_post"]);
    assert.equal(isResolveAction("dismiss"), true);
    for (const bad of ["", "toString", "delete", null, 1]) assert.equal(isResolveAction(bad), false, String(bad));
  });
});

describe("language flags (migration 0029)", () => {
  it("offers exactly two actions", () => {
    assert.deepEqual(Object.keys(FLAG_ACTIONS), ["dismiss", "handled"]);
    assert.equal(isFlagAction("handled"), true);
    for (const bad of ["", "hide_post", "toString", "constructor", null, 1]) assert.equal(isFlagAction(bad), false, String(bad));
  });

  it("a flag id is 1-16 digits with no leading zero", () => {
    for (const ok of ["1", "42", "9007199254740991", "1".repeat(16)]) assert.equal(parseFlagId(ok), ok, ok);
    for (const bad of ["", "0", "01", "-1", "1.5", "1e3", " 1", "1 ", "1".repeat(17), "abc", null, undefined, 5]) {
      assert.equal(parseFlagId(bad), null, String(bad));
    }
  });

  it("parseFlagResolveForm needs a flag id and an action; the note is optional and trimmed", () => {
    const ok = parseFlagResolveForm(form({ flag_id: "7", action: "handled", note: "  disabled him  " }));
    assert.ok(ok.ok);
    assert.deepEqual(ok.value, { flagId: "7", action: "handled", note: "disabled him" });
    const blank = parseFlagResolveForm(form({ flag_id: "7", action: "dismiss", note: "  " }));
    assert.ok(blank.ok);
    assert.equal(blank.value.note, null);
    assert.deepEqual(parseFlagResolveForm(form({ flag_id: "x", action: "dismiss" })), { ok: false, error: "gone" });
    assert.deepEqual(parseFlagResolveForm(form({ flag_id: "7", action: "hide_post" })), { ok: false, error: "bad_action" });
  });

  it("note: exactly 1000 characters pass, 1001 are refused", () => {
    assert.ok(parseFlagResolveForm(form({ flag_id: "7", action: "dismiss", note: "n".repeat(1000) })).ok);
    assert.deepEqual(parseFlagResolveForm(form({ flag_id: "7", action: "dismiss", note: "n".repeat(1001) })), { ok: false, error: "note_too_long" });
  });

  it("the panel front page is the dashboard and the queue lives under /admin/reports", () => {
    assert.equal(ADMIN_HOME, "/admin");
    assert.equal(ADMIN_REPORTS, "/admin/reports");
  });

  it("the flag notices exist, and the Language flags tab links back with tab=flags", () => {
    assert.equal(adminNoticeMessage("flag_dismissed"), ADMIN_NOTICES.flag_dismissed);
    assert.equal(adminNoticeMessage("flag_handled"), ADMIN_NOTICES.flag_handled);
    assert.equal(adminHref({ tab: "flags" }), "/admin/reports?tab=flags");
    assert.equal(parseAdminTab("flags"), "flags");
  });
});

describe("parseDisableForm", () => {
  it("needs an account id and a reason", () => {
    const ok = parseDisableForm(form({ account_id: ID, reason: "  harassing members  " }));
    assert.ok(ok.ok);
    assert.deepEqual(ok.value, { accountId: ID, reason: "harassing members" });
    assert.deepEqual(parseDisableForm(form({ account_id: "x", reason: "r" })), { ok: false, error: "gone" });
    assert.deepEqual(parseDisableForm(form({ account_id: ID, reason: "   " })), { ok: false, error: "reason_required" });
    assert.deepEqual(parseDisableForm(form({ account_id: ID })), { ok: false, error: "reason_required" });
  });

  it("reason: 1000 characters pass, 1001 are refused", () => {
    assert.ok(parseDisableForm(form({ account_id: ID, reason: "r".repeat(1000) })).ok);
    assert.deepEqual(parseDisableForm(form({ account_id: ID, reason: "r".repeat(1001) })), { ok: false, error: "note_too_long" });
  });

  it("parseAccountId returns a lower-cased uuid or null", () => {
    assert.equal(parseAccountId(form({ account_id: ID.toUpperCase() })), ID);
    assert.equal(parseAccountId(form({ account_id: "nope" })), null);
    assert.equal(parseAccountId(form({})), null);
  });
});

describe("messages", () => {
  it("look up only our own codes (not inherited names)", () => {
    assert.equal(adminErrorMessage("gone"), ADMIN_ERRORS.gone);
    assert.equal(adminNoticeMessage("hidden"), ADMIN_NOTICES.hidden);
    for (const bad of ["constructor", "toString", "__proto__", "", null, undefined, 4]) {
      assert.equal(adminErrorMessage(bad), null, `error ${String(bad)}`);
      assert.equal(adminNoticeMessage(bad), null, `notice ${String(bad)}`);
    }
  });

  it("no user-facing admin message says 'delete' (we archive and hide, we keep a copy)", () => {
    for (const [code, words] of [...Object.entries(ADMIN_ERRORS), ...Object.entries(ADMIN_NOTICES)]) {
      assert.doesNotMatch(words, /delet/i, code);
    }
  });

  it("every 'hidden' notice says a copy is kept", () => {
    for (const code of ["hidden", "hidden_emailed", "hidden_email_failed"] as const) {
      assert.match(ADMIN_NOTICES[code], /copy/i, code);
    }
  });

  it("the email notices say whether the email went out, and mention the test inbox when it did", () => {
    assert.match(ADMIN_NOTICES.hidden_emailed, /emailed/i);
    assert.match(ADMIN_NOTICES.disabled_emailed, /emailed/i);
    assert.match(ADMIN_NOTICES.hidden_emailed, /test inbox/i);
    assert.match(ADMIN_NOTICES.disabled_emailed, /test inbox/i);
    assert.match(ADMIN_NOTICES.hidden_email_failed, /could not be sent/i);
    assert.match(ADMIN_NOTICES.disabled_email_failed, /could not be sent/i);
    for (const code of ["hidden_email_failed", "disabled_email_failed"] as const) {
      assert.doesNotMatch(ADMIN_NOTICES[code], /was emailed|were emailed/i, code);
    }
  });

  it("maps database codes; 42501 means whatever the caller says it means", () => {
    assert.equal(adminErrorFromDb("P0002"), "gone");
    assert.equal(adminErrorFromDb("22P02"), "gone");
    assert.equal(adminErrorFromDb("22023"), "bad_action");
    assert.equal(adminErrorFromDb("23514"), "note_too_long");
    assert.equal(adminErrorFromDb("42501"), "not_allowed");
    assert.equal(adminErrorFromDb("42501", "protected"), "protected");
    for (const code of [undefined, "", "XX000", "23505"]) assert.equal(adminErrorFromDb(code), "failed", String(code));
  });
});

describe("addresses", () => {
  it("the panel home hides defaults (open tab, page 1)", () => {
    assert.equal(adminHref(), "/admin/reports");
    assert.equal(adminHref({ tab: "open", page: 1 }), "/admin/reports");
    assert.equal(adminHref({ tab: "resolved" }), "/admin/reports?tab=resolved");
    assert.equal(adminHref({ tab: "disabled", page: 3 }), "/admin/reports?tab=disabled&page=3");
    assert.equal(adminHref({ error: "gone" }), "/admin/reports?error=gone");
    assert.equal(adminHref({ page: 2, notice: "dismissed" }), "/admin/reports?page=2&notice=dismissed");
  });

  it("account and search addresses", () => {
    assert.equal(adminUsersHref(), "/admin/users");
    assert.equal(adminUsersHref("a b&c"), "/admin/users?q=a+b%26c");
    assert.equal(adminAccountHref(ID), `/admin/users/${ID}`);
    assert.equal(adminAccountHref(ID, { page: 2, notice: "enabled" }), `/admin/users/${ID}?page=2&notice=enabled`);
    assert.equal(adminAccountHref(ID, { error: "protected" }), `/admin/users/${ID}?error=protected`);
  });

  it("parseAdminTab falls back to the open reports", () => {
    assert.deepEqual(Object.keys(ADMIN_TABS), ["open", "flags", "resolved", "disabled"]);
    assert.equal(parseAdminTab("resolved"), "resolved");
    for (const bad of ["", "constructor", "toString", null, undefined, 5]) assert.equal(parseAdminTab(bad), "open", String(bad));
  });

  it("parseAdminSearch trims, folds spaces and cuts at 80 characters", () => {
    assert.equal(parseAdminSearch("  ada   lovelace "), "ada lovelace");
    assert.equal(parseAdminSearch("x".repeat(80)).length, 80);
    assert.equal(parseAdminSearch("x".repeat(81)).length, 80);
    assert.equal(parseAdminSearch(undefined), "");
    assert.equal(parseAdminSearch(["a"]), "");
  });
});

describe("postStateLabel", () => {
  it("says who hid a post, or that it is visible", () => {
    assert.equal(postStateLabel(null), "Visible");
    assert.equal(postStateLabel("archived_by_author"), "Archived by the author");
    assert.equal(postStateLabel("removed_by_moderator"), "Removed by an admin");
    assert.equal(postStateLabel("something_new"), "Hidden");
  });
});

describe("matches the database (migration 0028)", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0028_admin_panel_reports.sql", import.meta.url), "utf8");
  const board = readFileSync(new URL("../../supabase/migrations/0027_happy_hour_board.sql", import.meta.url), "utf8");

  it("the note and reason limits are 1000 in the table CHECKs and in the functions", () => {
    assert.match(sql, new RegExp(`resolution_note text check \\(char_length\\(resolution_note\\) between 1 and ${MAX_NOTE_LENGTH}\\)`));
    assert.match(sql, new RegExp(`reason text not null check \\(char_length\\(reason\\) between 1 and ${MAX_NOTE_LENGTH}\\)`));
    assert.match(sql, new RegExp(`char_length\\(v_reason\\) not between 1 and ${MAX_NOTE_LENGTH}`));
  });

  it("the page-size clamps are 50, above every page size here", () => {
    assert.equal(sql.match(/least\(coalesce\(p_limit, \d+\), 50\)/g)?.length, 3);
  });

  it("both new tables have RLS on and no grants for users", () => {
    for (const table of ["board_post_reports", "account_disables"]) {
      assert.match(sql, new RegExp(`alter table ${table} enable row level security`), table);
    }
    assert.match(sql, /revoke all on board_post_reports, account_disables from anon, authenticated/);
    assert.doesNotMatch(sql, /grant (select|insert|update|delete|all)[^;]* on (table )?(board_post_reports|account_disables)/i);
  });

  it("the hide action uses a reason the board's CHECK already allows", () => {
    assert.match(board, /hidden_reason in \('archived_by_author', 'removed_by_moderator'\)/);
    assert.match(sql, /'removed_by_moderator'/);
  });

  it("every admin function is granted to authenticated only, and the helper is closed", () => {
    const grant = sql.match(/grant execute on function([\s\S]*?)to authenticated;/);
    assert.ok(grant, "a grant block exists");
    const names = [...grant[1].matchAll(/^\s*([a-z_]+)\(/gm)].map((m) => m[1]).sort();
    assert.deepEqual(names, [
      "admin_disable_account", "admin_enable_account", "admin_get_account", "admin_get_account_posts",
      "admin_get_disabled_accounts", "admin_get_report_queue", "admin_resolve_post_reports",
      "admin_search_accounts", "am_i_site_admin", "report_board_post",
    ]);
    assert.match(sql, /revoke execute on function assert_site_admin\(\) from public, anon, authenticated;/);
    assert.doesNotMatch(grant[1], /assert_site_admin/);
  });

  it("changing functions start with assert_site_admin; reading ones check is_site_admin()", () => {
    for (const fn of ["admin_resolve_post_reports", "admin_disable_account", "admin_enable_account"]) {
      const body = sql.slice(sql.indexOf(`create function ${fn}(`));
      assert.match(body.slice(0, body.indexOf("$$;")), /v_admin uuid := assert_site_admin\(\)/, fn);
    }
    for (const fn of ["admin_get_report_queue", "admin_get_account", "admin_get_account_posts", "admin_search_accounts", "admin_get_disabled_accounts"]) {
      const body = sql.slice(sql.indexOf(`create function ${fn}(`));
      assert.match(body.slice(0, body.indexOf("$$;") > 0 ? body.indexOf("\n$$\n") : undefined), /is_site_admin\(\)/, fn);
    }
  });

  it("the admin account function exposes no email, and every function pins its search_path", () => {
    const body = sql.slice(sql.indexOf("create function admin_get_account("), sql.indexOf("create function admin_get_account_posts("));
    assert.doesNotMatch(body, /email/i);
    assert.doesNotMatch(body, /auth\.users/i);
    const creates = sql.match(/create (or replace )?function /g)?.length ?? 0;
    assert.equal(sql.match(/set search_path = public/g)?.length, creates);
  });

  it("a disabled account is refused by the same check as a banned one (NL001)", () => {
    const body = sql.slice(sql.indexOf("create or replace function assert_can_take_part"));
    assert.match(body, /account_disables d where d\.account_id = p_account and d\.enabled_at is null/);
    assert.match(body, /errcode = 'NL001'/);
  });
});
