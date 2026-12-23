// "My board" on the owner's own profile page. The profile page draws this ONLY when the visitor is
// looking at their own profile, so nobody else's HTML ever contains a board, or a hint that one exists.
//
// That check is about what to SHOW. The protection is in the database: loadMyWorkboard reads with the
// visitor's own session and row level security returns only the visitor's own rows, so even a bug here
// could never draw somebody else's board.
import Link from "next/link";
import { loadMyWorkboard } from "@/lib/workboard-data";
import WorkBoard, { SetupWorkboardButton } from "./WorkBoard";
import WorkboardAutoAdd from "./WorkboardAutoAdd";

export default async function WorkboardSection() {
  const state = await loadMyWorkboard();
  return (
    <section aria-labelledby="workboard-heading" className="my-8 grid min-w-0 gap-4">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 id="workboard-heading" className="section-heading m-0">My board</h2>
        <span className="eyebrow text-muted">Only you can see this</span>
      </div>
      {state.status === "error" && (
        <p role="alert" className="alert m-0">Your board couldn&apos;t be loaded just now. Please reload the page.</p>
      )}
      {state.status === "not_set_up" && (
        <>
          <p className="m-0 max-w-3xl text-fg-soft">
            Keep track of your work in one place: applications, interviews, projects, anything. Columns are yours
            to name and rearrange, and you move cards between them as things progress.
          </p>
          <SetupWorkboardButton />
        </>
      )}
      {state.status === "ready" && (
        <>
          <WorkboardAutoAdd on={state.autoAdd} />
          {/* Personal access tokens for an AI assistant (migration 0061) are made and revoked on their own page. */}
          <p className="m-0">
            <Link href="/workboard/connect">Connect an AI assistant to your board</Link>
          </p>
          <WorkBoard board={state.board} revision={state.revision} />
        </>
      )}
    </section>
  );
}
