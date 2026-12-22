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
  expiryLabel,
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
import { closeSameDayJob, createSameDayJob, respondSameDayBid, saveSameDaySettings } from "../same-day-actions";
import ConfirmAction from "../_components/ConfirmAction";
import Countdown from "../_components/Countdown";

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
  const setting = ((settingRows ?? []) as { available: boolean; min_rate_cents: number | null }[])[0];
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
              <BidCard key={b.bid_id} bid={b} now={now} />
            ))}
          </ul>
        )}
      </section>

      {booked.length > 0 && (
        <section aria-labelledby="booked-heading" className="mt-8">
          <h2 id="booked-heading" className="text-2xl">Jobs you accepted</h2>
          <ul className="m-0 grid list-none grid-cols-1 gap-4 p-0">
            {booked.map((b) => (
              <BidCard key={b.bid_id} bid={b} now={now} />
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
          <div>
            <button type="submit" className="btn">Save</button>
          </div>
        </form>
      </section>
    </>
  );
}

// One bid in the worker's inbox: the job, the company, when, the rate and the total, and the answer.
function BidCard({ bid: b, now }: { bid: InboxBid; now: number }) {
  const hours = shiftHours(b.starts_at, b.ends_at);
  return (
    <li className="card m-0 grid grid-cols-1 gap-3 p-4">
      <div>
        <p className="m-0 text-lg font-bold">{b.title}</p>
        <p className="m-0 text-fg-soft">
          <Link href={`/p/${b.company_handle}`}>{b.company_name}</Link> · {formatEventWhen(b.starts_at, b.ends_at)} ({formatHours(hours)})
        </p>
      </div>
      <p className="m-0 text-lg">
        <strong>{formatRate(b.rate_cents)}</strong> · about {formatMoney(totalPayCents(b.rate_cents, b.starts_at, b.ends_at))} for the shift
      </p>
      {/* Screened by the database when it was posted; React escapes it like any text. */}
      <p className="m-0 whitespace-pre-line">{b.description}</p>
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
                  {formatEventWhen(j.starts_at, j.ends_at)} · {formatRate(j.rate_cents)} · {j.filled} of {j.slots} filled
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
