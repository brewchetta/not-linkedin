"use client";

// The file picker for the resume form (the twin of AvatarFileInput).
//
// Why a Client Component? Checking a file the moment it is chosen needs browser JavaScript (an
// onChange handler). Without it, a file over Next's 6 MB request cap would be rejected by the
// framework with an ugly error page, before our Server Action could reply with a friendly
// message. This check is only a convenience: the Server Action (`uploadResume`) re-checks the
// type, the size AND the file's real first bytes, because the browser can't be trusted.
import { MAX_RESUME_BYTES, RESUME_ERRORS, RESUME_MIME_TYPE, isResumeType } from "@/lib/resume";

export default function ResumeFileInput() {
  return (
    <input
      type="file"
      // `name` is how the file arrives in the Server Action's FormData.
      name="resume"
      // No <label> wraps this input, so it needs a name of its own for screen readers (WCAG 1.3.1, 4.1.2).
      aria-label="Resume file (PDF)"
      // Only filters what the file dialog shows; it doesn't stop a determined user.
      accept={RESUME_MIME_TYPE}
      required
      onChange={(e) => {
        const input = e.currentTarget;
        const file = input.files?.[0];
        // setCustomValidity marks the input invalid with a message, which makes the browser refuse
        // to submit the form and show that message. An empty string clears the problem again.
        if (file && file.size > MAX_RESUME_BYTES) {
          input.setCustomValidity(RESUME_ERRORS.size);
          input.reportValidity(); // show the message right away
        } else if (file && !isResumeType(file.type)) {
          input.setCustomValidity(RESUME_ERRORS.type);
          input.reportValidity();
        } else {
          input.setCustomValidity("");
        }
      }}
    />
  );
}
