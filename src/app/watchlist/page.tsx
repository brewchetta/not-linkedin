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
import ShowToast from "@/app/_components/ShowToast";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Watchlist" };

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
    <li key={w.entry_id} className="list-none card flex min-h-[80svh] flex-col justify-evenly p-5 text-center sm:block sm:min-h-0 sm:text-left">
      {/* On phones each card is TALL: at least 80% of the screen's height (`min-h-[80svh]`; `svh` is the small viewport,
          so a phone's address bar never makes it taller than the screen), and its three parts (the header, the open
          jobs and the note form) are spread EVENLY down it (`flex-col justify-evenly`: equal space above, between
          and below). That is why those parts have no top margin on phones (`mt-0`): a margin would make one gap
          bigger than the others. From `sm` up the card is an ordinary block again, with the old margins.
          On phones the whole card is CENTRED (`text-center` on the card, `items-center` on the
          stacks); from `sm` up it is left-aligned again. The card header STACKS in one column: the logo, then the name and its details, then
          the "Stop watching" button, each under the last (`flex-col`). From `sm` up it is the row it always was: logo
          and text on the left, the button on the right. */}
      <div className="flex flex-col items-center gap-4 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
        <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-center">
          <Avatar url={w.avatar_url} name={w.company_name} size="watch" />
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
          <button type="submit" className="btn-secondary min-h-11 text-lg">
            Stop watching<span className="sr-only"> {w.company_name ?? "this company"}</span>
          </button>
        </form>
      </div>
      {/* Links to each open job, most recently posted first. */}
      {jobs.length > 0 && (
        <ul className="mt-0 space-y-3 p-0 sm:mt-4 sm:space-y-1" aria-label={`Open jobs at ${w.company_name}`}>
          {jobs.map((j) => (
            <li key={j.id} className="list-none">
              <Link href={`/jobs/${j.id}`} className="font-bold">
                {j.title}
              </Link>
              {/* On phones the date drops under the job title (`block`); from `sm` up it sits beside it with a clear gap
                  (`ml-3`; a plain text space was too narrow next to the mono label). */}
              <span className="eyebrow mt-1 block text-muted sm:ml-3 sm:mt-0 sm:inline">
                {new Date(j.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}
              </span>
            </li>
          ))}
          {/* The list is cut at MAX_JOBS_SHOWN; say how many are left and where to find them. */}
          {w.open_jobs > jobs.length && (
            <li className="list-none eyebrow text-muted">
              <Link href={`/p/${w.handle}#open-heading`}>+ {w.open_jobs - jobs.length} more on their profile</Link>
            </li>
          )}
        </ul>
      )}
      {/* The private note. A plain form (works without JavaScript); saving an empty box removes the note. */}
      <form action={saveWatchNote} className="mt-0 sm:mt-4">
        <input type="hidden" name="company_id" value={w.company_id} />
        <input type="hidden" name="back" value={WATCHLIST_PATH} />
        <label className="eyebrow text-muted" htmlFor={`note-${w.entry_id}`}>
          Your private note
        </label>
        <textarea
          id={`note-${w.entry_id}`}
          name="note"
          rows={3}
          maxLength={MAX_NOTE_LENGTH}
          defaultValue={w.note ?? ""}
          placeholder="Why you're watching, who to ask for, what to check…"
          className="mt-1 w-full text-left"
        />
        <button type="submit" className="btn mt-2 min-h-11 text-lg">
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
      {/* Results of the last action pop up as toasts (Toaster.tsx); each <ShowToast> then removes its code from the address. */}
      <ShowToast kind="error" text={errorMessage} clear={["error"]} />
      <ShowToast kind="notice" text={noticeMessage} clear={["notice"]} />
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
