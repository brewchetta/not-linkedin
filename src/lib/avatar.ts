// Rules for profile photo uploads, in one place so the server and the browser
// can't drift apart.
//
// This file has no "use server" / "use client" marker and imports nothing, so
// both the Server Action (src/app/actions.ts) and the file-picker Client Component
// can import it. (A "use server" file may only export async functions, which is why
// plain constants like these live here instead of in actions.ts.)

// Biggest photo we accept (2 MB). Migration 0004 sets the same limit on the
// Storage bucket, and next.config.ts raises Next's request-body cap just above it
// (3 MB) so a photo between 2 and 3 MB reaches our check and gets a friendly message.
export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

// The image types we allow, mapped to the file extension we give each one. The
// server picks the extension from the (checked) type, never from the user's file
// name, so a file called "evil.html" can't sneak in.
export const AVATAR_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
