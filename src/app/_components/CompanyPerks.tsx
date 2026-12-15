// The "Benefits & perks" section on a company's public profile (src/app/p/[handle]/page.tsx).
//
// An async Server Component: it reads the company's rows from `company_perks` (migration 0040) with the VIEWER's own
// session. Row level security lets every signed-in user read every company's perks, so no admin client is needed.
// Nothing is drawn when the company hasn't listed any (a company edits its list on /profile/edit).
//
// The perks are written by the company itself, so the note at the bottom says they are the company's own claims and
// not checked by NotLinkedIn. React escapes all text here, so nothing a company types can inject HTML.
import { createClient } from "@/lib/supabase/server";
import { perkLabel, sortPerks } from "@/lib/perks";

// Hard offset shadows in turn (yellow, red, cyan), written out in full so Tailwind finds the class names.
const SHADOWS = [
  "shadow-[6px_6px_0_var(--color-acid)]",
  "shadow-[6px_6px_0_var(--color-signal)]",
  "shadow-[6px_6px_0_var(--color-focus)]",
] as const;

export default async function CompanyPerks({ companyId, companyName }: { companyId: string; companyName: string }) {
  const supabase = await createClient();
  const { data } = await supabase
    .from("company_perks")
    .select("id, category, detail, created_at")
    .eq("company_id", companyId);
  const perks = sortPerks(data ?? []);
  if (perks.length === 0) return null;

  return (
    <section id="perks" aria-labelledby="perks-heading" className="my-8 scroll-mt-6">
      <h2 id="perks-heading" className="section-heading">Benefits &amp; perks</h2>
      {/* A list of small boxed cards: a bold label, then the company's own detail line under it. */}
      <ul className="m-0 mt-4 grid list-none gap-6 p-0 sm:grid-cols-2 lg:grid-cols-3">
        {perks.map((p, i) => (
          <li
            key={p.id}
            className={`border-4 border-bone bg-ink p-4 ${SHADOWS[i % SHADOWS.length]} ${i % 2 === 0 ? "-rotate-[0.5deg]" : "rotate-[0.4deg]"}`}
          >
            <strong className="block font-display text-2xl uppercase leading-tight">{perkLabel(p.category)}</strong>
            {p.detail && <span className="mt-1 block text-bone/90">{p.detail}</span>}
          </li>
        ))}
      </ul>
      <p className="m-0 mt-4 text-sm text-muted">
        Listed by {companyName} itself. NotLinkedIn doesn&apos;t check these, so compare them with what current and
        former employees say in the reviews.
      </p>
    </section>
  );
}
