"use client";

// The red X on a blocked-list row (/admin/words) and the "Delete this term?" pop-up it opens (owner, Dec 18 2026).
//
// WHY a client component? Opening a pop-up needs the browser (`showModal()`), and the owner wants the question to appear
// WITHOUT the page reloading. It uses the browser's own <dialog> element: `showModal()` puts it on top of the page, dims
// and blocks everything behind it, traps the keyboard focus inside, closes on Escape and gives screen readers the right
// "dialog" role, all for free, so there is no hand-made overlay to get wrong.
//
// Only "Yes, delete" does anything on the server: it is a normal <form> bound to the `deleteBlockedTerm` Server Action
// (which checks staff three times: the admin layout, `adminOnly()` and Postgres, and takes a rate-limit budget). Cancel,
// Escape and a click on the dimmed backdrop just close the pop-up. The term text is plain text that React escapes.
import { useRef } from "react";
import { deleteBlockedTerm } from "../admin-actions";

export default function DeleteTermButton({ id, term, q, page }: { id: number; term: string; q: string; page: number }) {
  const dialog = useRef<HTMLDialogElement>(null);

  return (
    <>
      {/* The red X. The words are for screen readers (aria-label); it is 44px square to tap. */}
      <button
        type="button"
        aria-label={`Delete ${term}`}
        onClick={() => dialog.current?.showModal()}
        className="inline-flex h-11 w-11 flex-none items-center justify-center bg-transparent p-0 text-2xl font-bold leading-none text-danger shadow-none hover:bg-transparent hover:text-danger"
      >
        <span aria-hidden="true">✕</span>
      </button>

      <dialog
        ref={dialog}
        aria-labelledby={`delete-term-${id}`}
        // A click on the dimmed area (the dialog element itself, outside its padded box) closes it.
        onClick={(event) => {
          if (event.target === dialog.current) dialog.current?.close();
        }}
        className="m-auto w-[min(92vw,26rem)] border-2 border-line bg-page p-0 text-fg backdrop:bg-black/60"
      >
        <form action={deleteBlockedTerm} className="grid gap-5 p-6 text-center">
          <input type="hidden" name="term_id" value={id} />
          <input type="hidden" name="q" value={q} />
          <input type="hidden" name="page" value={String(page)} />
          <h2 id={`delete-term-${id}`} className="m-0 text-2xl">Delete this term?</h2>
          <p className="m-0 break-words text-lg">“{term}”</p>
          <p className="m-0 text-base">It is removed from the list for good and the screen stops using it. This can&apos;t be undone.</p>
          <div className="flex flex-col items-center gap-3">
            <button type="submit" className="btn-danger">Yes, delete</button>
            <button type="button" className="btn-secondary" onClick={() => dialog.current?.close()}>Cancel</button>
          </div>
        </form>
      </dialog>
    </>
  );
}
