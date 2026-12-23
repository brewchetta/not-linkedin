"use client";
// The card editor for "My board": a pop-up window to add a card or change one, with its notes.
//
// WHY A NATIVE <dialog>: `showModal()` gives focus trapping, Escape to close and an inert page behind it
// for free, and screen readers announce it as a dialog. The same pattern as the photo finder in
// AdImagePicker.tsx.
//
// The "Column" picker is also the way to move a card without dragging (WCAG 2.5.7): choosing another
// column and saving puts the card at the bottom of that column.
//
// Every save goes through a Server Action (workboard-actions.ts), which re-checks the fields with the same
// rules as here (src/lib/workboard.ts) before the database checks them a third time.
import { useEffect, useId, useRef, useState, useTransition } from "react";
import ConfirmAction from "../../_components/ConfirmAction";
import {
  addWorkboardCard,
  addWorkboardNote,
  deleteWorkboardCard,
  deleteWorkboardNote,
  loadWorkboardNotes,
  moveWorkboardCard,
  updateWorkboardCard,
  type WorkboardResult,
} from "../../workboard-actions";
import {
  MAX_CARD_DESCRIPTION,
  MAX_CARD_TITLE,
  MAX_LINK,
  MAX_NOTE,
  MAX_NOTES_PER_CARD,
  MAX_DUE_DATE,
  MIN_DUE_DATE,
  PRIORITIES,
  PRIORITY_LABELS,
  workboardError,
  type WorkboardCard,
  type WorkboardNote,
} from "@/lib/workboard";

export type EditorMode = { kind: "new"; columnId: string } | { kind: "edit"; card: WorkboardCard };

// A note's time, in the viewer's own time zone and words ("Dec 23, 3:04 PM"). Only drawn in the browser
// (notes load after the dialog opens), so the server never renders a different time zone.
const noteTime = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export default function CardEditor({
  mode,
  columns,
  onClose,
}: {
  mode: EditorMode;
  columns: { id: string; title: string }[];
  onClose: () => void;
}) {
  const card = mode.kind === "edit" ? mode.card : null;
  const startColumn = mode.kind === "edit" ? mode.card.columnId : mode.columnId;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [pending, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const [notes, setNotes] = useState<WorkboardNote[] | null>(card ? null : []);

  // The dialog opens as soon as the editor is drawn (the board only draws it when a card is opened).
  // Focus goes to the title AFTER showModal: React's own `autoFocus` runs before the dialog opens, and
  // showModal then moves focus away again, so typing straight away would be lost.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    dialog?.querySelector<HTMLInputElement>('input[name="title"]')?.focus();
  }, []);

  // A card's notes are read when it is opened, not with the whole board, so the board stays small.
  const cardId = card?.id;
  useEffect(() => {
    if (!cardId) return;
    let live = true;
    loadWorkboardNotes(cardId).then((rows) => {
      if (live) setNotes(rows);
    });
    return () => {
      live = false;
    };
  }, [cardId]);

  // Shows the reason for a refusal; true when the action worked.
  const ok = (result: WorkboardResult) => {
    setProblem(result.status === "error" ? workboardError(result.error) : null);
    return result.status === "done";
  };

  function save(form: HTMLFormElement) {
    const data = new FormData(form);
    const fields = {
      title: data.get("title"),
      description: data.get("description"),
      priority: data.get("priority"),
      due_date: data.get("due_date"),
      link: data.get("link"),
    };
    const columnId = String(data.get("column") ?? startColumn);
    startTransition(async () => {
      if (!card) {
        if (ok(await addWorkboardCard(columnId, fields))) onClose();
        return;
      }
      if (!ok(await updateWorkboardCard(card.id, fields))) return;
      // A different column: move the card to the bottom of it (999 is "past the end"; the database clamps it).
      if (columnId !== card.columnId && !ok(await moveWorkboardCard(card.id, columnId, 999))) return;
      onClose();
    });
  }

  function addNote(form: HTMLFormElement) {
    if (!card) return;
    const body = new FormData(form).get("body");
    startTransition(async () => {
      if (ok(await addWorkboardNote(card.id, body))) {
        form.reset();
        setNotes(await loadWorkboardNotes(card.id));
      }
    });
  }

  function removeNote(id: string) {
    if (!card) return;
    startTransition(async () => {
      if (ok(await deleteWorkboardNote(id))) setNotes(await loadWorkboardNotes(card.id));
    });
  }

  function removeCard() {
    if (!card) return;
    startTransition(async () => {
      if (ok(await deleteWorkboardCard(card.id))) onClose();
    });
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      // Escape (or the Close button) closes the dialog; its own `close` event tells the board.
      onClose={onClose}
      // A click on the dimmed area outside the window lands on the dialog itself, so it closes.
      onClick={(e) => {
        if (e.target === e.currentTarget) dialogRef.current?.close();
      }}
      className="m-auto max-h-[90vh] w-[min(92vw,40rem)] overflow-y-auto border border-line bg-page p-0 text-fg"
    >
      <div className="grid min-w-0 gap-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 id={titleId} className="m-0">
            {card ? "Edit card" : "New card"}
          </h3>
          <button type="button" className="btn-secondary" onClick={() => dialogRef.current?.close()}>
            Close
          </button>
        </div>

        {problem && (
          <p role="alert" className="alert m-0">
            {problem}
          </p>
        )}

        <form
          className="grid grid-cols-1 gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save(e.currentTarget);
          }}
        >
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Title</span>
            <input name="title" defaultValue={card?.title} maxLength={MAX_CARD_TITLE} required className="w-full min-w-0" />
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Description (optional)</span>
            <textarea name="description" defaultValue={card?.description} maxLength={MAX_CARD_DESCRIPTION} rows={4} className="w-full min-w-0" />
          </label>
          <fieldset className="m-0 grid gap-2 border-0 p-0">
            <legend className="eyebrow mb-1 p-0">Priority</legend>
            <div className="flex flex-wrap gap-4">
              {PRIORITIES.map((p) => (
                <label key={p} className="flex items-center gap-2">
                  <input type="radio" name="priority" value={p} defaultChecked={(card?.priority ?? "medium") === p} />
                  {PRIORITY_LABELS[p]}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="grid grid-cols-1 gap-1">
              <span className="eyebrow">Column</span>
              <select name="column" defaultValue={startColumn} className="w-full min-w-0">
                {columns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid grid-cols-1 gap-1">
              <span className="eyebrow">Due date (optional)</span>
              <input type="date" name="due_date" defaultValue={card?.dueDate ?? ""} min={MIN_DUE_DATE} max={MAX_DUE_DATE} className="w-full min-w-0" />
            </label>
          </div>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Link (optional)</span>
            {/* type="text" with a URL keyboard: type="url" would refuse "acme.com/jobs", which we accept and turn into https://. */}
            <input name="link" inputMode="url" defaultValue={card?.link ?? ""} maxLength={MAX_LINK} placeholder="https://…" className="w-full min-w-0" />
          </label>
          <div className="flex flex-wrap gap-3">
            <button type="submit" className="btn" disabled={pending}>
              {pending ? "Saving…" : card ? "Save card" : "Add card"}
            </button>
            <button type="button" className="btn-quiet" onClick={() => dialogRef.current?.close()}>
              Cancel
            </button>
          </div>
        </form>

        {card && (
          <section aria-labelledby={`${titleId}-notes`} className="grid gap-3 border-t border-line pt-4">
            <h4 id={`${titleId}-notes`} className="m-0 text-xl font-bold">
              Notes
            </h4>
            {notes === null ? (
              <p className="m-0 text-fg-soft">Loading notes…</p>
            ) : (
              <>
                {notes.length < MAX_NOTES_PER_CARD ? (
                  <form
                    className="grid grid-cols-1 gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      addNote(e.currentTarget);
                    }}
                  >
                    <label className="grid grid-cols-1 gap-1">
                      <span className="eyebrow">New note</span>
                      <textarea name="body" maxLength={MAX_NOTE} rows={2} required className="w-full min-w-0" placeholder="What happened, what's next, what's blocking this" />
                    </label>
                    <button type="submit" className="btn-secondary w-fit" disabled={pending}>
                      Add note
                    </button>
                  </form>
                ) : (
                  <p className="m-0 text-fg-soft">This card has the most notes it can hold ({MAX_NOTES_PER_CARD}). Delete one to add another.</p>
                )}
                {notes.length === 0 ? (
                  <p className="m-0 text-fg-soft">No notes yet.</p>
                ) : (
                  <ul className="m-0 grid list-none gap-2 p-0">
                    {notes.map((n) => (
                      <li key={n.id} className="card grid gap-1 p-3">
                        <p className="m-0 whitespace-pre-line break-words">{n.body}</p>
                        <p className="eyebrow m-0 text-muted">{noteTime(n.createdAt)}</p>
                        <ConfirmAction
                          action={() => removeNote(n.id)}
                          label="Delete note"
                          className="btn-quiet"
                          warning="This deletes the note. It can't be undone."
                          confirmLabel="Yes, delete this note"
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </section>
        )}

        {card && (
          <div className="border-t border-line pt-4">
            <ConfirmAction
              action={removeCard}
              label="Delete card"
              warning={`This deletes "${card.title}" and its notes. It can't be undone.`}
              confirmLabel="Yes, delete this card"
            />
          </div>
        )}
      </div>
    </dialog>
  );
}
