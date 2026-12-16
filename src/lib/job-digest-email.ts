// Builds the "your recommended job matches" email: the subject, an HTML version and a plain-text
// version. Pure TypeScript (no framework imports), so `npm test` can test it.
//
// THE LOOK
// It borrows the site's "worker-owned LP" design (see src/app/globals.css and the Job matches
// page): ink black and bone paper, signal red, huge condensed shouting type, small
// monospace labels, a big percentage block per job (red for 70%+, bone for 40%+, outlined
// below, exactly like `scoreBlock` on /matches), bone "have it" skill chips and dashed "missing"
// chips, square corners and hard offset "shadows".
//
// WHY IT IS BUILT FROM TABLES AND INLINE STYLES
// Email programs are not browsers. Gmail and Outlook ignore most <style> blocks and Tailwind
// classes, Outlook lays things out with Word's engine, and none of them load our web fonts or
// support `box-shadow`. So: layout tables, `style="..."` on every element, system fonts that
// look similar (Impact for Anton, Arial for Archivo, Courier for Space Mono), and the offset
// shadow is faked with a thick right and bottom border on a wrapper cell.
//
// SAFETY
// Everything that comes from outside (job titles and companies from JobYap, skill names typed by
// users, the person's display name) goes through `escapeHtml`, and links must be https
// (`safeHttpsUrl`), so a hostile job posting can't inject markup or a `javascript:` link.

import type { DigestSection } from "./job-digest-sections.ts";

// The palette (the same four colours as the website's @theme tokens).
const INK = "#0B0B0B";
const BONE = "#F1EBDD";
const SIGNAL = "#E2241F"; // the site's one red (Dec 16 2026); text on it is ink, never white
const MUTED = "#C9C2AF";

// System-font stand-ins for the website's fonts (see the note above).
const DISPLAY = "Impact, Haettenschweiler, 'Arial Narrow Bold', 'Arial Narrow', sans-serif";
const SANS = "Arial, Helvetica, sans-serif";
const MONO = "'Courier New', Courier, monospace";

// How many skill chips to show per list before saying "+N more". Keeps a long list from
// turning one job into a wall of chips.
export const MAX_SKILLS_SHOWN = 8;

export type DigestSkill = { name: string; tier: "required" | "normal" | "preferred" };

// One recommended job, already scored. `score` is the 0-99 percentage from matchSkills.
export type DigestJob = {
  title: string;
  company: string;
  locations: string[];
  salary: string | null;
  url: string; // the job's page
  applyUrl: string | null;
  score: number;
  covered: DigestSkill[];
  missing: DigestSkill[];
};

export const DIGEST_SUBJECT_PREFIX = "Your job matches";
// Used when there are no job matches today but the extra sections (see job-digest-sections.ts)
// have something to say.
export const DIGEST_UPDATES_SUBJECT_PREFIX = "Your NotLinkedIn updates";

// ---------- Small helpers ----------

// Makes text safe to put inside HTML (element text AND attribute values, hence the quotes too).
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Returns the URL only if it is a well-formed https URL, else null. `new URL(...).href` is also
// normalised (spaces and quotes get percent-encoded), and the caller still escapes it for HTML.
export function safeHttpsUrl(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

// The colours of a job's percentage block. Same thresholds as `scoreBlock` in
// src/app/matches/page.tsx: 70%+ red, 40%+ bone, otherwise a black block with a bone outline.
// Ink text on red and bone, bone text on black (all pass contrast).
export function scoreColors(score: number): { background: string; color: string; border: string } {
  if (score >= 70) return { background: SIGNAL, color: INK, border: SIGNAL };
  if (score >= 40) return { background: BONE, color: INK, border: BONE };
  return { background: INK, color: BONE, border: BONE };
}

// "Python (required)", "Go", "Docker (nice to have)": the tier is spelled out in words, so it
// never depends on colour alone (the same rule as the website).
function skillLabel(skill: DigestSkill): string {
  if (skill.tier === "required") return `${skill.name} (required)`;
  if (skill.tier === "preferred") return `${skill.name} (nice to have)`;
  return skill.name;
}

// ---------- HTML pieces ----------

function chip(label: string, have: boolean): string {
  // Have it: solid bone with a check mark. Don't have it: dashed bone outline.
  const style = have
    ? `background:${BONE};color:${INK};border:2px solid ${BONE};`
    : `background:${INK};color:${BONE};border:2px dashed ${BONE};`;
  return (
    `<span style="display:inline-block;margin:0 6px 6px 0;padding:3px 8px;font-family:${MONO};font-size:11px;` +
    `font-weight:bold;letter-spacing:1px;text-transform:uppercase;${style}">` +
    `${have ? "&#10003; " : ""}${escapeHtml(label)}</span>`
  );
}

function chipList(skills: DigestSkill[], have: boolean): string {
  const shown = skills.slice(0, MAX_SKILLS_SHOWN).map((s) => chip(skillLabel(s), have));
  const hidden = skills.length - MAX_SKILLS_SHOWN;
  if (hidden > 0) {
    shown.push(
      `<span style="display:inline-block;margin:0 6px 6px 0;padding:3px 0;font-family:${MONO};font-size:11px;color:${MUTED};">+${hidden} more</span>`,
    );
  }
  return shown.join("");
}

// A button: bone block, ink text, thick ink outline, and the fake hard shadow (red right and
// bottom border on the wrapper).
function button(label: string, href: string): string {
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>` +
    `<td style="border-right:5px solid ${SIGNAL};border-bottom:5px solid ${SIGNAL};">` +
    `<a href="${escapeHtml(href)}" style="display:inline-block;padding:10px 20px;background:${BONE};color:${INK};` +
    `border:3px solid ${INK};font-family:${DISPLAY};font-size:18px;letter-spacing:1px;text-transform:uppercase;` +
    `text-decoration:none;">${escapeHtml(label)}</a>` +
    `</td></tr></table>`
  );
}

function jobCard(job: DigestJob, rank: number): string {
  const c = scoreColors(job.score);
  const jobUrl = safeHttpsUrl(job.url);
  const applyUrl = safeHttpsUrl(job.applyUrl);
  const meta = [job.company, job.locations.join(", "), job.salary ?? ""].filter((part) => part !== "").join(" / ");
  // The title links to the job page when the URL is usable, otherwise it is plain text.
  const title = jobUrl
    ? `<a href="${escapeHtml(jobUrl)}" style="color:${BONE};text-decoration:none;">${escapeHtml(job.title)}</a>`
    : escapeHtml(job.title);
  const covered = job.covered.length > 0 ? chipList(job.covered, true) : "";
  const missing = job.missing.length > 0 ? chipList(job.missing, false) : "";

  return (
    // Wrapper cell with the fake offset shadow, then the card itself with a bone outline.
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 28px 0;"><tr>` +
    `<td style="border-right:8px solid ${SIGNAL};border-bottom:8px solid ${SIGNAL};">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${INK}" ` +
    `style="background:${INK};border:4px solid ${BONE};"><tr>` +
    // The percentage block.
    `<td width="130" valign="top" bgcolor="${c.background}" style="width:130px;background:${c.background};color:${c.color};` +
    `border-right:4px solid ${c.border};padding:14px;">` +
    `<div style="font-family:${MONO};font-size:11px;font-weight:bold;letter-spacing:2px;text-transform:uppercase;color:${c.color};">#${rank} match</div>` +
    `<div style="font-family:${DISPLAY};font-size:60px;line-height:64px;color:${c.color};">${job.score}<span style="font-size:30px;">%</span></div>` +
    `</td>` +
    // The details.
    `<td valign="top" style="padding:16px 18px;color:${BONE};">` +
    `<div style="font-family:${DISPLAY};font-size:30px;line-height:32px;text-transform:uppercase;color:${BONE};">${title}</div>` +
    `<div style="margin:8px 0 14px 0;font-family:${MONO};font-size:11px;letter-spacing:1px;text-transform:uppercase;color:${MUTED};">${escapeHtml(meta)}</div>` +
    `<div style="margin:0 0 14px 0;">${covered}${missing}</div>` +
    (applyUrl ? button("Apply →", applyUrl) : "") +
    `</td></tr></table>` +
    `</td></tr></table>`
  );
}

// One extra section (see job-digest-sections.ts): a small bone label, then one row per item.
// The shape is generic on purpose, so a new kind of section needs no change here.
function sectionHtml(section: DigestSection): string {
  const rows = section.items
    .map((item) => {
      const url = safeHttpsUrl(item.url);
      const title = url
        ? `<a href="${escapeHtml(url)}" style="color:${BONE};text-decoration:none;">${escapeHtml(item.title)}</a>`
        : escapeHtml(item.title);
      return (
        `<tr><td style="padding:10px 14px;border-top:2px solid ${BONE};">` +
        `<div style="font-family:${DISPLAY};font-size:22px;line-height:26px;text-transform:uppercase;color:${BONE};">${title}</div>` +
        (item.meta ? `<div style="margin-top:4px;font-family:${MONO};font-size:11px;letter-spacing:1px;text-transform:uppercase;color:${MUTED};">${escapeHtml(item.meta)}</div>` : "") +
        `</td></tr>`
      );
    })
    .join("");
  return (
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 28px 0;"><tr>` +
    `<td style="border-right:8px solid ${SIGNAL};border-bottom:8px solid ${SIGNAL};">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${INK}" style="background:${INK};border:4px solid ${BONE};">` +
    `<tr><td bgcolor="${BONE}" style="background:${BONE};color:${INK};padding:10px 14px;font-family:${MONO};font-size:12px;font-weight:bold;letter-spacing:2px;text-transform:uppercase;">${escapeHtml(section.heading)}</td></tr>` +
    rows +
    (section.moreNote
      ? `<tr><td style="padding:10px 14px;border-top:2px solid ${BONE};font-family:${MONO};font-size:11px;color:${MUTED};">${escapeHtml(section.moreNote)}</td></tr>`
      : "") +
    `</table></td></tr></table>`
  );
}

function sectionText(section: DigestSection): string[] {
  const lines = [section.heading.toUpperCase()];
  for (const item of section.items) {
    lines.push(`  - ${item.title}${item.meta ? ` (${item.meta})` : ""}`);
    const url = safeHttpsUrl(item.url);
    if (url) lines.push(`    ${url}`);
  }
  if (section.moreNote) lines.push(`  ${section.moreNote}`);
  lines.push(``);
  return lines;
}

// ---------- The email ----------

export type DigestEmailInput = {
  displayName: string | null;
  jobs: DigestJob[];
  // The website's address (e.g. https://notlinkedin.example), used for the "See all your matches"
  // button. Optional: without a usable https URL the button is simply left out.
  siteUrl?: string | null;
  // Extra sections shown under the job cards (job-digest-sections.ts). Optional; empty ones are
  // simply not drawn. An email needs at least one job OR one section.
  sections?: DigestSection[];
  // The one-click "stop these emails" page (unsubscribe.ts) and the sender's postal address
  // (CAN-SPAM requires both in marketing email). Optional here so the builder stays easy to test;
  // the run refuses to send without a working unsubscribe link.
  unsubscribeUrl?: string | null;
  postalAddress?: string | null;
};

export function buildJobDigestEmail(input: DigestEmailInput): { subject: string; html: string; text: string } {
  const sections = (input.sections ?? []).filter((section) => section.items.length > 0);
  if (input.jobs.length === 0 && sections.length === 0) {
    // The caller must skip people with nothing to report: an empty email is worth nothing.
    throw new Error("a job digest needs at least one job or one section");
  }
  const hasJobs = input.jobs.length > 0;
  const name = (input.displayName ?? "").trim() || "there";
  const best = hasJobs ? Math.max(...input.jobs.map((j) => j.score)) : 0;
  // The subject is plain text (not HTML), so it is not escaped, but it never includes the job
  // text: that comes from outside and has no business in a header.
  const count = input.jobs.length;
  const sectionItems = sections.reduce((n, section) => n + section.items.length, 0);
  const subject = hasJobs
    ? `${DIGEST_SUBJECT_PREFIX}: ${count} ${count === 1 ? "pick" : "picks"}, best ${best}%`
    : `${DIGEST_UPDATES_SUBJECT_PREFIX}: ${sectionItems} ${sectionItems === 1 ? "item" : "items"}`;

  // Same rule as every link: https only, and it is escaped where it is printed.
  const unsubscribeUrl = safeHttpsUrl(input.unsubscribeUrl);
  const postalAddress = (input.postalAddress ?? "").trim() || null;
  const site = safeHttpsUrl(input.siteUrl);
  const matchesUrl = site ? new URL("/matches", site).href : null;

  const html =
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    // Asks email programs not to invert our colours in dark mode: the design is already dark.
    `<meta name="color-scheme" content="dark light"><meta name="supported-color-schemes" content="dark light">` +
    `<title>${escapeHtml(subject)}</title></head>` +
    `<body style="margin:0;padding:0;background:${INK};">` +
    // Hidden preview line shown next to the subject in the inbox.
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${hasJobs ? "Ranked by how much of each job you already cover." : "New listings and conversations since yesterday."}</div>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${INK}" style="background:${INK};"><tr>` +
    `<td align="center" style="padding:24px 12px;">` +
    `<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;">` +
    // Red poster header with the giant headline (ink text on red, like the site's page headers).
    `<tr><td bgcolor="${SIGNAL}" style="background:${SIGNAL};color:${INK};padding:36px 24px;border-bottom:6px solid ${BONE};">` +
    `<div style="font-family:${MONO};font-size:12px;font-weight:bold;letter-spacing:2px;text-transform:uppercase;color:${INK};">${hasJobs ? "Ranked by how much of the job you already cover" : "What is new since yesterday"}</div>` +
    `<div style="margin-top:14px;font-family:${DISPLAY};font-size:72px;line-height:66px;text-transform:uppercase;color:${INK};">${hasJobs ? "Job<br>matches" : "Daily<br>updates"}</div>` +
    `</td></tr>` +
    // Greeting.
    `<tr><td style="padding:28px 4px 24px 4px;font-family:${SANS};font-size:17px;line-height:25px;color:${BONE};">` +
    (hasJobs
      ? `Hi ${escapeHtml(name)}. No vibes: here are your top ${input.jobs.length === 1 ? "match" : `${input.jobs.length} matches`} for today, ` +
        `based on the skills on your profile. Skills a posting calls &ldquo;required&rdquo; count more than &ldquo;nice to have&rdquo; ones.`
      : `Hi ${escapeHtml(name)}. No new job matches today, but here is what is new.`) +
    `</td></tr>` +
    // The job cards.
    (hasJobs ? `<tr><td>${input.jobs.map((job, i) => jobCard(job, i + 1)).join("")}</td></tr>` : "") +
    // The extra sections, in the order given.
    sections.map((section) => `<tr><td>${sectionHtml(section)}</td></tr>`).join("") +
    // "See all" button.
    (hasJobs && matchesUrl ? `<tr><td style="padding:4px 0 24px 0;">${button("See all your matches", matchesUrl)}</td></tr>` : "") +
    // Footer.
    `<tr><td style="border-top:2px solid ${BONE};padding:18px 4px 0 4px;font-family:${MONO};font-size:11px;line-height:18px;letter-spacing:1px;color:${MUTED};">` +
    `Job data from <a href="https://jobyap.com" style="color:${BONE};">JobYap</a>. Scores come from the skills on your NotLinkedIn profile ` +
    `and are a rough guide, not a verdict.<br>` +
    `You are getting this because you turned on the daily job-match email in your NotLinkedIn profile.` +
    (unsubscribeUrl
      ? `<br><a href="${escapeHtml(unsubscribeUrl)}" style="color:${BONE};font-weight:bold;">Unsubscribe</a> from these emails in one click.`
      : "") +
    (postalAddress ? `<br>${escapeHtml(postalAddress)}` : "") +
    `</td></tr>` +
    `</table></td></tr></table></body></html>`;

  const lines: string[] = hasJobs
    ? [`JOB MATCHES`, `Hi ${name}. Your top matches for today, ranked by how much of each job you already cover:`, ``]
    : [`DAILY UPDATES`, `Hi ${name}. No new job matches today, but here is what is new:`, ``];
  input.jobs.forEach((job, i) => {
    const meta = [job.company, job.locations.join(", "), job.salary ?? ""].filter((part) => part !== "").join(" / ");
    lines.push(`#${i + 1}  ${job.score}%  ${job.title}`);
    if (meta) lines.push(`    ${meta}`);
    if (job.covered.length > 0) lines.push(`    You have: ${job.covered.slice(0, MAX_SKILLS_SHOWN).map(skillLabel).join(", ")}`);
    if (job.missing.length > 0) lines.push(`    Missing: ${job.missing.slice(0, MAX_SKILLS_SHOWN).map(skillLabel).join(", ")}`);
    const jobUrl = safeHttpsUrl(job.url);
    const applyUrl = safeHttpsUrl(job.applyUrl);
    if (jobUrl) lines.push(`    Job page: ${jobUrl}`);
    if (applyUrl) lines.push(`    Apply: ${applyUrl}`);
    lines.push(``);
  });
  for (const section of sections) lines.push(...sectionText(section));
  if (hasJobs && matchesUrl) lines.push(`See all your matches: ${matchesUrl}`, ``);
  lines.push(`Job data from JobYap (https://jobyap.com). Scores are a rough guide, not a verdict.`);
  lines.push(`You are getting this because you turned on the daily job-match email in your NotLinkedIn profile.`);
  if (unsubscribeUrl) lines.push(`Unsubscribe: ${unsubscribeUrl}`);
  if (postalAddress) lines.push(postalAddress);

  return { subject, html, text: lines.join("\n") + "\n" };
}
