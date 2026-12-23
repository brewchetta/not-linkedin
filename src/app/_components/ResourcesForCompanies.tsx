// What a person (or any account that isn't a company) sees on a Resources page instead of the tool: Resources are for company
// accounts only (the owner's rule, Dec 23 2026). A short note rather than a 404, so nobody wonders whether the address is broken
// (the owner's choice). It keeps the page's own heading, so the browser tab title and the heading still say where you are.
//
// A plain Server Component: no data, no state. The decision is made by the page (`mayUseResources()`), never here.
import Link from "next/link";

export default function ResourcesForCompanies({ title }: { title: string }) {
  return (
    <>
      <h1>{title}</h1>
      <p>Resources are for company accounts.</p>
      {/* People have their own tool that used to live here, so point them at it. */}
      <p>
        Looking for the pitch deck designer? It&apos;s now on its own page: <Link href="/pitch-deck">Pitch deck designer</Link>.
      </p>
    </>
  );
}
