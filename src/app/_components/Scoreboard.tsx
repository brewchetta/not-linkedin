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
    <li className="flex items-center gap-2 border-b border-line/30 p-2 sm:gap-5 sm:p-4">
      {/* The photo is dropped on phones: the name needs the room more than the picture does. */}
      <div className="relative mx-2 hidden sm:block">
        {/* The company (or companies, if tied) in first place sit on a starburst built like the score
            sticker on a company's profile (CompanyScore.tsx): a black `.starburst` (a circle on the
            corporate side) with a red copy shifted down and right behind it as its "shadow" (clip-path
            cuts away real shadows, so the shadow is a second shape; `worker-only` hides it on the
            corporate side), the pair tilted a little (`tilt-right`). The group is decoration and sticks
            out past the photo (`-inset-4`) without changing the row's size; the "Top ranked" words
            below tell screen readers who is first. */}
        {first && (
          <div aria-hidden className="tilt-right absolute -inset-4">
            <div className="worker-only starburst absolute inset-0 translate-x-1.5 translate-y-1.5 bg-red" />
            <div className="starburst absolute inset-0 bg-ink" />
          </div>
        )}
        {/* A paper ring around the photo, so the dark initial circle doesn't melt into the black burst. */}
        <span className="relative block rounded-full ring-4 ring-raised">
          <Avatar url={entry.avatarUrl} name={entry.name} size="md" />
        </span>
      </div>

      {/* `min-w-0` lets a long company name shrink and wrap instead of pushing the score off-screen. */}
      <div className="min-w-0 flex-1">
        <p className="m-0 break-words font-heading text-lg uppercase leading-tight sm:text-2xl">
          {first && <span className="sr-only">Top ranked: </span>}
          {entry.name}
        </p>
        <p className="eyebrow m-0 mt-1 text-fg-soft">
          {entry.industry ? `${entry.industry} / ` : ""}
          {entry.reviewCount} {entry.reviewCount === 1 ? "review" : "reviews"}
        </p>
      </div>

      {/* The score: a square coloured by band (`band-*`, which also picks a readable text colour).
          The number is always printed, so the colour is never the only signal. The "/100" is read
          aloud by the sr-only text. */}
      <div
        className={`${scoreBand(entry.score).burst} shrink-0 px-2 py-1.5 text-center sm:px-3 sm:py-2 offset-shadow`}
      >
        <span className="block font-display text-3xl leading-none tracking-[0.08em] sm:text-5xl">{entry.score}</span>
        {/* Sighted readers see "/ 100"; screen readers hear "out of 100" instead of "slash". */}
        <span className="eyebrow block text-[0.8rem]">
          <span aria-hidden>/ 100</span>
          <span className="sr-only">out of 100</span>
        </span>
      </div>
    </li>
  );
}
