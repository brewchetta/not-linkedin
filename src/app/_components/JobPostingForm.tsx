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
