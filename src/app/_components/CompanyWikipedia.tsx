// The "About" card on a company's public profile: a short summary from Wikipedia. Same shape as CompanyStock.tsx: a Server Component with a
// <Suspense> inside, so a slow Wikipedia call never holds up the rest of the page.
//
// ATTRIBUTION (Wikipedia text is CC BY-SA 4.0): we show who it is from, link to the article (the
// link IS the attribution: the article's history page lists its authors), name the licence, and say
// when the text was shortened. We do not show Wikipedia images (each has its own licence).
//
import { Suspense } from "react";
import { getCompanyWikipedia } from "@/lib/company-wikipedia";
import type { WikiCompany } from "@/lib/wikipedia";

const LINK = "underline underline-offset-4";

export default function CompanyWikipedia({ companyId, company }: { companyId: string; company: WikiCompany }) {
  return (
    <section aria-labelledby="about-heading" className="my-8">
      <h2 id="about-heading" className="section-heading">About</h2>
      <Suspense fallback={<p className="m-0 p-6 text-muted">Loading the Wikipedia summary…</p>}>
        <Summary companyId={companyId} company={company} />
      </Suspense>
    </section>
  );
}

async function Summary({ companyId, company }: { companyId: string; company: WikiCompany }) {
  const info = await getCompanyWikipedia(companyId, company);
  if (info.state !== "found" || !info.data) {
    return (
      <p className="m-0 p-6 text-muted">
        {info.state === "none"
          ? `We couldn't find a Wikipedia article we're confident is about ${company.name}.`
          : "We couldn't load the Wikipedia summary right now. Try again later."}
      </p>
    );
  }
  const d = info.data;
  return (
    <div className="p-6">
      <h3 className="m-0 text-3xl">{d.title}</h3>
      {d.description && <p className="label-mono m-0 mt-2 text-muted">{d.description}</p>}
      {d.inceptionYear && <p className="label-mono m-0 mt-2 text-muted">Founded {d.inceptionYear}</p>}
      <p className="mt-4 max-w-3xl text-lg leading-snug">{d.extract}</p>
      {d.confidence === "name" && (
        <p className="label-mono m-0 mt-2 text-muted">Matched by name only; this could be a different company with the same name.</p>
      )}
      <p className="label-mono m-0 mt-4 text-muted">
        From{" "}
        <a href={d.url} target="_blank" rel="noopener noreferrer" className={LINK}>
          the Wikipedia article &ldquo;{d.title}&rdquo;
        </a>
        {d.truncated ? " (shortened)" : ""}, available under{" "}
        <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer" className={LINK}>
          CC BY-SA 4.0
        </a>
        . Refreshed at most once a day.
      </p>
    </div>
  );
}
