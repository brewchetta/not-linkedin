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

export default async function Scoreboard() {
  const board = await getScoreboard();
  // Nothing to show (it couldn't be built, or no company has enough reviews yet): draw nothing
  // rather than an empty chart on the front page.
  if (!board || board.length === 0) return null;

  return (
    <section aria-labelledby="scoreboard-heading" className="my-14 sm:mx-6">
      <p className="label-mono mb-3 text-acid">The charts / refreshed daily</p>
      <h2 id="scoreboard-heading" className="section-heading m-0 mb-8 leading-[0.9]">
        Top {Math.min(SCOREBOARD_SIZE, board.length)} companies to work for
      </h2>

      {/* The chart: a black panel with a bone border and a hard yellow shadow (`.panel`), tilted a hair. */}
      <div className="panel -rotate-[0.6deg] p-3 sm:p-6">
        {/* An ordered list: screen readers announce "list, 10 items", and the rank is real text. */}
        <ol className="m-0 list-none space-y-3 p-0">
          {board.map((entry) => (
            <Row key={entry.handle} entry={entry} />
          ))}
        </ol>

        <p className="mb-0 mt-6 text-xs text-muted">
          Scores combine anonymous employee reviews, the share-price trend and the tone of recent headlines. A company
          only appears once it has {MIN_SCOREBOARD_REVIEWS} or more reviews, and companies with the same score share a
          rank. An experimental summary, not advice.{" "}
          <a href="/signup" className="text-acid">
            Join the crew
          </a>{" "}
          to see how each score is made.
        </p>
      </div>
    </section>
  );
}

// One line of the chart: rank, photo, name + facts, score.
function Row({ entry }: { entry: ScoreboardEntry }) {
  const first = entry.rank === 1;
  return (
    <li
      className={`flex items-center gap-2 border-2 p-2 sm:gap-5 sm:p-4 ${
        first ? "border-acid bg-ink-soft" : "border-bone/30"
      }`}
    >
      {/* The rank. Big Anton numerals; yellow for first place (yellow text is fine on ink). */}
      <span
        className={`w-8 shrink-0 text-center font-display text-3xl leading-none sm:w-16 sm:text-6xl ${
          first ? "text-acid" : "text-bone"
        }`}
      >
        <span className="sr-only">Rank </span>
        {entry.rank}
      </span>

      {/* The photo is dropped on phones: the name needs the room more than the picture does. */}
      <div className="hidden sm:block">
        <Avatar url={entry.avatarUrl} name={entry.name} size="md" />
      </div>

      {/* `min-w-0` lets a long company name shrink and wrap instead of pushing the score off-screen. */}
      <div className="min-w-0 flex-1">
        <p className="m-0 break-words font-display text-lg uppercase leading-tight sm:text-3xl">{entry.name}</p>
        <p className="label-mono m-0 mt-1 text-muted">
          {entry.industry ? `${entry.industry} / ` : ""}
          {entry.reviewCount} {entry.reviewCount === 1 ? "review" : "reviews"}
        </p>
      </div>

      {/* The score: a square coloured by band (yellow good, bone middling, red poor) with ink text.
          The number is always printed, so the colour is never the only signal. The "/100" is read
          aloud by the sr-only text. */}
      <div
        className={`${scoreBand(entry.score).burst} shrink-0 px-2 py-1.5 text-center text-ink sm:px-3 sm:py-2 shadow-[4px_4px_0_var(--color-signal)] ${
          first ? "-rotate-3" : ""
        }`}
      >
        <span className="block font-display text-3xl leading-none sm:text-5xl">{entry.score}</span>
        {/* Sighted readers see "/ 100"; screen readers hear "out of 100" instead of "slash". */}
        <span className="label-mono block text-[0.65rem]">
          <span aria-hidden>/ 100</span>
          <span className="sr-only">out of 100</span>
        </span>
      </div>
    </li>
  );
}
