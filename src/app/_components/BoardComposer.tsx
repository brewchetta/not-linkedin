// The write-a-post form of the Happy Hour board, used three ways: a new thread (title + text), a
// reply, and the first comment on a news story. It is a plain <form> bound to a Server Action
// (src/app/board-actions.ts), so it works without JavaScript.
//
// Companies post under their own name only, so they don't get the alias checkbox (the database
// refuses an alias for a company anyway; hiding the box just keeps the form honest).
import { MAX_POST_LENGTH, MAX_TITLE_LENGTH } from "@/lib/board";
import ShowToast from "@/app/_components/ShowToast";

export type BoardComposerProps = {
  // The Server Action this form submits to (startThread, replyToThread or discussStory).
  action: (formData: FormData) => void | Promise<void>;
  // Hidden fields the action needs, e.g. { thread_id: "..." } or { category: "collabs" }.
  hidden: Record<string, string>;
  // Show a title field (a new thread only).
  withTitle?: boolean;
  submitLabel: string;
  textLabel: string;
  viewerIsCompany: boolean;
  viewerName: string;
  // A message already looked up from a fixed code (never free text from the address).
  error?: string | null;
  // The anchor the actions redirect to after an error, so the page scrolls to the form.
  anchorId?: string;
};

export default function BoardComposer({
  action,
  hidden,
  withTitle = false,
  submitLabel,
  textLabel,
  viewerIsCompany,
  viewerName,
  error,
  anchorId,
}: BoardComposerProps) {
  return (
    <form action={action} id={anchorId} className="card scroll-mt-6 space-y-3 p-5">
      {/* A refused post pops up as an error toast (Toaster.tsx); <ShowToast> then removes `?error` from the address.
          The redirect's #anchor still brings the visitor back to this form, with their text to fix. */}
      <ShowToast kind="error" text={error ?? null} clear={["error"]} />
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {withTitle && (
        <div>
          <label htmlFor="board-title" className="eyebrow block text-muted">
            Title
          </label>
          <input id="board-title" name="title" required maxLength={MAX_TITLE_LENGTH} className="w-full" />
        </div>
      )}
      <div>
        <label htmlFor="board-body" className="eyebrow block text-muted">
          {textLabel}
        </label>
        <textarea id="board-body" name="body" required rows={withTitle ? 8 : 4} maxLength={MAX_POST_LENGTH} className="w-full" />
      </div>
      {viewerIsCompany ? (
        <p className="m-0 text-sm text-muted">Companies post under their own name: this will appear as {viewerName}.</p>
      ) : (
        <div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="anonymous" />
            Post under a random alias instead of my name ({viewerName})
          </label>
          {/* Honest about the limit of an alias: admins can see who is behind a REPORTED post. */}
          <p className="m-0 mt-1 text-xs text-muted">
            Other members won&apos;t see your name. If a post is reported, the site admins can see who wrote it.
          </p>
        </div>
      )}
      <button type="submit" className="btn">
        {submitLabel}
      </button>
    </form>
  );
}
