"use server";

// The Server Action behind the "Contact us" form on the login page (the front page). In its own file, like
// otp-actions.ts, because actions.ts is already long.
//
// WHY A SERVER ACTION AND NOT A DIRECT DATABASE CALL: the visitor is signed OUT, so they have no database
// session to write with. The table `contact_messages` (migration 0046) deliberately lets nobody write to it
// except the service role, and this action is the only code that holds that key. So everything a public
// form needs happens HERE, in this order, before anything is stored:
//   1. honeypot: a hidden input a person never fills; a robot does. Pretend it worked, store nothing.
//   2. parse + clean the fields (src/lib/contact.ts): the FIRST problem is shown as a fixed code.
//   3. budgets: per email, per visitor IP and for the whole app (the same fail-closed counters as sign-in,
//      src/lib/login-limits.ts). Taken BEFORE touching the database.
//   4. insert with the service-role client.
//   5. log a security event. It records THAT a message arrived (and fingerprints of the email and IP so a
//      flood can be spotted), NEVER the name, email address, topic text or message.
// Every outcome ends in a redirect back to the login page with a fixed code (`?contact_error=` /
// `?contact_notice=`), never free text, and the page shows the message from a fixed list.
// Nothing is emailed: staff read the messages in the admin panel (/admin/contact).
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { takeAllBudgets } from "@/lib/api-budget";
import { SHARED_BUDGETS } from "@/lib/api-limits";
import { clientIp, contactBudgets } from "@/lib/login-limits";
import { contactHref, honeypotFilled, parseContactForm } from "@/lib/contact";
import { logSecurityEvent } from "@/lib/security-events";

export async function sendContactMessage(formData: FormData) {
  const get = (name: string) => formData.get(name);

  // The visitor's IP from the proxy headers (null on a plain local dev server). Used only for the rate
  // limit and, as a fingerprint, the log: it is never stored with the message.
  const h = await headers();
  const ip = clientIp(h.get("x-forwarded-for"), h.get("x-real-ip"));

  // 1. Honeypot. The robot gets the same "sent" answer as a person, so it learns nothing and has no
  //    reason to try another way. The fact is logged (no actor, no text) so a wave of robots is visible.
  if (honeypotFilled(get)) {
    await logSecurityEvent({ type: "access.denied", ip, subject: "contact.honeypot" });
    redirect(contactHref({ notice: "sent" }));
  }

  // 2. The form rules.
  const parsed = parseContactForm(get);
  if (!parsed.ok) redirect(contactHref({ error: parsed.error }));
  const { name, email, topic, message } = parsed.value;

  // 3. Budgets: this email, this visitor's IP, and the whole app's cap on contact messages. If the
  //    counters can't be read the answer is "no" (fail closed), like the sign-in throttle.
  const allowed = await takeAllBudgets([...contactBudgets(email, ip), SHARED_BUDGETS.contactMessages]);
  if (!allowed) {
    await logSecurityEvent({ type: "contact.rate_limited", email, ip });
    redirect(contactHref({ error: "rate_limited" }));
  }

  // 4. Store it. The admin client (service-role key) is the only way in: the table has no user grants.
  //    Without the key (a fresh local setup) the form says it is unavailable instead of pretending.
  const admin = createAdminClient();
  if (!admin) {
    await logSecurityEvent({ type: "external.failed", subject: "contact.not_configured" });
    redirect(contactHref({ error: "unavailable" }));
  }
  const { error } = await admin.from("contact_messages").insert({ name, email, topic, message });
  if (error) {
    // Only the database's error CODE is logged, never the text (it could repeat the message).
    await logSecurityEvent({ type: "external.failed", subject: "supabase.contact_save", details: { code: error.code ?? null } });
    redirect(contactHref({ error: "failed" }));
  }

  // 5. Log the fact. `topic` is one of four fixed words, so it is safe to keep.
  await logSecurityEvent({ type: "contact.received", email, ip, details: { topic } });
  redirect(contactHref({ notice: "sent" }));
}
