// The front-page scoreboard: "Top of the charts", the 10 best-scoring companies.
//
// An async Server Component, shown on /login (src/app/login/page.tsx) after the ship intro has
// faded. It is rendered on the server and arrives as plain HTML, so it needs no JavaScript.
//
// Where the numbers come from (src/lib/scoreboard-data.ts): the SAME company score as each
// company's profile card, built from reviews + stored share-price trend + stored headline
// sentiment. It only reads data that is already stored, so showing this page never makes
// anyone scrape CNBC, and the result is cached for an hour.
//
// Rows are NOT links on purpose: this page is only ever seen signed out, and a company profile
// (/p/<handle>) needs a login. The "Join the crew" link at the bottom says where the breakdown is.
import { getScoreboard } from "@/lib/scoreboard-data";
import { scoreBand } from "@/lib/company-score-inputs";
import { MIN_SCOREBOARD_REVIEWS, SCOREBOARD_SIZE, type ScoreboardEntry } from "@/lib/scoreboard";
import Avatar from "./Avatar";

export default async function Scoreboard({ className = "my-14 sm:mx-6" }: { className?: string } = {}) {
  const board = await getScoreboard();
  // Nothing to show (it couldn't be built, or no company has enough reviews yet): draw nothing
  // rather than an empty chart on the front page.
  if (!board || board.length === 0) return null;

  return (
    <section aria-labelledby="scoreboard-heading" className={className}>
      <p className="eyebrow mb-3 text-emphasis">The charts / refreshed daily</p>
      <h2 id="scoreboard-heading" className="section-heading m-0 mb-8 leading-[0.9]">
        Top {Math.min(SCOREBOARD_SIZE, board.length)} companies to work for
      </h2>

      {/* The chart sits on a card (torn paper on the worker side, glass on the corporate side). */}
      <div className="card p-3 sm:p-6">
        {/* An ordered list, best first: screen readers announce "list, 10 items" and the position of each, even though no numbers are drawn. */}
        <ol className="m-0 list-none space-y-3 p-0">
          {board.map((entry) => (
            <Row key={entry.handle} entry={entry} />
          ))}
        </ol>

        <p className="mb-0 mt-6 text-xs text-muted">
          Scores combine anonymous employee reviews, the share-price trend and the tone of recent headlines. A company
          only appears once it has {MIN_SCOREBOARD_REVIEWS} or more reviews. An experimental summary, not advice.{" "}
          <a href="/signup">
            Join the crew
          </a>{" "}
          to see how each score is made.
        </p>
      </div>
    </section>
  );
}

// One line of the chart: photo, name + facts, score. No rank numbers are drawn; the order says it. The
// company(ies) in first place get a black starburst behind their photo (no other special styling).
function Row({ entry }: { entry: ScoreboardEntry }) {
  const first = entry.rank === 1;
  return (
    <li className="flex items-center gap-2 border-b border-line/30 p-2 sm:gap-3 sm:p-3 xl:gap-5 xl:p-4">
      {/* The photo is dropped on phones: the name needs the room more than the picture does. */}
      <div className="relative mx-2 hidden sm:block xl:mx-3">
        {/* The company (or companies, if tied) in first place sit on a black `.starburst` (a circle on the
            corporate side), tilted a little (`tilt-right`). It is decoration that sticks out past the
            photo (`-inset-3`) without changing the row's size, and it touches the photo with no gap;
            the "Top ranked" words below tell screen readers who is first. (An initial-only avatar is a
            dark circle, so on the burst you see just its pale letter on black.) */}
        {first && <div aria-hidden className="tilt-right starburst absolute -inset-3 bg-ink" />}
        <span className="relative block">
          <Avatar url={entry.avatarUrl} name={entry.name} size="md" />
        </span>
      </div>

      {/* `min-w-0` lets a long company name shrink and wrap instead of pushing the score off-screen. */}
      <div className="min-w-0 flex-1">
        <p className="m-0 break-words font-heading text-lg uppercase leading-tight sm:text-xl xl:text-2xl">
          {first && <span className="sr-only">Top ranked: </span>}
          {entry.name}
        </p>
        <p className="eyebrow m-0 mt-1 text-fg-soft">
          {entry.industry ? `${entry.industry} / ` : ""}
          {entry.reviewCount} {entry.reviewCount === 1 ? "review" : "reviews"}
        </p>
      </div>

      {/* The score: a block coloured by band (`band-*`: on the worker side always red with black text and a grey shadow; corporate keeps its palette).
          The number is always printed, so the colour is never the only signal. The "/100" is read
          aloud by the sr-only text. */}
      <div
        className={`${scoreBand(entry.score).burst} shrink-0 px-2 py-1.5 text-center sm:px-3 sm:py-2`}
      >
        <span className="block font-display text-3xl leading-none tracking-[0.08em] sm:text-4xl xl:text-5xl">{entry.score}</span>
        {/* Sighted readers see "/ 100"; screen readers hear "out of 100" instead of "slash". */}
        <span className="eyebrow block text-[0.8rem]">
          <span aria-hidden>/ 100</span>
          <span className="sr-only">out of 100</span>
        </span>
      </div>
    </li>
  );
}
