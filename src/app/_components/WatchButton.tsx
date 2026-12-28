// "Watch" / "Stop watching" button for a company's profile banner (the company watchlist, migration 0031).
//
// An async Server Component: it asks the database on its own, so the profile page only has to render it.
// It shows nothing to a signed-out visitor and nothing on a company's OWN profile (a company can't watch
// itself; the database refuses it too). It reads `watchlist_entries` with the VIEWER's session: row level
// security returns only the viewer's own rows, so "am I already watching?" can never leak anyone else's list.
import { createClient } from "@/lib/supabase/server";
import { unwatchCompany, watchCompany } from "../watchlist-actions";
import { watchlistErrorMessage, watchlistNoticeMessage } from "@/lib/watchlist";
import ShowToast from "@/app/_components/ShowToast";

export default async function WatchButton({
  companyId,
  companyHandle,
  error,
  notice,
}: {
  companyId: string;
  companyHandle: string;
  // Fixed codes from the URL (set by the Server Actions). Unknown codes show nothing.
  error?: string;
  notice?: string;
}) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user || auth.user.id === companyId) return null;

  const { data: entry } = await supabase.from("watchlist_entries").select("id").eq("company_id", companyId).maybeSingle();
  const watching = Boolean(entry);
  // Where the action sends the person back to: this same profile.
  const back = `/p/${companyHandle}`;
  const message = watchlistErrorMessage(error) ?? watchlistNoticeMessage(notice);
  const isError = watchlistErrorMessage(error) !== undefined;

  return (
    <div className="flex flex-col items-center text-center sm:items-end sm:text-right">
      <form action={watching ? unwatchCompany : watchCompany}>
        <input type="hidden" name="company_id" value={companyId} />
        <input type="hidden" name="back" value={back} />
        <button type="submit" className={watching ? "btn-secondary min-h-11 text-lg" : "btn min-h-11 text-lg"}>
          {watching ? "Stop watching" : "Watch this company"}
        </button>
      </form>
      {/* The result of watching / unwatching pops up as a toast (Toaster.tsx), then its code leaves the address. */}
      <ShowToast kind={isError ? "error" : "notice"} text={message} clear={["error", "notice"]} />
    </div>
  );
}
