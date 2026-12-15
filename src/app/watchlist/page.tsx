// The signed-in account's watchlist: the companies they watch, ranked by the most recently posted job
// (the "top ten"), each with a private note. Works for people and for companies.
//
// PRIVATE: `get_my_watchlist()` runs with the caller's own rights, and row level security on
// `watchlist_entries` (account_id = auth.uid()) means it can only ever return this account's rows.
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import Avatar from "../_components/Avatar";
import { saveWatchNote, unwatchCompany } from "../watchlist-actions";
import {
  MAX_NOTE_LENGTH,
  MAX_WATCHED,
  WATCHLIST_PATH,
  describeLatestJob,
  groupJobsByCompany,
  splitTopTen,
  watchlistErrorMessage,
  watchlistNoticeMessage,
  type WatchJob,
  type WatchRow,
} from "@/lib/watchlist";

export default async function WatchlistPage({ searchParams }: PageProps<"/watchlist">) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  // Fixed codes set by the Server Actions; anything else from the URL is ignored.
  const { error, notice } = await searchParams;
  const errorMessage = watchlistErrorMessage(typeof error === "string" ? error : undefined);
  const noticeMessage = watchlistNoticeMessage(typeof notice === "string" ? notice : undefined);

  const { data } = await supabase.rpc("get_my_watchlist");
  const rows = (data ?? []) as WatchRow[];
  const { top, rest } = splitTopTen(rows);

  // The open jobs of every watched company, in ONE query (not one per company). Any signed-in user may
  // read `job_listings` (RLS policy "read job_listings"), so this needs no admin client and reveals
  // nothing about who watches whom. Newest first is applied again per company in `groupJobsByCompany`.
  const companyIds = rows.map((r) => r.company_id);
  const { data: jobData } = companyIds.length
    ? await supabase
        .from("job_listings")
        .select("id, company_id, title, created_at")
        .in("company_id", companyIds)
        .order("created_at", { ascending: false })
    : { data: [] };
  const jobsByCompany = groupJobsByCompany((jobData ?? []) as WatchJob[]);
  // One clock reading for the whole page, so every "N days ago" agrees.
  const now = new Date();

  const renderEntry = (w: WatchRow) => {
    const jobs = jobsByCompany.get(w.company_id) ?? [];
    return (
    <li key={w.entry_id} className="list-none panel p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <Avatar url={w.avatar_url} name={w.company_name} size="sm" />
          <div>
            <Link href={`/p/${w.handle}`} className="text-lg font-bold">
              {w.company_name}
            </Link>
            <p className="m-0 text-sm text-muted">
              {w.industry ? `${w.industry} · ` : ""}
              {describeLatestJob(w.latest_job_at, w.open_jobs, now)}
            </p>
          </div>
        </div>
        <form action={unwatchCompany}>
          <input type="hidden" name="company_id" value={w.company_id} />
          <input type="hidden" name="back" value={WATCHLIST_PATH} />
          <button type="submit" className="btn-punk btn-ghost min-h-11 text-lg">
            Stop watching
          </button>
        </form>
      </div>
      {/* Links to each open job, most recently posted first. */}
      {jobs.length > 0 && (
        <ul className="mt-4 space-y-1 p-0" aria-label={`Open jobs at ${w.company_name}`}>
          {jobs.map((j) => (
            <li key={j.id} className="list-none">
              <Link href={`/jobs/${j.id}`} className="font-bold">
                {j.title}
              </Link>
              {/* ml-3 = a clear gap; a plain text space was too narrow next to the mono label. */}
              <span className="label-mono ml-3 text-muted">
                {new Date(j.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}
              </span>
            </li>
          ))}
          {/* The list is cut at MAX_JOBS_SHOWN; say how many are left and where to find them. */}
          {w.open_jobs > jobs.length && (
            <li className="list-none label-mono text-muted">
              <Link href={`/p/${w.handle}#open-heading`}>+ {w.open_jobs - jobs.length} more on their profile</Link>
            </li>
          )}
        </ul>
      )}
      {/* The private note. A plain form (works without JavaScript); saving an empty box removes the note. */}
      <form action={saveWatchNote} className="mt-4">
        <input type="hidden" name="company_id" value={w.company_id} />
        <input type="hidden" name="back" value={WATCHLIST_PATH} />
        <label className="label-mono text-muted" htmlFor={`note-${w.entry_id}`}>
          Your private note
        </label>
        <textarea
          id={`note-${w.entry_id}`}
          name="note"
          rows={3}
          maxLength={MAX_NOTE_LENGTH}
          defaultValue={w.note ?? ""}
          placeholder="Why you're watching, who to ask for, what to check…"
          className="mt-1 w-full"
        />
        <button type="submit" className="btn-punk mt-2 min-h-11 text-lg">
          Save note
        </button>
      </form>
    </li>
    );
  };

  return (
    <>
      <h1>Watchlist</h1>
      <p className="text-sm text-muted">
        Companies you are watching, with the most recently posted job first. Only you can see this list and your
        notes: companies are never told who is watching them. ({rows.length} of {MAX_WATCHED}.)
      </p>
      {errorMessage && <p role="alert" className="alert-punk">{errorMessage}</p>}
      {noticeMessage && <p role="status" className="label-mono text-acid">{noticeMessage}</p>}
      {rows.length === 0 && (
        <p>
          You aren&apos;t watching any companies yet. Find one with <Link href="/search">search</Link> and press
          &ldquo;Watch this company&rdquo; on its profile.
        </p>
      )}
      {top.length > 0 && (
        <>
          <h2>Top ten</h2>
          <ul className="mt-4 space-y-4 p-0">{top.map(renderEntry)}</ul>
        </>
      )}
      {rest.length > 0 && (
        <>
          <h2>Also watching</h2>
          <ul className="mt-4 space-y-4 p-0">{rest.map(renderEntry)}</ul>
        </>
      )}
    </>
  );
}
