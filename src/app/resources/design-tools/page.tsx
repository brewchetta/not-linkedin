// Interactive design tools (a Resource). A thin Server Component: all the interactivity lives in the client component
// and all the logic in `src/lib/` (token model, importers, exporters, roles, contrast maths). This page fetches no data and
// nothing is stored.
//
// COMPANIES ONLY, like all of Resources (the owner's rule, Dec 23 2026): anyone else sees a short note instead of the tool
// (`mayUseResources`, src/lib/resources-access.ts). The tool runs in the browser except for ONE Server Action, "Import from
// Figma" (src/app/design-tools-actions.ts), which calls Figma's API with the company's own token. A Server Action can be
// called directly by anyone signed in, so it repeats the companies-only check itself (pinned by resources.test.ts); this
// page check only decides what is shown.
import DesignTools from "../../_components/DesignTools";
import { Breadcrumb } from "../../_components/Breadcrumb";
import ResourcesForCompanies from "../../_components/ResourcesForCompanies";
import { mayUseResources } from "@/lib/resources-access";

export const metadata = { title: "Design tools" };

export default async function DesignToolsPage() {
  if (!(await mayUseResources())) return <ResourcesForCompanies title="Design tools" />;
  return (
    // `.design-tools` (globals.css) gives this page, and only this page, sans-serif text at 16px.
    <div className="design-tools">
      <Breadcrumb className="eyebrow m-0 text-muted" items={[{ label: "Resources", href: "/resources" }, { label: "Design tools" }]} />
      <h1>Design tools</h1>
      <p>
        Edit a design system&apos;s tokens (colours, sizes, fonts, shadows) and watch a sample page redraw as you change them. Check the contrast of every
        pair that matters against NotLinkedIn&apos;s rules, then export the result as CSS variables, design tokens JSON or a Tailwind theme. Start from
        NotLinkedIn&apos;s own two looks, or import your own.
      </p>
      <DesignTools />
    </div>
  );
}
