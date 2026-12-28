// /admin/words: manage the language screen's blocked list (migrations 0029 and 0042).
//
// Staff only: the admin layout already hides this page from everyone else, and every call below goes
// through an `admin_*` database function that checks the staff list again. What an admin can do:
//   - search the list and DELETE a term (the red X opens a "Delete this term?" pop-up, see DeleteTermButton; terms were once
//     only switched off, migration 0050 added the real delete),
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
import { addBlockedTerm } from "../../admin-actions";
import DeleteTermButton from "../../_components/DeleteTermButton";
import { LiveResults, LiveSearch, LiveSearchForm } from "../../_components/LiveSearch";
import { firstParam } from "../../happy-hour/shared";
import ShowToast from "@/app/_components/ShowToast";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Admin: word list" };

const SMALL_BUTTON =
  "ml-0 cursor-pointer border-2 border-line bg-transparent px-2 py-0.5 font-mono text-xs font-bold normal-case tracking-normal text-fg hover:bg-raised hover:text-fg";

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
    // `tint-fields` (globals.css) gives the text boxes, text areas and drop-down lists on this page a slightly darker ground,
    // like the Brand kit and Ad generator pages, so they stand out from the cards (owner, Dec 18 2026).
    <div className="tint-fields">
      <h2 className="text-3xl">Blocked words</h2>
      <p>
        The language screen refuses board posts and chat messages that contain a term on this list. Members never see the list. Deleting a
        term removes it for good. Changes work straight away.
      </p>

      {/* Results of the last action pop up as toasts (Toaster.tsx); each <ShowToast> then removes its code. */}
      <ShowToast kind="error" text={error} clear={["error"]} />
      <ShowToast kind="notice" text={notice} clear={["notice"]} />

      <section aria-labelledby="check-title" className="card mb-8 p-5">
        <h3 id="check-title" className="m-0 text-xl">Check a text</h3>
        <p className="mb-3 mt-1 text-sm text-muted">See what the screen would do with a text. Nothing is posted or recorded.</p>
        <form method="get" action={wordsHref()} className="flex flex-wrap items-end gap-3">
          {q && <input type="hidden" name="q" value={q} />}
          <div className="min-w-64 flex-1">
            {/* The visible labels on the three text boxes were removed (owner, Dec 18 2026): the placeholder says what to type, and
                `aria-label` keeps the box named for screen readers (a placeholder alone is not a reliable name). */}
            <input id="check-text" name="check" type="text" aria-label="Text to check" placeholder="Text to check" maxLength={MAX_CHECK_LENGTH} defaultValue={check} className="w-full" />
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
              <p className="eyebrow mb-0 mt-2 break-words text-muted">The matcher read it as: {checked.normalized || "(nothing)"}</p>
            )}
          </div>
        )}
      </section>

      <section aria-labelledby="add-title" className="card mb-8 p-5">
        <h3 id="add-title" className="m-0 text-xl">Add a term</h3>
        <p className="mb-3 mt-1 text-sm text-muted">
          A word or phrase, lower-case letters and digits, or emoji. For a phrase, write the words with single spaces. Apostrophes are dropped,
          so write “ill kill you”. Emoji go one after another with a space between: “🔪 you”. Common spellings with digits and symbols are
          read by the screen itself, so you only list the plain form.
        </p>
        <form action={addBlockedTerm} className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="q" value={q} />
          <div className="min-w-64 flex-1">
            <input id="new-term" name="term" type="text" required aria-label="Term" placeholder="Term" maxLength={MAX_TERM_INPUT_LENGTH} autoComplete="off" className="w-full" />
          </div>
          <div>
            <label htmlFor="new-category" className="eyebrow block text-muted">Category</label>
            <select id="new-category" name="category" required defaultValue="profanity">
              {(Object.keys(WORD_CATEGORIES) as (keyof typeof WORD_CATEGORIES)[]).map((c) => (
                <option key={c} value={c}>{WORD_CATEGORIES[c]}</option>
              ))}
            </select>
          </div>
          <button type="submit" className={SMALL_BUTTON}>Add term</button>
        </form>
      </section>

      {/* Searching the list is live: results update as you type, with no page reload (see LiveSearch.tsx). */}
      <LiveSearch>
      <LiveSearchForm action={wordsHref()} typing className="mb-4 flex flex-wrap items-end gap-3">
        <div className="min-w-64 flex-1">
          <input id="word-search" name="q" type="search" aria-label="Search the list" placeholder="Search the list" defaultValue={q} maxLength={80} className="search-field w-full" />
        </div>
        <button type="submit" className={SMALL_BUTTON}>Search</button>
        {q && <Link href={wordsHref()} className="text-sm">Clear</Link>}
      </LiveSearchForm>

      {/* `summary` is read out by screen readers when the list changes in place (see LiveResults). */}
      <LiveResults summary={`${total} ${total === 1 ? "term" : "terms"}`}>
      <p className="eyebrow text-muted">
        {total} {total === 1 ? "term" : "terms"}
        {q ? ` containing “${q}”` : ""}
      </p>

      {rows.length === 0 ? (
        <p>{q ? "No terms contain that." : "The list is empty."}</p>
      ) : (
        <ul className="m-0 list-none space-y-2 p-0">
          {rows.map((w) => (
            <li key={w.id} className="card flex flex-wrap items-center gap-3 px-4 py-2 max-sm:flex-nowrap">
              <span className="min-w-0 flex-1 break-words text-lg sm:min-w-40">{w.term}</span>
              <span className="tag-quiet flex-none px-1">{Object.hasOwn(WORD_CATEGORIES, w.category) ? WORD_CATEGORIES[w.category as keyof typeof WORD_CATEGORIES] : w.category}</span>
              {/* Terms switched off before the delete existed still say so; every term now only has Delete. */}
              {!w.enabled && <span className="tag-quiet flex-none px-1">Off</span>}
              <DeleteTermButton id={w.id} term={w.term} q={q} page={page} />
            </li>
          ))}
        </ul>
      )}

      {pages > 1 && (
        <nav aria-label="Pages" className="mt-8 flex items-center gap-4">
          {page > 1 ? <Link href={wordsHref({ q, page: page - 1 })}>← Previous</Link> : <span className="text-muted">← Previous</span>}
          <span className="eyebrow text-muted">Page {page} of {pages}</span>
          {page < pages ? <Link href={wordsHref({ q, page: page + 1 })}>Next →</Link> : <span className="text-muted">Next →</span>}
        </nav>
      )}
      </LiveResults>
      </LiveSearch>
    </div>
  );
}
