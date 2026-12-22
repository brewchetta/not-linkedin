// "Start a collab project" (migration 0055): a title, a detailed description and the skills wanted.
//
// People only. A company sees a short note instead of the form; the database refuses companies too
// (create_collab checks the caller is a person), so hiding the form is friendliness, not protection.
import HappyHourColumns from "../../../_components/HappyHourColumns";
import { BackLink } from "../../../_components/Breadcrumb";
import CollabForm from "../../../_components/CollabForm";
import { createCollab } from "../../../collab-actions";
import { COLLABS_CATEGORY_HREF, collabError } from "@/lib/collab";
import { firstParam, getViewer } from "../../shared";

// Page title for the browser tab and screen readers (WCAG 2.4.2); the root layout adds " | NotLinkedIn".
export const metadata = { title: "Start a collab project" };

export default async function NewCollabPage({ searchParams }: PageProps<"/happy-hour/collab/new">) {
  const query = await searchParams;
  const { isCompany } = await getViewer();

  return (
    <HappyHourColumns>
      <p className="relative z-10 m-0">
        <BackLink href={COLLABS_CATEGORY_HREF}>Collabs</BackLink>
      </p>
      <h1 className="mt-4 max-sm:!text-[1.75rem]">Start a collab project</h1>
      {isCompany ? (
        <p className="max-w-2xl">Collab projects are for people. Company accounts can read them but can&apos;t start or join one.</p>
      ) : (
        <>
          <p className="max-w-2xl">
            Describe your project in detail and list the skills it needs. Once it&apos;s up, you and anyone who joins can scout
            for people with those skills and invite them.
          </p>
          <CollabForm action={createCollab} submitLabel="Start the collab" error={collabError(firstParam(query.error))} />
        </>
      )}
    </HappyHourColumns>
  );
}
