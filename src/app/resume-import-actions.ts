"use server";

// Server Actions for "import details from my resume" (see "Resume import" in CLAUDE.md).
//
// TWO STEPS, BOTH USER-INITIATED
//   1. `extractResumeData`: the person agreed on the consent screen and chose which kinds of detail may be
//      read. We read their saved resume with Claude and hand the proposed rows back to the page. NOTHING
//      is saved.
//   2. `applyResumeImport`: the person reviewed the rows and ticked the ones they want. We save those.
//
// THE RULES EVERY ACTION FOLLOWS (the same as screening-actions.ts)
//   - Who is calling comes from the SESSION, never from the browser. The resume file and every row is read
//     or written with the person's OWN client, so Row Level Security (migration 0025 for the file, 0001 /
//     0026 for the profile tables) is a second lock behind our own checks. There is no admin client here.
//   - Everything the model says, and everything the review screen sends back, is untrusted: it goes through
//     the checks in src/lib/resume-import.ts (the model proposes, our code decides).
//   - Budget is taken BEFORE the paid Claude call, and nothing private is logged: counts only, never the
//     resume text or any row (see security-log.ts).
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { takeAllBudgets } from "@/lib/api-budget";
import { SHARED_BUDGETS, perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { SCREENING_MODEL, callClaude, pdfDocumentBlock } from "@/lib/claude-chat";
import { MAX_RESUME_BYTES, looksLikePdf } from "@/lib/resume";
import {
  IMPORT_TOOL_NAME,
  IMPORT_USER_INSTRUCTION,
  buildImportSystemPrompt,
  buildImportTool,
  buildPreview,
  countPreview,
  hasAnyItems,
  jobKey,
  parseApplyRequest,
  parseCategories,
  parseExtractedResume,
  schoolKey,
  skillKey,
  type ApplyOutcome,
  type ExistingKeys,
  type ExtractState,
  type ImportErrorCode,
} from "@/lib/resume-import";

// Reading a long resume and writing up to 20 jobs takes longer than a chat turn, so ask for 90 seconds
// (claude-chat.ts keeps the request inside its own ceiling). The token cap is generous: 20 jobs with a
// short description each, 30 skills and 10 schools come to a few thousand tokens.
const IMPORT_TIMEOUT_MS = 90_000;
const IMPORT_MAX_TOKENS = 8000;

// The signed-in person's client and id, or a redirect to the login page.
async function requireUser() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  return { supabase, user: data.user };
}

type UserClient = Awaited<ReturnType<typeof requireUser>>["supabase"];

// Is this account a person? (`people` has a row exactly for person accounts; the user's own client may read it.)
async function isPerson(supabase: UserClient, userId: string): Promise<boolean> {
  const { data } = await supabase.from("people").select("account_id").eq("account_id", userId).maybeSingle();
  return !!data;
}

// What the person already has, as comparison keys, read with their own client. Used to flag rows that are
// already on the profile and to avoid adding the same thing twice.
async function loadExistingKeys(supabase: UserClient, userId: string): Promise<ExistingKeys> {
  const [{ data: jobs }, { data: skills }, { data: schools }] = await Promise.all([
    supabase.from("work_experiences").select("company_name, title, start_date").eq("person_id", userId),
    supabase.from("person_skills").select("skills(name)").eq("person_id", userId),
    supabase.from("education").select("school_name, degree, field_of_study").eq("person_id", userId),
  ]);
  return {
    jobs: new Set((jobs ?? []).map((j) => jobKey(j))),
    skills: new Set(
      (skills ?? [])
        .map((r) => (r.skills as unknown as { name: string } | null)?.name)
        .filter((name): name is string => !!name)
        .map(skillKey),
    ),
    schools: new Set((schools ?? []).map((e) => schoolKey(e))),
  };
}

const fail = (error: ImportErrorCode): ExtractState => ({ status: "error", error });

// ---------- Step 1: read the resume ----------

// Called by the consent form (a Client Component using `useActionState`), so it takes the previous state
// first and the form second.
export async function extractResumeData(_previous: ExtractState, formData: FormData): Promise<ExtractState> {
  const { supabase, user } = await requireUser();

  // The person agreed on the consent screen. The browser's `required` is only a convenience, so the
  // SERVER checks the box too, and that at least one kind of detail was chosen. Only the chosen kinds are
  // asked of the model and shown.
  if (formData.get("consent") !== "on") return fail("consent_missing");
  const categories = parseCategories(formData);
  if (categories.length === 0) return fail("nothing_selected");

  // The feature needs the Claude key. (No service-role key is needed: everything runs on the person's own session.)
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return fail("not_configured");

  // Only people have resumes. The page doesn't offer the form to companies, so reaching this is unusual.
  if (!(await isPerson(supabase, user.id))) {
    await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "resume.import" });
    return fail("not_person");
  }

  // The person's own saved resume (RLS: you can only read your own row and your own file).
  const { data: record } = await supabase.from("person_resumes").select("storage_path").eq("person_id", user.id).maybeSingle();
  if (!record) return fail("no_resume");
  const { data: file, error: downloadError } = await supabase.storage.from("resumes").download(record.storage_path);
  if (downloadError || !file) {
    await logSecurityEvent({ type: "external.failed", actorId: user.id, subject: "supabase.resume_import_download", details: { code: "download_failed" } });
    return fail("download_failed");
  }
  // Re-check what we are about to send to a third party: size, and the real first bytes (the upload checked
  // these too, but the bytes in Storage are the thing that leaves our system, so look again).
  if (file.size === 0 || file.size > MAX_RESUME_BYTES) return fail("not_pdf");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!looksLikePdf(bytes)) return fail("not_pdf");

  // Budget BEFORE the paid call: per person first, then the whole app. (A refusal is logged in takeAllBudgets.)
  if (!(await takeAllBudgets([perAccountBudget.resumeImport(user.id), SHARED_BUDGETS.resumeImportCalls]))) return fail("rate_limited");

  // The PDF goes in the user turn as a document block; the rules are in the system prompt; and the model
  // MUST answer by calling our tool, so there is no free text to parse.
  const result = await callClaude(apiKey, {
    model: SCREENING_MODEL,
    system: buildImportSystemPrompt(categories),
    messages: [{ role: "user", content: [pdfDocumentBlock(bytes), { type: "text", text: IMPORT_USER_INSTRUCTION }] }],
    maxTokens: IMPORT_MAX_TOKENS,
    tools: [buildImportTool(categories)],
    toolChoice: { type: "tool", name: IMPORT_TOOL_NAME },
    timeoutMs: IMPORT_TIMEOUT_MS,
  });
  if (!result.ok) {
    // The reason and HTTP status only: nothing from the resume.
    await logSecurityEvent({ type: "external.failed", actorId: user.id, subject: "anthropic", details: { reason: result.reason, status: result.status ?? null } });
    return fail("read_failed");
  }

  // Its answer is UNTRUSTED until parseExtractedResume has checked every value.
  const call = result.reply.toolCalls.find((c) => c.name === IMPORT_TOOL_NAME);
  const parsed = call ? parseExtractedResume(call.input, categories, new Date()) : null;
  if (!parsed) {
    await logSecurityEvent({ type: "external.failed", actorId: user.id, subject: "anthropic", details: { reason: "bad_answer", status: null } });
    return fail("read_failed");
  }

  const preview = buildPreview(parsed, await loadExistingKeys(supabase, user.id));
  // Counts only, never the rows. Logged even when nothing was found, so "the model found nothing" is visible.
  await logSecurityEvent({ type: "resume.import_read", actorId: user.id, details: countPreview(preview) });
  if (!hasAnyItems(parsed)) return fail("unreadable");

  return { status: "review", categories, preview };
}

// ---------- Step 2: add the rows the person chose ----------

// Called from the review screen (a Client Component) with the TICKED rows. On success it redirects to the
// edit page (so it never returns); on a problem it returns an error code to show.
export async function applyResumeImport(raw: unknown): Promise<ApplyOutcome> {
  const { supabase, user } = await requireUser();

  if (!(await isPerson(supabase, user.id))) {
    await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "resume.import_apply" });
    return { ok: false, error: "not_person" };
  }

  // The rows come from the browser, which a person (or a script) can change freely: check them all again.
  const request = parseApplyRequest(raw, new Date());
  if (!request.ok) return { ok: false, error: request.error };

  // Skip anything already on the profile (a double click, or a second import of the same resume).
  const existing = await loadExistingKeys(supabase, user.id);
  const jobs = request.data.jobs.filter((j) => !existing.jobs.has(jobKey(j)));
  const skills = request.data.skills.filter((name) => !existing.skills.has(skillKey(name)));
  const schools = request.data.education.filter((e) => !existing.schools.has(schoolKey(e)));

  const saveFailed = async (what: string): Promise<ApplyOutcome> => {
    await logSecurityEvent({ type: "external.failed", actorId: user.id, subject: `supabase.resume_import_${what}` });
    return { ok: false, error: "save_failed" };
  };

  // Work experience: one insert for all rows (all or nothing). `person_id` is OUR id from the session; the
  // table's policy only lets you insert rows for yourself.
  if (jobs.length > 0) {
    const { error } = await supabase.from("work_experiences").insert(
      jobs.map((j) => ({
        person_id: user.id,
        title: j.title,
        company_name: j.company_name,
        employment_type: j.employment_type,
        start_date: j.start_date,
        end_date: j.end_date,
        description: j.description,
      })),
    );
    if (error) return saveFailed("jobs");
  }

  // Education: the same.
  if (schools.length > 0) {
    const { error } = await supabase.from("education").insert(schools.map((e) => ({ person_id: user.id, ...e })));
    if (error) return saveFailed("education");
  }

  // Skills: the same find-or-create as `addSkill` (actions.ts). The `skills` table is one shared list; a name
  // that exists in any capitalisation is reused. (The skill pattern in resume-import.ts excludes the
  // characters that are wildcards in `ilike`, so the lookup below matches the name and nothing else.)
  if (skills.length > 0) {
    const skillIds: string[] = [];
    for (const name of skills) {
      let { data: skill } = await supabase.from("skills").select("id").ilike("name", name).maybeSingle();
      if (!skill) {
        const created = await supabase.from("skills").insert({ name }).select("id").single();
        skill = created.data;
        // Someone else added the same name a moment ago (the name column is unique): use theirs.
        if (!skill && created.error?.code === "23505") skill = (await supabase.from("skills").select("id").eq("name", name).maybeSingle()).data;
      }
      if (!skill) return saveFailed("skills");
      skillIds.push(skill.id);
    }
    const { error } = await supabase.from("person_skills").upsert(skillIds.map((skill_id) => ({ person_id: user.id, skill_id })));
    if (error) return saveFailed("skills");
  }

  // Counts only. The notice on the edit page is built from the same three numbers.
  const counts = { jobs: jobs.length, skills: skills.length, schools: schools.length };
  await logSecurityEvent({ type: "resume.import_applied", actorId: user.id, details: counts });
  revalidatePath("/profile/edit");
  redirect(`/profile/edit?import=done&import_jobs=${counts.jobs}&import_skills=${counts.skills}&import_schools=${counts.schools}#experience`);
}
