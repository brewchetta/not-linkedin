// Tests for src/lib/contact.ts: the rules for the "Contact us" form and the admin tab that shows its messages.
// Run with `npm test`.
//
// The limits and lists must agree with migration 0046 (the `contact_messages` table's CHECKs and the admin
// functions); the drift tests read that file as text.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ADMIN_CONTACT_HREF,
  CONTACT_ACTIONS,
  CONTACT_ADMIN_ERRORS,
  CONTACT_ADMIN_NOTICES,
  CONTACT_ANCHOR,
  CONTACT_ERRORS,
  CONTACT_NOTICES,
  CONTACT_TOPICS,
  HONEYPOT_FIELD,
  MAX_EMAIL_LENGTH,
  MAX_MESSAGE_LENGTH,
  MAX_NAME_LENGTH,
  contactAdminErrorFromDb,
  contactAdminErrorMessage,
  contactAdminNoticeMessage,
  contactErrorMessage,
  contactHref,
  contactNoticeMessage,
  contactTopicLabel,
  honeypotFilled,
  isContactAction,
  isContactTopic,
  parseContactForm,
  parseContactUpdateForm,
  type ContactErrorCode,
} from "./contact.ts";

const readProjectFile = (relativePath: string) => readFileSync(new URL(`../../${relativePath}`, import.meta.url), "utf8");

// A form as a getter over a plain object (what the parser takes), with a valid default to tweak per test.
const good = { name: "Ada Lovelace", email: "ada@example.com", topic: "question", message: "How do I change my skills?" };
const form = (fields: Record<string, unknown>) => (name: string) => (Object.hasOwn(fields, name) ? (fields[name] as FormDataEntryValue) : null);

// The error code a rejected form gives, failing with a readable message if it was accepted.
function errorOf(fields: Record<string, unknown>): ContactErrorCode {
  const result = parseContactForm(form({ ...good, ...fields }));
  assert.equal(result.ok, false, `expected a rejection for ${JSON.stringify(fields).slice(0, 80)}`);
  return (result as { ok: false; error: ContactErrorCode }).error;
}

describe("the limits", () => {
  it("are pinned: name 100, email 254, message 3000 characters", () => {
    assert.equal(MAX_NAME_LENGTH, 100);
    assert.equal(MAX_EMAIL_LENGTH, 254);
    assert.equal(MAX_MESSAGE_LENGTH, 3000);
  });

  it("match the CHECK constraints in migration 0046", () => {
    const sql = readProjectFile("supabase/migrations/0046_contact_messages.sql");
    assert.match(sql, new RegExp(`char_length\\(name\\) between 1 and ${MAX_NAME_LENGTH}`));
    assert.match(sql, new RegExp(`char_length\\(email\\) between 3 and ${MAX_EMAIL_LENGTH}`));
    assert.match(sql, new RegExp(`char_length\\(message\\) between 1 and ${MAX_MESSAGE_LENGTH}`));
  });

  it("the topics and the three states match the CHECKs in migration 0046", () => {
    const sql = readProjectFile("supabase/migrations/0046_contact_messages.sql");
    const topics = sql.match(/topic in \(([^)]*)\)/);
    assert.ok(topics, "the topic CHECK");
    assert.deepEqual(
      [...topics[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort(),
      Object.keys(CONTACT_TOPICS).sort(),
    );
    // Three states in the table, and the same three in both admin functions that name them.
    const states = sql.match(/status in \('new', 'read', 'archived'\)/g) ?? [];
    assert.ok(states.length >= 1, "the status CHECK");
    assert.deepEqual([...CONTACT_ACTIONS].sort(), ["archived", "new", "read"]);
  });
});

describe("migration 0046: who can read and write", () => {
  const sql = readProjectFile("supabase/migrations/0046_contact_messages.sql");

  it("the table has RLS on and no privilege for anon or signed-in users", () => {
    assert.match(sql, /alter table contact_messages enable row level security;/);
    assert.match(sql, /revoke all on contact_messages from anon, authenticated;/);
    // No policy at all, and no grant on the TABLE to anyone.
    assert.doesNotMatch(sql, /create policy/i);
    assert.doesNotMatch(sql, /grant [^;]* on contact_messages/i);
  });

  it("every admin function is security definer, pins search_path, checks staff inside Postgres and is closed to anon", () => {
    const functions = [...sql.matchAll(/create function (admin_\w+)\(/g)].map((m) => m[1]);
    assert.deepEqual(functions.sort(), ["admin_get_contact_counts", "admin_get_contact_messages", "admin_set_contact_status"]);
    for (const name of functions) {
      const start = sql.indexOf(`create function ${name}(`);
      const body = sql.slice(start, sql.indexOf("$$;", sql.indexOf("$$", start + 40) + 2) + 3);
      assert.match(body, /security definer set search_path = public/, `${name} must pin search_path`);
      assert.match(body, /is_site_admin\(\)|assert_site_admin\(\)/, `${name} must check the staff list`);
      assert.match(sql, new RegExp(`revoke execute on function ${name}\\([^)]*\\) from public, anon;`), `${name} closed to anon`);
      assert.match(sql, new RegExp(`grant execute on function ${name}\\([^)]*\\) to authenticated;`), `${name} granted to authenticated`);
    }
    assert.doesNotMatch(sql, /grant[^;]*\bto anon\b/i);
  });

  it("never selects every column (an explicit column list keeps future columns private by default)", () => {
    // Look at the code only: the comments in the file mention "select *" on purpose.
    const code = sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
    assert.doesNotMatch(code, /select \*/i);
    assert.doesNotMatch(code, /\bm\.\*/);
  });
});

describe("the topics", () => {
  it("are exactly four, with the words people read", () => {
    assert.deepEqual(CONTACT_TOPICS, { question: "A question", feedback: "Feedback", account_help: "Account help", other: "Something else" });
  });

  it("accept the four keys and nothing inherited", () => {
    for (const key of Object.keys(CONTACT_TOPICS)) assert.equal(isContactTopic(key), true, key);
    for (const bad of ["constructor", "toString", "__proto__", "hasOwnProperty", "Question", "", " question", 5, null, undefined]) {
      assert.equal(isContactTopic(bad), false, String(bad));
    }
  });

  it("contactTopicLabel gives the label, or the raw word for an unknown stored topic", () => {
    assert.equal(contactTopicLabel("feedback"), "Feedback");
    assert.equal(contactTopicLabel("legacy_topic"), "legacy_topic");
    assert.equal(contactTopicLabel("constructor"), "constructor"); // not Object.prototype.constructor
  });
});

describe("parseContactForm: a good form", () => {
  it("returns the cleaned values with the email lower-cased", () => {
    const result = parseContactForm(form({ ...good, email: "  Ada@Example.COM " }));
    assert.deepEqual(result, { ok: true, value: { name: "Ada Lovelace", email: "ada@example.com", topic: "question", message: "How do I change my skills?" } });
  });

  it("makes a blank name null (the name is optional)", () => {
    for (const blank of ["", "   ", undefined, null]) {
      const result = parseContactForm(form({ ...good, name: blank }));
      assert.ok(result.ok, "a form without a name is valid");
      assert.equal(result.value.name, null, `name ${JSON.stringify(blank)}`);
    }
  });

  it("cleans the name like one line: spaces collapsed, control and direction-override characters removed", () => {
    const result = parseContactForm(form({ ...good, name: "  Ada‮   Love\u0000lace\n" }));
    assert.ok(result.ok);
    assert.equal(result.value.name, "Ada Lovelace");
  });

  it("keeps the line breaks of the message, cleans each line, and shrinks long runs of blank lines", () => {
    const result = parseContactForm(form({ ...good, message: "  Hello,\r\n\r\n\r\n\r\n  I   need\thelp\u0000.  \n\nThanks  " }));
    assert.ok(result.ok);
    // CRLF counts once; 3+ line breaks shrink to one blank line; spaces collapse; the control character goes.
    assert.equal(result.value.message, "Hello,\n\nI need help.\n\nThanks");
  });

  it("does not turn anything in the message into markup or a link: it stays plain text", () => {
    const text = "<script>alert(1)</script> [click](http://evil.example) https://evil.example";
    const result = parseContactForm(form({ ...good, message: text }));
    assert.ok(result.ok);
    assert.equal(result.value.message, text, "stored exactly as typed; the admin page escapes it when drawing");
  });
});

describe("parseContactForm: the first problem, in page order, each with its own code", () => {
  it("name: 100 characters pass, 101 are refused (not cut)", () => {
    assert.equal(parseContactForm(form({ ...good, name: "a".repeat(100) })).ok, true);
    assert.equal(errorOf({ name: "a".repeat(101) }), "name_long");
  });

  it("name: counts whole characters, so 100 emoji pass and 101 are refused", () => {
    assert.equal(parseContactForm(form({ ...good, name: "😀".repeat(100) })).ok, true);
    assert.equal(errorOf({ name: "😀".repeat(101) }), "name_long");
  });

  it("email: missing, blank or not text", () => {
    for (const blank of [undefined, null, "", "   ", 42]) assert.equal(errorOf({ email: blank }), "email_missing", JSON.stringify(blank));
  });

  it("email: exactly 254 characters pass, 255 are refused as too long", () => {
    const at254 = "a".repeat(254 - "@example.com".length) + "@example.com";
    const at255 = "a".repeat(255 - "@example.com".length) + "@example.com";
    assert.equal(at254.length, 254);
    assert.equal(parseContactForm(form({ ...good, email: at254 })).ok, true);
    assert.equal(errorOf({ email: at255 }), "email_long");
  });

  it("email: things that are not an address are refused as invalid", () => {
    for (const bad of ["ada", "ada@", "@example.com", "ada@example", "a da@example.com", "ada@exa mple.com", "ada,bob@example.com", "<ada@example.com>", "ada@example..com"]) {
      assert.equal(errorOf({ email: bad }), "email_invalid", bad);
    }
  });

  it("topic: missing or not one of the four is refused", () => {
    for (const bad of [undefined, "", "other ", "OTHER", "constructor", "complaint", "__proto__"]) {
      // "other " (trailing space) is trimmed by the cleaning, so it is the valid "other": skip it.
      if (bad === "other ") continue;
      assert.equal(errorOf({ topic: bad }), "topic_invalid", String(bad));
    }
    assert.equal(parseContactForm(form({ ...good, topic: "other " })).ok, true); // trimmed first
  });

  it("message: missing, blank or only whitespace/control characters", () => {
    for (const blank of [undefined, null, "", "  \n\n  \t ", "\u0000\u0007", 7]) assert.equal(errorOf({ message: blank }), "message_missing", JSON.stringify(blank));
  });

  it("message: 3000 characters pass, 3001 are refused (not cut)", () => {
    assert.equal(parseContactForm(form({ ...good, message: "a".repeat(3000) })).ok, true);
    assert.equal(errorOf({ message: "a".repeat(3001) }), "message_long");
  });

  it("message: the limit is checked AFTER cleaning (blank lines that shrink don't count against it)", () => {
    // 2999 letters + 40 line breaks in a row = 3039 raw characters; cleaned: 2999 + "\n\n" + ... Build it precisely:
    // "a"*1500 + 40 newlines + "b"*1499 -> cleaned "a"*1500 + "\n\n" + "b"*1499 = 3001 characters: too long by one.
    const raw = "a".repeat(1500) + "\n".repeat(40) + "b".repeat(1499);
    assert.equal(errorOf({ message: raw }), "message_long");
    // One letter fewer: 3000 exactly, accepted although the raw text is 3038 characters.
    const ok = "a".repeat(1500) + "\n".repeat(40) + "b".repeat(1498);
    assert.equal(ok.length, 3038);
    const result = parseContactForm(form({ ...good, message: ok }));
    assert.ok(result.ok);
    assert.equal(Array.from(result.value.message).length, 3000);
  });

  it("reports the FIRST problem in page order when there are several", () => {
    const all = { name: "a".repeat(101), email: "", topic: "nope", message: "" };
    assert.equal(errorOf(all), "name_long");
    assert.equal(errorOf({ ...all, name: "x" }), "email_missing");
    assert.equal(errorOf({ ...all, name: "x", email: "ada@example.com" }), "topic_invalid");
    assert.equal(errorOf({ ...all, name: "x", email: "ada@example.com", topic: "other" }), "message_missing");
  });
});

describe("the honeypot", () => {
  it("is named 'website'", () => {
    assert.equal(HONEYPOT_FIELD, "website");
  });

  it("is only 'filled' when something other than whitespace is in it", () => {
    assert.equal(honeypotFilled(form({ website: "https://spam.example" })), true);
    assert.equal(honeypotFilled(form({ website: "x" })), true);
    for (const empty of ["", "   ", undefined, null]) assert.equal(honeypotFilled(form({ website: empty })), false, JSON.stringify(empty));
    // A file or other non-string entry is not text typed by a robot into a text box.
    assert.equal(honeypotFilled(form({ website: new Blob(["x"]) })), false);
  });

  it("is independent of the real fields (a good form with an empty honeypot is not flagged)", () => {
    assert.equal(honeypotFilled(form(good)), false);
  });
});

describe("messages and addresses", () => {
  it("every error code has a sentence, and lookups ignore inherited names and unknown codes", () => {
    for (const code of Object.keys(CONTACT_ERRORS)) assert.equal(typeof contactErrorMessage(code), "string", code);
    for (const bad of ["constructor", "toString", "__proto__", "nope", "", undefined, null, 3, ["name_long"]]) {
      assert.equal(contactErrorMessage(bad), null, String(bad));
    }
    assert.equal(contactNoticeMessage("sent"), CONTACT_NOTICES.sent);
    assert.equal(contactNoticeMessage("constructor"), null);
    assert.equal(contactNoticeMessage(undefined), null);
  });

  it("the limit sentences quote the real numbers", () => {
    assert.match(CONTACT_ERRORS.name_long, /100/);
    assert.match(CONTACT_ERRORS.email_long, /254/);
    assert.match(CONTACT_ERRORS.message_long, /3000/);
  });

  it("contactHref goes back to the login page, with one fixed code and the #contact anchor", () => {
    assert.equal(CONTACT_ANCHOR, "contact");
    assert.equal(contactHref(), "/login#contact");
    assert.equal(contactHref({ error: "message_long" }), "/login?contact_error=message_long#contact");
    assert.equal(contactHref({ notice: "sent" }), "/login?contact_notice=sent#contact");
  });
});

describe("admin: reading the Mark read / Archive form", () => {
  const ID = "123e4567-e89b-42d3-a456-426614174000";

  it("accepts a uuid and one of the three wanted states, lower-casing the id", () => {
    assert.deepEqual(parseContactUpdateForm(form({ message_id: ID, status: "read" })), { ok: true, value: { id: ID, status: "read" } });
    assert.deepEqual(parseContactUpdateForm(form({ message_id: ID.toUpperCase(), status: "archived" })), { ok: true, value: { id: ID, status: "archived" } });
    assert.deepEqual(parseContactUpdateForm(form({ message_id: ID, status: "new" })), { ok: true, value: { id: ID, status: "new" } });
  });

  it("a missing or malformed id is 'gone', checked before the state", () => {
    for (const bad of [undefined, "", "1", "not-a-uuid", ID + "0", ID.slice(1), `${ID}'; drop table x;--`]) {
      assert.deepEqual(parseContactUpdateForm(form({ message_id: bad, status: "nope" })), { ok: false, error: "gone" }, String(bad));
    }
  });

  it("an unknown state is refused with bad_status", () => {
    for (const bad of [undefined, "", "delete", "READ", "unread", "constructor"]) {
      assert.deepEqual(parseContactUpdateForm(form({ message_id: ID, status: bad })), { ok: false, error: "bad_status" }, String(bad));
    }
  });

  it("isContactAction knows exactly read, new and archived", () => {
    for (const ok of ["read", "new", "archived"]) assert.equal(isContactAction(ok), true, ok);
    for (const bad of ["delete", "", null, 1, "constructor"]) assert.equal(isContactAction(bad), false, String(bad));
  });

  it("the admin page is at /admin/contact", () => {
    assert.equal(ADMIN_CONTACT_HREF, "/admin/contact");
  });
});

describe("admin: messages", () => {
  it("maps each database error code to the right code (and anything else to 'failed')", () => {
    assert.equal(contactAdminErrorFromDb("P0002"), "gone"); // no such message
    assert.equal(contactAdminErrorFromDb("22P02"), "gone"); // not a uuid
    assert.equal(contactAdminErrorFromDb("22023"), "bad_status"); // unknown state
    assert.equal(contactAdminErrorFromDb("42501"), "not_allowed"); // not staff
    assert.equal(contactAdminErrorFromDb("XX000"), "failed");
    assert.equal(contactAdminErrorFromDb(undefined), "failed");
  });

  it("looks error and notice words up safely", () => {
    for (const code of Object.keys(CONTACT_ADMIN_ERRORS)) assert.equal(typeof contactAdminErrorMessage(code), "string", code);
    for (const code of Object.keys(CONTACT_ADMIN_NOTICES)) assert.equal(typeof contactAdminNoticeMessage(code), "string", code);
    for (const bad of ["constructor", "__proto__", "nope", "", undefined, null]) {
      assert.equal(contactAdminErrorMessage(bad), null, String(bad));
      assert.equal(contactAdminNoticeMessage(bad), null, String(bad));
    }
  });

  it("there is a notice for every action, and no sentence says 'delete' (nothing is ever deleted)", () => {
    assert.deepEqual(Object.keys(CONTACT_ADMIN_NOTICES).sort(), [...CONTACT_ACTIONS].sort());
    for (const text of [...Object.values(CONTACT_ADMIN_NOTICES), ...Object.values(CONTACT_ADMIN_ERRORS)]) {
      assert.doesNotMatch(text, /delet/i, text);
    }
  });
});
