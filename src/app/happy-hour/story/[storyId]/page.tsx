// Where a news card's "Discuss" link goes for a story that may not have a thread yet.
//
//   - A thread exists  -> redirect to it (this page is only a doorway).
//   - No thread yet    -> show the story and a comment form. Submitting it (discussStory) creates the
//     thread in "Current events & news stories", with this comment as its first reply.
//   - The story is no longer listed and has no thread -> explain that a new discussion can't be
//     started (an existing thread of an unlisted story stays open; that is the first case).
import { notFound, redirect } from "next/navigation";
import { BOARD_HOME, boardErrorMessage, parseBoardId, threadHref, type StoryRow, type StoryThreadRow } from "@/lib/board";
import BoardComposer from "../../../_components/BoardComposer";
import BoardStoryCard, { companiesForTicker } from "../../../_components/BoardStoryCard";
import { discussStory } from "../../../board-actions";
import { firstParam, getViewer } from "../../shared";
import HappyHourColumns from "@/app/_components/HappyHourColumns";
import { BackLink } from "../../../_components/Breadcrumb";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Discuss this story" };

export default async function StoryDiscussionPage({ params, searchParams }: PageProps<"/happy-hour/story/[storyId]">) {
  const { storyId: rawId } = await params;
  const query = await searchParams;
  const storyId = parseBoardId(rawId);
  if (!storyId) notFound();

  const { supabase, isCompany, name } = await getViewer();

  // Already discussed? Go straight to the thread.
  const { data: threads } = await supabase.rpc("get_board_story_threads", { p_story_ids: [storyId] });
  const existing = ((threads ?? []) as StoryThreadRow[])[0];
  if (existing) redirect(threadHref(existing.thread_id));

  const { data: storyData } = await supabase.rpc("get_board_story", { p_story_id: storyId });
  const story = ((storyData ?? []) as StoryRow[])[0];
  if (!story) notFound();

  const companies = await companiesForTicker(supabase, story.ticker);

  return (
    <HappyHourColumns>
      <p className="relative z-10 m-0">
        <BackLink href={BOARD_HOME}>Happy Hour</BackLink>
      </p>
      <h1 className="mt-4">Discuss this story</h1>
      {/* The story card spans the same width as a post in a thread (owner, Dec 17 2026): no max-width here. */}
      <div className="mb-6">
        <BoardStoryCard story={story} companies={companies} />
      </div>

      {story.archived ? (
        <p>This story is no longer on the company&apos;s recent news list, so a new discussion can&apos;t be started for it.</p>
      ) : (
        <>
          <p className="max-w-2xl">No one has commented yet. Your comment starts the discussion for everyone.</p>
          <div className="max-w-3xl">
            <BoardComposer
              action={discussStory}
              hidden={{ story_id: storyId }}
              submitLabel="Start the discussion"
              textLabel="Your comment"
              viewerIsCompany={isCompany}
              viewerName={name}
              error={boardErrorMessage(firstParam(query.error))}
              anchorId="reply"
            />
          </div>
        </>
      )}
    </HappyHourColumns>
  );
}
