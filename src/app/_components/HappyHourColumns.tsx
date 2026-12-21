// The frame of a Happy Hour page: an optional full-width HEADER on top, then two columns: the page's
// content on the left and a side column on the right with "Your hosted events" (only for hosts) above
// "Your upcoming events".
//
// WHY the header is separate (owner, Dec 17 2026): the side column used to start at the very top of the
// page, level with the big heading, while the content it sits beside (the category cards, the thread
// list) starts further down. Pages now hand their heading, intro text and search box to `header`, which
// spans the whole width (like every large header on the site), and the columns start BELOW it, so the
// top of "Your upcoming events" lines up with the top of the first section of content. A page with no
// header puts everything in `children` and the columns start at the top, as before.
//
// This used to be `happy-hour/layout.tsx`. A layout can't know where a page's header ends, so each page
// now renders this component itself. The two small queries are shared through React cache() (see
// signup-data.ts), so the panel still costs one request however many components ask.
//
// Phone layout: below the `lg` breakpoint this is a normal block, so the side column simply stacks UNDER
// the content; from `lg` up it becomes two columns (content | 18rem panel). `minmax(0, 1fr)` lets the
// content column shrink (without it a wide calendar grid would push the panel off the screen).
import type { ReactNode } from "react";
import { loadMyHostedEvents, loadMySignups } from "../signup-data";
import MyEventsPanel from "./MyEventsPanel";
import MyHostedPanel from "./MyHostedPanel";

//
// Two optional extras, used by Barter / Trade (owner, Dec 2026), whose map and card grids need the whole width:
//   - `balanceGutter`: adds an empty 18rem gutter on the LEFT (from `lg` up) that mirrors the side panel on the
//     right, so the content column is centred between the two;
//   - `below`: content drawn UNDER the two columns, at 100% of the page width (the columns, and so the side
//     panel, only cover the rows above it).
export default async function HappyHourColumns({
  header,
  children,
  balanceGutter = false,
  below,
}: {
  header?: ReactNode;
  children: ReactNode;
  balanceGutter?: boolean;
  below?: ReactNode;
}) {
  // Two small queries, asked at the same time (and shared with the page through React cache()).
  const [rows, hosted] = await Promise.all([loadMySignups(), loadMyHostedEvents()]);
  return (
    <>
      {header}
      {/* The class strings are written out in full (not built from pieces) so Tailwind can find them. */}
      <div
        className={
          balanceGutter
            ? "lg:grid lg:grid-cols-[18rem_minmax(0,1fr)_18rem] lg:items-start lg:gap-8"
            : "lg:grid lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start lg:gap-8"
        }
      >
        {balanceGutter && <div aria-hidden="true" className="hidden lg:block" />}
        <div className="min-w-0">{children}</div>
        {/* The side column: "Your hosted events" (drawn only for people who host something) above "Your upcoming events". */}
        <div className="mt-10 space-y-8 lg:mt-0">
          <MyHostedPanel rows={hosted} />
          <MyEventsPanel rows={rows} />
        </div>
      </div>
      {below && <div className="mt-8">{below}</div>}
    </>
  );
}
