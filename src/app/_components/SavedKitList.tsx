"use client";

// The list of the account's SAVED brand kits on the Brand kit page, with a delete button on each (migration 0048).
//
// WHY a Client Component: the delete button needs a pending state and a two-step confirm. The kits themselves arrive
// as props from the Server Component page (already validated), and a delete goes through the `deleteBrandKit`
// Server Action, which checks the session and the budget; the database (row level security) is what really limits it
// to the owner's own kits.
import Link from "next/link";
import { useState, useTransition } from "react";
import { deleteBrandKit } from "../brand-kit-actions";
import { MAX_SAVED_KITS, kitSaveErrorMessage, type SavedKit } from "@/lib/brand-kit-store";

export default function SavedKitList({ kits }: { kits: SavedKit[] }) {
  const [pending, start] = useTransition();
  // Delete asks for a second click on the same button, so a stray click can't remove a kit.
  const [confirming, setConfirming] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  function remove(id: string) {
    if (confirming !== id) {
      setConfirming(id);
      return;
    }
    setProblem(null);
    start(async () => {
      const result = await deleteBrandKit(id);
      if (result.status === "error") setProblem(kitSaveErrorMessage(result.error) ?? "Sorry, that didn't work. Please try again.");
      setConfirming(null);
    });
  }

  return (
    <section aria-labelledby="saved-kits-heading" className="mt-8 max-w-6xl">
      <h2 id="saved-kits-heading" className="mb-0">
        Your saved kits ({kits.length} of {MAX_SAVED_KITS})
      </h2>
      <p className="eyebrow mt-2 text-muted">
        Kits you save are stored privately: only you can see them, and you can use them in the{" "}
        <Link href="/resources/ad-generator">Ad generator</Link>. Delete one to make room for another.
      </p>
      {problem && (
        <p role="alert" className="alert m-0 mt-2">
          {problem}
        </p>
      )}
      {kits.length === 0 ? (
        <p className="mt-3">You haven&apos;t saved a kit yet. Make one below, then choose &ldquo;Save this kit&rdquo;.</p>
      ) : (
        // At most 3 kits, so from `lg` they sit side by side (2 across from `sm`): the cards wrap their own contents.
        <ul className="m-0 mt-3 grid list-none gap-3 p-0 sm:grid-cols-2 lg:grid-cols-3">
          {kits.map(({ id, kit }) => (
            // A card is a vertical stack (swatches, then the words, then the button). Side by side, three cards are narrow
            // (about 180px each), and a row of swatches plus a button left the words a sliver a few pixels wide.
            <li key={id} className="card grid content-start gap-3 p-3">
              <span className="flex" aria-hidden="true">
                {kit.palette.map((c) => (
                  <span key={c.role} className="h-8 min-w-0 flex-1 border border-line/30" style={{ backgroundColor: c.hex }} />
                ))}
              </span>
              <span className="grid min-w-0 gap-0">
                <strong className="break-words">{kit.name}</strong>
                <span className="break-words text-fg-soft">{kit.tagline}</span>
                <span className="eyebrow text-muted">
                  {kit.fonts.heading} + {kit.fonts.body}
                </span>
              </span>
              <button type="button" className="btn-danger justify-self-start" disabled={pending} onClick={() => remove(id)} aria-label={confirming === id ? `Confirm: delete the kit ${kit.name}` : `Delete the kit ${kit.name}`}>
                {confirming === id ? "Click again to delete" : "Delete"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
