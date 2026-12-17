// Interactive design tools (a Resource). A thin Server Component: all the interactivity lives in the client component
// and all the logic in `src/lib/` (token model, importers, exporters, roles, contrast maths). No data is fetched and
// nothing is stored, so there is no server input to validate.
import Link from "next/link";
import DesignTools from "../../_components/DesignTools";

export const metadata = { title: "Design tools | NotLinkedIn" };

export default function DesignToolsPage() {
  return (
    // `.design-tools` (globals.css) gives this page, and only this page, sans-serif text at 16px.
    <div className="design-tools">
      <p className="eyebrow m-0 text-muted">
        <Link href="/resources">Resources</Link> / Design tools
      </p>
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
