// "Start a thread" in one Happy Hour category: a title and a first post.
//
// If the caller may not start threads here (a staff-only category) we send them back to the
// category. The database refuses them anyway (create_board_thread checks `site_admins`), so
// hiding the button and this redirect are only friendliness, not the protection.
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { eventTypeForCategory, NEW_EVENT_HREF } from "@/lib/calendar";
import { boardErrorMessage, categoryHint, categoryHref, parseCategorySlug, type CategoryRow } from "@/lib/board";
import BoardComposer from "../../../_components/BoardComposer";
import { startThread } from "../../../board-actions";
import { firstParam, getViewer } from "../../shared";
import HappyHourColumns from "@/app/_components/HappyHourColumns";
import { BackLink } from "../../../_components/Breadcrumb";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Start a thread" };

export default async function NewThreadPage({ params, searchParams }: PageProps<"/happy-hour/[category]/new">) {
  const { category: rawSlug } = await params;
  const query = await searchParams;
  const slug = parseCategorySlug(rawSlug);
  if (!slug) notFound();

  const { supabase, isCompany, name } = await getViewer();
  const { data } = await supabase.rpc("get_board_categories");
  const category = ((data ?? []) as CategoryRow[]).find((c) => c.slug === slug);
  if (!category) notFound();
  if (!category.can_start) redirect(categoryHref(slug));

  return (
    <HappyHourColumns>
      <p className="relative z-10 m-0">
        <BackLink href={categoryHref(slug)}>{category.name}</BackLink>
      </p>
      <h1 className="mt-4">Start a thread</h1>
      {/* A per-category note (today only Venting: it points at the alias checkbox). */}
      {categoryHint(slug) && <p>{categoryHint(slug)}</p>}
      {/* Workshops, volunteering and the other event categories can feed the community calendar. */}
      {eventTypeForCategory(slug) && (
        <p>
          Is this something with a date and time? <Link href={`${NEW_EVENT_HREF}?type=${eventTypeForCategory(slug)}`}>Add it to the calendar instead</Link>:
          it still gets its own discussion thread here.
        </p>
      )}
      <div className="max-w-2xl">
        <BoardComposer
          action={startThread}
          hidden={{ category: slug }}
          withTitle
          submitLabel="Post thread"
          textLabel="Your post"
          viewerIsCompany={isCompany}
          viewerName={name}
          error={boardErrorMessage(firstParam(query.error))}
        />
      </div>
    </HappyHourColumns>
  );
}
