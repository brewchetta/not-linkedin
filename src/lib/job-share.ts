// Sharing a job posting on social media (migration 0067).
//
// "One click" sharing works by opening the site's own "new post" page with our link already filled in. Only
// Facebook and X have such a page on the web; Instagram, TikTok and YouTube don't (posts there are made in their
// apps), so they are left out and "Copy link" covers everything else.
//
// The link we share is /jobs/<id>/share, a page that works WITHOUT signing in (src/lib/supabase/proxy.ts lets that
// one path through, and it reads the job with get_public_job). The normal /jobs/<id> page needs sign-in, so a
// shared link there would show strangers, and the sites' preview bots, only the login page.
//
// Kept free of `server-only` and `@/` imports so the Node test runner can import it.
import { analyzeJob } from "./match.ts";
import { formatPay, type Pay } from "./job-pay.ts";

// The same shape the job pages already check before querying (a malformed id never reaches the database).
const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isJobId(id: string): boolean {
  return JOB_ID.test(id);
}

// The public preview page for one job.
export function jobSharePath(id: string): string {
  return `/jobs/${id}/share`;
}

// The preview card's picture for one job (src/app/jobs/[id]/share/image/route.tsx).
export function jobShareImagePath(id: string): string {
  return `${jobSharePath(id)}/image`;
}

// True for exactly the two public paths of a shared job: the preview page /jobs/<uuid>/share and its card picture
// /jobs/<uuid>/share/image. The proxy uses it to let signed-out visitors (and the sites' preview bots) in.
// Nothing else under /jobs opens up: not /jobs/<id>, not /jobs/<id>/share/more, not a malformed id.
export function isJobSharePath(path: string): boolean {
  const match = /^\/jobs\/([^/]+)\/share(\/image)?$/.exec(path);
  return match !== null && isJobId(match[1]);
}

// The share pages of the two sites that have one. `shareUrl` is the full address of our preview page.
//   Facebook takes only the link: it builds the card from the page's Open Graph tags.
//   X takes the link plus a line of text the member can still edit before posting.
export function jobShareUrls(shareUrl: string, title: string): { facebook: string; x: string } {
  return {
    facebook: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}`,
    x: `https://x.com/intent/post?text=${encodeURIComponent(`Job opening: ${title}`)}&url=${encodeURIComponent(shareUrl)}`,
  };
}

// The longest description we put in a preview card. Facebook and X cut longer text off anyway.
export const PREVIEW_DESCRIPTION_CHARS = 200;

// A job description (our small markdown, see src/lib/rich-text.ts) as one line of plain text for a preview card:
//   * headings are dropped ("## About us" says nothing to someone scrolling past),
//   * a list becomes one sentence with commas ("Early shifts, Free croissants."),
//   * links become their label, formatting marks and horizontal rules go,
//   * a long text is cut at a word with "…".
export function plainExcerpt(markdown: string, max: number = PREVIEW_DESCRIPTION_CHARS): string {
  const inline = (line: string) =>
    line
      .replace(/\[([^\]\n]{1,120})\]\([^)\s]{1,500}\)/g, "$1") // [label](address) -> label
      .replace(/(\*\*|==|__|`)/g, "") // bold, highlight and code marks
      .replace(/\s+/g, " ")
      .trim();
  const sentences: string[] = [];
  let list: string[] = [];
  // A finished list is one sentence: its items joined with commas, ending with a full stop.
  const endList = () => {
    if (list.length) sentences.push(`${list.join(", ").replace(/[.,;:]$/, "")}.`);
    list = [];
  };
  for (const raw of markdown.split("\n")) {
    const line = raw.trim();
    const item = /^([-*]|\d+\.)\s+(.*)$/.exec(line);
    if (item) {
      const text = inline(item[2]).replace(/[.,;:]$/, "");
      if (text) list.push(text);
      continue;
    }
    endList();
    if (line === "" || /^#{1,6}\s/.test(line) || /^-{3,}$/.test(line)) continue; // blank, heading, rule
    const text = inline(line.replace(/^>\s?/, "")); // a callout line reads as an ordinary sentence
    if (text) sentences.push(text);
  }
  endList();
  const text = sentences.join(" ");
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

// How many skills the preview names. Three fit on one line of a card and still say what the job is.
export const PREVIEW_SKILL_COUNT = 3;

// The skills a posting asks for most, for the preview: its REQUIRED skills first (the ones under a
// "Requirements" heading or next to words like "must have", see src/lib/match.ts), strongest first; if it names
// fewer than three required ones, its other skills fill the rest. `vocabulary` is the known skill names found in
// the posting (get_public_job's skill_names); the matcher adds its own built-in common skills.
export function topSkills(input: { title: string; description: string; vocabulary: string[] }, count: number = PREVIEW_SKILL_COUNT): string[] {
  const skills = analyzeJob({ vocabulary: input.vocabulary, jobTitle: input.title, description: input.description });
  // Heaviest first puts the required skills first on its own: in src/lib/match.ts a required skill weighs at least 3
  // and any other at most 2 (1 plus the capped bonus for extra mentions). Ties go alphabetically, so the order is stable.
  return skills
    .toSorted((a, b) => b.weight - a.weight || a.name.localeCompare(b.name))
    .slice(0, count)
    .map((s) => s.name);
}

// The preview card's text: pay first, then the skills, then the start of the description. Example:
//   "$25–$30 an hour · Skills: Baking, Food safety · We bake bread daily."
// A posting from before pay was required simply has no pay part; one with no recognised skills, no skills part.
export function previewDescription(input: { pay: Pay | null; skills: string[]; description: string }): string {
  const parts = [
    input.pay ? formatPay(input.pay) : null,
    input.skills.length ? `Skills: ${input.skills.join(", ")}` : null,
  ].filter((p): p is string => p !== null);
  const head = parts.join(" · ");
  const room = PREVIEW_DESCRIPTION_CHARS - head.length - 3;
  const excerpt = room >= 40 ? plainExcerpt(input.description, room) : "";
  return [head, excerpt].filter(Boolean).join(" · ");
}
