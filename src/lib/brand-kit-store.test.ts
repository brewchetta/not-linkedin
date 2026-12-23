// Tests for src/lib/brand-kit-store.ts: saved brand kits (migration 0048) and loading a kit from a file.
//
// Three kinds of check:
//   1. behaviour of the pure rules (what is sent to the database, what is accepted back, what a file may be);
//   2. DRIFT tests that read the migration's SQL and tie its numbers and lists to the TypeScript constants, because the
//      database repeats the validator's rules in CHECK constraints (anyone with the public API key can call the save
//      function directly, so the database can't just trust the Server Action);
//   3. checks on the SOURCE of the Server Actions: the order of their steps, and that nothing private is logged.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  KIT_FILE_ERRORS,
  KIT_SAVE_ERRORS,
  MAX_KIT_FILE_CHARS,
  MAX_SAVED_KITS,
  STARTER_KIT,
  kitFileErrorMessage,
  kitFromRow,
  kitSaveErrorFromDb,
  kitSaveErrorMessage,
  kitToRpcArgs,
  parseKitFile,
  parseKitInput,
  savedKitsFromRows,
} from "./brand-kit-store.ts";
import {
  FONT_PAIRINGS,
  FONT_PAIRING_IDS,
  MAX_COLOR_NAME_LENGTH,
  MAX_NAME_LENGTH,
  MAX_TAGLINE_LENGTH,
  MAX_VOICE_NOTES,
  MAX_VOICE_NOTE_LENGTH,
  MIN_VOICE_NOTES,
  PALETTE_ROLES,
  kitTextContrast,
  parseBrandKit,
} from "./creative-brief.ts";
import { toJson } from "./kit-export.ts";

const ID = "3f2a9c1e-7b4d-4e0a-9f31-0a1b2c3d4e5f";

// A row as the database returns it: the palette is plain JSON, in whatever order was stored.
const row = (over: Record<string, unknown> = {}) => ({
  id: ID,
  name: "Crumb & Corner",
  tagline: "Bread worth waking up for",
  voice_notes: ["Warm", "Plain", "Never pushy"],
  palette: [
    { role: "primary", name: "Crust", hex: "#7a4b1e" },
    { role: "secondary", name: "Flour", hex: "#f2e9d8" },
    { role: "accent", name: "Berry", hex: "#8c1c3a" },
    { role: "background", name: "Cream", hex: "#fbf7ef" },
    { role: "text", name: "Char", hex: "#1c1612" },
  ],
  font_pairing: "editorial",
  ...over,
});

describe("the cap", () => {
  it("is 3 kits per account", () => assert.equal(MAX_SAVED_KITS, 3));
  it("the file size limit is 20,000 characters", () => assert.equal(MAX_KIT_FILE_CHARS, 20_000));
});

describe("kitToRpcArgs: what is sent to save_brand_kit", () => {
  it("is the five arguments of the database function, written out by hand", () => {
    assert.deepEqual(kitToRpcArgs(STARTER_KIT), {
      p_name: "Your brand",
      p_tagline: "Say what you do in one line",
      p_voice_notes: ["Plain and friendly", "Short sentences", "Say what you offer, not how great you are"],
      p_palette: [
        { role: "primary", name: "Forest", hex: "#1b4d3e" },
        { role: "secondary", name: "Slate", hex: "#3a4a6b" },
        { role: "accent", name: "Brick", hex: "#a8321f" },
        { role: "background", name: "Paper", hex: "#f6f1e7" },
        { role: "text", name: "Ink", hex: "#1a1a1a" },
      ],
      p_font_pairing: "friendly",
    });
  });

  it("sends the palette in the fixed role order whatever order the kit holds, and only role, name and hex", () => {
    const shuffled = { ...STARTER_KIT, palette: [...STARTER_KIT.palette].reverse().map((c) => ({ ...c, extra: "x" })) };
    const args = kitToRpcArgs(shuffled);
    assert.deepEqual(args.p_palette.map((c) => c.role), [...PALETTE_ROLES]);
    for (const c of args.p_palette) assert.deepEqual(Object.keys(c).sort(), ["hex", "name", "role"]);
  });

  it("sends only the font's id, never its names (the database holds ids from our list)", () => {
    assert.equal(kitToRpcArgs({ ...STARTER_KIT, fonts: FONT_PAIRINGS[0] }).p_font_pairing, "poster");
  });

  it("copies the voice notes, so changing the result can't change the kit", () => {
    const args = kitToRpcArgs(STARTER_KIT);
    args.p_voice_notes.push("changed");
    assert.equal(STARTER_KIT.voice.length, 3);
  });
});

describe("parseKitInput: what the browser sends to the save action", () => {
  const browserKit = () => ({
    name: "Crumb & Corner",
    tagline: "Bread worth waking up for",
    voice: ["Warm", "Plain", "Never pushy"],
    palette: row().palette,
    fonts: { id: "editorial", heading: "ignored", body: "ignored" },
  });

  it("accepts the in-page kit and takes the font names from OUR list, not from the browser", () => {
    const result = parseKitInput(browserKit());
    assert.ok(result.ok);
    assert.equal(result.kit.fonts.heading, "Playfair Display");
    assert.equal(result.kit.fonts.body, "Source Sans 3");
  });

  it("refuses everything the validator refuses: a bad name, tagline, notes, colours or font", () => {
    assert.deepEqual(parseKitInput({ ...browserKit(), name: "" }), { ok: false, error: "bad_name" });
    assert.deepEqual(parseKitInput({ ...browserKit(), tagline: "a".repeat(81) }), { ok: false, error: "bad_tagline" });
    assert.deepEqual(parseKitInput({ ...browserKit(), voice: ["one", "two"] }), { ok: false, error: "bad_voice" });
    assert.deepEqual(parseKitInput({ ...browserKit(), palette: [] }), { ok: false, error: "bad_palette" });
    assert.deepEqual(parseKitInput({ ...browserKit(), fonts: { id: "comic" } }), { ok: false, error: "bad_fonts" });
  });

  it("a missing or odd `fonts` is a bad font, not a crash", () => {
    for (const fonts of [undefined, null, "poster", 5, []]) assert.deepEqual(parseKitInput({ ...browserKit(), fonts }), { ok: false, error: "bad_fonts" }, String(fonts));
  });

  it("not an object at all -> bad_shape", () => {
    for (const bad of [null, undefined, "kit", 5, [], true]) assert.deepEqual(parseKitInput(bad), { ok: false, error: "bad_shape" }, String(bad));
  });

  it("the file-shaped kit (voice_notes) is NOT accepted here: this is the in-page shape", () => {
    assert.deepEqual(parseKitInput({ ...browserKit(), voice: undefined, voice_notes: ["a", "b", "c"] }), { ok: false, error: "bad_voice" });
  });
});

describe("kitFromRow: a database row back to a kit", () => {
  it("turns a row into a validated kit, with the pairing looked up from our list", () => {
    const saved = kitFromRow(row());
    assert.ok(saved);
    assert.equal(saved.id, ID);
    assert.equal(saved.kit.name, "Crumb & Corner");
    assert.deepEqual(saved.kit.voice, ["Warm", "Plain", "Never pushy"]);
    assert.equal(saved.kit.fonts.id, "editorial");
    assert.equal(saved.kit.fonts.heading, "Playfair Display");
  });

  it("puts the colours in role order even if they were stored in another order", () => {
    const reversed = row({ palette: [...row().palette].reverse() });
    const saved = kitFromRow(reversed);
    assert.ok(saved);
    assert.deepEqual(saved.kit.palette.map((c) => c.role), [...PALETTE_ROLES]);
  });

  it("lower-cases the id", () => {
    assert.equal(kitFromRow(row({ id: ID.toUpperCase() }))?.id, ID);
  });

  it("drops a bad row instead of showing it: a bad id, name, notes, colours or font", () => {
    for (const bad of [
      row({ id: "not-a-uuid" }),
      row({ id: 5 }),
      row({ id: undefined }),
      row({ name: "" }),
      row({ tagline: "t".repeat(81) }),
      row({ voice_notes: ["a", "b"] }),
      row({ voice_notes: null }),
      row({ palette: null }),
      row({ palette: row().palette.slice(1) }),
      row({ palette: row().palette.map((c) => ({ ...c, hex: "red" })) }),
      row({ font_pairing: "comic-sans" }),
      null,
      undefined,
      "row",
      5,
    ]) {
      assert.equal(kitFromRow(bad), null, JSON.stringify(bad)?.slice(0, 60));
    }
  });
});

describe("savedKitsFromRows", () => {
  const id = (n: number) => `3f2a9c1e-7b4d-4e0a-9f31-0a1b2c3d4e5${n}`;

  it("keeps the good rows in order and skips the bad ones", () => {
    const kits = savedKitsFromRows([row({ id: id(1), name: "One" }), row({ id: "bad" }), row({ id: id(2), name: "Two" })]);
    assert.deepEqual(kits.map((k) => k.kit.name), ["One", "Two"]);
  });

  it("never returns more than the cap, even if the database somehow held more", () => {
    const rows = [1, 2, 3, 4, 5].map((n) => row({ id: id(n), name: `Kit ${n}` }));
    assert.deepEqual(savedKitsFromRows(rows).map((k) => k.kit.name), ["Kit 1", "Kit 2", "Kit 3"]);
  });

  it("a result that isn't a list (an error's null data) is an empty list", () => {
    for (const bad of [null, undefined, "x", 5, {}]) assert.deepEqual(savedKitsFromRows(bad), [], String(bad));
  });
});

describe("parseKitFile: loading brand-kit.json", () => {
  it("reads the file the Brand kit page exports (the round trip: kit -> toJson -> file -> kit)", () => {
    const result = parseKitFile(toJson(STARTER_KIT));
    assert.ok(result.ok);
    assert.deepEqual(result.kit, STARTER_KIT);
  });

  it("the largest allowed file passes, one character more is refused before it is even parsed", () => {
    const base = JSON.stringify({ name: "A", tagline: "B", voice_notes: ["a", "b", "c"], palette: row().palette, font_pairing: "poster" });
    const padded = (n: number) => base + " ".repeat(n - base.length); // trailing spaces are valid JSON whitespace
    assert.equal(parseKitFile(padded(MAX_KIT_FILE_CHARS)).ok, true);
    assert.deepEqual(parseKitFile(padded(MAX_KIT_FILE_CHARS + 1)), { ok: false, error: "too_big" });
  });

  it("text that isn't JSON -> not_json (never throws)", () => {
    for (const bad of ["", "not json", "{", "{'a': 1}", "<html></html>", "undefined"]) assert.deepEqual(parseKitFile(bad), { ok: false, error: "not_json" }, bad);
  });

  it("JSON that isn't a kit -> the validator's code", () => {
    assert.deepEqual(parseKitFile("[]"), { ok: false, error: "bad_shape" });
    assert.deepEqual(parseKitFile("null"), { ok: false, error: "bad_shape" });
    assert.deepEqual(parseKitFile("42"), { ok: false, error: "bad_shape" });
    assert.deepEqual(parseKitFile("{}"), { ok: false, error: "bad_name" });
    assert.deepEqual(parseKitFile(JSON.stringify({ name: "A", tagline: "B", voice_notes: ["a", "b", "c"], palette: [], font_pairing: "poster" })), { ok: false, error: "bad_palette" });
  });

  it("a file with extra keys (a script, a style) is read as a kit with only the five known fields", () => {
    const file = { ...JSON.parse(toJson(STARTER_KIT)), script: "<script>", style: "color:red" };
    const result = parseKitFile(JSON.stringify(file));
    assert.ok(result.ok);
    assert.deepEqual(Object.keys(result.kit).sort(), ["fonts", "name", "palette", "tagline", "voice"]);
  });

  it("every error has a sentence, and a prototype-chain code finds nothing", () => {
    for (const code of ["too_big", "not_json", "not_called", "bad_shape", "bad_name", "bad_tagline", "bad_voice", "bad_palette", "bad_fonts"]) assert.ok(kitFileErrorMessage(code), code);
    assert.equal(Object.keys(KIT_FILE_ERRORS).length, 9);
    for (const code of ["constructor", "__proto__", "toString", "nope"]) assert.equal(kitFileErrorMessage(code), undefined, code);
  });
});

describe("the starter kit", () => {
  it("is itself a valid kit, so the ad generator is usable before anything is saved", () => {
    const result = parseBrandKit({
      name: STARTER_KIT.name,
      tagline: STARTER_KIT.tagline,
      voice_notes: STARTER_KIT.voice,
      palette: STARTER_KIT.palette,
      font_pairing: STARTER_KIT.fonts.id,
    });
    assert.deepEqual(result, { ok: true, kit: STARTER_KIT });
  });

  it("has readable text on its background (the kit's own check)", () => {
    assert.equal(kitTextContrast(STARTER_KIT).passes, true);
  });

  it("uses a real pairing from our list", () => {
    assert.ok(FONT_PAIRINGS.some((p) => p.id === STARTER_KIT.fonts.id && p.heading === STARTER_KIT.fonts.heading && p.body === STARTER_KIT.fonts.body));
  });
});

describe("save errors", () => {
  it("map the database's codes: 54000 the cap, 23514 a CHECK, 42501 no privilege, anything else a plain failure", () => {
    assert.equal(kitSaveErrorFromDb("54000"), "limit_reached");
    assert.equal(kitSaveErrorFromDb("23514"), "invalid");
    assert.equal(kitSaveErrorFromDb("42501"), "not_allowed");
    for (const other of ["23505", "23503", "PGRST301", "", undefined]) assert.equal(kitSaveErrorFromDb(other), "failed", String(other));
  });

  it("a non-company's save says Resources are for companies, in the one shared sentence (Dec 23 2026 rule)", () => {
    assert.equal(kitSaveErrorMessage("companies_only"), "Resources are for company accounts.");
  });

  it("the limit message names the real number", () => {
    assert.match(KIT_SAVE_ERRORS.limit_reached, /up to 3 brand kits/);
  });

  it("every code has a sentence; unknown and prototype-chain codes find nothing", () => {
    for (const code of ["limit_reached", "invalid", "rate_limited", "not_allowed", "companies_only", "failed"]) assert.ok(kitSaveErrorMessage(code), code);
    for (const code of ["constructor", "__proto__", "nope", undefined]) assert.equal(kitSaveErrorMessage(code), undefined, String(code));
  });

  it("no message shows a database code or technical word", () => {
    for (const message of Object.values(KIT_SAVE_ERRORS)) assert.ok(!/54000|23514|42501|postgres|rpc|sql|constraint/i.test(message), message);
  });
});

describe("DRIFT: migration 0048 and the TypeScript agree", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0048_saved_brand_kits.sql", import.meta.url), "utf8");
  // The SQL without comment lines, so a number in prose can't satisfy a check.
  const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

  it("name, tagline: the same lengths as the validator", () => {
    assert.match(code, new RegExp(`name text not null check \\(char_length\\(name\\) between 1 and ${MAX_NAME_LENGTH} `));
    assert.match(code, new RegExp(`tagline text not null check \\(char_length\\(tagline\\) between 1 and ${MAX_TAGLINE_LENGTH} `));
  });

  it("voice notes: the same count and length", () => {
    assert.match(code, new RegExp(`cardinality\\(p_notes\\) between ${MIN_VOICE_NOTES} and ${MAX_VOICE_NOTES}`));
    assert.match(code, new RegExp(`char_length\\(n\\) not between 1 and ${MAX_VOICE_NOTE_LENGTH}`));
  });

  it("palette: five colours, the same roles, a colour name of the same length, and lower-case #rrggbb", () => {
    assert.match(code, new RegExp(`jsonb_array_length\\(p_palette\\) <> ${PALETTE_ROLES.length}`));
    assert.match(code, new RegExp(`count\\(distinct e ->> 'role'\\) = ${PALETTE_ROLES.length}`));
    const roles = /\(e ->> 'role'\) in \(([^)]*)\)/.exec(code);
    assert.ok(roles, "the role list is in the SQL");
    assert.deepEqual(roles[1].split(",").map((r) => r.trim().replace(/'/g, "")), [...PALETTE_ROLES]);
    assert.match(code, new RegExp(`char_length\\(e ->> 'name'\\) between 1 and ${MAX_COLOR_NAME_LENGTH}`));
    assert.ok(code.includes("(e ->> 'hex') ~ '^#[0-9a-f]{6}$'"));
  });

  it("fonts: the same six ids, in the same order", () => {
    const list = /font_pairing in \(([^)]*)\)/.exec(code);
    assert.ok(list, "the font list is in the SQL");
    assert.deepEqual(list[1].split(",").map((f) => f.trim().replace(/'/g, "")), [...FONT_PAIRING_IDS]);
  });

  it("the cap: the trigger refuses the (MAX_SAVED_KITS + 1)th kit with error 54000", () => {
    assert.match(code, new RegExp(`count\\(\\*\\) from brand_kits where owner_id = new\\.owner_id\\) >= ${MAX_SAVED_KITS}\\b`));
    assert.match(code, /errcode = '54000'/);
    assert.match(code, /before insert on brand_kits/);
    // Serialised per account, so two parallel saves can't both slip under the cap.
    assert.match(code, /pg_advisory_xact_lock\(hashtextextended\('brand-kit:' \|\| new\.owner_id::text, 0\)\)/);
  });

  it("control characters (line breaks) are refused in every text, so a stored value is always one line", () => {
    assert.match(code, /name !~ '\[\[:cntrl:\]\]'/); // the kit's name
    assert.match(code, /tagline !~ '\[\[:cntrl:\]\]'/); // the tagline
    assert.match(code, /n ~ '\[\[:cntrl:\]\]'/); // each voice note
    assert.match(code, /\(e ->> 'name'\) !~ '\[\[:cntrl:\]\]'/); // each colour name
    assert.equal((code.match(/\[\[:cntrl:\]\]/g) ?? []).length, 4); // and nothing else is checked this way by accident
  });

  it("PRIVACY: owner-only select and delete, NO insert or update grant, RLS on, the owner is the caller", () => {
    assert.match(code, /revoke all on brand_kits from anon, authenticated;/);
    assert.match(code, /grant select on brand_kits to authenticated;/);
    assert.match(code, /grant delete on brand_kits to authenticated;/);
    assert.ok(!/grant\s+(insert|update|all)[^;]*brand_kits/i.test(code), "no insert/update grant");
    assert.match(code, /alter table brand_kits enable row level security;/);
    assert.match(code, /for select to authenticated using \(owner_id = auth\.uid\(\)\)/);
    assert.match(code, /for delete to authenticated using \(owner_id = auth\.uid\(\)\)/);
    // No insert or update POLICY either.
    assert.ok(!/create policy[^;]*for (insert|update|all)/i.test(code));
  });

  it("the only writer is a security definer function with a pinned search_path that checks the caller inside Postgres", () => {
    const fn = /create function save_brand_kit\([\s\S]*?\n\$\$;/.exec(code);
    assert.ok(fn, "save_brand_kit is defined");
    assert.match(fn[0], /security definer set search_path = public/);
    assert.match(fn[0], /v_uid uuid := auth\.uid\(\)/);
    assert.match(fn[0], /v_uid is null/);
    assert.match(fn[0], /errcode = '42501'/);
    // The owner is the caller: the insert names v_uid and takes no owner from an argument.
    assert.match(fn[0], /values \(v_uid, p_name/);
    assert.ok(!/p_owner|p_user|p_account/.test(fn[0]), "no argument can name an owner");
    // Anonymous callers can't run it; signed-in ones can.
    assert.match(code, /revoke execute on function save_brand_kit\(text, text, text\[\], jsonb, text\) from public, anon;/);
    assert.match(code, /grant execute on function save_brand_kit\(text, text, text\[\], jsonb, text\) to authenticated;/);
  });

  it("the shape helpers aren't callable through the API", () => {
    assert.match(code, /revoke execute on function brand_kit_voice_ok\(text\[\]\) from public, anon, authenticated;/);
    assert.match(code, /revoke execute on function brand_kit_palette_ok\(jsonb\) from public, anon, authenticated;/);
  });

  it("deleting an account deletes its kits", () => {
    assert.match(code, /owner_id uuid not null references accounts \(id\) on delete cascade/);
  });

  it("a kit stores no ad and no link to anything readable by others (the columns are exactly the kit)", () => {
    const table = /create table brand_kits \(([\s\S]*?)\n\);/.exec(code);
    assert.ok(table);
    const columns = [...table[1].matchAll(/^\s{2}(\w+) /gm)].map((m) => m[1]);
    assert.deepEqual(columns, ["id", "owner_id", "name", "tagline", "voice_notes", "palette", "font_pairing", "created_at"]);
  });
});

describe("the Server Actions source (src/app/brand-kit-actions.ts)", () => {
  const source = readFileSync(new URL("../app/brand-kit-actions.ts", import.meta.url), "utf8");
  const saveBody = source.slice(source.indexOf("export async function saveBrandKit"), source.indexOf("export async function deleteBrandKit"));
  const deleteBody = source.slice(source.indexOf("export async function deleteBrandKit"));
  const at = (body: string, needle: string) => {
    const i = body.indexOf(needle);
    assert.ok(i >= 0, `${needle} is there`);
    return i;
  };

  it("save: session, then the kit check, then the budget, then the database function, then the log", () => {
    const order = ["requireUser()", "parseKitInput(raw)", "takeBudget(perAccountBudget.brandKitWrite(user.id))", 'rpc("save_brand_kit"', '"brand_kit.saved"'];
    for (let i = 1; i < order.length; i++) assert.ok(at(saveBody, order[i - 1]) < at(saveBody, order[i]), `${order[i - 1]} before ${order[i]}`);
  });

  it("delete: session, then the id check, then the budget, then the delete restricted to that id", () => {
    const order = ["requireUser()", "isUuid(id)", "takeBudget(perAccountBudget.brandKitWrite(user.id))", '.from("brand_kits").delete().eq("id", id)'];
    for (let i = 1; i < order.length; i++) assert.ok(at(deleteBody, order[i - 1]) < at(deleteBody, order[i]), `${order[i - 1]} before ${order[i]}`);
  });

  it("uses the person's own session: no admin client, and no direct insert or update (the table has no such grant)", () => {
    assert.ok(!source.includes("createAdminClient"));
    assert.ok(!/\.(insert|update|upsert)\(/.test(source));
  });

  it("names no owner anywhere: the owner is whoever the database says is signed in", () => {
    assert.ok(!/owner_id/.test(source.replace(/\/\/.*$/gm, "")));
  });

  it("logs no kit text: the log calls mention none of the kit's fields", () => {
    const calls = source.match(/logSecurityEvent\(\{[^}]*\}[^)]*\)/g) ?? [];
    assert.ok(calls.length >= 3);
    for (const call of calls) assert.ok(!/name|tagline|voice|palette|colou?r|hex|font/i.test(call), call);
  });
});
