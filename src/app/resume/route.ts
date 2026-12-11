// GET /resume: opens the signed-in person's OWN resume (a PDF).
//
// WHY A ROUTE HANDLER, NOT A STORAGE LINK
// The `resumes` bucket is private (migration 0025): there is no public URL for a file. And a
// "signed URL" (a temporary link) would work for ANYONE who got hold of it until it expired, so
// instead the file is streamed through this route, which checks who is asking on every request.
//
// THIS IS THE ONE PLACE WHERE FUTURE ACCESS RULES GO
// Today only the owner may open a resume: the route reads `person_resumes` and the file with the
// USER's own client, so row level security (the owner policies in 0025) enforces it a second time
// even if this code had a bug. When companies the person applies to are allowed to view a resume
// later, a new route (or a parameter here) will check that grant, then read the file with the
// admin client. Nothing else in the app needs to learn about it.
import { createClient } from "@/lib/supabase/server";
import { logSecurityEvent } from "@/lib/security-events";
import { RESUME_MIME_TYPE } from "@/lib/resume";

export async function GET() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  // The proxy (src/proxy.ts) already sends signed-out visitors to /login; this is the second lock.
  if (!data.user) return new Response("Please sign in.", { status: 401 });

  // RLS lets a user read only their own row, so no id from the URL is involved at all.
  const { data: record } = await supabase
    .from("person_resumes")
    .select("storage_path")
    .eq("person_id", data.user.id)
    .maybeSingle();
  if (!record) return new Response("You haven't uploaded a resume.", { status: 404 });

  const { data: file, error } = await supabase.storage.from("resumes").download(record.storage_path);
  if (error || !file) {
    // The row exists but the file can't be read (deleted by hand, Storage down): report it.
    await logSecurityEvent({ type: "external.failed", actorId: data.user.id, subject: "supabase.resume_download", details: { code: "download_failed" } });
    return new Response("We couldn't load your resume. Please try again.", { status: 502 });
  }

  return new Response(file.stream(), {
    headers: {
      // Always say it is a PDF (never the stored type), and forbid the browser from guessing
      // another type from the contents.
      "Content-Type": RESUME_MIME_TYPE,
      "X-Content-Type-Options": "nosniff",
      // Show it in the browser tab. The file name is a FIXED word: the name the person's file
      // had is user-supplied text and must never be put into a header.
      "Content-Disposition": 'inline; filename="resume.pdf"',
      // A resume is personal: no shared cache (proxy, CDN) may keep a copy, and the browser
      // should fetch it again (a replaced resume must show up at once).
      "Cache-Control": "private, no-store",
    },
  });
}
