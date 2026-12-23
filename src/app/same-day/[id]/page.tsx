// One same-day job, for the company that posted it (migration 0058): the job, its countdown, who has
// accepted, and the available workers to bid on.
//
// Server Component. get_same_day_job / get_same_day_job_workers / same_day_candidates answer only for
// the OWNING company (checked inside Postgres), so anyone else, including another company guessing an
// id, gets the same "not found" as for a job that doesn't exist.
//
// The worker list spends the `sameDayScout` budget, so it loads only when the address says `scout=1`
// (the "Find workers" button, or coming back from a bid), never on every visit.
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget } from "@/lib/api-limits";
import { formatEventWhen } from "@/lib/calendar";
import {
  CANDIDATE_PAGE_SIZE,
  SAME_DAY_HOME,
  bidFloorCents,
  distanceLabel,
  formatHours,
  placeLabel,
  formatRate,
  parseSameDayId,
  sameDayError,
  sameDayNotice,
  shiftHours,
  sitePoint,
  stateLabel,
  type Candidate,
  type JobDetail,
  type JobWorker,
} from "@/lib/same-day";
import { closeSameDayJob, placeSameDayBid, withdrawSameDayBid } from "../../same-day-actions";
import Avatar from "../../_components/Avatar";
import { BackLink } from "../../_components/Breadcrumb";
import ConfirmAction from "../../_components/ConfirmAction";
import Countdown from "../../_components/Countdown";
import JobSiteMap from "../../_components/JobSiteMap";

export const metadata = { title: "Same-day job" };

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

export default async function SameDayJobPage({ params, searchParams }: PageProps<"/same-day/[id]">) {
  const [{ id: rawId }, query] = await Promise.all([params, searchParams]);
  const id = parseSameDayId(rawId);
  if (!id) notFound();

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const { data: jobRows } = await supabase.rpc("get_same_day_job", { p_job_id: id });
  const job = ((jobRows ?? []) as JobDetail[])[0];
  // Not the owner, or no such job: the database returned nothing either way.
  if (!job) notFound();

  const error = sameDayError(one(query.error));
  const notice = sameDayNotice(one(query.notice));
  const open = job.state === "open";
  const inScout = open && one(query.scout) === "1";
  const now = new Date().getTime();
  const site = sitePoint(job);

  const { data: workerRows } = await supabase.rpc("get_same_day_job_workers", { p_job_id: id });
  const workers = (workerRows ?? []) as JobWorker[];

  let candidates: Candidate[] | null = null;
  let scoutError: string | null = null;
  if (inScout) {
    if (!(await takeBudget(perAccountBudget.sameDayScout(auth.user.id)))) {
      scoutError = sameDayError("rate_limited");
    } else {
      const { data: rows, error: rpcError } = await supabase.rpc("same_day_candidates", {
        p_job_id: id,
        p_limit: CANDIDATE_PAGE_SIZE,
        p_offset: 0,
      });
      if (rpcError) scoutError = sameDayError("failed");
      else candidates = (rows ?? []) as Candidate[];
    }
  }

  // After a bid the page jumps to the worker list, so the message is shown THERE; otherwise at the top.
  const messages = (
    <>
      {error && <p role="alert" className="alert">{error}</p>}
      {notice && <p role="status" className="tag">{notice}</p>}
    </>
  );

  return (
    <>
      <p className="relative z-10 m-0">
        <BackLink href={SAME_DAY_HOME}>Same-day work</BackLink>
      </p>
      <h1 className="mt-4">{job.title}</h1>
      <p className="m-0 text-fg-soft">
        {formatEventWhen(job.starts_at, job.ends_at)} ({formatHours(shiftHours(job.starts_at, job.ends_at))}) · posted at{" "}
        {formatRate(job.rate_cents)} · {job.filled} of {job.slots} filled
      </p>
      <p className="m-0 text-fg-soft">{placeLabel(job)}</p>
      <p className="mt-3">
        {open ? <Countdown expiresAt={job.expires_at} serverNow={now} /> : <span className="tag tag-quiet">{stateLabel(job.state)}</span>}
      </p>
      {!inScout && messages}

      <section aria-labelledby="about-heading" className="card mt-6 p-5">
        <h2 id="about-heading" className="mt-0 text-2xl">The work</h2>
        <p className="whitespace-pre-line">{job.description}</p>
        <ul className="m-0 flex list-none flex-wrap gap-2 p-0" aria-label="Skills the job needs">
          {job.skills.map((s) => (
            <li key={s} className="tag m-0">{s}</li>
          ))}
        </ul>
        {open && (
          <div className="mt-4">
            <ConfirmAction
              action={closeSameDayJob}
              label="Close job"
              warning="Close this job now? Waiting bids can no longer be accepted. Workers who already accepted keep their booking."
              confirmLabel="Yes, close it"
            >
              <input type="hidden" name="job_id" value={id} />
            </ConfirmAction>
          </div>
        )}
      </section>

      {/* On-site jobs only: where the site is, with the radius drawn to scale. The point is looked up here
          on the server from the job's ZIP (sitePoint), so only two numbers reach the browser. */}
      {site && job.radius_mi && job.site_zip && (
        <section aria-labelledby="where-heading" className="mt-8">
          <h2 id="where-heading" className="text-2xl">Where</h2>
          <JobSiteMap lat={site.lat} lng={site.lng} zip={job.site_zip} radiusMi={job.radius_mi} />
        </section>
      )}

      <section aria-labelledby="workers-heading" className="mt-8">
        <h2 id="workers-heading" className="text-2xl">Workers who accepted</h2>
        {workers.length === 0 ? (
          <p>Nobody yet.</p>
        ) : (
          <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0">
            {workers.map((w) => (
              <li key={w.handle} className="card m-0 flex items-center gap-3 p-4">
                <Avatar url={w.avatar_url} name={w.display_name} size="sm" />
                <span>
                  <Link href={`/p/${w.handle}`} className="font-bold">{w.display_name}</Link> at {formatRate(w.rate_cents)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {open && (
        <section id="candidates" aria-labelledby="candidates-heading" className="mt-8">
          <h2 id="candidates-heading" className="text-2xl">Available workers</h2>
          <p className="max-w-2xl">
            People available for same-day work with at least one of this job&apos;s skills
            {job.work_mode === "onsite" && `, within ${job.radius_mi} miles of the job site`}, and no accepted shift that
            overlaps it. &ldquo;Top bid&rdquo; is the highest bid any company has waiting on them right now; it never says
            whose.
          </p>
          {inScout && messages}
          {/* A GET form: the scout flag lives in the address, so a reload keeps the list. */}
          <form method="get" action={`${SAME_DAY_HOME}/${id}`} className="mb-4">
            <input type="hidden" name="scout" value="1" />
            <button type="submit" className="btn-secondary">{candidates ? "Refresh the list" : "Find workers"}</button>
          </form>
          {scoutError && <p role="alert" className="alert">{scoutError}</p>}
          {candidates && candidates.length === 0 && (
            <p>No available workers with these skills{job.work_mode === "onsite" ? " within range" : ""} right now.</p>
          )}
          {candidates && candidates.length > 0 && (
            <ul className="m-0 grid list-none grid-cols-1 gap-4 p-0">
              {candidates.map((c) => (
                <CandidateCard key={c.handle} c={c} jobId={id} jobRate={job.rate_cents} />
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}

// One available worker: who they are, the matching skills, their floor, the open top bid, our bid,
// and the bid / raise form.
function CandidateCard({ c, jobId, jobRate }: { c: Candidate; jobId: string; jobRate: number }) {
  const floor = bidFloorCents(jobRate, c.min_rate_cents);
  const ourPending = c.my_bid_state === "pending";
  const declined = c.my_bid_state === "declined";
  // A suggested amount: the floor, or a dollar above the current top bid when that's higher.
  const suggestion = Math.max(floor, (c.top_bid_cents ?? 0) + 100, ourPending && c.my_bid_cents ? c.my_bid_cents + 100 : 0);
  const inputId = `bid-${c.handle}`;
  return (
    <li className="card m-0 grid grid-cols-1 gap-3 p-4">
      <div className="flex items-center gap-3">
        <Avatar url={c.avatar_url} name={c.display_name} size="sm" />
        <div>
          <Link href={`/p/${c.handle}`} className="font-bold">{c.display_name}</Link>
          {c.headline && <span className="block text-sm text-fg-soft">{c.headline}</span>}
          {/* On-site jobs only: a distance BAND from the database, never a location. */}
          {distanceLabel(c.band) && <span className="block text-sm text-fg-soft">{distanceLabel(c.band)} away</span>}
        </div>
      </div>
      <ul className="m-0 flex list-none flex-wrap gap-2 p-0" aria-label="Matching skills">
        {c.skills.map((s) => (
          <li key={s} className="tag tag-quiet m-0">{s}</li>
        ))}
      </ul>
      <dl className="m-0 grid grid-cols-1 gap-1 sm:grid-cols-3">
        <div>
          <dt className="eyebrow text-muted">Their minimum</dt>
          <dd className="m-0">{formatRate(c.min_rate_cents)}</dd>
        </div>
        <div>
          <dt className="eyebrow text-muted">Top bid</dt>
          <dd className="m-0">{c.top_bid_cents ? formatRate(c.top_bid_cents) : "No bids yet"}</dd>
        </div>
        <div>
          <dt className="eyebrow text-muted">Your bid</dt>
          <dd className="m-0">
            {c.my_bid_cents && c.my_bid_state ? `${formatRate(c.my_bid_cents)} (${stateLabel(c.my_bid_state)})` : "None"}
          </dd>
        </div>
      </dl>
      {declined ? (
        <p className="m-0">They declined this job.</p>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          <form action={placeSameDayBid} className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="job_id" value={jobId} />
            <input type="hidden" name="handle" value={c.handle} />
            <div className="grid grid-cols-1 gap-1">
              <label htmlFor={inputId} className="eyebrow text-muted">
                {ourPending ? "Raise to ($/hr)" : "Bid ($/hr)"}
              </label>
              <input id={inputId} name="rate" inputMode="decimal" required defaultValue={(suggestion / 100).toFixed(2)} className="w-32" aria-describedby={`${inputId}-help`} />
              <span id={`${inputId}-help`} className="text-sm text-fg-soft">At least {formatRate(floor)}.</span>
            </div>
            <button type="submit" className="btn">{ourPending ? "Raise bid" : "Place bid"}</button>
          </form>
          {ourPending && c.my_bid_id && (
            <ConfirmAction
              action={withdrawSameDayBid}
              label="Withdraw bid"
              warning={`Withdraw your bid on ${c.display_name}? They will no longer be able to accept it.`}
              confirmLabel="Yes, withdraw"
            >
              <input type="hidden" name="job_id" value={jobId} />
              <input type="hidden" name="bid_id" value={c.my_bid_id} />
            </ConfirmAction>
          )}
        </div>
      )}
    </li>
  );
}
