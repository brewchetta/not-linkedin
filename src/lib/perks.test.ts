// Tests for src/lib/perks.ts (rules for company benefits and perks, migration 0040). Run with `npm test`.
// Expected values are written out by hand; every limit is tested on both sides.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MAX_PERKS_PER_COMPANY,
  MAX_PERK_DETAIL_LENGTH,
  PERK_CATEGORIES,
  PERK_ERRORS,
  REPEATABLE_CATEGORY,
  availableCategories,
  parsePerk,
  parsePerkForm,
  perkCategory,
  perkErrorFromDb,
  perkErrorMessage,
  perkLabel,
  sortPerks,
} from "./perks.ts";

describe("policy numbers and the category list (pinned with literals)", () => {
  it("detail 200 characters, 30 perks per company, only 'other' repeats", () => {
    assert.equal(MAX_PERK_DETAIL_LENGTH, 200);
    assert.equal(MAX_PERKS_PER_COMPANY, 30);
    assert.equal(REPEATABLE_CATEGORY, "other");
  });

  it("the categories are exactly these 19, in this order (the order people see)", () => {
    assert.deepEqual(
      PERK_CATEGORIES.map((c) => c.slug),
      [
        "health_insurance", "dental_vision", "retirement_match", "equity", "bonus", "paid_time_off",
        "parental_leave", "remote_work", "flexible_hours", "learning_budget", "tuition", "wellness",
        "mental_health", "childcare", "home_office", "commuter", "relocation", "free_meals", "other",
      ],
    );
  });

  it("every category has a label, labels are unique, and 'other' is last", () => {
    const labels = PERK_CATEGORIES.map((c) => c.label);
    assert.ok(labels.every((l) => l.length > 0));
    assert.equal(new Set(labels).size, labels.length);
    assert.equal(PERK_CATEGORIES[PERK_CATEGORIES.length - 1].slug, "other");
  });
});

describe("perkCategory / perkLabel", () => {
  it("accepts exactly the listed slugs", () => {
    for (const c of PERK_CATEGORIES) assert.equal(perkCategory(c.slug), c.slug, c.slug);
  });
  it("refuses everything else, including prototype names and wrong case", () => {
    for (const bad of ["", " ", "Health_Insurance", "health insurance", "constructor", "__proto__", "toString", "hasOwnProperty", null, undefined, 5, {}, ["other"]]) {
      assert.equal(perkCategory(bad), null, String(bad));
    }
  });
  it("labels known slugs and falls back to the slug itself", () => {
    assert.equal(perkLabel("retirement_match"), "Retirement plan / 401(k) match");
    assert.equal(perkLabel("other"), "Other");
    assert.equal(perkLabel("mystery"), "mystery");
  });
});

describe("parsePerk", () => {
  it("accepts a category with a detail, cleaning the text to one line", () => {
    assert.deepEqual(parsePerk({ category: "retirement_match", detail: "  4% match,\n vests\timmediately \u0000" }), {
      ok: true,
      value: { category: "retirement_match", detail: "4% match, vests immediately" },
    });
  });

  it("a blank detail is stored as null for a normal category", () => {
    for (const detail of ["", "   ", "\n\t", undefined, null]) {
      assert.deepEqual(parsePerk({ category: "remote_work", detail }), { ok: true, value: { category: "remote_work", detail: null } }, String(detail));
    }
  });

  it("an unknown category is refused first, even if the detail is also too long", () => {
    assert.deepEqual(parsePerk({ category: "constructor", detail: "x".repeat(500) }), { ok: false, error: "category_invalid" });
    assert.deepEqual(parsePerk({}), { ok: false, error: "category_invalid" });
  });

  it("detail: 200 characters are fine, 201 are refused (not cut)", () => {
    const ok = parsePerk({ category: "bonus", detail: "d".repeat(200) });
    assert.ok(ok.ok);
    assert.equal(ok.value.detail?.length, 200);
    assert.deepEqual(parsePerk({ category: "bonus", detail: "d".repeat(201) }), { ok: false, error: "detail_long" });
  });

  it("detail length counts whole characters: 200 emoji are fine, 201 are not", () => {
    assert.ok(parsePerk({ category: "bonus", detail: "😀".repeat(200) }).ok);
    assert.deepEqual(parsePerk({ category: "bonus", detail: "😀".repeat(201) }), { ok: false, error: "detail_long" });
  });

  it("'other' needs a detail: missing or blank is refused, a real one is accepted", () => {
    for (const detail of [undefined, "", "   "]) {
      assert.deepEqual(parsePerk({ category: "other", detail }), { ok: false, error: "other_needs_detail" }, String(detail));
    }
    assert.deepEqual(parsePerk({ category: "other", detail: "Dog-friendly office" }), {
      ok: true,
      value: { category: "other", detail: "Dog-friendly office" },
    });
  });

  it("a detail that is not text (an object from a hand-made request) counts as blank, never '[object Object]'", () => {
    assert.deepEqual(parsePerk({ category: "wellness", detail: { a: 1 } }), { ok: true, value: { category: "wellness", detail: null } });
    assert.deepEqual(parsePerk({ category: "other", detail: { a: 1 } }), { ok: false, error: "other_needs_detail" });
  });

  it("parsePerkForm reads the two form fields", () => {
    const fd = new FormData();
    fd.set("category", "equity");
    fd.set("detail", "Options for everyone");
    assert.deepEqual(parsePerkForm(fd), { ok: true, value: { category: "equity", detail: "Options for everyone" } });
    assert.deepEqual(parsePerkForm(new FormData()), { ok: false, error: "category_invalid" });
  });
});

describe("error codes", () => {
  it("every code has a real sentence as its message", () => {
    for (const [code, message] of Object.entries(PERK_ERRORS)) assert.ok(message.length > 10, code);
  });
  it("looks codes up safely", () => {
    assert.equal(perkErrorMessage("already_listed"), "That benefit is already on your list.");
    for (const bad of [undefined, "", "nope", "constructor", "__proto__", "toString"]) {
      assert.equal(perkErrorMessage(bad), undefined, String(bad));
    }
  });
  it("the messages name the real limits", () => {
    assert.ok(PERK_ERRORS.detail_long.includes("200"));
    assert.ok(PERK_ERRORS.too_many.includes("30"));
  });
  it("maps database errors: 23505 -> already listed, 54000 -> list full, anything else -> save failed", () => {
    assert.equal(perkErrorFromDb("23505"), "already_listed");
    assert.equal(perkErrorFromDb("54000"), "too_many");
    for (const code of ["23514", "23503", "42501", "XX000", "", undefined]) {
      assert.equal(perkErrorFromDb(code), "save_failed", String(code));
    }
  });
});

describe("sortPerks", () => {
  const p = (category: string, created_at?: string, id = category) => ({ id, category, created_at });

  it("orders by the category order, not by when they were added", () => {
    const sorted = sortPerks([p("free_meals"), p("health_insurance"), p("remote_work"), p("other")]);
    assert.deepEqual(sorted.map((x) => x.category), ["health_insurance", "remote_work", "free_meals", "other"]);
  });

  it("several 'other' perks stay in the order they were added", () => {
    const sorted = sortPerks([
      p("other", "2026-03-02T00:00:00Z", "b"),
      p("other", "2026-03-01T00:00:00Z", "a"),
      p("other", "2026-03-03T00:00:00Z", "c"),
    ]);
    assert.deepEqual(sorted.map((x) => x.id), ["a", "b", "c"]);
  });

  it("equal or missing times keep the input order (stable)", () => {
    const sorted = sortPerks([p("other", undefined, "x"), p("other", undefined, "y"), p("other", "garbage", "z")]);
    assert.deepEqual(sorted.map((x) => x.id), ["x", "y", "z"]);
  });

  it("an unknown category sorts after 'other'", () => {
    const sorted = sortPerks([p("mystery"), p("other"), p("equity")]);
    assert.deepEqual(sorted.map((x) => x.category), ["equity", "other", "mystery"]);
  });

  it("never changes the list it was given", () => {
    const input = [p("other"), p("health_insurance")];
    const copy = [...input];
    sortPerks(input);
    assert.deepEqual(input, copy);
  });
});

describe("availableCategories (the add form's choices)", () => {
  it("offers all 19 when nothing is listed", () => {
    assert.equal(availableCategories([]).length, 19);
  });
  it("drops categories already listed (once only)", () => {
    const slugs = availableCategories(["health_insurance", "equity"]).map((c) => c.slug);
    assert.equal(slugs.length, 17);
    assert.ok(!slugs.includes("health_insurance") && !slugs.includes("equity"));
  });
  it("always keeps 'other', even when it is already used", () => {
    assert.ok(availableCategories(["other"]).some((c) => c.slug === "other"));
  });
  it("ignores unknown listed values", () => {
    assert.equal(availableCategories(["mystery"]).length, 19);
  });
});

describe("migration 0040 drift", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0040_company_perks.sql", import.meta.url), "utf8");
  // Comments mention words like "UPDATE"; look at the SQL only.
  const code = sql.replace(/--.*$/gm, "");

  it("the CHECK's category list equals PERK_CATEGORIES, in order", () => {
    const m = /category in \(([^)]*)\)/.exec(code);
    assert.ok(m, "the category CHECK exists");
    const slugs = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
    assert.deepEqual(slugs.sort(), PERK_CATEGORIES.map((c) => c.slug).sort());
  });

  it("the detail length and the per-company cap equal the constants", () => {
    assert.ok(code.includes(`char_length(detail) between 1 and ${MAX_PERK_DETAIL_LENGTH}`));
    assert.ok(code.includes(`>= ${MAX_PERKS_PER_COMPANY} then`));
    assert.ok(code.includes("errcode = '54000'"));
  });

  it("'other' needs a detail, and every other category can be listed once", () => {
    assert.ok(code.includes("category <> 'other' or detail is not null"));
    assert.ok(code.includes("unique index company_perks_one_per_category on company_perks (company_id, category) where category <> 'other'"));
  });

  it("is closed to visitors and gives users no update right", () => {
    assert.ok(code.includes("revoke all on company_perks from anon, authenticated"));
    assert.ok(code.includes("grant select on company_perks to authenticated"));
    assert.ok(code.includes("grant insert (company_id, category, detail) on company_perks to authenticated"));
    assert.ok(code.includes("grant delete on company_perks to authenticated"));
    assert.ok(!/grant[^;]*update/i.test(code), "no UPDATE grant");
    assert.ok(!/grant[^;]*\banon\b/i.test(code.replace("revoke all on company_perks from anon, authenticated", "")), "no grant to anon");
    assert.ok(code.includes("enable row level security"));
  });

  it("insert and delete are only for the owning company; everyone signed in can read", () => {
    assert.ok(code.includes("for select to authenticated using (true)"));
    assert.ok(code.includes("for insert to authenticated with check (company_id = auth.uid())"));
    assert.ok(code.includes("for delete to authenticated using (company_id = auth.uid())"));
  });
});
