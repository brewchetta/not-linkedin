// Company social media links (migration 0067): which sites, and which addresses we accept for each.
//
// A company can list its page on five sites. Each link is checked twice:
//   1. Here, in the Server Action (saveCompanyProfile), so the company sees a readable message next to the field.
//   2. In Postgres, by a CHECK on each column, because a company can also write its row directly through the API
//      with the public key, skipping our form. The two must agree: src/lib/social-links.test.ts reads the migration
//      and compares its host lists and length limit with the ones below (a "drift test").
//
// Why a host allowlist: a link labelled "Facebook" on a profile must really go to Facebook. Without it a company
// could label a phishing page "Facebook", or use a look-alike such as facebook.com.evil.example.
//
// Kept free of `server-only` and `@/` imports so the Node test runner can import it.
import { safeLinkUrl } from "./rich-text.ts";
import { lookupCode } from "./toast.ts";

// The longest address we store. The same number is in every CHECK in migration 0067.
export const MAX_SOCIAL_URL_CHARS = 300;

export type SocialPlatformKey = "facebook" | "youtube" | "instagram" | "tiktok" | "x";

export type SocialPlatform = {
  key: SocialPlatformKey;
  // The site's name, shown as the link text and the form label (never an icon alone).
  label: string;
  // The `companies` column that stores the link (and the form field's name).
  column: `${SocialPlatformKey}_url`;
  // The site's own domains. "www." and "m." in front of them are accepted too.
  hosts: readonly string[];
  // A sample address for the form's hint.
  example: string;
};

// In the order the profile shows them.
export const SOCIAL_PLATFORMS: readonly SocialPlatform[] = [
  { key: "facebook", label: "Facebook", column: "facebook_url", hosts: ["facebook.com"], example: "facebook.com/yourcompany" },
  { key: "youtube", label: "YouTube", column: "youtube_url", hosts: ["youtube.com"], example: "youtube.com/@yourcompany" },
  { key: "instagram", label: "Instagram", column: "instagram_url", hosts: ["instagram.com"], example: "instagram.com/yourcompany" },
  { key: "tiktok", label: "TikTok", column: "tiktok_url", hosts: ["tiktok.com"], example: "tiktok.com/@yourcompany" },
  { key: "x", label: "X", column: "x_url", hosts: ["x.com", "twitter.com"], example: "x.com/yourcompany" },
];

// Why a link was refused. Each is a short code that travels in the URL (?social_error=<site>_<code>).
export type SocialUrlError = "bad_url" | "wrong_site" | "no_page" | "too_long";

export type SocialUrlResult = { ok: true; url: string | null } | { ok: false; error: SocialUrlError };

// The same characters the migration's CHECK refuses after the host (safeLinkUrl refuses most of them already;
// this repeats the database's exact rule so the two can't disagree).
const BAD_PATH_CHARS = /[\s<>"`\\]/;

// Turns what a company typed into the address we store, or says why we can't.
//   ""                         -> null (no link: the profile doesn't show this site)
//   "facebook.com/acme"        -> "https://facebook.com/acme" (a missing "https://" is added)
//   "http://facebook.com/acme" -> "https://facebook.com/acme" (upgraded: every site here serves https)
export function normalizeSocialUrl(platform: SocialPlatform, raw: string): SocialUrlResult {
  const typed = raw.trim();
  if (typed === "") return { ok: true, url: null };
  // Anything else without "https://" gets it added. Other schemes then fail on their own: "javascript:alert(1)"
  // becomes "https://javascript:alert(1)", which isn't a valid address, and "ftp://x" a host with no dot.
  let candidate = typed;
  if (/^http:\/\//i.test(candidate)) candidate = `https://${candidate.slice("http://".length)}`;
  else if (!/^https:\/\//i.test(candidate)) candidate = `https://${candidate}`;
  // The general safety rules for any link we show (https only, no username or password, no odd characters).
  const safe = safeLinkUrl(candidate);
  if (safe === null) return { ok: false, error: "bad_url" };
  const url = new URL(safe);
  // The host must be the site's own domain. `hostname` is already lower-case here.
  const host = url.hostname.replace(/^(www|m)\./, "");
  if (!platform.hosts.includes(host) || url.port !== "") return { ok: false, error: "wrong_site" };
  // A page on the site ("facebook.com/acme"), not just its home page.
  const afterHost = safe.slice(`https://${url.host}/`.length);
  if (afterHost === "" || BAD_PATH_CHARS.test(afterHost)) return { ok: false, error: "no_page" };
  if (safe.length > MAX_SOCIAL_URL_CHARS) return { ok: false, error: "too_long" };
  return { ok: true, url: safe };
}

// The messages for ?social_error=<site>_<code>. Built from the platform list so every site gets every message.
const REASONS: Record<SocialUrlError, (p: SocialPlatform) => string> = {
  bad_url: (p) => `That doesn't look like a web address. Paste the address of your ${p.label} page, e.g. ${p.example}.`,
  wrong_site: (p) => `That address isn't on ${p.label}. Use your page on ${p.hosts.join(" or ")}, e.g. ${p.example}.`,
  no_page: (p) => `Link to your own ${p.label} page, not just the site, e.g. ${p.example}.`,
  too_long: (p) => `That ${p.label} address is too long. The limit is ${MAX_SOCIAL_URL_CHARS} characters.`,
};

export const SOCIAL_ERRORS: Readonly<Record<string, string>> = Object.fromEntries([
  ...SOCIAL_PLATFORMS.flatMap((p) =>
    (Object.keys(REASONS) as SocialUrlError[]).map((code) => [`${p.key}_${code}`, REASONS[code](p)]),
  ),
  // The database's language screen refused one of the links (migration 0067's trigger, errcode 22023). It can't
  // say which one, and we never repeat the blocked word.
  ["blocked", "One of your social links contains words that aren't allowed here. Nothing was saved."],
]);

// The code for one refused field, e.g. socialErrorCode(facebook, "wrong_site") -> "facebook_wrong_site".
export function socialErrorCode(platform: SocialPlatform, error: SocialUrlError): string {
  return `${platform.key}_${error}`;
}

// The message for a ?social_error= code, or null for an unknown code (never free text from the URL).
export const socialErrorMessage = (code: unknown) => lookupCode(SOCIAL_ERRORS, code);

// Which site a ?social_error= code belongs to, so the form can show the message next to that field.
export function socialErrorPlatform(code: unknown): SocialPlatformKey | null {
  if (socialErrorMessage(code) === null) return null;
  const site = SOCIAL_PLATFORMS.find((p) => (code as string).startsWith(`${p.key}_`));
  return site ? site.key : null;
}

// Reads the five fields from the company's form. Stops at the first refused field (in profile order), so nothing is
// saved and the company sees one clear message.
export function parseSocialLinks(
  get: (field: string) => string,
): { ok: true; links: Record<SocialPlatform["column"], string | null> } | { ok: false; code: string } {
  const links = {} as Record<SocialPlatform["column"], string | null>;
  for (const platform of SOCIAL_PLATFORMS) {
    const result = normalizeSocialUrl(platform, get(platform.column));
    if (!result.ok) return { ok: false, code: socialErrorCode(platform, result.error) };
    links[platform.column] = result.url;
  }
  return { ok: true, links };
}
