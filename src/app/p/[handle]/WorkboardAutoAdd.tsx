"use client";
// The "Add things I do to my board" switch above "My board" (migration 0060).
//
// When it is on, things the owner does elsewhere on the site (signing up for an event, joining a collab,
// watching a company...) add a card to the top of their first column. The cards are made by database
// triggers, so this switch only stores the owner's choice; the database reads it every time.
//
// A client component because the box answers at once (useOptimistic) while the Server Action saves the
// choice, and goes back to where it was, with a message, if saving fails.
import { useOptimistic, useState, useTransition } from "react";
import { setWorkboardAutoAdd } from "@/app/workboard-actions";
import { workboardError } from "@/lib/workboard";

export default function WorkboardAutoAdd({ on }: { on: boolean }) {
  const [shown, setShown] = useOptimistic(on);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  return (
    <div className="grid gap-1">
      <label className="flex w-fit items-center gap-2">
        <input
          type="checkbox"
          className="size-5"
          checked={shown}
          aria-describedby="workboard-auto-add-help"
          onChange={(e) => {
            const next = e.target.checked;
            setError(null);
            startTransition(async () => {
              setShown(next);
              const result = await setWorkboardAutoAdd(next);
              if (result.status === "error") setError(workboardError(result.error));
            });
          }}
        />
        <span className="font-bold">Add things I do to my board</span>
      </label>
      <p id="workboard-auto-add-help" className="m-0 max-w-3xl text-fg-soft">
        Signing up for an event, joining a collab, watching a company, starting a screening interview and a few
        other things add a card to the top of your first column. You can edit, move or delete those cards like
        any other.
      </p>
      {error && (
        <p role="alert" className="alert m-0">
          {error}
        </p>
      )}
    </div>
  );
}
