// The news story a Happy Hour thread is about: a header shown at the top of the thread page and of
// the "start the discussion" page. It links OUT to the story (new tab) and IN to the company page
// (or pages) that follow the story's stock ticker.
//
// Stories belong to a ticker, not to one company (migration 0022), so the company links are looked
// up from the ticker at view time. Usually that is one company; if two company accounts share a
// ticker, both are linked.
import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";

// The story fields both get_board_thread and get_board_story give.
export type StoryCardData = {
  title: string;
  url: string;
  source: string | null;
  summary: string | null;
  ticker: string | null;
  archived: boolean;
};

// The companies that list this ticker: their handle (for the link) and name. Two small reads
// (companies has the name and ticker, accounts the handle). Returns [] for no ticker or any failure.
export async function companiesForTicker(supabase: SupabaseClient, ticker: string | null): Promise<{ handle: string; name: string }[]> {
  if (!ticker) return [];
  const { data: companies } = await supabase.from("companies").select("account_id, name").eq("stock_ticker", ticker).limit(5);
  if (!companies || companies.length === 0) return [];
  const { data: accounts } = await supabase
    .from("accounts")
    .select("id, handle")
    .in("id", companies.map((c) => c.account_id as string));
  const handleById = new Map((accounts ?? []).map((a) => [a.id as string, a.handle as string]));
  return companies.flatMap((c) => {
    const handle = handleById.get(c.account_id as string);
    return handle ? [{ handle, name: c.name as string }] : [];
  });
}

export default function BoardStoryCard({ story, companies }: { story: StoryCardData; companies: { handle: string; name: string }[] }) {
  return (
    <section aria-label="The news story" className="panel space-y-3 p-5">
      <p className="label-mono m-0 text-muted">
        <span className="tag mr-2">News story</span>
        {story.source}
      </p>
      {/* target="_blank" opens the article in a new tab; rel="noopener noreferrer" stops that outside
          page from controlling or seeing our tab. The link is always https (checked when the story is
          stored: news_stories.url), so it can't run script. */}
      <a href={story.url} target="_blank" rel="noopener noreferrer" className="block text-2xl font-bold leading-snug">
        {story.title} <span aria-hidden>↗</span>
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
      {/* The outside source's own short summary: plain text, React escapes it. It is not the article. */}
      {story.summary && <p className="m-0 text-base leading-normal">{story.summary}</p>}
      {companies.length > 0 && (
        <p className="m-0 text-sm text-muted">
          About:{" "}
          {companies.map((c, i) => (
            <span key={c.handle}>
              {i > 0 && ", "}
              <Link href={`/p/${c.handle}`}>{c.name}</Link>
            </span>
          ))}
        </p>
      )}
      {story.archived && (
        <p className="m-0 text-sm text-muted">This story has dropped off the company&apos;s recent news list. The discussion stays open.</p>
      )}
    </section>
  );
}
