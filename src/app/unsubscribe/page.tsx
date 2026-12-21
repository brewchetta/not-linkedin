// /unsubscribe: where the footer link of our emails lands. Public (no login: the person is
// clicking from an email). It shows a confirm button; the button POSTs to /api/unsubscribe.
// The page itself changes NOTHING, because mail scanners open links in emails.
import { parseUnsubscribeParams, UNSUBSCRIBE_POST_PATH } from "@/lib/unsubscribe";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Unsubscribe" };

const RESULTS: Record<string, string> = {
  done: "You are unsubscribed. We will not send you these emails any more. You can turn them back on any time in your profile.",
  invalid: "This link doesn't look right, so we changed nothing. Use the link in your latest email, or turn the email off in your profile.",
  unavailable: "We couldn't unsubscribe you just now. Please try again in a minute, or turn the email off in your profile.",
};

export default async function UnsubscribePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : null);
  const result = one("result");
  const parsed = parseUnsubscribeParams({ get: one });

  return (
    // A <div>, not <main>: the root layout already wraps every page in the one <main> landmark, and a second, nested one
    // confuses screen readers' "jump to main content" (WCAG 1.3.1).
    <div className="mx-auto max-w-xl px-6 py-16">
      <h1 className="text-4xl uppercase">Unsubscribe</h1>
      {result && Object.hasOwn(RESULTS, result) ? (
        <p className="mt-6">{RESULTS[result]}</p>
      ) : parsed ? (
        <>
          <p className="mt-6">Stop the daily job-match emails to this account?</p>
          {/* Plain form, so it works without JavaScript. The signed token stays in the address. */}
          <form method="post" action={`${UNSUBSCRIBE_POST_PATH}?u=${parsed.personId}&k=${parsed.topic}&t=${parsed.token}`} className="mt-6">
            <button type="submit" className="btn">Yes, unsubscribe me</button>
          </form>
        </>
      ) : (
        <p className="mt-6">{RESULTS.invalid}</p>
      )}
    </div>
  );
}
