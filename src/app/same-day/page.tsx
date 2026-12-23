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
  EXPIRY_CHOICES,
  MAX_DESCRIPTION,
  MAX_SKILLS,
  MAX_SLOTS,
  MAX_TITLE,
  MIN_RATE_CENTS,
  MAX_RATE_CENTS,
  distanceLabel,
  expiryLabel,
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
import { DEFAULT_RADIUS, RADIUS_OPTIONS } from "@/lib/geo";
import { closeSameDayJob, createSameDayJob, respondSameDayBid, saveSameDaySettings, saveSameDayTravelSetting } from "../same-day-actions";
import { MAPBOX_DISCLAIMER } from "@/lib/travel-estimate";
import ConfirmAction from "../_components/ConfirmAction";
import Countdown from "../_components/Countdown";
import JobSiteMap from "../_components/JobSiteMap";
import TravelEstimate from "../_components/TravelEstimate";

// Page title for the browser tab and screen readers (WCAG 2.4.2).
export const metadata = { title: "Same-day work" };

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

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
      <h1>Same-day work</h1>
      {error && <p role="alert" className="alert">{error}</p>}
      {notice && <p role="status" className="tag">{notice}</p>}
    </>
  );

  if (me?.account_type === "company") return <CompanyView header={header} now={now} jobs={await myJobs(supabase)} />;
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
      <p className="max-w-2xl">
        Companies post short jobs that start within a day, each with a fixed hourly rate and the skills it needs. When
        you&apos;re available, companies looking for your skills can bid on you, never below your minimum rate. Pay is arranged
        with the company: nothing is paid through NotLinkedIn.
      </p>

      <section id="bids" aria-labelledby="bids-heading" className="mt-8">
        <h2 id="bids-heading" className="text-2xl">Bids for you</h2>
        {waiting.length === 0 ? (
          <p>No bids waiting. {setting?.available ? "When a company bids on you, it shows up here." : "Turn on availability below so companies can bid on you."}</p>
        ) : (
          <ul className="m-0 grid list-none grid-cols-1 gap-4 p-0">
            {waiting.map((b) => (
              <BidCard key={b.bid_id} bid={b} now={now} travel={travel} />
            ))}
          </ul>
        )}
      </section>

      {booked.length > 0 && (
        <section aria-labelledby="booked-heading" className="mt-8">
          <h2 id="booked-heading" className="text-2xl">Jobs you accepted</h2>
          <ul className="m-0 grid list-none grid-cols-1 gap-4 p-0">
            {booked.map((b) => (
              <BidCard key={b.bid_id} bid={b} now={now} travel={travel} />
            ))}
          </ul>
        </section>
      )}

      {past.length > 0 && (
        <section aria-labelledby="past-heading" className="mt-8">
          <h2 id="past-heading" className="text-2xl">Bids you can no longer accept</h2>
          <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0">
            {past.map((b) => (
              <li key={b.bid_id} className="card m-0 p-4">
                <span className="font-bold">{b.title}</span> · {b.company_name} · {formatRate(b.rate_cents)}
                <span className="tag tag-quiet ml-2">{stateLabel(b.state)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section id="availability" aria-labelledby="availability-heading" className="card mt-10 p-5">
        <h2 id="availability-heading" className="mt-0 text-2xl">Your availability</h2>
        <p className="mt-0 max-w-2xl">
          While you&apos;re available, companies posting same-day jobs that need one of your profile&apos;s skills can see your
          name, headline, matching skills and minimum rate, and bid on you. Turn it off and you won&apos;t be listed; you can still
          answer bids already waiting. This is separate from your job-seeking and matching settings.
        </p>
        <form action={saveSameDaySettings} className="grid grid-cols-1 gap-4">
          <label className="flex items-center gap-2">
            <input type="checkbox" name="available" defaultChecked={Boolean(setting?.available)} />
            <span>I&apos;m available for same-day work</span>
          </label>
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
          <div>
            <button type="submit" className="btn">Save</button>
          </div>
        </form>
      </section>

      {/* Travel time estimates: their OWN opt-in, separate from availability, because using them sends the
          worker's rounded area to an outside service (Mapbox). Said plainly before the box is ticked. */}
      <section id="travel" aria-labelledby="travel-heading" className="card mt-10 p-5">
        <h2 id="travel-heading" className="mt-0 text-2xl">Travel time estimates</h2>
        <p className="mt-0 max-w-2xl">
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
    <li className="card m-0 grid grid-cols-1 gap-3 p-4">
      <div>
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
      <ul className="m-0 flex list-none flex-wrap gap-2 p-0" aria-label="Skills the job needs">
        {b.skills.map((s) => (
          <li key={s} className="tag tag-quiet m-0">{s}</li>
        ))}
      </ul>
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
    </li>
  );
}

async function myJobs(supabase: Awaited<ReturnType<typeof createClient>>): Promise<MyJobRow[]> {
  const { data } = await supabase.rpc("get_my_same_day_jobs");
  return (data ?? []) as MyJobRow[];
}

// The company's view: the posting form and its jobs.
function CompanyView({ header, now, jobs }: { header: React.ReactNode; now: number; jobs: MyJobRow[] }) {
  return (
    <>
      {header}
      <p className="max-w-2xl">
        Post a job that starts within the next 24 hours at a fixed hourly rate, then bid on available workers who have the
        skills. Bids are open: you&apos;ll see the highest bid any company has placed on a worker, but never who placed it. Pay
        is arranged between you and the worker: nothing is paid through NotLinkedIn.
      </p>

      <section aria-labelledby="jobs-heading" className="mt-8">
        <h2 id="jobs-heading" className="text-2xl">Your same-day jobs</h2>
        {jobs.length === 0 ? (
          <p>No same-day jobs yet. Post one below.</p>
        ) : (
          <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0">
            {jobs.map((j) => (
              <li key={j.id} className="card m-0 grid grid-cols-1 gap-2 p-4">
                <Link href={sameDayJobHref(j.id)} className="text-lg font-bold">{j.title}</Link>
                <span className="text-fg-soft">
                  {formatEventWhen(j.starts_at, j.ends_at)} · {placeLabel(j)} · {formatRate(j.rate_cents)} · {j.filled} of {j.slots} filled
                  {j.pending_bids > 0 && ` · ${j.pending_bids} ${j.pending_bids === 1 ? "bid" : "bids"} waiting`}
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

      <section id="post" aria-labelledby="post-heading" className="card mt-10 p-5">
        <h2 id="post-heading" className="mt-0 text-2xl">Post a same-day job</h2>
        <form action={createSameDayJob} className="grid grid-cols-1 gap-4">
          <div className="grid grid-cols-1 gap-1">
            <label htmlFor="sd-title" className="eyebrow text-muted">Job title</label>
            <input id="sd-title" name="title" required maxLength={MAX_TITLE} />
          </div>
          <div className="grid grid-cols-1 gap-1">
            <label htmlFor="sd-description" className="eyebrow text-muted">What the work is</label>
            <textarea id="sd-description" name="description" required rows={4} maxLength={MAX_DESCRIPTION} />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="grid grid-cols-1 gap-1">
              <label htmlFor="sd-rate" className="eyebrow text-muted">Hourly rate (US dollars)</label>
              <input id="sd-rate" name="rate" required inputMode="decimal" placeholder="e.g. 25" aria-describedby="sd-rate-help" />
              <span id="sd-rate-help" className="text-sm text-fg-soft">Fixed. Every bid is at least this much.</span>
            </div>
            <div className="grid grid-cols-1 gap-1">
              <label htmlFor="sd-slots" className="eyebrow text-muted">Workers needed</label>
              <input id="sd-slots" name="slots" type="number" min={1} max={MAX_SLOTS} defaultValue={1} required />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="grid grid-cols-1 gap-1">
              <label htmlFor="sd-start" className="eyebrow text-muted">Starts (Eastern time)</label>
              <input id="sd-start" name="starts_at" type="datetime-local" required />
            </div>
            <div className="grid grid-cols-1 gap-1">
              <label htmlFor="sd-end" className="eyebrow text-muted">Ends (Eastern time)</label>
              <input id="sd-end" name="ends_at" type="datetime-local" required />
            </div>
          </div>
          {/* Where the work is. Radio buttons in a fieldset, so it works without JavaScript and screen
              readers announce the question with each choice. The ZIP and radius are read only for on-site
              jobs (the Server Action ignores them for remote ones). */}
          <fieldset className="m-0 grid grid-cols-1 gap-3 border-0 p-0">
            <legend className="eyebrow mb-1 text-muted">Where is the work?</legend>
            <label className="flex items-center gap-2">
              <input type="radio" name="work_mode" value="remote" required />
              <span>Remote: anyone with the skills, anywhere</span>
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="work_mode" value="onsite" />
              <span>On site: workers within a distance of the job</span>
            </label>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="grid grid-cols-1 gap-1">
                <label htmlFor="sd-site-zip" className="eyebrow text-muted">Job site ZIP (on site only, US)</label>
                <input id="sd-site-zip" name="site_zip" inputMode="numeric" maxLength={10} placeholder="e.g. 25301" aria-describedby="sd-site-help" />
              </div>
              <div className="grid grid-cols-1 gap-1">
                <label htmlFor="sd-radius" className="eyebrow text-muted">Workers within (on site only)</label>
                <select id="sd-radius" name="radius_mi" defaultValue={String(DEFAULT_RADIUS)}>
                  {RADIUS_OPTIONS.map((r) => (
                    <option key={r} value={r}>{r} miles</option>
                  ))}
                </select>
              </div>
            </div>
            <span id="sd-site-help" className="text-sm text-fg-soft">
              Workers you bid on see this ZIP. You&apos;ll see how far away each worker is as a band, never their location.
            </span>
          </fieldset>
          <div className="grid grid-cols-1 gap-1">
            <label htmlFor="sd-expiry" className="eyebrow text-muted">Offer closes in</label>
            <select id="sd-expiry" name="expires_minutes" defaultValue="60" aria-describedby="sd-expiry-help" className="max-w-xs">
              {EXPIRY_CHOICES.map((m) => (
                <option key={m} value={m}>{expiryLabel(m)}</option>
              ))}
            </select>
            <span id="sd-expiry-help" className="text-sm text-fg-soft">Or at the start time, if that comes first. After that, no bid can be placed or accepted.</span>
          </div>
          <div className="grid grid-cols-1 gap-1">
            <label htmlFor="sd-skills" className="eyebrow text-muted">Skills needed (comma-separated, up to {MAX_SKILLS})</label>
            <input id="sd-skills" name="skills" required placeholder="e.g. Forklift, Inventory" />
          </div>
          <div>
            <button type="submit" className="btn">Post job</button>
          </div>
        </form>
      </section>
    </>
  );
}
