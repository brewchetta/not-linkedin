// Tests for the Resources index data. A drift test checks every entry has a real page on disk,
// so the index can never link to a page that doesn't exist.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { RESOURCES, RESOURCES_PATH, resourceHref, resourcesFor } from "./resources.ts";

const appDir = (...parts: string[]) => fileURLToPath(new URL(`../app/${parts.join("/")}`, import.meta.url));

describe("RESOURCES", () => {
  it("builds addresses under /resources", () => {
    assert.equal(RESOURCES_PATH, "/resources");
    assert.equal(resourceHref("cost-estimator"), "/resources/cost-estimator");
  });
  it("has well-formed, unique entries", () => {
    assert.ok(RESOURCES.length >= 1);
    assert.equal(new Set(RESOURCES.map((r) => r.slug)).size, RESOURCES.length, "duplicate slug");
    for (const r of RESOURCES) {
      assert.match(r.slug, /^[a-z0-9]+(-[a-z0-9]+)*$/, `bad slug ${r.slug}`);
      assert.ok(r.title.length > 0 && r.description.length > 0, r.slug);
    }
  });
  it("every entry has a page, and the index page exists", () => {
    assert.ok(existsSync(appDir("resources", "page.tsx")), "index page missing");
    for (const r of RESOURCES) assert.ok(existsSync(appDir("resources", r.slug, "page.tsx")), `no page for ${r.slug}`);
  });
  it("the nav bar links to the index", () => {
    // The links live in the shared nav component (both looks draw the same list).
    const nav = readFileSync(appDir("_components", "SiteNav.tsx"), "utf8");
    assert.ok(nav.includes('href: "/resources"'), "SiteNav.tsx has no /resources link");
  });

  it("the pitch deck designer is for people only: a person sees it, a company and every other value don't", () => {
    const pitch = RESOURCES.find((r) => r.slug === "pitch-deck");
    assert.equal(pitch?.audience, "person");
    assert.ok(resourcesFor("person").some((r) => r.slug === "pitch-deck"));
    for (const other of ["company", "Person", "PERSON", "admin", "", null, undefined]) {
      assert.ok(!resourcesFor(other).some((r) => r.slug === "pitch-deck"), `${String(other)} must not see it`);
    }
  });
  it("every other resource is still listed for everyone, in the same order", () => {
    const everyone = RESOURCES.filter((r) => r.audience === undefined).map((r) => r.slug);
    assert.deepEqual(everyone, ["cost-estimator", "brand-kit", "ad-generator", "design-tools"]);
    for (const kind of ["person", "company", null]) assert.deepEqual(resourcesFor(kind).filter((r) => r.audience === undefined).map((r) => r.slug), everyone);
  });
  it("the people-only rule is also enforced by the page and by the Server Action (the index only hides the card)", () => {
    const page = readFileSync(appDir("resources", "pitch-deck", "page.tsx"), "utf8");
    const action = readFileSync(appDir("pitch-actions.ts"), "utf8");
    for (const source of [page, action]) assert.match(source, /account_type !== "person"/);
    assert.match(readFileSync(appDir("resources", "page.tsx"), "utf8"), /resourcesFor\(/);
  });
});
