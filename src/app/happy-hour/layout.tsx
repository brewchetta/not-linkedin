// The frame around every Happy Hour page (categories, threads, the calendar, "My signups"): the page
// itself on the left and a "Your upcoming events" side panel on the right.
//
// Layouts in Next.js wrap all pages below their folder and are NOT re-created when you move between
// them, which is why the panel can live here once instead of in every page. The panel reloads when a
// signup changes: the signup actions call revalidatePath("/happy-hour", "layout").
//
// Phone layout: below the `lg` breakpoint this is a normal block, so the panel simply stacks UNDER the
// page; from `lg` up it becomes two columns (page | 18rem panel). `minmax(0, 1fr)` lets the page column
// shrink (without it a wide calendar grid would push the panel off the screen).
import MyEventsPanel from "../_components/MyEventsPanel";
import { loadMySignups } from "../signup-data";

export default async function HappyHourLayout({ children }: { children: React.ReactNode }) {
  const rows = await loadMySignups();
  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start lg:gap-8">
      <div className="min-w-0">{children}</div>
      <div className="mt-10 lg:mt-0">
        <MyEventsPanel rows={rows} />
      </div>
    </div>
  );
}
