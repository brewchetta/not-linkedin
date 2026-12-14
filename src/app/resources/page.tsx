// Resources: the index of helpful tools and guides. One card per entry in `src/lib/resources.ts`.
// A Server Component with no data fetching. Signed-out visitors never get here: `src/proxy.ts`
// redirects every page except the login pages to /login.
import Link from "next/link";
import { RESOURCES, resourceHref } from "@/lib/resources";

export const metadata = { title: "Resources | NotLinkedIn" };

export default function ResourcesPage() {
  return (
    <>
      <h1>Resources</h1>
      <p className="max-w-2xl">Tools and guides for people building things.</p>
      <ul className="m-0 mt-8 grid list-none gap-6 p-0 sm:grid-cols-2">
        {RESOURCES.map((r) => (
          <li key={r.slug} className="panel flex flex-col p-5">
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
