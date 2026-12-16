// The emails the admin panel sends: "your post was removed (and why)" and "your account was
// disabled (and why)". Pure TypeScript with no framework imports, so `npm test` can test it.
//
// TEST MODE (project owner, Dec 2026): while the panel is being tried out, EVERY moderation email
// goes to one address, chett@nobledesktop.com, instead of to the person it is about (most accounts
// in the project are fake seed data, and a wrong email to a real person can't be taken back). It is
// ONE switch, `MODERATION_EMAIL_CONFIG.rerouteTo`: set it to `null` to send to the real owners. In
// test mode the person's real address is never even looked up, and the email says plainly that it
// was rerouted and (by handle, never address) who it would have gone to.
//
// What the emails never contain: who reported the post (reporters stay private), other people's
// text, or the admin's name. They do contain the author's OWN text (an excerpt), the reasons members
// gave as plain category words, and the note the admin chose to write: the admin forms say the note
// and the account-disable reason will be sent to the person.
//
// Built from tables and inline styles for the same reasons as job-digest-email.ts (email programs
// are not browsers); everything from outside goes through `escapeHtml`, links must be https.
import { REPORT_REASONS, type ReportReason } from "./board.ts";
import { escapeHtml, safeHttpsUrl } from "./job-digest-email.ts";

// ---------- Where the emails go ----------
export type ModerationEmailConfig = {
  // null = send to the real owner; an address = send everything there (test mode).
  rerouteTo: string | null;
};

export const MODERATION_EMAIL_CONFIG: ModerationEmailConfig = { rerouteTo: "chett@nobledesktop.com" };

export type Recipient = { to: string; rerouted: boolean };

// Picks who gets the email. `lookupRealEmail` is only called when NOT rerouting, so test mode never
// reads anyone's address. Returns null (do not send) when the real owner has no usable address.
export async function pickRecipient(
  lookupRealEmail: () => Promise<string | null>,
  config: ModerationEmailConfig = MODERATION_EMAIL_CONFIG,
): Promise<Recipient | null> {
  if (config.rerouteTo) return { to: config.rerouteTo, rerouted: true };
  const real = (await lookupRealEmail())?.trim() ?? "";
  // The same loose shape check the login form uses is enough here: Resend validates the rest.
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(real) && real.length <= 254 ? { to: real, rerouted: false } : null;
}

// ---------- Limits ----------
export const MAX_EXCERPT_LENGTH = 300; // characters of the removed post quoted in the email
export const MAX_THREAD_TITLE_LENGTH = 120;

// Cuts text to `max` characters (whole characters, with an ellipsis when something was cut) and
// folds all whitespace to single spaces so a long post can't make a tall email.
export function excerpt(text: string, max = MAX_EXCERPT_LENGTH): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  return chars.length <= max ? flat : `${chars.slice(0, max).join("").trimEnd()}…`;
}

// ---------- Look (same palette as the job-match email) ----------
const INK = "#0B0B0B";
const BONE = "#F1EBDD";
const SIGNAL = "#E2241F"; // the site's one red (Dec 16 2026); text on it is ink, never white
const MUTED = "#C9C2AF";
const DISPLAY = "Impact, Haettenschweiler, 'Arial Narrow Bold', 'Arial Narrow', sans-serif";
const SANS = "Arial, Helvetica, sans-serif";
const MONO = "'Courier New', Courier, monospace";

export type ModerationEmail = { subject: string; html: string; text: string };

type Layout = {
  heading: string; // the red poster title, e.g. "Post removed"
  greeting: string;
  paragraphs: string[]; // plain text; escaped here
  quote: string | null; // the person's own text, shown in a boxed quote
  whyTitle: string;
  why: string[]; // plain text lines
  rerouted: { handle: string } | null; // test-mode banner
  siteUrl: string | undefined;
};

const para = (html: string) =>
  `<p style="margin:0 0 14px 0;font-family:${SANS};font-size:16px;line-height:1.5;color:${BONE};">${html}</p>`;

function renderHtml(l: Layout): string {
  const banner = l.rerouted
    ? `<tr><td style="background:${BONE};color:${INK};padding:10px 24px;font-family:${MONO};font-size:13px;font-weight:bold;">TEST MODE: this email was rerouted to you. In production it would go to the owner of @${escapeHtml(l.rerouted.handle)}.</td></tr>`
    : "";
  const quote = l.quote
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px 0;"><tr><td style="border-left:4px solid ${MUTED};padding:6px 0 6px 14px;font-family:${SANS};font-size:15px;line-height:1.5;color:${MUTED};">${escapeHtml(l.quote)}</td></tr></table>`
    : "";
  const why = l.why
    .map((line) => `<li style="margin:0 0 6px 0;font-family:${SANS};font-size:16px;line-height:1.5;color:${BONE};">${escapeHtml(line)}</li>`)
    .join("");
  const site = safeHttpsUrl(l.siteUrl);
  const footer = site
    ? `<a href="${escapeHtml(site)}" style="color:${BONE};">${escapeHtml(site)}</a>`
    : "NotLinkedIn";
  return `<!doctype html>
<html><body style="margin:0;padding:0;background:${INK};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${INK};"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:${INK};border:3px solid ${BONE};">
${banner}
<tr><td style="background:${SIGNAL};color:${INK};padding:18px 24px;font-family:${DISPLAY};font-size:40px;line-height:1;text-transform:uppercase;">${escapeHtml(l.heading)}</td></tr>
<tr><td style="padding:24px;">
${para(escapeHtml(l.greeting))}
${l.paragraphs.map((p) => para(escapeHtml(p))).join("\n")}
${quote}
<p style="margin:0 0 8px 0;font-family:${MONO};font-size:12px;font-weight:bold;text-transform:uppercase;letter-spacing:1px;color:${BONE};">${escapeHtml(l.whyTitle)}</p>
<ul style="margin:0 0 20px 0;padding-left:20px;">${why}</ul>
<p style="margin:0;font-family:${MONO};font-size:12px;color:${MUTED};">${footer}</p>
</td></tr>
</table>
</td></tr></table>
</body></html>`;
}

function renderText(l: Layout): string {
  const lines = [
    ...(l.rerouted ? [`TEST MODE: this email was rerouted to you. In production it would go to the owner of @${l.rerouted.handle}.`, ""] : []),
    l.heading.toUpperCase(),
    "",
    l.greeting,
    "",
    ...l.paragraphs.flatMap((p) => [p, ""]),
    ...(l.quote ? [`> ${l.quote}`, ""] : []),
    l.whyTitle.toUpperCase(),
    ...l.why.map((w) => `- ${w}`),
    "",
    safeHttpsUrl(l.siteUrl) ?? "NotLinkedIn",
  ];
  return lines.join("\n");
}

const greeting = (displayName: string | null | undefined) => {
  const name = (displayName ?? "").trim();
  return name ? `Hi ${name},` : "Hi,";
};

// ---------- "Your post was removed" ----------
export type PostRemovedInput = {
  displayName: string | null;
  handle: string; // used only in the test-mode banner
  postBody: string;
  threadTitle: string;
  // The category words members picked when reporting (each at most once), in a stable order.
  reasons: ReportReason[];
  // What the admin wrote when closing the reports; null if nothing.
  note: string | null;
  rerouted: boolean;
  siteUrl?: string;
};

export function buildPostRemovedEmail(input: PostRemovedInput): ModerationEmail {
  const why: string[] = [];
  if (input.reasons.length > 0) {
    why.push(`Members reported it as: ${input.reasons.map((r) => REPORT_REASONS[r]).join("; ")}.`);
  }
  if (input.note) why.push(`Note from the site admins: ${input.note}`);
  if (why.length === 0) why.push("A site admin reviewed the post and decided it should not stay up.");

  const title = Array.from(input.threadTitle.replace(/\s+/g, " ").trim()).slice(0, MAX_THREAD_TITLE_LENGTH).join("");
  const layout: Layout = {
    heading: "Post removed",
    greeting: greeting(input.displayName),
    paragraphs: [
      `A site admin has removed your post in the Happy Hour thread "${title}". Other members can no longer see it. We keep a copy.`,
      "This is the post that was removed:",
    ],
    quote: excerpt(input.postBody),
    whyTitle: "Why",
    why,
    rerouted: input.rerouted ? { handle: input.handle } : null,
    siteUrl: input.siteUrl,
  };
  return {
    subject: `${input.rerouted ? "[TEST] " : ""}Your post on NotLinkedIn was removed`,
    html: renderHtml(layout),
    text: renderText(layout),
  };
}

// ---------- "Your account was disabled" ----------
export type AccountDisabledInput = {
  displayName: string | null;
  handle: string;
  reason: string; // the admin's reason, written for the person
  rerouted: boolean;
  siteUrl?: string;
};

export function buildAccountDisabledEmail(input: AccountDisabledInput): ModerationEmail {
  const layout: Layout = {
    heading: "Account disabled",
    greeting: greeting(input.displayName),
    paragraphs: [
      "A site admin has disabled your NotLinkedIn account. You can no longer sign in, post or report.",
    ],
    quote: null,
    whyTitle: "Why",
    why: [input.reason],
    rerouted: input.rerouted ? { handle: input.handle } : null,
    siteUrl: input.siteUrl,
  };
  return {
    subject: `${input.rerouted ? "[TEST] " : ""}Your NotLinkedIn account was disabled`,
    html: renderHtml(layout),
    text: renderText(layout),
  };
}
