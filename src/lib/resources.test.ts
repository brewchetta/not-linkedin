// Tests for the Resources index data and the "companies only" rule (the owner's rule, Dec 23 2026).
// A drift test checks every entry has a real page on disk, so the index can never link to a page that doesn't exist.
// Other drift tests read the SOURCE of every Resources page, Server Action, the nav bar, next.config.ts and migration 0064, so
// a new page or action can't forget the rule (`resources-access.ts` is `server-only`, so it can't be imported here; reading
// the source is the next best thing).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { COMPANIES_ONLY_MESSAGE, RESOURCES, RESOURCES_PATH, canUseResources, resourceHref } from "./resources.ts";

const appDir = (...parts: string[]) => fileURLToPath(new URL(`../app/${parts.join("/")}`, import.meta.url));
const readApp = (...parts: string[]) => readFileSync(appDir(...parts), "utf8");
const readRoot = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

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
  it("lists exactly these tools, in this order (the pitch deck designer left for /pitch-deck)", () => {
    assert.deepEqual(
      RESOURCES.map((r) => r.slug),
      ["cost-estimator", "brand-kit", "ad-generator", "social-calendar", "design-tools"],
    );
  });
  it("the index introduces itself to companies, the only accounts that can see the list (the owner's wording, Dec 23 2026)", () => {
    const index = readApp("resources", "page.tsx");
    assert.ok(index.includes("<p>Tools and guides for companies building their brand.</p>"));
    assert.ok(!/for people/.test(index), "the index must not address people");
  });
  it("every entry has a page, and the index page exists", () => {
    assert.ok(existsSync(appDir("resources", "page.tsx")), "index page missing");
    for (const r of RESOURCES) assert.ok(existsSync(appDir("resources", r.slug, "page.tsx")), `no page for ${r.slug}`);
  });
});

describe("canUseResources: companies only", () => {
  it("lets in an exact \"company\"", () => {
    assert.equal(canUseResources("company"), true);
  });
  it("refuses a person, other spellings, and empty, unknown or missing values (refuse what we don't recognise)", () => {
    for (const other of ["person", "Company", "COMPANY", " company", "company ", "admin", "", null, undefined]) {
      assert.equal(canUseResources(other), false, `${JSON.stringify(other)} must be refused`);
    }
  });
  it("has one fixed sentence for a refusal", () => {
    assert.equal(COMPANIES_ONLY_MESSAGE, "Resources are for company accounts.");
  });
});

describe("DRIFT: every way in checks the rule", () => {
  it("the index and every resource page ask `mayUseResources()` before drawing anything, and show the note on a no", () => {
    const pages = [["resources", "page.tsx"], ...RESOURCES.map((r) => ["resources", r.slug, "page.tsx"])];
    for (const parts of pages) {
      const source = readApp(...parts);
      const where = parts.join("/");
      assert.match(source, /if \(!\(await mayUseResources\(\)\)\) return <ResourcesForCompanies title="[^"]+" \/>;/, `${where} is not gated`);
      // The check is the first thing the page does: nothing (no saved kits, no data) is read before it.
      const body = source.slice(source.indexOf("export default async function"));
      assert.ok(body.indexOf("mayUseResources()") < body.indexOf("return (") || !body.includes("return ("), `${where}: check first`);
      if (body.includes("loadSavedKits()")) assert.ok(body.indexOf("mayUseResources()") < body.indexOf("loadSavedKits()"), `${where}: check before reading kits`);
    }
  });

  it("the page helper reads the account type from the caller's own session and uses the shared rule", () => {
    const source = readFileSync(new URL("./resources-access.ts", import.meta.url), "utf8");
    assert.match(source, /^import "server-only";$/m);
    assert.match(source, /\.from\("accounts"\)\.select\("account_type"\)\.eq\("id", userId\)/);
    assert.match(source, /return canUseResources\(data\?\.account_type\);/);
    assert.ok(!source.includes("createAdminClient"), "no admin client: the account reads its own row");
  });

  // Every Server Action the Resources pages call, and the step it must check BEFORE (the first thing that spends or writes).
  const GATED: { file: string; fn: string; before: string }[] = [
    { file: "creative-actions.ts", fn: "generateBrandKit", before: "parseBriefForm(formData)" },
    { file: "creative-actions.ts", fn: "regeneratePalette", before: "takeAllBudgets(" },
    { file: "ad-actions.ts", fn: "generateAdCopy", before: "takeAllBudgets(" },
    { file: "social-calendar-actions.ts", fn: "generateSocialCalendar", before: "parseCalendarBrief(" },
    { file: "name-check-actions.ts", fn: "checkBrandName", before: "takeAllBudgets(" },
    { file: "brand-kit-actions.ts", fn: "saveBrandKit", before: "takeBudget(" },
    { file: "design-tools-actions.ts", fn: "importFromFigma", before: "parseFigmaFileUrl(" },
  ];
  const functionBody = (file: string, fn: string) => {
    const source = readApp(file);
    const start = source.indexOf(`export async function ${fn}(`);
    assert.ok(start >= 0, `${file} has ${fn}`);
    const next = source.indexOf("export async function", start + 1);
    return source.slice(start, next < 0 ? undefined : next);
  };

  for (const { file, fn, before } of GATED) {
    it(`${fn} (${file}) refuses a non-company before ${before}, logs it, and answers companies_only`, () => {
      const body = functionBody(file, fn);
      const gate = body.indexOf("if (!(await accountMayUseResources(supabase, ");
      assert.ok(gate >= 0, `${fn} has no companies-only check`);
      assert.ok(gate < body.indexOf(before), `${fn}: the check must come before ${before}`);
      // The `if` block: from the check to its closing brace (two spaces in, at the start of a line).
      const refusal = body.slice(gate, body.indexOf("\n  }\n", gate));
      assert.match(refusal, /type: "access\.denied"/);
      assert.match(refusal, /"companies_only"/);
    });
  }

  it("the other side of the line: deleting a kit and the photo search stay open to every account (the owner's choice)", () => {
    // A person keeps kits saved before the rule and must be able to delete them; the photos serve the people-only pitch deck too.
    assert.ok(!functionBody("brand-kit-actions.ts", "deleteBrandKit").includes("accountMayUseResources"));
    assert.ok(!readApp("ad-image-actions.ts").includes("accountMayUseResources"));
  });

  it("the nav bar shows Resources to companies only and the pitch deck to everyone else", () => {
    const nav = readApp("_components", "SiteNav.tsx");
    assert.ok(nav.includes('...(user.isCompany ? [{ href: "/resources", label: "Resources" }] : []),'), "Resources link is not company-only");
    assert.ok(nav.includes('...(user.isCompany ? [] : [{ href: "/pitch-deck", label: "Pitch deck" }]),'), "Pitch deck link is not people-only");
  });
});

describe("the pitch deck designer moved to /pitch-deck (people only)", () => {
  it("has its own page, and no page is left under /resources", () => {
    assert.ok(existsSync(appDir("pitch-deck", "page.tsx")));
    assert.ok(!existsSync(appDir("resources", "pitch-deck", "page.tsx")));
  });
  it("the old address redirects permanently to the new one, so old links keep working", () => {
    assert.ok(readRoot("next.config.ts").includes('{ source: "/resources/pitch-deck", destination: "/pitch-deck", permanent: true }'));
  });
  it("is still people only in the page and in both Server Actions", () => {
    const page = readApp("pitch-deck", "page.tsx");
    const action = readApp("pitch-actions.ts");
    assert.match(page, /account_type !== "person"/);
    assert.equal(action.match(/account_type !== "person"/g)?.length, 2, "both pitch actions check");
  });
  it("offers built-in themes only: no saved brand kits (people can't make them any more)", () => {
    for (const source of [readApp("pitch-deck", "page.tsx"), readApp("_components", "PitchDesigner.tsx")]) {
      assert.ok(!/savedKits|loadSavedKits|SavedKit/.test(source));
    }
  });
});

describe("DRIFT: migration 0064 puts the same rule in the database", () => {
  const sql = readRoot("supabase/migrations/0064_brand_kits_companies_only.sql");
  it("save_brand_kit refuses anything but exactly 'company' with 42501, before the insert", () => {
    const check = sql.indexOf("account_type = 'company'");
    assert.ok(check >= 0, "compares the exact value 'company'");
    assert.match(sql, /raise exception 'only company accounts can save a brand kit' using errcode = '42501';/);
    assert.ok(check < sql.indexOf("insert into brand_kits"), "the check comes before the insert");
  });
  it("reads only the caller's own row and still never takes an owner from the caller", () => {
    assert.match(sql, /where id = v_uid and account_type = 'company'/);
    assert.match(sql, /values \(v_uid, /);
  });
  it("keeps the function closed to signed-out visitors", () => {
    assert.match(sql, /revoke execute on function save_brand_kit\(text, text, text\[\], jsonb, text\) from public, anon;/);
  });
});
