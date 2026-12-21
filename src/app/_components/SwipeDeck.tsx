"use client";
// The swipe deck for Barter / Trade: one card at a time, drag it right for "yes" and left for
// "pass", or use the buttons or the keyboard.
//
// WHY A CLIENT COMPONENT: dragging needs pointer events and the card needs to follow the finger.
// What a drag MEANS (yes, pass, or spring back) is decided by plain functions in src/lib/swipe.ts
// so it can be unit-tested. The yes / pass itself is recorded by the Server Action `swipeBarter`,
// which checks the session, takes a budget and calls the database; this component never talks to
// the database directly.
//
// ACCESSIBILITY: the swipe is only ONE way to decide. Every card also has Yes / Pass / Skip
// buttons (so mouse, keyboard and screen reader users, and anyone who can't drag, get the same
// choices), the arrow keys work while the deck has focus, and every result is announced in a
// polite live region. The card only moves with a transition when the person has not asked for
// reduced motion.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { swipeBarter } from "../barter-actions";
import { bandLabel } from "@/lib/geo";
import { joinSkills, type BarterPerson } from "@/lib/barter";
import { decideSwipe, keyAction, tiltFor, type SwipeChoice } from "@/lib/swipe";
import Avatar from "./Avatar";

export default function SwipeDeck({ people }: { people: BarterPerson[] }) {
  const [queue, setQueue] = useState<BarterPerson[]>(people);
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [announce, setAnnounce] = useState("");
  const [matched, setMatched] = useState<BarterPerson | null>(null);
  const [error, setError] = useState("");
  const [, startTransition] = useTransition();
  const router = useRouter();
  // Where the drag started and when, kept in a ref because they change on every move and must not
  // cause a re-render by themselves.
  const start = useRef<{ x: number; y: number; t: number } | null>(null);

  const top = queue[0];

  function decide(choice: SwipeChoice) {
    if (!top) return;
    const person = top;
    // Optimistic: the next card shows at once; a failure is reported but the card stays gone.
    setQueue((q) => q.slice(1));
    setDx(0);
    setError("");
    setAnnounce(choice === "yes" ? `You said yes to ${person.display_name}.` : `You passed on ${person.display_name}.`);
    startTransition(async () => {
      const result = await swipeBarter(person.handle, choice);
      if (!result.ok) {
        setError("That swipe could not be saved. Please try again later.");
        return;
      }
      if (result.matched) {
        setMatched(person);
        setAnnounce(`It's a match with ${person.display_name}!`);
        // Re-run the server page so "Your matches" below the deck shows the new match. The deck's own
        // state (the cards left in the pile) is kept: only the server-rendered parts refresh.
        router.refresh();
      }
    });
  }

  // "Skip" moves the card to the back of the pile without recording anything.
  function skip() {
    if (!top) return;
    setQueue((q) => [...q.slice(1), q[0]]);
    setDx(0);
    setAnnounce(`Skipped ${top.display_name}.`);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    // Don't steal keys from a button or link that has focus (Enter / space must still press it).
    if ((e.target as HTMLElement).closest("a, button")) return;
    const action = keyAction(e.key);
    if (!action) return;
    e.preventDefault();
    if (action === "skip") skip();
    else decide(action);
  }

  function onPointerDown(e: React.PointerEvent) {
    if ((e.target as HTMLElement).closest("a, button")) return;
    start.current = { x: e.clientX, y: e.clientY, t: Date.now() };
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function onPointerMove(e: React.PointerEvent) {
    if (start.current) setDx(e.clientX - start.current.x);
  }
  function onPointerUp(e: React.PointerEvent) {
    const s = start.current;
    start.current = null;
    setDragging(false);
    if (!s) return;
    const choice = decideSwipe(e.clientX - s.x, e.clientY - s.y, Date.now() - s.t);
    if (choice) decide(choice);
    else setDx(0); // not far enough: spring back
  }
  function onPointerCancel() {
    start.current = null;
    setDragging(false);
    setDx(0);
  }

  return (
    <div
      role="group"
      aria-roledescription="swipe deck"
      aria-label="People to swipe on. Use the buttons, or the left and right arrow keys."
      tabIndex={0}
      onKeyDown={onKeyDown}
      className="mx-auto w-full max-w-sm"
    >
      <p className="sr-only" aria-live="polite">{announce}</p>

      {matched && (
        <div role="status" className="alert mb-4">
          <p className="m-0">
            <strong>It&apos;s a match with {matched.display_name}!</strong>
          </p>
          {matched.offers.length > 0 && <p className="mb-0 mt-1">They offer {joinSkills(matched.offers)}.</p>}
          <p className="mb-0 mt-2">
            <Link href={`/p/${matched.handle}`}>Open their profile</Link> · <a href="#matches">See what you could swap</a>
          </p>
        </div>
      )}
      {error && <p role="alert" className="alert mb-4">{error}</p>}

      {top ? (
        <>
          <p className="mb-2 text-center text-sm text-muted">
            {queue.length === 1 ? "1 person left" : `${queue.length} people left`}
          </p>
          <div
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
            // `touch-pan-y`: a vertical drag still scrolls the page; only sideways drags move the card.
            className={`card touch-pan-y select-none p-5 ${dragging ? "" : "motion-safe:transition-transform"}`}
            style={{ transform: `translateX(${dx}px) rotate(${tiltFor(dx)}deg)` }}
          >
            <div className="flex items-center gap-4">
              <Avatar url={top.avatar_url} name={top.display_name} size="md" />
              <div className="min-w-0">
                <h3 className="m-0 break-words text-xl">{top.display_name}</h3>
                {top.headline && <p className="m-0 break-words text-sm text-muted">{top.headline}</p>}
              </div>
            </div>
            <p className="eyebrow mb-0 mt-4 text-muted">{bandLabel(top.band)} away</p>
            {top.offers.length > 0 ? (
              <>
                <p className="mb-1 mt-3 text-sm">They offer what you&apos;re looking for:</p>
                <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
                  {top.offers.map((s) => (
                    <li key={s} className="tag">{s}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="mb-0 mt-3 text-sm text-muted">No skill from your search listed, but they are nearby.</p>
            )}
            <p className="mb-0 mt-4 text-sm">
              <Link href={`/p/${top.handle}`}>View full profile</Link>
            </p>
            {/* While dragging, a word shows which way the card is leaning, so the direction is never colour alone. */}
            <p aria-hidden="true" className="eyebrow mb-0 mt-3 h-5 text-center">
              {dx > 40 ? "YES" : dx < -40 ? "PASS" : ""}
            </p>
          </div>

          <div className="mt-4 grid grid-cols-3 gap-3">
            <button type="button" className="btn btn-secondary" onClick={() => decide("pass")}>Pass</button>
            <button type="button" className="btn btn-secondary" onClick={skip}>Skip</button>
            <button type="button" className="btn" onClick={() => decide("yes")}>Yes</button>
          </div>
          <p className="mb-0 mt-3 text-center text-xs text-muted">
            Drag the card right for yes or left for pass. Arrow keys work too. Skip puts the card at the back without deciding.
          </p>
        </>
      ) : (
        <p className="card p-5 text-center">
          That&apos;s everyone for this search. Try a larger radius or different skills, or come back later.
        </p>
      )}
    </div>
  );
}
