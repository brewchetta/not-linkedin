"use client";

// The file picker for the profile-photo form.
//
// Why is this a Client Component when the rest of the form is server-rendered?
// Checking a file's size the moment it's chosen needs browser JavaScript (an
// onChange handler). Without it, a file over Next's 3 MB request cap would be
// rejected by the framework with an ugly error page, before our Server Action
// could reply with a friendly message. This check is only a convenience: the Server
// Action (`uploadAvatar`) re-checks everything, because the browser can't be trusted.
import { AVATAR_TYPES, MAX_AVATAR_BYTES, avatarExtension } from "@/lib/avatar";

export default function AvatarFileInput() {
  return (
    <input
      type="file"
      // `name` is how the file arrives in the Server Action's FormData.
      name="avatar"
      // The file input has no <label> around it, so it needs a name of its own, and it points at the "JPG, PNG or
      // WebP, up to 2 MB" hint on the profile page so a screen reader reads the rules too (WCAG 1.3.1, 3.3.2).
      aria-label="Profile photo"
      aria-describedby="avatar-hint"
      // Only filters what the file dialog shows; it doesn't stop a determined user.
      accept={Object.keys(AVATAR_TYPES).join(",")}
      required
      onChange={(e) => {
        const input = e.currentTarget;
        const file = input.files?.[0];
        // setCustomValidity marks the input invalid with a message, which makes the
        // browser refuse to submit the form and show that message. An empty string
        // clears the problem again.
        if (file && file.size > MAX_AVATAR_BYTES) {
          input.setCustomValidity("That photo is too big. The limit is 2 MB.");
          input.reportValidity(); // show the message right away
        } else if (file && !avatarExtension(file.type)) {
          input.setCustomValidity("Photos must be JPG, PNG or WebP images.");
          input.reportValidity();
        } else {
          input.setCustomValidity("");
        }
      }}
    />
  );
}
