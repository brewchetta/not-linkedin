// /admin/words: manage the language screen's blocked list (migrations 0029 and 0042).
//
// Staff only: the admin layout already hides this page from everyone else, and every call below goes
// through an `admin_*` database function that checks the staff list again. What an admin can do:
//   - search the list and switch a term on or off (nothing is ever deleted),
//   - add a term (the database cleans it: lower-case, no apostrophes, a space around every emoji),
//   - "check a text": see which category the screen would block it with and the plain form the
//     matcher read, to tune the list without posting anything.
// Plain forms bound to Server Actions, so it works without JavaScript (like the rest of the panel).
// The list is secret from members: this is the ONLY place it is shown.
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  MAX_CHECK_LENGTH,
  MAX_TERM_INPUT_LENGTH,
  WORDS_PER_PAGE,
  WORD_CATEGORIES,
  parseCheckText,
  parseWordSearch,
  wordErrorMessage,
  wordNoticeMessage,
  wordsHref,
  type CheckRow,
  type WordRow,
} from "@/lib/blocked-words";
import { clampPage, pageRange, parsePage, totalPages } from "@/lib/pagination";
import { createClient } from "@/lib/supabase/server";
import { addBlockedTerm, setBlockedTermEnabled } from "../../admin-actions";
import { firstParam } from "../../happy-hour/shared";

const SMALL_BUTTON =
  "ml-0 cursor-pointer border-2 border-bone bg-transparent px-2 py-0.5 font-mono text-xs font-bold normal-case tracking-normal text-bone hover:bg-bone hover:text-ink";

export default async function BlockedWordsPage({ searchParams }: PageProps<"/admin/words">) {
  const query = await searchParams;
  const q = parseWordSearch(firstParam(query.q));
  const page = parsePage(query.page);
  const check = parseCheckText(firstParam(query.check));
  const error = wordErrorMessage(firstParam(query.error));
  const notice = wordNoticeMessage(firstParam(query.notice));

  const supabase = await createClient();
  const { from } = pageRange(page, WORDS_PER_PAGE);
  const { data } = await supabase.rpc("admin_get_blocked_terms", { p_search: q, p_limit: WORDS_PER_PAGE, p_offset: from });
  const rows = (data ?? []) as WordRow[];
  const total = Number(rows[0]?.total_count ?? 0);
  const pages = totalPages(total, WORDS_PER_PAGE);
  // A page past the end (an old bookmark): go back to the last real page.
  if (rows.length === 0 && page > 1) redirect(wordsHref({ q, page: clampPage(page, Math.max(pages, 1)) }));

  // "Check a text": only when something was typed.
  let checked: CheckRow | null = null;
  if (check) {
    const { data: c } = await supabase.rpc("admin_check_text", { p_text: check });
    checked = ((c ?? []) as CheckRow[])[0] ?? null;
  }

  return (
    <>
      <h2 className="text-3xl">Blocked words</h2>
      <p className="max-w-3xl">
        The language screen refuses board posts and chat messages that contain a term on this list. Members never see the list. Terms are
        never deleted: switch one off and it stays here. Changes work straight away.
      </p>

      {error && <p role="alert" className="alert-punk">{error}</p>}
      {notice && <p role="status" className="tag">{notice}</p>}

      <section aria-labelledby="check-title" className="panel mb-8 p-5">
        <h3 id="check-title" className="m-0 text-xl">Check a text</h3>
        <p className="mb-3 mt-1 text-sm text-muted">See what the screen would do with a text. Nothing is posted or recorded.</p>
        <form method="get" action={wordsHref()} className="flex flex-wrap items-end gap-3">
          {q && <input type="hidden" name="q" value={q} />}
          <div className="min-w-64 flex-1">
            <label htmlFor="check-text" className="label-mono block text-muted">Text to check</label>
            <input id="check-text" name="check" type="text" maxLength={MAX_CHECK_LENGTH} defaultValue={check} className="w-full" />
          </div>
          <button type="submit" className={SMALL_BUTTON}>Check</button>
        </form>
        {check && (
          <div role="status" className="mt-4 text-base">
            {checked?.category ? (
              <p className="m-0"><span className="tag mr-2">Blocked</span>category: {checked.category}</p>
            ) : (
              <p className="m-0"><span className="tag-quiet mr-2 px-1">Allowed</span>no enabled term matches.</p>
            )}
            {checked && (
              <p className="label-mono mb-0 mt-2 break-words text-muted">The matcher read it as: {checked.normalized || "(nothing)"}</p>
            )}
          </div>
        )}
      </section>

      <section aria-labelledby="add-title" className="panel mb-8 p-5">
        <h3 id="add-title" className="m-0 text-xl">Add a term</h3>
        <p className="mb-3 mt-1 text-sm text-muted">
          A word or phrase, lower-case letters and digits, or emoji. For a phrase, write the words with single spaces. Apostrophes are dropped,
          so write “ill kill you”. Emoji go one after another with a space between: “🔪 you”. Common spellings with digits and symbols are
          read by the screen itself, so you only list the plain form.
        </p>
        <form action={addBlockedTerm} className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="q" value={q} />
          <div className="min-w-64 flex-1">
            <label htmlFor="new-term" className="label-mono block text-muted">Term</label>
            <input id="new-term" name="term" type="text" required maxLength={MAX_TERM_INPUT_LENGTH} autoComplete="off" className="w-full" />
          </div>
          <div>
            <label htmlFor="new-category" className="label-mono block text-muted">Category</label>
            <select id="new-category" name="category" required defaultValue="profanity">
              {(Object.keys(WORD_CATEGORIES) as (keyof typeof WORD_CATEGORIES)[]).map((c) => (
                <option key={c} value={c}>{WORD_CATEGORIES[c]}</option>
              ))}
            </select>
          </div>
          <button type="submit" className={SMALL_BUTTON}>Add term</button>
        </form>
      </section>

      <form method="get" action={wordsHref()} className="mb-4 flex flex-wrap items-end gap-3">
        <div className="min-w-64 flex-1">
          <label htmlFor="word-search" className="label-mono block text-muted">Search the list</label>
          <input id="word-search" name="q" type="search" defaultValue={q} maxLength={80} className="w-full" />
        </div>
        <button type="submit" className={SMALL_BUTTON}>Search</button>
        {q && <Link href={wordsHref()} className="text-sm">Clear</Link>}
      </form>

      <p className="label-mono text-muted">
        {total} {total === 1 ? "term" : "terms"}
        {q ? ` containing “${q}”` : ""}
      </p>

      {rows.length === 0 ? (
        <p>{q ? "No terms contain that." : "The list is empty."}</p>
      ) : (
        <ul className="m-0 list-none space-y-2 p-0">
          {rows.map((w) => (
            <li key={w.id} className="panel flex flex-wrap items-center gap-3 px-4 py-2">
              <span className="min-w-40 flex-1 break-words text-lg">{w.term}</span>
              <span className="tag-quiet px-1">{Object.hasOwn(WORD_CATEGORIES, w.category) ? WORD_CATEGORIES[w.category as keyof typeof WORD_CATEGORIES] : w.category}</span>
              <span className={w.enabled ? "tag" : "tag-quiet px-1"}>{w.enabled ? "On" : "Off"}</span>
              <form action={setBlockedTermEnabled}>
                <input type="hidden" name="term_id" value={w.id} />
                <input type="hidden" name="enabled" value={w.enabled ? "off" : "on"} />
                <input type="hidden" name="q" value={q} />
                <input type="hidden" name="page" value={String(page)} />
                <button type="submit" className={SMALL_BUTTON}>{w.enabled ? "Switch off" : "Switch on"}</button>
              </form>
            </li>
          ))}
        </ul>
      )}

      {pages > 1 && (
        <nav aria-label="Pages" className="mt-8 flex items-center gap-4">
          {page > 1 ? <Link href={wordsHref({ q, page: page - 1 })}>← Previous</Link> : <span className="text-muted">← Previous</span>}
          <span className="label-mono text-muted">Page {page} of {pages}</span>
          {page < pages ? <Link href={wordsHref({ q, page: page + 1 })}>Next →</Link> : <span className="text-muted">Next →</span>}
        </nav>
      )}
    </>
  );
}
