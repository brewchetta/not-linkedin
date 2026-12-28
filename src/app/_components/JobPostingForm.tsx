"use client";

// The "Post a job" form on /profile/edit (company accounts).
//
// Why a Client Component? `useActionState` hands us the Server Action's answer without a page
// reload. When a posting is refused (a bad link, too long...) the company's text comes back inside
// that answer, so the editor is refilled and nothing has to be retyped. On success the action
// redirects, so this component never sees a "success" state.
//
// The rules are checked again on the server in `addJobListing` (the browser can't be trusted); the
// `maxLength` and `required` attributes below are conveniences only.
import { useActionState } from "react";
import { addJobListing } from "../actions";
import RichTextEditor from "./RichTextEditor";
import { EMPTY_LISTING_FORM, MAX_LISTING_TITLE, listingErrorMessage } from "@/lib/job-listing";

export default function JobPostingForm() {
  const [state, action, pending] = useActionState(addJobListing, EMPTY_LISTING_FORM);
  // React clears a form after its action runs; the `key` makes the refilled values apply to the new
  // state (the title through defaultValue, the editor through its own initial text).
  const formKey = state.error ? `${state.error}:${state.title.length}:${state.description.length}` : "fresh";

  return (
    <form key={formKey} action={action} aria-busy={pending} className="grid max-w-5xl gap-4">
      {state.error && (
        <p role="alert" className="alert m-0">
          {listingErrorMessage(state.error)}
        </p>
      )}
      <label className="grid max-w-xl gap-1">
        <span className="eyebrow">Job title</span>
        <input name="title" maxLength={MAX_LISTING_TITLE} required defaultValue={state.title} />
      </label>
      {/* Pay (migration 0067): required on every new posting. Text inputs with `inputMode="decimal"` rather than
          type="number", so "62,500" or "$25.50" typed the way people write pay is accepted; the server reads
          and checks them (src/lib/job-pay.ts) and the database checks again. */}
      <fieldset className="m-0 grid max-w-xl grid-cols-1 gap-3 border-0 p-0">
        <legend className="eyebrow mb-1 p-0">Pay (US dollars)</legend>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="grid grid-cols-1 gap-1">
            <span>From (required)</span>
            <input name="pay_min" inputMode="decimal" required maxLength={20} placeholder="25" defaultValue={state.payMin} />
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span>Up to (optional)</span>
            <input name="pay_max" inputMode="decimal" maxLength={20} placeholder="30" defaultValue={state.payMax} />
          </label>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2" role="radiogroup" aria-label="Pay period">
          <label className="flex items-center gap-2">
            <input type="radio" name="pay_period" value="hour" required defaultChecked={state.payPeriod === "hour"} />
            Per hour
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="pay_period" value="year" defaultChecked={state.payPeriod === "year"} />
            Per year
          </label>
        </div>
      </fieldset>
      <RichTextEditor name="description" defaultValue={state.description} />
      {/* Centred under the fields, like the other Edit profile buttons (owner, Dec 23 2026). */}
      <div className="flex flex-wrap justify-center gap-3">
        {/* `.btn`: the page's main action, drawn by the shared button class. */}
        <button type="submit" className="btn" disabled={pending}>
          {pending ? "Posting..." : "Post job"}
        </button>
      </div>
    </form>
  );
}
