// Shared rules for collab projects in Happy Hour (migration 0055): a person starts a project with a
// detailed description and the skills it needs, its members scout for people with those skills, and
// any member can invite a person they find. The invitee answers in their inbox.
//
// Why a separate file with no `@/` or `server-only` imports? Like board.ts and barter.ts: the Server
// Actions (validation), the pages (links, labels) and the tests all need the SAME rules, and plain
// TypeScript can be unit-tested with `npm test` (collab.test.ts, which also reads migration 0055 to
// check that the limits below equal the database's own).
//
// The database is the real gatekeeper (people only, members only, the language screen, the invite
// rules). This file gives friendly early answers, fixed messages and links.
import { parseBoardId } from "./board.ts";
import { parseSkillList as parseCalendarSkills } from "./calendar.ts";
import { cleanLine } from "./clean-text.ts";
import { DESCRIPTION_ERRORS, validateDescription, type DescriptionError } from "./rich-text.ts";

// ---------- Limits (each equals a number in migration 0055) ----------
export const MIN_COLLAB_TITLE = 3; // collab_projects.title check
export const MAX_COLLAB_TITLE = 120; // the same as a board thread's title (the thread shares it)
// A collab needs a REAL description so people know what it is: at least a couple of sentences.
export const MIN_COLLAB_DESCRIPTION = 50;
export const MAX_COLLAB_DESCRIPTION = 5000;
export const MAX_COLLAB_SKILLS = 8; // collab_clean_skills refuses a 9th (the same cap as calendar events)
export const MAX_INVITE_NOTE = 300; // collab_invites.note check
export const MAX_PENDING_INVITES = 25; // send_collab_invite answers 'limit' at this many
export const INVITE_COOLDOWN_DAYS = 30; // after a decline, the same project can't re-invite for this long
export const MAX_SCOUT_ROWS = 50; // collab_scout clamps its page size to 1-50
export const SCOUT_PAGE_SIZE = 30; // how many people one scout shows
export const COLLABS_ON_CATEGORY_PAGE = 6; // open projects listed on the Collabs category page

// ---------- Addresses ----------
// A static segment under /happy-hour, so it wins over the [category] route ("collab" is not a
// category slug; the category is "collabs").
export const COLLAB_HOME = "/happy-hour/collab";
export const NEW_COLLAB_HREF = `${COLLAB_HOME}/new`;
export const MY_COLLABS_HREF = `${COLLAB_HOME}/mine`;
export const COLLABS_CATEGORY_HREF = "/happy-hour/collabs";

// ---------- Fixed error and notice codes (travel in the URL; never free text) ----------
export const COLLAB_ERRORS = {
  title: `Give your collab a title of ${MIN_COLLAB_TITLE} to ${MAX_COLLAB_TITLE} characters.`,
  description_short: `Describe the collab in at least ${MIN_COLLAB_DESCRIPTION} characters: what it is, what you want to make and who you're looking for.`,
  description_long: `The description can be at most ${MAX_COLLAB_DESCRIPTION.toLocaleString("en-US")} characters.`,
  // The rich-text problems (HTML, images, links) reuse the job-posting wording.
  html: DESCRIPTION_ERRORS.html,
  image: DESCRIPTION_ERRORS.image,
  bad_link: DESCRIPTION_ERRORS.bad_link,
  too_many_links: DESCRIPTION_ERRORS.too_many_links,
  misleading_link: DESCRIPTION_ERRORS.misleading_link,
  bad_skill: "A skill name is 2 to 40 characters: letters, digits, spaces and . + # / & ( ) ' -",
  too_many_skills: `A collab can look for at most ${MAX_COLLAB_SKILLS} skills.`,
  no_skills: "Add at least one skill to scout for, or list the skills the collab is looking for.",
  note_long: `An invite note can be at most ${MAX_INVITE_NOTE} characters.`,
  blocked:
    "That wasn't saved: it contains language that isn't allowed here. Please rewrite it. We keep a record of blocked attempts, and repeated attempts are reported to the site admins.",
  unknown: "That person can't be invited right now.",
  member: "That person is already in this collab.",
  pending: "That person already has an invite waiting.",
  cooldown: `That person declined an invite to this collab recently. You can invite them again ${INVITE_COOLDOWN_DAYS} days after they declined.`,
  limit: `This collab already has ${MAX_PENDING_INVITES} invites waiting. Withdraw some, or wait for answers, before sending more.`,
  closed: "That collab has closed, so it can't take new members.",
  gone: "That collab or invite is no longer available.",
  rate_limited: "Too many requests just now. Please wait a little and try again.",
  not_allowed: "Only people can start, join and scout collab projects, and only members can invite.",
  banned: "Your account can't take part in Happy Hour right now.",
  failed: "Sorry, something went wrong. Please try again.",
} as const;
export type CollabErrorCode = keyof typeof COLLAB_ERRORS;

export const COLLAB_NOTICES = {
  created: "Your collab is live. Scout for people with the skills it needs, and invite them.",
  saved: "Saved.",
  invited: "Invite sent. They'll see it in their collab inbox.",
  withdrawn: "Invite withdrawn.",
  accepted: "Welcome aboard! You're now a member of this collab.",
  declined: "Invite declined.",
  left: "You left the collab.",
  removed: "Member removed.",
  closed: "The collab is closed. Invites that were waiting have been withdrawn.",
  reopened: "The collab is open again.",
  invites_off: "Collab invites are off. You won't show up when collabs scout for skills.",
  invites_on: "Collab invites are on. Collabs looking for your skills can find and invite you.",
} as const;
export type CollabNotice = keyof typeof COLLAB_NOTICES;

// Looks a code up from the URL. `Object.hasOwn` keeps "constructor" or "__proto__" from passing.
export function collabError(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(COLLAB_ERRORS, code) ? COLLAB_ERRORS[code as CollabErrorCode] : null;
}
export function collabNotice(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(COLLAB_NOTICES, code) ? COLLAB_NOTICES[code as CollabNotice] : null;
}

// Turns a database error code (see the functions in migration 0055) into one of ours.
export function collabErrorFromDb(dbCode: string | undefined): CollabErrorCode {
  switch (dbCode) {
    case "NL001":
      return "banned";
    case "42501":
      return "not_allowed";
    case "23514":
      return "title"; // a length or skill CHECK; our own checks run first, so this is a backstop
    case "P0002":
    case "22P02": // an id that isn't a uuid
      return "gone";
    default:
      return "failed";
  }
}

// What send_collab_invite answers (a short code) as one of our error codes; "ok" is no error.
export function inviteResultError(result: unknown): CollabErrorCode | null {
  switch (result) {
    case "ok":
      return null;
    case "unknown":
    case "member":
    case "pending":
    case "cooldown":
    case "limit":
    case "blocked":
      return result;
    case "invalid":
      return "note_long";
    case "denied":
      return "not_allowed";
    default:
      return "failed";
  }
}

// What respond_collab_invite answers, as one of our error codes; "ok" is no error.
export function respondResultError(result: unknown): CollabErrorCode | null {
  switch (result) {
    case "ok":
      return null;
    case "closed":
      return "closed";
    case "gone":
      return "gone";
    case "denied":
      return "not_allowed";
    default:
      return "failed";
  }
}

// ---------- Reading the "start / edit a collab" form ----------
type FormGetter = (name: string) => FormDataEntryValue | null;

export type CollabInput = { title: string; description: string; skills: string[] };
export type CollabParsed = { ok: true; value: CollabInput } | { ok: false; error: CollabErrorCode };

// The rich-text problems all keep their own code; length problems get collab wording (the job
// limit of 10,000 characters is not this form's limit).
const RICH_TEXT_CODES: Record<Exclude<DescriptionError, "empty" | "too_long">, CollabErrorCode> = {
  html: "html",
  image: "image",
  bad_link: "bad_link",
  too_many_links: "too_many_links",
  misleading_link: "misleading_link",
};

// Checks the form in the order a person reads it: title, then description, then skills. Returns the
// cleaned values to send to the database, or the first problem.
export function parseCollabForm(get: FormGetter): CollabParsed {
  const title = cleanLine(get("title"));
  const titleLength = Array.from(title).length;
  if (titleLength < MIN_COLLAB_TITLE || titleLength > MAX_COLLAB_TITLE) return { ok: false, error: "title" };

  const checked = validateDescription(get("description"));
  if (!checked.ok) {
    if (checked.error === "empty") return { ok: false, error: "description_short" };
    if (checked.error === "too_long") return { ok: false, error: "description_long" };
    return { ok: false, error: RICH_TEXT_CODES[checked.error] };
  }
  // Counted in whole characters, like the database's char_length.
  const length = Array.from(checked.value).length;
  if (length < MIN_COLLAB_DESCRIPTION) return { ok: false, error: "description_short" };
  if (length > MAX_COLLAB_DESCRIPTION) return { ok: false, error: "description_long" };

  const skills = parseCollabSkills(get("skills"));
  if (!skills.ok) return skills;
  return { ok: true, value: { title, description: checked.value, skills: skills.value } };
}

// "SQL, Python , sql" -> ["SQL", "Python"], with the calendar's skill-name rule (the database's
// collab_clean_skills uses the same regular expression) and the collab cap of 8.
export function parseCollabSkills(raw: unknown): { ok: true; value: string[] } | { ok: false; error: CollabErrorCode } {
  return parseCalendarSkills(typeof raw === "string" ? raw : "");
}

// The invite note: optional, one tidy line, at most MAX_INVITE_NOTE characters.
export function parseInviteNote(raw: unknown): { ok: true; value: string | null } | { ok: false; error: CollabErrorCode } {
  const note = cleanLine(raw);
  if (note === "") return { ok: true, value: null };
  if (Array.from(note).length > MAX_INVITE_NOTE) return { ok: false, error: "note_long" };
  return { ok: true, value: note };
}

// A handle from a hidden form field, checked against the CHECK on accounts.handle (0001): a lower-case
// letter or digit, then 1-38 lower-case letters, digits or dashes. Anything else can't be a handle,
// so it never reaches the database.
export function parseHandle(raw: unknown): string | null {
  return typeof raw === "string" && /^[a-z0-9][a-z0-9-]{1,38}$/.test(raw) ? raw : null;
}

// A project id from the address or a form, as a lower-case uuid, or null.
export const parseCollabId = parseBoardId;

// What "Start from a template" fills in on the collab form: an outline of a detailed description,
// in the same markdown subset the description is stored in (see rich-text.ts).
export const COLLAB_DESCRIPTION_TEMPLATE = [
  "## What we're making",
  "Describe the project in a few sentences: the idea, who it's for and why it's worth doing.",
  "",
  "## Who we need",
  "- **Role:** what this person would do",
  "",
  "## How we'll work",
  "- Online or in person, and where",
  "- About how many hours a week",
  "- Timeline: when we start and what \"done\" looks like",
  "",
  "## What's in it for you",
  "Credit, portfolio work, a share of anything it earns, or just the fun of it. Say so plainly.",
].join("\n");

// ---------- Links ----------
// `scout` says "run the scout search on this page load". The search takes a budget, so it runs only when
// a member pressed Scout (or came back from inviting someone), never on every visit to the page.
type PageOpts = { error?: CollabErrorCode; notice?: CollabNotice; skills?: string[]; scout?: boolean; hash?: string };

function withQuery(path: string, opts: PageOpts): string {
  const q = new URLSearchParams();
  if (opts.scout) q.set("scout", "1");
  if (opts.skills?.length) q.set("skills", opts.skills.join(","));
  if (opts.error) q.set("error", opts.error);
  if (opts.notice) q.set("notice", opts.notice);
  const s = q.toString();
  return `${path}${s ? `?${s}` : ""}${opts.hash ? `#${opts.hash}` : ""}`;
}

// One project's page. `skills` is the scout search (kept in the address so it survives a reload and
// an invite); `hash` jumps to a section (the scout panel after an invite, say).
export function collabHref(id: string, opts: PageOpts = {}): string {
  return withQuery(`${COLLAB_HOME}/${id}`, opts);
}
export function editCollabHref(id: string, opts: Pick<PageOpts, "error"> = {}): string {
  return withQuery(`${COLLAB_HOME}/${id}/edit`, opts);
}
export function newCollabHref(opts: Pick<PageOpts, "error"> = {}): string {
  return withQuery(NEW_COLLAB_HREF, opts);
}
export function myCollabsHref(opts: Pick<PageOpts, "error" | "notice"> = {}): string {
  return withQuery(MY_COLLABS_HREF, opts);
}

// The scout search in the address is "a,b,c": the names that pass the skill rule, at most 8, no
// repeats. A bad name is dropped rather than failing the page (the address may be hand-typed).
export function scoutSkillsFromQuery(value: unknown): string[] {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string") return [];
  const out: string[] = [];
  for (const piece of raw.split(",")) {
    const one = parseCalendarSkills(piece);
    if (!one.ok || one.value.length === 0) continue;
    const name = one.value[0];
    if (out.some((n) => n.toLowerCase() === name.toLowerCase())) continue;
    out.push(name);
    if (out.length === MAX_COLLAB_SKILLS) break;
  }
  return out;
}

// ---------- Rows the database returns ----------
export type CollabMember = { handle: string; display_name: string; avatar_url: string | null; role: "owner" | "member" };
export type CollabProject = {
  id: string;
  title: string;
  description: string;
  status: "open" | "closed";
  created_at: string;
  thread_id: string | null;
  owner_handle: string;
  owner_name: string;
  skills: string[];
  members: CollabMember[];
  is_member: boolean;
  is_owner: boolean;
};
export type CollabListRow = {
  id: string;
  title: string;
  owner_handle: string;
  owner_name: string;
  skills: string[];
  member_count: number;
  created_at: string;
  total_count: number;
};
export type ScoutPerson = {
  handle: string;
  display_name: string;
  avatar_url: string | null;
  headline: string | null;
  skills: string[]; // only the skills that matched the search
  invited: boolean; // an invite is waiting, or they declined one recently
};

// Shown above the reply form of a collab project's thread. The project page names its members, so a
// reply "under an alias" in a project with two members points at one of two people. Said plainly,
// so nobody relies on an alias here.
export const COLLAB_ALIAS_NOTE =
  "This thread belongs to a collab project whose members are listed by name. If only a few people are in it, a reply under an alias is easy to trace back to you.";

// "1 member" / "3 members".
export function memberCountLabel(count: number): string {
  return count === 1 ? "1 member" : `${count} members`;
}

// What the scout panel says it searched for, in plain words.
export function scoutSummary(skills: string[], usedProjectSkills: boolean): string {
  if (skills.length === 0) return "";
  const list = skills.length === 1 ? skills[0] : `${skills.slice(0, -1).join(", ")} or ${skills[skills.length - 1]}`;
  return usedProjectSkills
    ? `People with ${list} (the skills this collab is looking for).`
    : `People with ${list}.`;
}
