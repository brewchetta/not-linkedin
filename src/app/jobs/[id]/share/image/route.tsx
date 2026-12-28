// The preview card's picture for one shared job: /jobs/<uuid>/share/image, a 1200 × 630 PNG (migration 0067).
//
// Facebook and X show a large picture above a shared link when the page names one (og:image / twitter:image, set
// in ../page.tsx). It's drawn on request from the job's own advert fields with Next's ImageResponse: nothing is
// stored, nothing is fetched from another site, and nothing private is in it (it reads the job only through
// get_public_job, like the page). The proxy lets signed-out visitors and preview bots reach exactly this path
// (isJobSharePath in src/lib/job-share.ts).
//
// The look is the worker side's "photocopied zine": ink on warm paper with one big red block, using the design
// system's colours from src/app/globals.css. Contrast: ink on paper 16:1, ink on the red 4.05:1 at this size
// (large text only, as the design system allows), paper on ink 16:1. No text smaller than 28px.
import { ImageResponse } from "next/og";
import { formatPay } from "@/lib/job-pay";
import { loadPublicJob } from "../public-job";

const INK = "#111111";
const PAPER = "#f0ece4";
const RED = "#e2241f";

export async function GET(_request: Request, { params }: RouteContext<"/jobs/[id]/share/image">) {
  const { id } = await params;
  const job = await loadPublicJob(id);
  if (!job) return new Response("Not found", { status: 404 });

  const response = new ImageResponse(
    (
      // Two blocks pushed apart (`space-between`): the job at the top, the site's name on the bottom edge, however
      // little text the job has (a short title with no pay or skills still puts the name at the bottom).
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", background: PAPER, color: INK, padding: 64 }}>
        <div style={{ display: "flex", flexDirection: "column" }}>
        {/* The red block: what this is, at a glance. */}
        <div style={{ display: "flex", alignSelf: "flex-start", background: RED, color: INK, fontSize: 32, fontWeight: 700, padding: "8px 20px" }}>
          Job opening
        </div>
        {/* Long titles shrink a step so they stay on two lines. */}
        <div style={{ display: "flex", marginTop: 28, fontSize: job.title.length > 40 ? 64 : 80, fontWeight: 700, lineHeight: 1.05 }}>
          {job.title}
        </div>
        <div style={{ display: "flex", marginTop: 16, fontSize: 40 }}>{job.companyName}</div>
        {job.pay && <div style={{ display: "flex", marginTop: 24, fontSize: 48, fontWeight: 700 }}>{formatPay(job.pay)}</div>}
        {job.skills.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 14, marginTop: 28 }}>
            {job.skills.map((s) => (
              <div key={s} style={{ display: "flex", border: `3px solid ${INK}`, padding: "6px 16px", fontSize: 30 }}>
                {s}
              </div>
            ))}
          </div>
        )}
        </div>
        {/* The site's name along the bottom, on an ink band. */}
        <div style={{ display: "flex", alignSelf: "flex-start", background: INK, color: PAPER, fontSize: 30, padding: "6px 16px" }}>
          NotLinkedIn
        </div>
      </div>
    ),
    { width: 1200, height: 630 },
  );
  // Preview bots fetch the picture a few times; an hour's caching saves redrawing it. The job can be deleted, so
  // not longer than that.
  response.headers.set("Cache-Control", "public, max-age=3600");
  return response;
}
