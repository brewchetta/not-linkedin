// Tests for src/lib/search-scope.ts: who may search for what on /search. Run with `npm test`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { canSearchPeople, effectiveSearchType, type SearchType } from "./search-scope.ts";

describe("canSearchPeople", () => {
  it("is true only for a company account", () => {
    assert.equal(canSearchPeople("company"), true);
  });
  it("is false for a person and for anything unknown (the safe, narrower answer)", () => {
    for (const value of ["person", "", "Company", "COMPANY", "admin", "constructor", null, undefined]) {
      assert.equal(canSearchPeople(value), false, JSON.stringify(value));
    }
  });
});

describe("effectiveSearchType", () => {
  const requests: SearchType[] = ["", "person", "company"];

  it("a company keeps exactly what it asked for", () => {
    for (const requested of requests) assert.equal(effectiveSearchType("company", requested), requested, `requested ${JSON.stringify(requested)}`);
  });

  it("a person is always limited to companies, whatever the address bar says", () => {
    for (const requested of requests) assert.equal(effectiveSearchType("person", requested), "company", `requested ${JSON.stringify(requested)}`);
  });

  it("an unknown or missing account type is limited to companies too", () => {
    for (const accountType of [null, undefined, "", "admin"]) {
      for (const requested of requests) {
        assert.equal(effectiveSearchType(accountType, requested), "company", `${JSON.stringify(accountType)} / ${JSON.stringify(requested)}`);
      }
    }
  });
});
