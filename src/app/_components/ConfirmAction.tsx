// A destructive button with an "Are you sure?" step: Delete my review, Remove resume, Withdraw an interview...
//
// WHY: WCAG 3.3.4 (Error Prevention) asks that an action which deletes a person's data can be reversed, or checked, or
// confirmed before it happens. A single click that deletes for good, next to other harmless buttons, is how people lose
// data by accident (and keyboard and screen-reader users have no "slip of the mouse" warning at all).
//
// HOW: it is a native <details> element, so it is a Server Component and works WITHOUT JavaScript, like every other
// form on the site. Closed, it looks like one button (the <summary>). Opened, it shows what will be lost and the
// real <form> bound to the Server Action, whose button says plainly what it does ("Yes, delete my review"). The
// browser gives <summary> keyboard support (Enter/Space) and screen readers announce expanded/collapsed for free.
// Nothing about the action itself changes: the Server Action and the database still check who is asking and what
// they may delete. This component only adds a question in front of them.
import type { ReactNode } from "react";

export default function ConfirmAction({
  action,
  label,
  warning,
  confirmLabel,
  children,
  className = "btn-secondary",
  wrapperClassName = "",
}: {
  /** The Server Action the form posts to. */
  action: (formData: FormData) => void | Promise<void>;
  /** The visible words on the first button, e.g. "Delete my review". */
  label: string;
  /** What will happen and that it cannot be undone, shown once the first button is opened. */
  warning: string;
  /** The words on the final, confirming button, e.g. "Yes, delete my review". */
  confirmLabel: string;
  /** The form's hidden inputs (ids the action needs). */
  children?: ReactNode;
  /** Shared button class for the first button. Default is the quiet outlined one. */
  className?: string;
  /** Extra classes for the outer <details>, for placing the whole control (e.g. centring it in a grid). */
  wrapperClassName?: string;
}) {
  return (
    <details className={`confirm-action ${wrapperClassName}`.trim()}>
      <summary className={className}>{label}</summary>
      {/* `m-0` stops the global form margins from pushing the question away from its button. */}
      <form action={action} className="card mt-3 grid max-w-xl gap-3 p-4">
        {children}
        <p className="m-0">{warning}</p>
        <div className="flex flex-wrap gap-3">
          <button type="submit" className="btn-danger">
            {confirmLabel}
          </button>
        </div>
        <p className="m-0 text-sm text-fg-soft">To keep it, close this box by pressing the button above again.</p>
      </form>
    </details>
  );
}
