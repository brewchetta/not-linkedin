"use client";
// A destructive button whose "Are you sure?" step is a pop-up window (a modal) instead of a box that opens in
// place. Used where an in-place box would push a small layout around, such as deleting a card on "My board".
//
// WHY: the same reason as ConfirmAction (WCAG 3.3.4, Error Prevention): an action that deletes a person's data
// must be confirmed before it happens. ConfirmAction is still the default (a <details>, so it works without
// JavaScript); this one needs JavaScript, so use it only inside client components that need it anyway.
//
// HOW: a native <dialog> opened with `showModal()`. The browser traps focus inside it, closes it on Escape and
// makes the page behind it inert, and screen readers announce it as a dialog with its title. Focus starts on
// Cancel, the safe choice, so pressing Enter straight away never deletes anything. A click on the dimmed area
// around the window also closes it. Nothing about the action itself changes: the Server Action and the
// database still check who is asking and what they may delete. This only adds a question in front of them.
import { useEffect, useId, useRef, useState, type SyntheticEvent } from "react";

// React passes events up through the COMPONENT tree, even from a modal that the browser draws on top of the
// page. When this sits inside something draggable (a board card), a press-and-move inside the window would
// start dragging the card underneath. Stopping these events at the window keeps the two apart.
const stop = (e: SyntheticEvent) => e.stopPropagation();

export default function ConfirmDialog({
  label,
  ariaLabel,
  className = "btn-secondary",
  title,
  warning,
  confirmLabel,
  onConfirm,
}: {
  /** The visible words or symbol on the first button, e.g. "×" or "Delete card". */
  label: string;
  /** The first button's spoken name when `label` is only a symbol: "Delete Apply to Acme". */
  ariaLabel?: string;
  /** Classes for the first button. Default is the quiet outlined one. */
  className?: string;
  /** The window's heading, e.g. "Delete this card?". */
  title: string;
  /** What will happen and that it cannot be undone. */
  warning: string;
  /** The words on the confirming button, e.g. "Yes, delete this card". */
  confirmLabel: string;
  /** Runs when the person confirms. The window closes either way. */
  onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const warningId = useId();

  // `open` is the single source of truth; this makes the dialog follow it. Focus moves to Cancel AFTER
  // showModal, because showModal itself moves focus (React's `autoFocus` would run too early and be undone).
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      cancelRef.current?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <>
      <button type="button" className={className} aria-label={ariaLabel} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {label}
      </button>
      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        aria-describedby={warningId}
        // Escape (or Cancel) closes the dialog; its own `close` event keeps `open` in step.
        onClose={() => setOpen(false)}
        // A click on the dimmed area outside the window lands on the dialog itself, so it closes.
        onClick={(e) => {
          if (e.target === e.currentTarget) setOpen(false);
        }}
        onPointerDown={stop}
        onTouchStart={stop}
        onKeyDown={stop}
        className="m-auto w-[min(92vw,28rem)] border border-line bg-page p-0 text-fg"
      >
        <div className="grid gap-4 p-5">
          <h3 id={titleId} className="m-0">
            {title}
          </h3>
          <p id={warningId} className="m-0">
            {warning}
          </p>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              className="btn-danger"
              onClick={() => {
                setOpen(false);
                onConfirm();
              }}
            >
              {confirmLabel}
            </button>
            <button type="button" ref={cancelRef} className="btn-secondary" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}
