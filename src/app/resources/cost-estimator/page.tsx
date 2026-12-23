// The app feature cost estimator (a Resource). The page is a thin Server Component: all the
// interactivity lives in the client component, and all the maths in `src/lib/estimator-*.ts`.
//
// WHY pass `now` in as a prop? The component marks vendors whose prices haven't been checked in
// 45 days. If the browser and the server each asked for "now" they could disagree by a second
// (or a day, around midnight) and React would complain the page hydrated differently. The server
// reads the clock once and hands the same value to both.
//
// COMPANIES ONLY, like all of Resources (the owner's rule, Dec 23 2026): anyone else sees a short note instead of the tool
// (`mayUseResources`, src/lib/resources-access.ts). This tool has no Server Action and stores nothing: it runs entirely in the
// browser, so this page check is the whole lock (nothing on the server is left for a person to call).
import CostEstimator from "../../_components/CostEstimator";
import { Breadcrumb } from "../../_components/Breadcrumb";
import ResourcesForCompanies from "../../_components/ResourcesForCompanies";
import { mayUseResources } from "@/lib/resources-access";

export const metadata = { title: "App feature cost estimator" };

export default async function CostEstimatorPage() {
  if (!(await mayUseResources())) return <ResourcesForCompanies title="App feature cost estimator" />;
  return (
    <>
      <Breadcrumb className="eyebrow m-0 text-muted" items={[{ label: "Resources", href: "/resources" }, { label: "Cost estimator" }]} />
      <h1>App feature cost estimator</h1>
      <p>
        Pick the parts of your app, set how many monthly active users you expect, and see the monthly bill. Prices come
        from each vendor&apos;s published rates. They are planning estimates, not quotes.
      </p>
      <CostEstimator nowIso={new Date().toISOString()} />
    </>
  );
}
