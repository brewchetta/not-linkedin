// The PUBLIC preview of one job posting: the address members share on Facebook, X or anywhere else (migration 0067).
//
// Why a separate page: the rest of the site, including /jobs/<id>, needs sign-in. Someone who clicks a shared job
// is usually not a member yet, and Facebook's and X's preview bots never sign in, so a shared /jobs/<id> link would
// show them all only the login page. This one path is let through by src/lib/supabase/proxy.ts (isJobSharePath).
//
// What a visitor can see is decided in the DATABASE, not here: the page reads the job only through
// get_public_job(id), the one function open to signed-out visitors. It returns the title, description, company name
// and date of that single job, and nothing else (no ids, no candidates, no other jobs). `job_listings` itself stays
// closed to them.
//
// A signed-in member is sent on to the full job page, which has everything (apply, screening, sharing).
//
// Why a Server Component: the job is read on the server and the preview tags go into the first HTML, which is the
// only thing preview bots read.
import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isJobId, jobShareImagePath, jobSharePath, previewDescription } from "@/lib/job-share";
import { formatPay } from "@/lib/job-pay";
import { loadPublicJob } from "./public-job";
import { requestOrigin } from "@/lib/workboard-oauth";
import RichText from "../../../_components/RichText";

// The preview card. Open Graph tags are read by Facebook (and most other sites), the `twitter` ones by X.
// `metadataBase` turns our relative address into the full one the cards need. `noindex`: the page exists for
// shared links, so search engines are asked not to list it (preview bots still read the tags).
export async function generateMetadata({ params }: PageProps<"/jobs/[id]/share">): Promise<Metadata> {
  const { id } = await params;
  const job = await loadPublicJob(id);
  if (!job) return { title: "Job posting", robots: { index: false, follow: false } };
  const h = await headers();
  const origin = requestOrigin(process.env.SITE_URL, (name) => h.get(name));
  const title = `${job.title} at ${job.companyName}`;
  // Pay, top skills, then the start of the description (src/lib/job-share.ts).
  const description = previewDescription({ pay: job.pay, skills: job.skills, description: job.description });
  // The card picture, drawn for this job by src/app/jobs/[id]/share/image/route.tsx. Its alt text says the same
  // things in words, for people using a screen reader on Facebook or X.
  const image = {
    url: jobShareImagePath(id),
    width: 1200,
    height: 630,
    alt: [`Job opening: ${job.title} at ${job.companyName}`, job.pay ? formatPay(job.pay) : null].filter(Boolean).join(", "),
  };
  return {
    title,
    description,
    robots: { index: false, follow: false },
    ...(origin ? { metadataBase: new URL(origin) } : {}),
    alternates: { canonical: jobSharePath(id) },
    openGraph: { type: "website", siteName: "NotLinkedIn", title, description, url: jobSharePath(id), images: [image] },
    // "summary_large_image": X shows the picture full width above the title, like Facebook does.
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}

export default async function SharedJobPage({ params }: PageProps<"/jobs/[id]/share">) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  // Members get the full page. (Only a well-formed id is passed on; anything else is a 404 below.)
  if (claims?.claims && isJobId(id)) redirect(`/jobs/${id}`);

  const job = await loadPublicJob(id);
  if (!job) notFound();

  return (
    <article className="mx-auto grid max-w-3xl grid-cols-1 gap-6">
      <header>
        <p className="eyebrow m-0 mb-3 text-emphasis">Job opening</p>
        <h1 className="mb-2">{job.title}</h1>
        <p className="m-0 text-xl font-bold">{job.companyName}</p>
        {job.pay && <p className="m-0 mt-2 text-xl">{formatPay(job.pay)}</p>}
        {job.skills.length > 0 && (
          // The same top skills the preview card names, as plain tags (they are facts, not links).
          <ul aria-label="Top skills" className="m-0 mt-4 flex list-none flex-wrap gap-2 p-0">
            {job.skills.map((s) => (
              <li key={s} className="tag">
                {s}
              </li>
            ))}
          </ul>
        )}
      </header>
      {/* The same safe renderer the job page uses: it draws a parsed tree, never HTML from the text. */}
      <RichText markdown={job.description} />
      <div className="card grid grid-cols-1 gap-4 p-6">
        <p className="m-0">
          Interested? Join NotLinkedIn to apply, chat with the screening assistant and see how your skills match.
        </p>
        <p className="m-0 flex flex-wrap gap-3">
          <Link href="/signup" className="btn">
            Join to apply
          </Link>
          <Link href="/login" className="btn-secondary">
            Sign in
          </Link>
        </p>
      </div>
    </article>
  );
}
