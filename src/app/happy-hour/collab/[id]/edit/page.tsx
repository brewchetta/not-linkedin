// Edit a collab project (owner only, migration 0055). Anyone else is sent back to the project page;
// the database refuses them anyway (update_collab checks the owner), so the redirect is only friendliness.
import { notFound, redirect } from "next/navigation";
import HappyHourColumns from "../../../../_components/HappyHourColumns";
import { BackLink } from "../../../../_components/Breadcrumb";
import CollabForm from "../../../../_components/CollabForm";
import { updateCollab } from "../../../../collab-actions";
import { collabError, collabHref, parseCollabId, type CollabProject } from "@/lib/collab";
import { firstParam, getViewer } from "../../../shared";

export const metadata = { title: "Edit collab project" };

export default async function EditCollabPage({ params, searchParams }: PageProps<"/happy-hour/collab/[id]/edit">) {
  const { id: rawId } = await params;
  const query = await searchParams;
  const id = parseCollabId(rawId);
  if (!id) notFound();

  const { supabase } = await getViewer();
  const { data } = await supabase.rpc("get_collab", { p_project_id: id });
  const project = ((data ?? []) as CollabProject[])[0];
  if (!project) notFound();
  if (!project.is_owner) redirect(collabHref(id));

  return (
    <HappyHourColumns>
      <p className="relative z-10 m-0">
        <BackLink href={collabHref(id)}>{project.title}</BackLink>
      </p>
      <h1 className="mt-4 max-sm:!text-[1.75rem]">Edit collab project</h1>
      <CollabForm
        action={updateCollab}
        submitLabel="Save changes"
        error={collabError(firstParam(query.error))}
        projectId={id}
        initial={{ title: project.title, description: project.description, skills: project.skills }}
      />
    </HappyHourColumns>
  );
}
