// Integration tests for migrations 0048 and 0064: saved brand kits (`brand_kits`, `save_brand_kit`).
// Run with `npm run test:integration -- brand-kits` (needs the local Supabase stack, see CLAUDE.md "Testing").
// NEVER run against the hosted project: dev and production share one hosted database.
//
// THE PROMISES TESTED HERE
//   1. A company can save up to 3 kits with its own session (no admin client in the app) and read them back.
//      The 4th is refused with 54000 (the trigger), and two saves at the same moment can't both slip under the cap.
//      (Most cases below act as a company for that reason: since 0064 only a company may save.)
//   1b. COMPANIES ONLY (0064): a person's save is refused with 42501 and nothing is stored, but a person who saved kits
//      before 0064 can still read and delete them.
//   2. A kit is PRIVATE: another account reads nothing and can't delete it (0 rows touched, the kit survives); a visitor
//      who is not signed in has no privilege at all.
//   3. Nobody can INSERT or UPDATE the table directly (no grant): the only writer is `save_brand_kit`, and it can't be
//      told whose kit to save (it has no owner argument; a call that adds one is refused and nothing is saved).
//   4. The table's own rules (CHECKs, 23514): the same limits as the TypeScript validator, on both sides of every limit.
//   5. Deleting an account deletes its kits.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, shared } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertNoRows, assertOk } from "./helpers/expect.ts";

after(cleanupUsers);

type Kit = { id: string; owner_id: string; name: string; tagline: string; voice_notes: string[]; palette: unknown; font_pairing: string };

// Written by hand (not built with the code under test): a valid kit's arguments for the database function.
const PALETTE = [
  { role: "primary", name: "Crust", hex: "#7a4b1e" },
  { role: "secondary", name: "Flour", hex: "#f2e9d8" },
  { role: "accent", name: "Berry", hex: "#8c1c3a" },
  { role: "background", name: "Cream", hex: "#fbf7ef" },
  { role: "text", name: "Char", hex: "#1c1612" },
];
const kitArgs = (over: Record<string, unknown> = {}) => ({
  p_name: "Crumb & Corner",
  p_tagline: "Bread worth waking up for",
  p_voice_notes: ["Warm", "Plain", "Never pushy"],
  p_palette: PALETTE,
  p_font_pairing: "editorial",
  ...over,
});

const save = (client: SupabaseClient, over: Record<string, unknown> = {}) => client.rpc("save_brand_kit", kitArgs(over));
const kitsOf = async (ownerId: string): Promise<Kit[]> =>
  // The service role reads the truth, whatever RLS would show a user.
  assertOk<Kit[]>(await adminClient().from("brand_kits").select("*").eq("owner_id", ownerId).order("created_at"), "read kits as the service role");

describe("the owner", () => {
  it("a company saves a kit with its own session, reads it back, and the owner is set by the database", async () => {
    const company = await createCompany();
    const id = assertOk<string>(await save(company.client), "save");
    assert.match(id, /^[0-9a-f-]{36}$/);
    const mine = assertOk<Kit[]>(await company.client.from("brand_kits").select("id, name, tagline, voice_notes, palette, font_pairing"), "read own");
    assert.equal(mine.length, 1);
    assert.equal(mine[0].id, id);
    assert.equal(mine[0].name, "Crumb & Corner");
    assert.deepEqual(mine[0].voice_notes, ["Warm", "Plain", "Never pushy"]);
    assert.deepEqual(mine[0].palette, PALETTE);
    assert.equal(mine[0].font_pairing, "editorial");
    assert.equal((await kitsOf(company.id))[0].owner_id, company.id);
  });

  it("deletes its own kit, which frees a place", async () => {
    const company = await createCompany();
    const ids = [] as string[];
    for (let i = 0; i < 3; i++) ids.push(assertOk<string>(await save(company.client, { p_name: `Kit ${i}` }), `save ${i}`));
    assertDbError(await save(company.client, { p_name: "Kit 3" }), "54000", "the 4th");
    const removed = assertOk<{ id: string }[]>(await company.client.from("brand_kits").delete().eq("id", ids[0]).select("id"), "delete");
    assert.equal(removed.length, 1);
    assertOk(await save(company.client, { p_name: "Kit 3" }), "a place was freed");
    assert.equal((await kitsOf(company.id)).length, 3);
  });
});

describe("companies only (0064)", () => {
  it("a person's save is refused with 42501 by the function itself, and nothing is stored", async () => {
    const person = await createPerson();
    const result = await save(person.client);
    assertDbError(result, "42501", "a person saves a kit");
    // The function's own refusal, not a missing EXECUTE grant: a person IS allowed to call it (to read the reason),
    // so the message must be ours. This tells the two 42501s apart (see assertNoPrivilege in helpers/expect.ts).
    assert.match(result.error?.message ?? "", /only company accounts can save a brand kit/);
    assert.equal((await kitsOf(person.id)).length, 0);
  });

  it("the other side of the line: a company's save with the same arguments succeeds", async () => {
    const company = await createCompany();
    assertOk(await save(company.client), "a company saves the same kit");
    assert.equal((await kitsOf(company.id)).length, 1);
  });

  it("a person keeps a kit saved before 0064: reads it and can still delete it", async () => {
    const person = await createPerson();
    // FIXTURE ONLY: the service role writes the row as if it had been saved before 0064 (a person can't save any more).
    // The permissions under test below all use the person's own session.
    const old = assertOk<{ id: string }>(
      await adminClient()
        .from("brand_kits")
        .insert({ owner_id: person.id, name: "Old kit", tagline: "Saved before the rule", voice_notes: ["Warm", "Plain", "Kind"], palette: PALETTE, font_pairing: "editorial" })
        .select("id")
        .single(),
      "fixture: a kit saved before 0064",
    );
    const mine = assertOk<{ id: string }[]>(await person.client.from("brand_kits").select("id"), "the person reads their old kit");
    assert.deepEqual(mine.map((k) => k.id), [old.id]);
    const removed = assertOk<{ id: string }[]>(await person.client.from("brand_kits").delete().eq("id", old.id).select("id"), "the person deletes it");
    assert.equal(removed.length, 1);
    assert.equal((await kitsOf(person.id)).length, 0);
  });
});

describe("the cap of 3", () => {
  it("is per account: another account still has its own 3", async () => {
    const a = await createCompany();
    const b = await createCompany();
    for (let i = 0; i < 3; i++) assertOk(await save(a.client, { p_name: `A ${i}` }), `a ${i}`);
    for (let i = 0; i < 3; i++) assertOk(await save(b.client, { p_name: `B ${i}` }), `b ${i}`);
    assert.equal((await kitsOf(a.id)).length, 3);
    assert.equal((await kitsOf(b.id)).length, 3);
  });

  it("five saves at the same moment: exactly 3 succeed and 2 are refused with 54000", async () => {
    const company = await createCompany();
    const results = await Promise.all([0, 1, 2, 3, 4].map((i) => save(company.client, { p_name: `Race ${i}` })));
    assert.equal(results.filter((r) => r.error === null).length, 3);
    for (const r of results.filter((r) => r.error !== null)) assertDbError(r, "54000", "a losing race");
    assert.equal((await kitsOf(company.id)).length, 3);
  });
});

describe("who can NOT read or delete", () => {
  it("another account reads nothing and can't delete the kit (0 rows touched, it survives)", async () => {
    const owner = await createCompany();
    const stranger = await createCompany();
    const id = assertOk<string>(await save(owner.client), "save");
    assertNoRows(await stranger.client.from("brand_kits").select("*"), "a stranger lists kits");
    assertNoRows(await stranger.client.from("brand_kits").select("*").eq("id", id), "a stranger asks for this kit by id");
    assertNoRows(await stranger.client.from("brand_kits").select("*").eq("owner_id", owner.id), "a stranger filters by the owner");
    assertNoRows(await stranger.client.from("brand_kits").delete().eq("id", id).select("id"), "a stranger deletes it");
    assert.equal((await kitsOf(owner.id)).length, 1);
  });

  it("a visitor who is not signed in has no privilege on the table or the function", async () => {
    assertNoPrivilege(await anonClient().from("brand_kits").select("*"), "a visitor reads the table");
    assertNoPrivilege(await anonClient().from("brand_kits").delete().eq("id", "00000000-0000-0000-0000-000000000000"), "a visitor deletes");
    assertNoPrivilege(await save(anonClient()), "a visitor saves a kit");
  });

  it("the CHECK helper functions aren't callable through the API", async () => {
    const company = await createCompany();
    assertNoPrivilege(await company.client.rpc("brand_kit_palette_ok", { p_palette: PALETTE }), "a company calls the palette helper");
    assertNoPrivilege(await company.client.rpc("brand_kit_voice_ok", { p_notes: ["a", "b", "c"] }), "a company calls the voice helper");
  });
});

describe("who can NOT write directly", () => {
  it("nobody can INSERT into the table, not even for themselves (no grant)", async () => {
    const company = await createCompany();
    assertNoPrivilege(
      await company.client.from("brand_kits").insert({ owner_id: company.id, name: "Direct", tagline: "t", voice_notes: ["a", "b", "c"], palette: PALETTE, font_pairing: "poster" }),
      "a company inserts directly",
    );
    assert.equal((await kitsOf(company.id)).length, 0);
  });

  it("nobody can UPDATE a kit, not even their own (no grant)", async () => {
    const company = await createCompany();
    assertOk(await save(company.client), "save");
    assertNoPrivilege(await company.client.from("brand_kits").update({ name: "Changed" }).eq("owner_id", company.id), "the owner updates");
    assert.equal((await kitsOf(company.id))[0].name, "Crumb & Corner");
  });

  it("the save function can't be told whose kit to save: an owner argument is refused and nothing is saved for anyone", async () => {
    const attacker = await createCompany();
    const victim = await createCompany();
    const result = await attacker.client.rpc("save_brand_kit", kitArgs({ p_owner_id: victim.id }));
    assert.ok(result.error, "a call with an unknown argument is refused");
    assert.equal((await kitsOf(victim.id)).length, 0);
    assert.equal((await kitsOf(attacker.id)).length, 0);
  });
});

describe("the table's own rules (CHECK, 23514): both sides of every limit", () => {
  // Each case saves with one thing changed. A passing case is deleted again so ONE account can run them all:
  // making a user is the slowest thing an integration test does (an auth call, a sign-in and the signup trigger),
  // and this block has about 50 cases. Because every case starts and ends with the account holding no kits,
  // "nothing stored" after a refusal still means exactly that, and the cap of 3 is never reached by accident.
  const one = shared(() => createCompany());
  async function accepted(over: Record<string, unknown>, what: string) {
    const company = await one();
    const id = assertOk<string>(await save(company.client, over), what);
    assert.equal((await kitsOf(company.id)).length, 1, what);
    // Clean up with the admin client: this is fixture housekeeping, not a test of who may delete.
    assertOk(await adminClient().from("brand_kits").delete().eq("id", id), `${what}: tidy up`);
  }
  async function refused(over: Record<string, unknown>, what: string) {
    const company = await one();
    assertDbError(await save(company.client, over), "23514", what);
    assert.equal((await kitsOf(company.id)).length, 0, `${what}: nothing stored`);
  }
  const colour = (over: Record<string, unknown>, at = 0) => PALETTE.map((c, i) => (i === at ? { ...c, ...over } : c));

  it("name: 40 characters pass, 41 and empty are refused; no padding, no line breaks", async () => {
    await accepted({ p_name: "a".repeat(40) }, "40");
    await refused({ p_name: "a".repeat(41) }, "41");
    await refused({ p_name: "" }, "empty");
    await refused({ p_name: " padded" }, "leading space");
    await refused({ p_name: "padded " }, "trailing space");
    await refused({ p_name: "two\nlines" }, "line break");
    await refused({ p_name: "tab\there" }, "tab");
  });

  it("tagline: 80 pass, 81 and empty are refused; no line breaks", async () => {
    await accepted({ p_tagline: "a".repeat(80) }, "80");
    await refused({ p_tagline: "a".repeat(81) }, "81");
    await refused({ p_tagline: "" }, "empty");
    await refused({ p_tagline: "two\nlines" }, "line break");
  });

  it("voice notes: 3 to 5 pass, 2 and 6 are refused; each 1 to 100 characters, one line", async () => {
    await accepted({ p_voice_notes: ["a", "b", "c"] }, "3 notes");
    await accepted({ p_voice_notes: ["a", "b", "c", "d", "e"] }, "5 notes");
    await refused({ p_voice_notes: ["a", "b"] }, "2 notes");
    await refused({ p_voice_notes: ["a", "b", "c", "d", "e", "f"] }, "6 notes");
    await accepted({ p_voice_notes: ["a".repeat(100), "b", "c"] }, "a 100-character note");
    await refused({ p_voice_notes: ["a".repeat(101), "b", "c"] }, "a 101-character note");
    await refused({ p_voice_notes: ["", "b", "c"] }, "an empty note");
    await refused({ p_voice_notes: ["two\nlines", "b", "c"] }, "a note with a line break");
    await refused({ p_voice_notes: [" padded", "b", "c"] }, "a padded note");
  });

  it("palette: exactly five colours with distinct roles and lower-case #rrggbb", async () => {
    await refused({ p_palette: PALETTE.slice(1) }, "4 colours");
    await refused({ p_palette: [...PALETTE, { role: "extra", name: "Six", hex: "#000000" }] }, "6 colours");
    await refused({ p_palette: colour({ role: "secondary" }) }, "a role twice");
    await refused({ p_palette: colour({ role: "tertiary" }) }, "an unknown role");
    await refused({ p_palette: colour({ hex: "#7A4B1E" }) }, "upper-case hex");
    await refused({ p_palette: colour({ hex: "7a4b1e" }) }, "no hash");
    await refused({ p_palette: colour({ hex: "#7a4b1" }) }, "5 digits");
    await refused({ p_palette: colour({ hex: "red" }) }, "a colour word");
    await refused({ p_palette: colour({ hex: "#7a4b1e; background:url(x)" }) }, "CSS smuggled into a colour");
  });

  it("palette: colour names 1 to 30 characters; no extra keys; the right JSON shapes", async () => {
    await accepted({ p_palette: colour({ name: "a".repeat(30) }) }, "30");
    await refused({ p_palette: colour({ name: "a".repeat(31) }) }, "31");
    await refused({ p_palette: colour({ name: "" }) }, "empty name");
    await refused({ p_palette: colour({ name: "two\nlines" }) }, "line break in a colour name");
    await refused({ p_palette: colour({ note: "extra key" }) }, "an extra key on a colour");
    await refused({ p_palette: colour({ name: 5 }) }, "a number as a name");
    await refused({ p_palette: { primary: "#000000" } }, "an object, not a list");
    await refused({ p_palette: "[]" }, "a string");
    await refused({ p_palette: [1, 2, 3, 4, 5] }, "five numbers");
    await refused({ p_palette: [null, null, null, null, null] }, "five nulls");
  });

  it("font: one of the six ids", async () => {
    for (const id of ["poster", "editorial", "friendly", "technical", "classic", "handmade"]) await accepted({ p_font_pairing: id }, id);
    await refused({ p_font_pairing: "comic-sans" }, "unknown");
    await refused({ p_font_pairing: "Poster" }, "wrong case");
    await refused({ p_font_pairing: "" }, "empty");
  });

  it("a missing (null) value is refused, never stored", async () => {
    const company = await createCompany();
    for (const over of [{ p_name: null }, { p_tagline: null }, { p_voice_notes: null }, { p_palette: null }, { p_font_pairing: null }]) {
      const result = await save(company.client, over);
      assert.ok(result.error, JSON.stringify(over));
    }
    assert.equal((await kitsOf(company.id)).length, 0);
  });
});

describe("deleting an account", () => {
  it("deletes its kits (and leaves everyone else's)", async () => {
    const leaving = await createCompany();
    const staying = await createCompany();
    assertOk(await save(leaving.client), "save");
    assertOk(await save(staying.client), "save");
    assertOk(await adminClient().auth.admin.deleteUser(leaving.id), "delete the account");
    assert.equal((await kitsOf(leaving.id)).length, 0);
    assert.equal((await kitsOf(staying.id)).length, 1);
  });
});
