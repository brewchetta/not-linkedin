// Resources: the index of helpful tools and guides. One card per entry in `src/lib/resources.ts`.
// A Server Component. COMPANIES ONLY (the owner's rule, Dec 23 2026): anyone else gets a short note instead of the list
// (`mayUseResources`, src/lib/resources-access.ts). Each resource page and its Server Actions check again on their own, because
// an address can be typed in and an action called directly. Signed-out visitors never get here: `src/proxy.ts` redirects every
// page except the login pages to /login.
import Link from "next/link";
import { RESOURCES, resourceHref } from "@/lib/resources";
import { mayUseResources } from "@/lib/resources-access";
import ResourcesForCompanies from "../_components/ResourcesForCompanies";

export const metadata = { title: "Resources" };

export default async function ResourcesPage() {
  if (!(await mayUseResources())) return <ResourcesForCompanies title="Resources" />;
  return (
    <>
      <h1>Resources</h1>
      <p>Tools and guides for companies building their brand.</p>
      <ul className="m-0 mt-8 grid list-none gap-6 p-0 sm:grid-cols-2">
        {RESOURCES.map((r) => (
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
