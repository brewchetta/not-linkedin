// Resources: the index of helpful tools and guides. One card per entry in `src/lib/resources.ts`.
// A Server Component. It reads the account type only to hide people-only resources (the Pitch deck designer) from company accounts;
// that is a courtesy, and the page and Server Action of such a tool enforce the rule themselves. Signed-out visitors never get here:
// `src/proxy.ts` redirects every page except the login pages to /login.
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { resourceHref, resourcesFor } from "@/lib/resources";

export const metadata = { title: "Resources | NotLinkedIn" };

export default async function ResourcesPage() {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  // A missing account row (or no session) gives no account type, so only the resources for everyone are listed.
  const { data: me } = auth.user ? await supabase.from("accounts").select("account_type").eq("id", auth.user.id).maybeSingle() : { data: null };
  const resources = resourcesFor(me?.account_type);
  return (
    <>
      <h1>Resources</h1>
      <p>Tools and guides for people building things.</p>
      <ul className="m-0 mt-8 grid list-none gap-6 p-0 sm:grid-cols-2">
        {resources.map((r) => (
          <li key={r.slug} className="card flex flex-col p-5">
            <h2 className="m-0 text-3xl">
              <Link href={resourceHref(r.slug)}>{r.title}</Link>
            </h2>
            <p className="mb-0 mt-2 text-base">{r.description}</p>
          </li>
        ))}
      </ul>
    </>
  );
}
