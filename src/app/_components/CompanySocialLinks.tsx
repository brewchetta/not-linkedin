// The company's social media links on its profile (migration 0067).
//
// Only the sites the company filled in are shown: a blank site means "we don't use it right now". With none filled in
// the whole block is left out (no empty heading).
//
// Every address was checked twice before it was saved (the Server Action and the database CHECK both require a page
// on that site's own domain), so a "Facebook" link really goes to Facebook. They are still the company's own links,
// so they open in a new tab with `rel="noopener noreferrer nofollow ugc"`, the same as links members write in text
// (RichText.tsx): the new tab can't reach back into ours, we don't pass our address on, and search engines don't
// treat them as our endorsement.
import { SOCIAL_PLATFORMS, type SocialPlatform } from "@/lib/social-links";
import SocialIcon from "./SocialIcon";

export type SocialLinkValues = Partial<Record<SocialPlatform["column"], string | null>>;

export default function CompanySocialLinks({ links, companyName }: { links: SocialLinkValues; companyName: string }) {
  const shown = SOCIAL_PLATFORMS.filter((p) => links[p.column]);
  if (shown.length === 0) return null;
  return (
    // A named landmark, so a screen reader can jump to it and hears whose links these are.
    <nav aria-label={`${companyName} on social media`} className="my-8">
      <ul className="m-0 flex list-none flex-wrap gap-3 p-0">
        {shown.map((p) => (
          <li key={p.key}>
            {/* The site's name is the link text; the icon is decoration beside it. "(opens in a new tab)" is read
                aloud but not shown, so nobody is surprised by the new tab. */}
            <a href={links[p.column]!} target="_blank" rel="noopener noreferrer nofollow ugc" className="btn-secondary gap-2">
              <SocialIcon site={p.key} />
              {p.label}
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
