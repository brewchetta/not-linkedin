// "Share this job" on a job posting (migration 0067): one click opens Facebook's or X's own "new post" page with
// the link filled in, and "Copy link" covers every other place.
//
// Only Facebook and X are offered because they are the only sites on our list with a share page on the web;
// Instagram, TikTok and YouTube make posts only in their apps.
//
// The shared address is the PUBLIC preview, /jobs/<id>/share, not this page: whoever clicks it on Facebook or X is
// usually signed out, and the sites' preview bots always are. See src/app/jobs/[id]/share/page.tsx.
//
// A Server Component with plain links: no request of ours is made, the browser just opens the other site. So there
// is no budget to take and nothing to log. The sites see only the public address and the job's title.
import { jobShareUrls } from "@/lib/job-share";
import CopyLinkButton from "./CopyLinkButton";
import SocialIcon from "./SocialIcon";

export default function ShareJob({ shareUrl, title }: { shareUrl: string; title: string }) {
  const urls = jobShareUrls(shareUrl, title);
  const sites = [
    { key: "facebook", label: "Facebook", href: urls.facebook },
    { key: "x", label: "X", href: urls.x },
  ] as const;
  return (
    <section aria-labelledby="share-heading" className="my-6">
      <h2 id="share-heading" className="eyebrow mb-3 text-fg-soft">
        Share this job
      </h2>
      <div className="flex flex-wrap items-center gap-3">
        {sites.map((s) => (
          // `noopener noreferrer`: the other site's tab can't reach back into ours, and isn't told which page sent it.
          <a key={s.key} href={s.href} target="_blank" rel="noopener noreferrer" className="btn-secondary gap-2">
            <SocialIcon site={s.key} />
            Share on {s.label}
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        ))}
        <CopyLinkButton url={shareUrl} />
      </div>
    </section>
  );
}
