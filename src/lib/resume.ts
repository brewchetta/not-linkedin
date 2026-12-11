// Rules for resume uploads, in one place so the server, the browser file picker and the tests
// can't drift apart (same idea as src/lib/avatar.ts for profile photos).
//
// No "use server" / "use client" marker and no imports, so the Server Actions, the file-picker
// Client Component, the /resume route and Node's test runner can all import it.

// Biggest resume we accept (5 MB). Migration 0025 sets the same number on the private `resumes`
// Storage bucket and on `person_resumes.size_bytes` (a drift test reads that file), and
// next.config.ts raises Next's request-body cap just above it (6 MB) so a file between 5 and
// 6 MB reaches our check and gets a friendly message instead of a framework error page.
export const MAX_RESUME_BYTES = 5 * 1024 * 1024;

// The one file type we accept. A plain string compare (not a lookup table like AVATAR_TYPES):
// with a single allowed value there is no object for a forged type such as "constructor" to
// find a property on.
export const RESUME_MIME_TYPE = "application/pdf";

// Longest display name we keep (the database CHECK on `person_resumes.file_name` says the same).
export const MAX_RESUME_NAME_LENGTH = 120;

// Used when a file has no usable name once it has been cleaned.
export const DEFAULT_RESUME_NAME = "resume.pdf";

// Every PDF file starts with these five characters ("%PDF-"), followed by the version number.
// The browser-declared type (`file.type`) is only what the uploader CLAIMS, so the server also
// looks at the real first bytes: a program or web page renamed "resume.pdf" fails this check.
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // % P D F -

// Does this data begin with the PDF signature? Only the very start counts: the PDF standard
// lets a few readers tolerate junk before the signature, but we want strict, because a file
// that starts with something else may be a polyglot (valid as two formats at once).
export function looksLikePdf(bytes: Uint8Array): boolean {
  if (bytes.length < PDF_MAGIC.length) return false;
  return PDF_MAGIC.every((value, i) => bytes[i] === value);
}

// Is this declared type the allowed one? The ONE place that decision is made.
export function isResumeType(declaredType: string): boolean {
  return declaredType === RESUME_MIME_TYPE;
}

// Turns whatever name the browser sent into a short, plain name that is safe to SHOW back to
// the person. It is never used to build a storage path or an HTTP header (the path is
// `resumeStoragePath` below, the header is a fixed word), so this is about tidy display, not
// about stopping path tricks: still, the cleaning below removes the usual troublemakers.
export function cleanResumeFileName(rawName: string): string {
  // Some browsers send a full path ("C:\Users\jo\cv.pdf"): keep only what follows the last slash.
  const afterSlash = rawName.split(/[\\/]/).pop() ?? "";
  const cleaned = afterSlash
    // Control characters (line breaks, tabs, NUL...) and the invisible "bidirectional override"
    // characters that can make a name display backwards (a classic filename trick).
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "")
    // Collapse runs of spaces and trim the ends.
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return DEFAULT_RESUME_NAME;
  // Cut to the length limit by whole characters (Array.from splits by code point, so an emoji
  // is never cut in half).
  const chars = Array.from(cleaned);
  return chars.length > MAX_RESUME_NAME_LENGTH ? chars.slice(0, MAX_RESUME_NAME_LENGTH).join("") : cleaned;
}

// Where a person's resume file goes in the `resumes` bucket: "<user id>/<timestamp>.pdf".
// The first folder must be the user's own id: that is what the Storage RLS policies in
// migration 0025 (and the `person_resumes.storage_path` CHECK) look at. A NEW timestamped name for
// every upload means a replacement never overwrites the old file until we have saved the new one.
export function resumeStoragePath(userId: string, nowMs: number): string {
  return `${userId}/${nowMs}.pdf`;
}

// "1.4 MB" / "230 KB" / "12 bytes", for showing the file size on the edit page. Decimal-free for
// small units so the text stays short.
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// The fixed messages the upload form can show, looked up by the short code that goes in the URL
// (`/profile/edit?resume_error=<code>`). Only these exact codes are turned into text: free text
// from the URL is never shown (otherwise anyone could craft a link that puts their words on our page).
export const RESUME_ERRORS: Record<string, string> = Object.assign(Object.create(null), {
  not_configured: "Resume uploads aren't configured on this server.",
  people_only: "Only people can upload a resume.",
  missing: "Please choose a PDF file to upload.",
  type: "Resumes must be PDF files.",
  size: "That file is too big. The limit is 5 MB.",
  not_pdf: "That file doesn't look like a real PDF. Please choose a different file.",
  rate_limited: "You've uploaded a lot of resumes recently. Please wait a little and try again.",
  upload_failed: "Sorry, the upload failed. Please try again.",
  save_failed: "Sorry, we couldn't save your resume. Please try again.",
});

// The message for a code from the URL, or undefined for anything that isn't one of ours.
export function resumeErrorMessage(code: string | undefined): string | undefined {
  return code !== undefined && Object.hasOwn(RESUME_ERRORS, code) ? RESUME_ERRORS[code] : undefined;
}
