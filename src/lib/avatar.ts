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
//
// WHY `Object.create(null)`: a normal `{ ... }` object secretly inherits properties such
// as "constructor", "toString" and "__proto__" from Object.prototype. The upload code does
// `AVATAR_TYPES[file.type]` and treats any truthy answer as "allowed", and `file.type` is
// whatever Content-Type the uploader declares, so a hand-built request claiming the type
// "constructor" used to get a truthy answer (a function!) and pass our check. An object
// created with `Object.create(null)` has NO prototype, so only the three types below exist.
// Callers can keep using `AVATAR_TYPES[type]`, `type in AVATAR_TYPES` and `Object.keys()`
// exactly as before. (Tested in small-helpers.test.ts.)
export const AVATAR_TYPES: Record<string, string> = Object.assign(Object.create(null), {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
});

// The file extension for a declared image type, or undefined if the type isn't allowed. THE one
// place the "is this type allowed?" decision is made: the Server Action (`uploadAvatar`) and the
// browser file picker both call it, and the tests call it too, so there is no second copy of the
// rule to drift. `Object.hasOwn` makes it safe even if AVATAR_TYPES were ever turned back into an
// ordinary object (belt and braces with the prototype-free table above). The table is a parameter
// only so a test can hand it an ordinary object and prove that second layer works on its own.
export function avatarExtension(declaredType: string, types: Record<string, string> = AVATAR_TYPES): string | undefined {
  return Object.hasOwn(types, declaredType) ? types[declaredType] : undefined;
}
