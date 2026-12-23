// Same-day work (migration 0058). One address, two views, chosen by who is signed in:
//   * a PERSON sees the bids companies placed on them (Accept / Decline, with a countdown) and their
//     own availability switch with the lowest hourly rate they'll take;
//   * a COMPANY sees the "post a same-day job" form and its jobs (state, slots filled, countdown).
//
// Server Component. Every read is a `security definer` function that answers for the signed-in caller
// only (auth.uid() inside Postgres), so nobody can read another account's bids or jobs, and the forms
// post to Server Actions (src/app/same-day-actions.ts) that the database checks again.
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { formatEventWhen } from "@/lib/calendar";
import {
  MIN_RATE_CENTS,
  MAX_RATE_CENTS,
  defaultShiftTimes,
  distanceLabel,
  placeLabel,
  sitePoint,
  formatHours,
  formatMoney,
  formatRate,
  sameDayError,
  sameDayJobHref,
  sameDayNotice,
  shiftHours,
  stateLabel,
  totalPayCents,
  type InboxBid,
  type MyJobRow,
} from "@/lib/same-day";
import { closeSameDayJob, respondSameDayBid, saveSameDaySettings, saveSameDayTravelSetting } from "../same-day-actions";
import { MAPBOX_DISCLAIMER } from "@/lib/travel-estimate";
import ConfirmAction from "../_components/ConfirmAction";
import Countdown from "../_components/Countdown";
import JobSiteMap from "../_components/JobSiteMap";
import RemoteJobPicture from "../_components/RemoteJobPicture";
import TravelEstimate from "../_components/TravelEstimate";
import SameDayJobForm from "../_components/SameDayJobForm";

// Page title for the browser tab and screen readers (WCAG 2.4.2).
export const metadata = { title: "Same-day work" };

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

// LAYOUT (owner, Dec 2026): lists of cards are one column on a phone (stacked), two on a tablet (md,
// 768px+) and three on a desktop (lg, 1024px+). Written out in full so Tailwind sees every class.
// `items-start` keeps a short card from stretching to the height of a tall neighbour (a bid with a map).
const CARD_GRID = "m-0 grid list-none grid-cols-1 items-start gap-6 p-0 md:grid-cols-2 lg:grid-cols-3";
// The worker's bid cards ("Bids for you", "Jobs you accepted") are all the SAME height (owner, Dec 2026):
// cards stretch to fill their row, and `md:auto-rows-fr` makes every row as tall as the tallest one, so a
// remote job with no map lines up with an on-site one. Each card pushes its timer and buttons to the
// bottom (BidCard), so those line up too. On a phone the cards are stacked one per row, so each keeps its
// natural height there (making them all as tall as the tallest would only add empty space).
const BID_GRID = "m-0 grid list-none grid-cols-1 items-stretch gap-6 p-0 md:auto-rows-fr md:grid-cols-2 lg:grid-cols-3";
// The space between the page's sections, and under each section heading.
const SECTION = "mt-12";
const SECTION_HEADING = "mb-5 mt-0 text-2xl";

export default async function SameDayPage({ searchParams }: PageProps<"/same-day">) {
  const query = await searchParams;
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  const { data: me } = await supabase.from("accounts").select("account_type").eq("id", auth.user.id).single();

  // Only fixed codes from the address are shown, looked up with Object.hasOwn (never free text).
  const error = sameDayError(one(query.error));
  const notice = sameDayNotice(one(query.notice));
  const now = new Date().getTime();

  const header = (
    <>
      {/* The title and the intro under it span the page and are centred, on both the worker and company views
          (owner, Dec 2026). `text-balance` keeps the intro's lines of similar length instead of one long line
          and a short leftover. */}
      <h1 className="mb-6 text-center">Same-day work</h1>
      {/* Page notifications are centred under the centred title (owner, Dec 2026). The flex row does the centring,
          so it works whatever display the shared .alert / .tag classes use. */}
      {error && (
        <div className="mb-6 flex justify-center">
          <p role="alert" className="alert m-0 text-center">{error}</p>
        </div>
      )}
      {notice && (
        <div className="mb-6 flex justify-center">
          <p role="status" className="tag m-0 text-center">{notice}</p>
        </div>
      )}
    </>
  );

  if (me?.account_type === "company") {
    // The posting form's default shift: the top of the next hour to an hour later (Eastern time).
    return <CompanyView header={header} now={now} jobs={await myJobs(supabase)} shift={defaultShiftTimes(now)} />;
  }
  if (me?.account_type !== "person") return header;

  const [{ data: bidRows }, { data: settingRows }] = await Promise.all([
    supabase.rpc("get_my_same_day_bids"),
    supabase.rpc("get_my_same_day_settings"),
  ]);
  const bids = (bidRows ?? []) as InboxBid[];
  const setting = ((settingRows ?? []) as { available: boolean; min_rate_cents: number | null; has_location: boolean; travel_opt_in: boolean }[])[0];
  // Which travel-estimate line each on-site bid shows (the button, or what's still missing).
  const travel: TravelReady = !setting?.travel_opt_in ? "off" : !setting.has_location ? "no_location" : "ready";
  const waiting = bids.filter((b) => b.state === "pending");
  const booked = bids.filter((b) => b.state === "accepted");
  const past = bids.filter((b) => b.state !== "pending" && b.state !== "accepted");

  return (
    <>
      {header}
      <p className="mb-0 mt-0 text-center text-balance">
        Companies post short jobs that start within a day, each with a fixed hourly rate and the skills it needs. When
        you&apos;re available, companies looking for your skills can bid on you, never below your minimum rate. Pay is arranged
        with the company: nothing is paid through NotLinkedIn.
      </p>

      <section id="bids" aria-labelledby="bids-heading" className={SECTION}>
        <h2 id="bids-heading" className={SECTION_HEADING}>Bids for you</h2>
        {waiting.length === 0 ? (
          <p className="m-0">No bids waiting. {setting?.available ? "When a company bids on you, it shows up here." : "Turn on availability below so companies can bid on you."}</p>
        ) : (
          <ul className={BID_GRID}>
            {waiting.map((b) => (
              <BidCard key={b.bid_id} bid={b} now={now} travel={travel} />
            ))}
          </ul>
        )}
      </section>

      {booked.length > 0 && (
        <section aria-labelledby="booked-heading" className={SECTION}>
          <h2 id="booked-heading" className={SECTION_HEADING}>Jobs you accepted</h2>
          <ul className={BID_GRID}>
            {booked.map((b) => (
              <BidCard key={b.bid_id} bid={b} now={now} travel={travel} />
            ))}
          </ul>
        </section>
      )}

      {past.length > 0 && (
        <section aria-labelledby="past-heading" className={SECTION}>
          <h2 id="past-heading" className={SECTION_HEADING}>Bids you can no longer accept</h2>
          <ul className={CARD_GRID}>
            {past.map((b) => (
              <li key={b.bid_id} className="card m-0 grid grid-cols-1 gap-2 p-5">
                <span className="font-bold">{b.title}</span>
                <span className="text-fg-soft">{b.company_name} · {formatRate(b.rate_cents)}</span>
                <span><span className="tag tag-quiet">{stateLabel(b.state)}</span></span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* The two settings cards. Desktop: availability (the longer form) takes two of the three columns and
          travel estimates the third; tablet: one each; phone: stacked. */}
      <div className={`${SECTION} grid grid-cols-1 items-start gap-6 md:grid-cols-2 lg:grid-cols-3`}>
      <section id="availability" aria-labelledby="availability-heading" className="card m-0 p-6 lg:col-span-2">
        <h2 id="availability-heading" className="mt-0 text-2xl">Your availability</h2>
        <p className="mb-5 mt-0 max-w-2xl">
          While you&apos;re available, companies posting same-day jobs that need one of your profile&apos;s skills can see your
          name, headline, matching skills and minimum rate, and bid on you. Turn it off and you won&apos;t be listed; you can still
          answer bids already waiting. This is separate from your job-seeking and matching settings.
        </p>
        <form action={saveSameDaySettings} className="grid grid-cols-1 gap-6">
          <label className="flex items-center gap-2">
            <input type="checkbox" name="available" defaultChecked={Boolean(setting?.available)} />
            <span>I&apos;m available for same-day work</span>
          </label>
          {/* Rate and ZIP side by side from tablet width up, stacked on a phone. */}
          <div className="grid grid-cols-1 items-start gap-6 md:grid-cols-2">
          <div className="grid grid-cols-1 gap-1">
            <label htmlFor="min-rate" className="eyebrow text-muted">Lowest hourly rate I&apos;ll take (US dollars)</label>
            <input
              id="min-rate"
              name="min_rate"
              inputMode="decimal"
              defaultValue={setting?.min_rate_cents ? (setting.min_rate_cents / 100).toFixed(2) : ""}
              placeholder="e.g. 22.50"
              className="max-w-xs"
              aria-describedby="min-rate-help"
            />
            <span id="min-rate-help" className="text-sm text-fg-soft">
              From {formatMoney(MIN_RATE_CENTS)} to {formatMoney(MAX_RATE_CENTS)}. No company can bid less than this.
            </span>
          </div>
          <div className="grid grid-cols-1 gap-1">
            <label htmlFor="sd-zip" className="eyebrow text-muted">Your ZIP code, for on-site jobs (US only, optional)</label>
            <input
              id="sd-zip"
              name="zip"
              inputMode="numeric"
              autoComplete="postal-code"
              maxLength={10}
              placeholder={setting?.has_location ? "Saved (type to change)" : "e.g. 25301"}
              className="max-w-xs"
              aria-describedby="sd-zip-help"
            />
            <span id="sd-zip-help" className="text-sm text-fg-soft">
              {setting?.has_location
                ? "A location is saved, so on-site jobs near you can find you as well as remote ones."
                : "Without a ZIP you'll only be found for remote jobs."}{" "}
              It&apos;s rounded to an area about 5 km across, and companies only see a distance band (like &ldquo;5 to 10 mi&rdquo;),
              never where you are.
            </span>
            {setting?.has_location && (
              <label className="mt-1 flex items-center gap-2">
                <input type="checkbox" name="clear_location" />
                <span>Remove my saved location (remote jobs only)</span>
              </label>
            )}
          </div>
          </div>
          <div>
            <button type="submit" className="btn">Save</button>
          </div>
        </form>
      </section>

      {/* Travel time estimates: their OWN opt-in, separate from availability, because using them sends the
          worker's rounded area to an outside service (Mapbox). Said plainly before the box is ticked. */}
      <section id="travel" aria-labelledby="travel-heading" className="card m-0 p-6">
        <h2 id="travel-heading" className={SECTION_HEADING}>Travel time estimates</h2>
        <p className="mb-5 mt-0 max-w-2xl">
          Switch this on to get an &ldquo;Estimate travel time&rdquo; button on on-site jobs. When you press it, your rounded area
          (about 5 km, from the ZIP you saved above) and the centre of the job&apos;s ZIP are sent to Mapbox, a mapping company,
          for that one estimate. Nothing is sent until you press the button, and estimates aren&apos;t saved. {MAPBOX_DISCLAIMER}
        </p>
        <form action={saveSameDayTravelSetting} className="grid grid-cols-1 gap-3">
          <label className="flex items-center gap-2">
            <input type="checkbox" name="travel" defaultChecked={Boolean(setting?.travel_opt_in)} />
            <span>Show me travel time estimates</span>
          </label>
          <div>
            <button type="submit" className="btn-secondary">Save</button>
          </div>
        </form>
      </section>
      </div>
    </>
  );
}

// Whether a bid card can offer a travel estimate, or what's missing first.
type TravelReady = "off" | "no_location" | "ready";

// One bid in the worker's inbox: the job, the company, when, the rate and the total, and the answer.
function BidCard({ bid: b, now, travel }: { bid: InboxBid; now: number; travel: TravelReady }) {
  const hours = shiftHours(b.starts_at, b.ends_at);
  const away = distanceLabel(b.band);
  // On-site bids get a map of the site's ZIP (looked up here on the server; only two numbers go to the
  // browser). No radius circle: the worker only needs to see where the work is.
  const site = sitePoint(b);
  return (
    // A column (flex, not grid): when BID_GRID stretches the card to its row's height, the spare space goes
    // above the bottom part (timer and buttons, `mt-auto` below) instead of being spread between every part.
    <li className="card m-0 flex min-w-0 flex-col gap-4 p-5">
      <div className="grid grid-cols-1 gap-1">
        <p className="m-0 text-lg font-bold">{b.title}</p>
        <p className="m-0 text-fg-soft">
          <Link href={`/p/${b.company_handle}`}>{b.company_name}</Link> · {formatEventWhen(b.starts_at, b.ends_at)} ({formatHours(hours)})
        </p>
        {/* Where the work is: "Remote", or the site's ZIP and, when known, how far it is from you. */}
        <p className="m-0 text-fg-soft">
          {b.work_mode === "remote" ? "Remote" : `On site, ZIP ${b.site_zip ?? "not given"}`}
          {away && ` · ${away} from you`}
        </p>
      </div>
      <p className="m-0 text-lg">
        <strong>{formatRate(b.rate_cents)}</strong> · about {formatMoney(totalPayCents(b.rate_cents, b.starts_at, b.ends_at))} for the shift
      </p>
      {/* Screened by the database when it was posted; React escapes it like any text. */}
      <p className="m-0 whitespace-pre-line">{b.description}</p>
      {site && b.site_zip && <JobSiteMap lat={site.lat} lng={site.lng} zip={b.site_zip} />}
      {/* A remote job has no site to map, so a laptop picture fills the same space (and is the same size). */}
      {b.work_mode === "remote" && <RemoteJobPicture />}
      {/* Travel time, on-site jobs only (a remote job has no trip). The button only appears once the worker
          has opted in and saved a ZIP; otherwise one line says what's missing, with a link to fix it. */}
      {b.work_mode === "onsite" &&
        (travel === "ready" ? (
          <TravelEstimate bidId={b.bid_id} />
        ) : (
          <p className="m-0 text-sm text-fg-soft">
            {travel === "off" ? (
              <>Want to know how long the trip takes? <a href="#travel">Switch on travel time estimates</a>.</>
            ) : (
              <>For a travel time estimate, <a href="#availability">save your ZIP code</a> first.</>
            )}
          </p>
        ))}
      {/* The skills the job needs, under a small "Skills" heading (owner, Dec 2026). The heading also names
          the list for screen readers (aria-labelledby), so it reads as "Skills, list, 2 items". */}
      <div className="grid grid-cols-1 gap-2">
        <p id={`skills-${b.bid_id}`} className="eyebrow m-0 text-muted">Skills</p>
        <ul className="m-0 flex list-none flex-wrap gap-2 p-0" aria-labelledby={`skills-${b.bid_id}`}>
          {b.skills.map((s) => (
            <li key={s} className="tag tag-quiet m-0">{s}</li>
          ))}
        </ul>
      </div>
      {/* The bottom of the card: pushed down (`mt-auto`), so the timer and buttons line up across a row of
          cards of the same height, whatever is above them. */}
      <div className="mt-auto grid grid-cols-1 gap-3 pt-2">
      {b.state === "accepted" ? (
        <p className="m-0"><span className="tag">Accepted</span></p>
      ) : (
        <>
          <p className="m-0"><Countdown expiresAt={b.expires_at} serverNow={now} /></p>
          {b.clashes && (
            <p className="alert m-0">This shift overlaps a job you already accepted, so it can&apos;t be accepted too.</p>
          )}
          <div className="flex flex-wrap items-start gap-3">
            {!b.clashes && (
              <form action={respondSameDayBid}>
                <input type="hidden" name="bid_id" value={b.bid_id} />
                <button type="submit" name="answer" value="accept" className="btn">Accept at {formatRate(b.rate_cents)}</button>
              </form>
            )}
            <ConfirmAction
              action={respondSameDayBid}
              label="Decline"
              warning={`Decline this bid from ${b.company_name}? They won't be able to bid on you for this job again.`}
              confirmLabel="Yes, decline"
            >
              <input type="hidden" name="bid_id" value={b.bid_id} />
              <input type="hidden" name="answer" value="decline" />
            </ConfirmAction>
          </div>
        </>
      )}
      </div>
    </li>
  );
}

async function myJobs(supabase: Awaited<ReturnType<typeof createClient>>): Promise<MyJobRow[]> {
  const { data } = await supabase.rpc("get_my_same_day_jobs");
  return (data ?? []) as MyJobRow[];
}

// The company's view: the posting form and its jobs.
function CompanyView({
  header,
  now,
  jobs,
  shift,
}: {
  header: React.ReactNode;
  now: number;
  jobs: MyJobRow[];
  shift: { start: string; end: string };
}) {
  return (
    <>
      {header}
      <p className="mb-0 mt-0 text-center text-balance">
        Post a job that starts within the next 24 hours at a fixed hourly rate, then bid on available workers who have the
        skills. Bids are open: you&apos;ll see the highest bid any company has placed on a worker, but never who placed it. Pay
        is arranged between you and the worker: nothing is paid through NotLinkedIn.
      </p>

      <section aria-labelledby="jobs-heading" className={SECTION}>
        <h2 id="jobs-heading" className={SECTION_HEADING}>Your same-day jobs</h2>
        {jobs.length === 0 ? (
          <p className="m-0">No same-day jobs yet. Post one below.</p>
        ) : (
          <ul className={CARD_GRID}>
            {jobs.map((j) => (
              // One fact per line, so the card reads well in a narrow desktop column too.
              <li key={j.id} className="card m-0 grid min-w-0 grid-cols-1 gap-3 p-5">
                <Link href={sameDayJobHref(j.id)} className="text-lg font-bold">{j.title}</Link>
                <span className="grid grid-cols-1 gap-1 text-fg-soft">
                  <span>{formatEventWhen(j.starts_at, j.ends_at)}</span>
                  <span>{placeLabel(j)}</span>
                  <span>
                    {formatRate(j.rate_cents)} · {j.filled} of {j.slots} filled
                    {j.pending_bids > 0 && ` · ${j.pending_bids} ${j.pending_bids === 1 ? "bid" : "bids"} waiting`}
                  </span>
                </span>
                <span>
                  {j.state === "open" ? <Countdown expiresAt={j.expires_at} serverNow={now} /> : <span className="tag tag-quiet">{stateLabel(j.state)}</span>}
                </span>
                {j.state === "open" && (
                  <div>
                    <ConfirmAction
                      action={closeSameDayJob}
                      label="Close job"
                      warning="Close this job now? Waiting bids can no longer be accepted. Workers who already accepted keep their booking."
                      confirmLabel="Yes, close it"
                    >
                      <input type="hidden" name="job_id" value={j.id} />
                    </ConfirmAction>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section id="post" aria-labelledby="post-heading" className={`card ${SECTION} p-6`}>
        <h2 id="post-heading" className={SECTION_HEADING}>Post a same-day job</h2>
        {/* The form checks itself in the browser before it is sent (the same rules as the server), and its
            start and end default to the top of the next hour and an hour later: see SameDayJobForm.tsx. */}
        <SameDayJobForm defaultStart={shift.start} defaultEnd={shift.end} />
      </section>
    </>
  );
}
