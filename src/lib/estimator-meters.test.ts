// Tests for the usage meters and category labels.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CATEGORY_META, METERS, METER_BY_ID } from "./estimator-meters.ts";
import { CATEGORIES } from "./estimator-schema.ts";

describe("meters", () => {
  it("have unique ids, a known category and sane numbers", () => {
    assert.equal(new Set(METERS.map((m) => m.id)).size, METERS.length, "duplicate meter id");
    for (const m of METERS) {
      assert.ok((CATEGORIES as readonly string[]).includes(m.category), `${m.id}: unknown category`);
      assert.ok(m.perUser >= 0 && m.fixed >= 0, `${m.id}: negative usage`);
      assert.ok(m.label && m.unit, `${m.id}: needs a label and unit`);
    }
  });
  it("METER_BY_ID finds each meter", () => {
    assert.equal(METER_BY_ID.size, METERS.length);
    assert.equal(METER_BY_ID.get("emails")?.category, "email");
    assert.equal(METER_BY_ID.get("kv_commands")?.category, "cache");
    assert.equal(METER_BY_ID.get("nope"), undefined);
  });
  it("pin a few rules of thumb (policy numbers)", () => {
    const e = METER_BY_ID.get("emails");
    assert.deepEqual([e?.perUser, e?.fixed], [5, 0]);
    const db = METER_BY_ID.get("db_storage_gb");
    assert.deepEqual([db?.perUser, db?.fixed], [0.004, 0.1]);
    assert.equal(METER_BY_ID.get("seats")?.fixed, 1, "one developer seat to start");
    assert.equal(METER_BY_ID.get("domains_com")?.fixed, 1, "one .com domain to start");
  });
});

describe("CATEGORY_META", () => {
  it("covers every category with a label and blurb", () => {
    for (const c of CATEGORIES) {
      assert.ok(CATEGORY_META[c].label.length > 0, c);
      assert.ok(CATEGORY_META[c].blurb.length > 0, c);
    }
    assert.equal(Object.keys(CATEGORY_META).length, CATEGORIES.length);
  });
  it("starts with the usual web-app categories on and the rest off", () => {
    const on = CATEGORIES.filter((c) => CATEGORY_META[c].defaultOn).sort();
    assert.deepEqual(on, ["analytics", "auth", "database", "domains", "email", "errors", "hosting", "storage"]);
  });
});
