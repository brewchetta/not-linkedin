// Tests for src/lib/education.ts: the rules for education entries. Run with `npm test`.
//
// The limits must agree with migration 0026 (the `education` table's CHECKs); the drift tests read that file.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  EDUCATION_ERRORS,
  MAX_EDUCATION_TEXT_LENGTH,
  MAX_EDUCATION_YEAR,
  MIN_EDUCATION_YEAR,
  describeStudy,
  describeYears,
  educationErrorMessage,
  parseEducation,
  parseEducationForm,
  type EducationErrorCode,
} from "./education.ts";

const readProjectFile = (relativePath: string) => readFileSync(new URL(`../../${relativePath}`, import.meta.url), "utf8");

// A valid entry to tweak in each test.
const good = { school_name: "University of Nebraska Omaha", degree: "B.S.", field_of_study: "Computer Science", start_year: "2011", end_year: "2015" };

// Narrows a result to the error code, failing with a readable message if it was accepted.
function errorOf(raw: Record<string, unknown>): EducationErrorCode {
  const result = parseEducation(raw);
  assert.equal(result.ok, false, `expected a rejection for ${JSON.stringify(raw)}`);
  return (result as { ok: false; error: EducationErrorCode }).error;
}

describe("the limits", () => {
  it("are pinned: 120 characters, years 1950 to 2100", () => {
    assert.equal(MAX_EDUCATION_TEXT_LENGTH, 120);
    assert.equal(MIN_EDUCATION_YEAR, 1950);
    assert.equal(MAX_EDUCATION_YEAR, 2100);
  });

  it("match the CHECK constraints in migration 0026", () => {
    const sql = readProjectFile("supabase/migrations/0026_education.sql");
    // Three text columns, each limited to 120.
    const lengths = [...sql.matchAll(/char_length\(\w+\) between 1 and (\d+)/g)].map((m) => Number(m[1]));
    assert.deepEqual(lengths, [MAX_EDUCATION_TEXT_LENGTH, MAX_EDUCATION_TEXT_LENGTH, MAX_EDUCATION_TEXT_LENGTH]);
    // Both year columns use the same range.
    const ranges = [...sql.matchAll(/year between (\d+) and (\d+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    assert.deepEqual(ranges, [
      [MIN_EDUCATION_YEAR, MAX_EDUCATION_YEAR],
      [MIN_EDUCATION_YEAR, MAX_EDUCATION_YEAR],
    ]);
    // The end can't be before the start.
    assert.match(sql, /end_year >= start_year/);
  });

  it("migration 0026 gives anon nothing, lets signed-in users read everything and write only their own rows", () => {
    const sql = readProjectFile("supabase/migrations/0026_education.sql");
    assert.match(sql, /revoke all on education from anon, authenticated;/);
    assert.match(sql, /grant select, insert, update, delete on education to authenticated;/);
    assert.doesNotMatch(sql, /grant[^;]*\bto anon\b/i);
    assert.match(sql, /alter table education enable row level security;/);
    assert.match(sql, /create policy "read education" on education for select to authenticated using \(true\);/);
    assert.match(sql, /using \(person_id = auth\.uid\(\)\) with check \(person_id = auth\.uid\(\)\)/);
  });
});

describe("parseEducation: accepting", () => {
  it("accepts a full entry and returns the cleaned values with numbers for the years", () => {
    assert.deepEqual(parseEducation(good), {
      ok: true,
      value: { school_name: "University of Nebraska Omaha", degree: "B.S.", field_of_study: "Computer Science", start_year: 2011, end_year: 2015 },
    });
  });

  it("only the school is required: blank optional fields become null", () => {
    const result = parseEducation({ school_name: "Night School", degree: "", field_of_study: "   ", start_year: "", end_year: null });
    assert.deepEqual(result, { ok: true, value: { school_name: "Night School", degree: null, field_of_study: null, start_year: null, end_year: null } });
  });

  it("accepts years as numbers (from the import review screen) as well as strings (from the form)", () => {
    const result = parseEducation({ ...good, start_year: 2011, end_year: 2015 });
    assert.ok(result.ok);
    assert.equal(result.value.start_year, 2011);
  });

  it("an end year equal to the start year is fine; a start year with no end means still studying", () => {
    assert.ok(parseEducation({ ...good, start_year: "2015", end_year: "2015" }).ok);
    const ongoing = parseEducation({ ...good, start_year: "2023", end_year: "" });
    assert.ok(ongoing.ok);
    assert.equal(ongoing.value.end_year, null);
  });

  it("cleans the text: control characters removed, spaces collapsed", () => {
    const result = parseEducation({ ...good, school_name: "  Univ\u0000ersity   of\nX " });
    assert.ok(result.ok);
    assert.equal(result.value.school_name, "University ofX"); // the line break is removed, not turned into a space
  });
});

describe("parseEducation: the school", () => {
  it("is required: missing, blank, control characters only, or not a string", () => {
    for (const school of [undefined, null, "", "   ", "\u0000\u0001", 42, {}, ["x"]]) {
      assert.equal(errorOf({ ...good, school_name: school }), "school_missing", `${JSON.stringify(school)}`);
    }
  });

  it("allows exactly 120 characters and refuses 121", () => {
    assert.ok(parseEducation({ ...good, school_name: "s".repeat(120) }).ok);
    assert.equal(errorOf({ ...good, school_name: "s".repeat(121) }), "school_long");
  });

  it("counts whole characters, so 120 emoji are accepted", () => {
    assert.ok(parseEducation({ ...good, school_name: "😀".repeat(120) }).ok); // 240 UTF-16 units, 120 characters
    assert.equal(errorOf({ ...good, school_name: "😀".repeat(121) }), "school_long");
  });
});

describe("parseEducation: degree and field of study", () => {
  it("each allows exactly 120 characters and refuses 121, with its own error code", () => {
    assert.ok(parseEducation({ ...good, degree: "d".repeat(120) }).ok);
    assert.equal(errorOf({ ...good, degree: "d".repeat(121) }), "degree_long");
    assert.ok(parseEducation({ ...good, field_of_study: "f".repeat(120) }).ok);
    assert.equal(errorOf({ ...good, field_of_study: "f".repeat(121) }), "field_long");
  });

  it("a non-string optional value becomes null, never the text of an object", () => {
    const result = parseEducation({ ...good, degree: { toString: () => "evil" }, field_of_study: 7 });
    assert.ok(result.ok);
    assert.equal(result.value.degree, null);
    assert.equal(result.value.field_of_study, null);
  });
});

describe("parseEducation: the years", () => {
  it("accept both edges of the range and refuse one beyond each", () => {
    assert.ok(parseEducation({ ...good, start_year: "1950", end_year: "" }).ok);
    assert.ok(parseEducation({ ...good, start_year: "", end_year: "2100" }).ok);
    assert.equal(errorOf({ ...good, start_year: "1949", end_year: "" }), "year_invalid");
    assert.equal(errorOf({ ...good, start_year: "", end_year: "2101" }), "year_invalid");
  });

  it("refuse anything that is not a whole number, in either field", () => {
    for (const year of ["abc", "20.5", "2015.0", "+2015", "-2015", "2e3", "0x7e0", "20 15", "12345", "0", "0000", 2015.5, NaN, Infinity, true, {}, []]) {
      assert.equal(errorOf({ ...good, start_year: year, end_year: "" }), "year_invalid", `start ${String(year)}`);
      assert.equal(errorOf({ ...good, start_year: "", end_year: year }), "year_invalid", `end ${String(year)}`);
    }
  });

  it("refuse an end year before the start year (checked after both are valid)", () => {
    assert.equal(errorOf({ ...good, start_year: "2015", end_year: "2014" }), "years_order");
    // An invalid year is reported as invalid, not as an order problem.
    assert.equal(errorOf({ ...good, start_year: "2015", end_year: "1900" }), "year_invalid");
  });

  it("an end year alone is accepted (graduated in 2015, start unknown)", () => {
    const result = parseEducation({ ...good, start_year: "", end_year: "2015" });
    assert.ok(result.ok);
    assert.equal(result.value.start_year, null);
    assert.equal(result.value.end_year, 2015);
  });
});

describe("parseEducation: the order of checks", () => {
  it("reports the school problem first, then degree, field, year", () => {
    const allBad = { school_name: "", degree: "d".repeat(200), field_of_study: "f".repeat(200), start_year: "x", end_year: "y" };
    assert.equal(errorOf(allBad), "school_missing");
    assert.equal(errorOf({ ...allBad, school_name: "ok" }), "degree_long");
    assert.equal(errorOf({ ...allBad, school_name: "ok", degree: "ok" }), "field_long");
    assert.equal(errorOf({ ...allBad, school_name: "ok", degree: "ok", field_of_study: "ok" }), "year_invalid");
  });
});

describe("parseEducationForm", () => {
  it("reads the form fields by name", () => {
    const form = new FormData();
    for (const [key, value] of Object.entries(good)) form.set(key, value);
    assert.deepEqual(parseEducationForm(form), parseEducation(good));
  });

  it("a missing field behaves like a blank one", () => {
    const form = new FormData();
    form.set("school_name", "Only School");
    assert.deepEqual(parseEducationForm(form), { ok: true, value: { school_name: "Only School", degree: null, field_of_study: null, start_year: null, end_year: null } });
  });
});

describe("educationErrorMessage", () => {
  it("returns a sentence for every code the parser can produce", () => {
    for (const code of ["school_missing", "school_long", "degree_long", "field_long", "year_invalid", "years_order"]) {
      assert.ok(educationErrorMessage(code), code);
    }
    // ...plus "save_failed", which the Server Action uses when the database refuses (not a parser result).
    assert.ok(educationErrorMessage("save_failed"));
    assert.equal(Object.keys(EDUCATION_ERRORS).length, 7);
  });

  it("the sentences name the same numbers as the constants", () => {
    assert.match(EDUCATION_ERRORS.school_long, /120/);
    assert.match(EDUCATION_ERRORS.year_invalid, /1950/);
    assert.match(EDUCATION_ERRORS.year_invalid, /2100/);
  });

  it("returns nothing for free text, a missing value or an inherited name", () => {
    for (const code of [undefined, "", "Visit evil.example", "constructor", "__proto__", "toString", "SCHOOL_MISSING"]) {
      assert.equal(educationErrorMessage(code), undefined, String(code));
    }
  });
});

describe("describeStudy and describeYears", () => {
  it("join degree and field with a comma, and skip what is missing", () => {
    assert.equal(describeStudy({ degree: "B.S.", field_of_study: "Computer Science" }), "B.S., Computer Science");
    assert.equal(describeStudy({ degree: "B.S.", field_of_study: null }), "B.S.");
    assert.equal(describeStudy({ degree: null, field_of_study: "Computer Science" }), "Computer Science");
    assert.equal(describeStudy({ degree: null, field_of_study: null }), "");
  });

  it("show a range, a single year, 'present' for an open end, or nothing", () => {
    assert.equal(describeYears({ start_year: 2011, end_year: 2015 }), "2011 – 2015");
    assert.equal(describeYears({ start_year: 2015, end_year: 2015 }), "2015");
    assert.equal(describeYears({ start_year: 2023, end_year: null }), "2023 – present");
    assert.equal(describeYears({ start_year: null, end_year: 2015 }), "2015");
    assert.equal(describeYears({ start_year: null, end_year: null }), "");
  });
});
