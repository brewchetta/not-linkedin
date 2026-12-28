// The "start a collab" / "edit a collab" form (migration 0055): a title, a DETAILED description and
// the skills the project is looking for.
//
// A Server Component with a plain <form> bound to a Server Action, so it works without JavaScript.
// The description uses the job-posting editor (RichTextEditor: a textarea with formatting buttons and
// a live preview, stored as a small safe markdown subset), so people can explain the project with
// headings and lists. The limits shown here are the shared ones from src/lib/collab.ts; the Server
// Action and the database check them again.
import RichTextEditor from "./RichTextEditor";
import {
  COLLAB_DESCRIPTION_TEMPLATE,
  MAX_COLLAB_DESCRIPTION,
  MAX_COLLAB_SKILLS,
  MAX_COLLAB_TITLE,
  MIN_COLLAB_DESCRIPTION,
} from "@/lib/collab";
import ShowToast from "@/app/_components/ShowToast";

const DESCRIPTION_HELP =
  `Explain what the collab is so people know whether to join: what you want to make, the plan and timeline, ` +
  `how you'll work together (online or in person, hours a week) and what each role involves. ` +
  `At least ${MIN_COLLAB_DESCRIPTION} characters.`;

export default function CollabForm({
  action,
  submitLabel,
  error,
  projectId,
  initial,
}: {
  action: (formData: FormData) => void | Promise<void>;
  submitLabel: string;
  /** A fixed message looked up from the URL's error code, or null. */
  error: string | null;
  /** Set when editing: sent back as a hidden field. */
  projectId?: string;
  initial?: { title: string; description: string; skills: string[] };
}) {
  return (
    <form action={action} className="grid max-w-3xl grid-cols-1 gap-5">
      {projectId && <input type="hidden" name="project_id" value={projectId} />}
      {/* A refused save pops up as an error toast (Toaster.tsx), then `?error` leaves the address. */}
      <ShowToast kind="error" text={error} clear={["error"]} />

      <label className="grid grid-cols-1 gap-1">
        <span className="font-bold">Title</span>
        <input name="title" required minLength={3} maxLength={MAX_COLLAB_TITLE} defaultValue={initial?.title ?? ""} />
      </label>

      {/* The editor brings its own "Description" label, character count and live preview. */}
      <RichTextEditor
        name="description"
        defaultValue={initial?.description ?? ""}
        maxLength={MAX_COLLAB_DESCRIPTION}
        help={DESCRIPTION_HELP}
        template={COLLAB_DESCRIPTION_TEMPLATE}
      />

      <label className="grid grid-cols-1 gap-1">
        <span className="font-bold">Skills you&apos;re looking for</span>
        <span className="text-sm text-fg-soft">
          Up to {MAX_COLLAB_SKILLS}, separated by commas (for example: Illustration, Copywriting, React). Scouting finds people
          with these skills.
        </span>
        <input name="skills" defaultValue={initial?.skills.join(", ") ?? ""} />
      </label>

      <p className="m-0 text-sm text-fg-soft">
        Collab projects aren&apos;t anonymous: the project and its members are shown by name, and it gets its own discussion
        thread in Collabs under your name.
      </p>
      <div>
        <button type="submit" className="btn">
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
