// The "Review this company" form, at /p/<company handle>/review.
//
// Who can use it: a signed-in PERSON who has a job listed at this company on their
// profile. (The database enforces this too: create_my_company_review() in migration
// 0013 re-checks that the job is the caller's own and at this company. The checks here
// just decide which jobs to offer and give friendly messages instead of raw errors.)
//
// The same page is also the EDIT form: if the person already reviewed this company
// (one review each), the fields are pre-filled and saving updates that review.
//
// Why a Server Component + Server Action: no client JavaScript is needed. The browser
// submits an ordinary <form> to `submitCompanyReview` (src/app/actions.ts), which
// validates on the server and redirects back with a message on failure.
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { deleteCompanyReview, submitCompanyReview } from "../../../actions";
import ConfirmAction from "../../../_components/ConfirmAction";
import RatingInput from "../../../_components/RatingInput";
import { MAX_HEADLINE, MAX_PROS_CONS, RATING_CATEGORIES, ratingField, commentField, reviewErrorMessage, sameCompanyName } from "@/lib/reviews";
import ShowToast from "../../../_components/ShowToast";
import { BackLink } from "../../../_components/Breadcrumb";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Write a review" };

export default async function ReviewCompanyPage({ params, searchParams }: PageProps<"/p/[handle]/review">) {
  const { handle } = await params;
  // `error` is a short CODE set by submitCompanyReview when the form is rejected. It becomes a sentence only through
  // the fixed table in src/lib/reviews.ts (null for anything unknown, so a crafted link shows nothing).
  const { error } = await searchParams;
  const reviewError = reviewErrorMessage(error);

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const { data: account } = await supabase
    .from("accounts")
    .select("id, account_type, handle, display_name")
    .eq("handle", handle.toLowerCase())
    .maybeSingle();
  // Only companies can be reviewed.
  if (!account || account.account_type !== "company") notFound();

  const [{ data: company }, { data: me }, { data: mine }, { data: experiences }] = await Promise.all([
    supabase.from("companies").select("name").eq("account_id", account.id).single(),
    supabase.from("accounts").select("account_type").eq("id", auth.user.id).single(),
    // The caller's own review of this company, if any (owner-only function).
    supabase.rpc("get_my_company_review", { p_company_id: account.id }),
    // The caller's own jobs. Filtered further below. (There is no company link on a job
    // any more: migration 0013 removed it, because a public "this job is linked to that
    // company" marker revealed who had written each review.)
    supabase
      .from("work_experiences")
      .select("id, title, company_name, start_date, end_date")
      .eq("person_id", auth.user.id)
      .order("start_date", { ascending: false }),
  ]);
  const name = company?.name ?? account.display_name;
  const back = (
    <p>
      <BackLink href={`/p/${account.handle}`}>Back to {name}</BackLink>
    </p>
  );

  // Companies can't write reviews (the database wouldn't allow it either).
  if (me?.account_type !== "person") {
    return (
      <>
        {back}
        <h1>Review {name}</h1>
        <p>Only people who have worked at a company can review it.</p>
      </>
    );
  }

  const existing = mine?.[0] ?? null;

  // The jobs that count as "worked at this company": the ones typed in with a matching
  // company name. (The database function applies the same name rule when saving.)
  const eligible = (experiences ?? []).filter((e) => sameCompanyName(e.company_name, name));

  // Not editing, and no matching job: explain how to get eligible.
  if (!existing && eligible.length === 0) {
    return (
      <>
        {back}
        <h1>Review {name}</h1>
        <p>
          You can review a company once you&apos;ve added a job there to your profile. We couldn&apos;t find one at{" "}
          {name}.
        </p>
        <p>
          <Link href="/profile/edit">Add your work experience</Link>, using the company name &ldquo;{name}&rdquo;, then
          come back.
        </p>
      </>
    );
  }

  return (
    <>
      {back}
      <h1>{existing ? `Edit your review of ${name}` : `Review ${name}`}</h1>
      <p className="text-muted">
        Reviews are <strong>anonymous</strong>. Readers see only whether you still work there, never your name or your
        job title. Please be honest and fair: describe your own experience.
      </p>
      {/* A refused review pops up as an error toast (Toaster.tsx), then the code leaves the address. */}
      <ShowToast kind="error" text={reviewError} clear={["error"]} />

      <form action={submitCompanyReview} className="max-w-3xl space-y-5">
        {/* Which company. The action looks it up and re-checks it, so this can't be abused. */}
        <input type="hidden" name="company_id" value={account.id} />

        {existing ? (
          // When editing, the job can't change (the database function has no such parameter).
          <p className="text-sm text-muted">Your job at {name} is already attached to this review.</p>
        ) : (
          <p>
            <label className="font-semibold">
              Which job did you have at {name}?
              <select name="work_experience_id" required defaultValue={eligible.length === 1 ? eligible[0].id : ""} className="mt-1 block w-full">
                {eligible.length > 1 && <option value="" disabled>Choose a job…</option>}
                {eligible.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.title} ({e.start_date.slice(0, 4)} – {e.end_date ? e.end_date.slice(0, 4) : "present"})
                  </option>
                ))}
              </select>
            </label>
          </p>
        )}

        {RATING_CATEGORIES.map((c) => (
          <RatingInput
            key={c.key}
            category={c}
            rating={existing ? existing[ratingField(c.key) as keyof typeof existing] as number : null}
            comment={
              existing && c.hasComment ? (existing[commentField(c.key) as keyof typeof existing] as string | null) : null
            }
          />
        ))}

        <p>
          <label className="font-semibold">
            Headline
            <input
              name="headline"
              required
              maxLength={MAX_HEADLINE}
              defaultValue={existing?.headline ?? ""}
              placeholder="Sum up your experience in one line"
              className="mt-1 block w-full"
            />
          </label>
        </p>
        <p>
          <label className="font-semibold">
            Pros
            <textarea name="pros" rows={4} maxLength={MAX_PROS_CONS} defaultValue={existing?.pros ?? ""} placeholder="What was good about working here?" className="mt-1 block w-full" />
          </label>
        </p>
        <p>
          <label className="font-semibold">
            Cons
            <textarea name="cons" rows={4} maxLength={MAX_PROS_CONS} defaultValue={existing?.cons ?? ""} placeholder="What could be better?" className="mt-1 block w-full" />
          </label>
          <small className="text-muted">Write at least one pro or one con.</small>
        </p>

        <button type="submit">{existing ? "Save changes" : "Post anonymous review"}</button>
      </form>

      {/* Deleting is its own little form (forms can't be nested), only shown when there's
          a review to delete. */}
      {existing && (
        <div className="mt-8">
          <ConfirmAction
            action={deleteCompanyReview}
            label="Delete my review"
            warning="Your review will be deleted for good. This cannot be undone, but you can write a new one later."
            confirmLabel="Yes, delete my review"
          >
            <input type="hidden" name="company_id" value={account.id} />
          </ConfirmAction>
        </div>
      )}
    </>
  );
}
