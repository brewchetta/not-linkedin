"use server";

// The Server Action behind the "Brand identity starter kit" (Resources > Brand kit). See "Brand identity
// starter kit" in CLAUDE.md.
//
// ONE STEP: the person writes a short brief and ticks a few optional choices; we ask Claude for a kit; our code
// checks the answer; the page shows it. Up to 3 inspiration images/PDFs may be attached as an OPTIONAL extra (a kit
// never needs them). NOTHING IS STORED (no table, no file): files are read into memory and forgotten, and the kit lives
// only in the page until the person leaves it.
//
// THE RULES THIS ACTION FOLLOWS (the same as resume-import-actions.ts and screening-actions.ts)
//   - Who is calling comes from the SESSION, never from the form. Only a COMPANY may use it (Resources are companies-only,
//     the owner's rule, Dec 23 2026): `accountMayUseResources` is checked first, before anything is spent.
//   - The brief is untrusted text: it goes through `parseBriefForm`, and it reaches Claude only in the `user`
//     turn, inside the DATA markers (see buildKitRequest in src/lib/creative-brief.ts).
//   - Claude's answer is untrusted too: `parseBrandKitReply` checks every value, then `screenKit` checks the
//     words (the model proposes, our code decides).
//   - The budget is taken BEFORE the paid Claude call, and nothing private is logged: never the brief and never
//     a word of the generated kit (see security-log.ts). The log records only "who made a kit" and failure reasons.
//   - A failed or refused attempt stores nothing, so the person can simply press the button again.
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { accountMayUseResources } from "@/lib/resources-access";
import { takeAllBudgets } from "@/lib/api-budget";
import { SHARED_BUDGETS, perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { callClaude } from "@/lib/claude-chat";
import { buildPaletteRequest, paletteTexts, parsePaletteReply, parseRegenInput, type PaletteRegenState } from "@/lib/palette-regen";
import { screenAll } from "@/lib/output-screen";
import { INSPIRATION_FIELD, isEmptyPick, parseInspirationFiles } from "@/lib/inspiration-files";
import {
  applyChosenName,
  buildKitRequest,
  checkSwatches,
  echoValues,
  kitTextContrast,
  parseBrandKitReply,
  parseBriefForm,
  screenKit,
  type GenerateErrorCode,
  type GenerateState,
} from "@/lib/creative-brief";

// Called by the brief form (a Client Component using `useActionState`), so it takes the previous state first
// and the form second.
export async function generateBrandKit(_previous: GenerateState, formData: FormData): Promise<GenerateState> {
  // Signed in? (The proxy already redirects signed-out visitors, but a Server Action can be called directly,
  // so we check again here.)
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  const userId = data.user.id;

  // What the person typed, kept so a refusal can refill the form.
  const values = echoValues(formData);
  const fail = (error: GenerateErrorCode): GenerateState => ({ status: "error", error, values });

  // 0. COMPANIES ONLY (Resources are for company accounts, the owner's rule, Dec 23 2026). The page already shows anyone else a note
  // instead of the form, but a Server Action can be called directly by anyone signed in, so the rule is checked HERE, from the
  // account row (never the form), before anything is spent. A refusal is logged with the actor only.
  if (!(await accountMayUseResources(supabase, userId))) {
    await logSecurityEvent({ type: "access.denied", actorId: userId, subject: "brand_kit.generate" });
    return fail("companies_only");
  }

  // 1. The brief itself: the typed text AND the guided choices (cheap checks first: nothing is spent on a bad form).
  const parsed = parseBriefForm(formData);
  if (!parsed.ok) return fail(parsed.error);

  // 1b. The attached inspiration files (OPTIONAL). A blank file input still sends one empty entry, so those are
  // dropped. The browser's file type is NOT trusted: `parseInspirationFiles` decides from the real first bytes and
  // sizes. The files are read into memory only (the body is already capped at 6 MB by next.config.ts) and never stored.
  const picks = formData.getAll(INSPIRATION_FIELD).filter((v): v is File => v instanceof File && !isEmptyPick(v));
  const parsedFiles = parseInspirationFiles(await Promise.all(picks.map(async (f) => new Uint8Array(await f.arrayBuffer()))));
  if (!parsedFiles.ok) {
    // The reason word and how many files only: never a file name or its contents.
    await logSecurityEvent({ type: "upload.rejected", actorId: userId, subject: "brand_kit", details: { reason: parsedFiles.error, files: picks.length } });
    return fail(parsedFiles.error);
  }

  // 2. The feature needs the Claude key. Without it nothing is spent and the person is told it's unavailable.
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return fail("not_configured");

  // 3. Budget BEFORE the paid call: this person first, then the whole app. (A refusal is logged by takeAllBudgets.)
  if (!(await takeAllBudgets([perAccountBudget.creativeGenerate(userId), SHARED_BUDGETS.creativeCalls]))) return fail("rate_limited");

  // 4. Ask Claude. The tool is offered, not forced (the API rejects a forced choice for this model); the request
  // is built in one place so a test can pin that. A failed call stores nothing.
  const result = await callClaude(apiKey, buildKitRequest(parsed.brief, parsedFiles.files));
  if (!result.ok) {
    // The reason and HTTP status only: nothing from the brief.
    await logSecurityEvent({ type: "external.failed", actorId: userId, subject: "anthropic", details: { reason: result.reason, status: result.status ?? null } });
    return fail("read_failed");
  }

  // 5. Check the answer. One bad value refuses the whole draft; the log says which kind of problem, never the text.
  const kitResult = parseBrandKitReply(result.reply);
  if (!kitResult.ok) {
    await logSecurityEvent({ type: "external.failed", actorId: userId, subject: "anthropic", details: { reason: "bad_answer", status: null, code: kitResult.error } });
    return fail("read_failed");
  }

  // 6. A name the person already had wins over the model's (the prompt asks for it; this makes sure), THEN check the
  // words of the whole kit. The person just sees "try again"; the log records the category of the problem only.
  const kit = applyChosenName(kitResult.kit, parsed.brief);
  const problem = screenKit(kit);
  if (problem !== null) {
    await logSecurityEvent({ type: "creative.blocked", actorId: userId, details: { category: problem } });
    return fail("unusable");
  }

  // 7. Success. Logged with the actor only (the font pairing, a value from OUR list, and how many files): never the
  // brief, the choices, a file name or the kit.
  await logSecurityEvent({ type: "creative.generated", actorId: userId, details: { font: kit.fonts.id, files: parsedFiles.files.length } });
  return {
    status: "done",
    kit,
    swatches: checkSwatches(kit.palette),
    textContrast: kitTextContrast(kit),
    values,
  };
}

// "Another palette": the editor sends the brief and the kit's current name, tagline and palette (plain values, not a
// form), and gets back a DIFFERENT validated palette. Same rules as `generateBrandKit`: the person comes from the
// session; everything received is untrusted and re-checked (`parseRegenInput`); the budget is taken BEFORE the paid
// call; the answer is validated (`parsePaletteReply`) and its colour names language-checked; nothing is stored and
// nothing private is logged.
export async function regeneratePalette(raw: unknown): Promise<PaletteRegenState> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  const userId = data.user.id;
  const fail = (error: GenerateErrorCode): PaletteRegenState => ({ status: "error", error });

  // 0. COMPANIES ONLY (Resources are for company accounts, the owner's rule, Dec 23 2026). The page already shows anyone else a note
  // instead of the form, but a Server Action can be called directly by anyone signed in, so the rule is checked HERE, from the
  // account row (never the form), before anything is spent. A refusal is logged with the actor only.
  if (!(await accountMayUseResources(supabase, userId))) {
    await logSecurityEvent({ type: "access.denied", actorId: userId, subject: "brand_kit.regenerate" });
    return fail("companies_only");
  }

  // 1. What we were sent (cheap checks first). A browser can send anything, so a bad shape is simply refused.
  const input = parseRegenInput(raw);
  if (input === null) return fail("read_failed");

  // 2. The key, then the budget (this person, then the whole app), BEFORE the paid call.
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return fail("not_configured");
  if (!(await takeAllBudgets([perAccountBudget.creativeGenerate(userId), SHARED_BUDGETS.creativeCalls]))) return fail("rate_limited");

  // 3. Ask Claude (tool offered, not forced).
  const result = await callClaude(apiKey, buildPaletteRequest(input));
  if (!result.ok) {
    await logSecurityEvent({ type: "external.failed", actorId: userId, subject: "anthropic", details: { reason: result.reason, status: result.status ?? null } });
    return fail("read_failed");
  }

  // 4. Check the answer: a valid, really different palette.
  const answer = parsePaletteReply(result.reply, input.palette);
  if (!answer.ok) {
    await logSecurityEvent({ type: "external.failed", actorId: userId, subject: "anthropic", details: { reason: "bad_answer", status: null, code: answer.error } });
    return fail("read_failed");
  }

  // 5. Check the words (the colour names). The log records the category only.
  const problem = screenAll(paletteTexts(answer.palette));
  if (problem !== null) {
    await logSecurityEvent({ type: "creative.blocked", actorId: userId, details: { category: problem } });
    return fail("unusable");
  }

  await logSecurityEvent({ type: "creative.generated", actorId: userId, details: { part: "colours" } });
  return { status: "done", palette: answer.palette };
}
