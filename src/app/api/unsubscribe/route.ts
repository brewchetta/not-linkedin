// POST /api/unsubscribe?u=<person id>&k=<topic>&t=<signed token>
//
// Used two ways, both with no login (the link comes from an email):
//   1. The "Unsubscribe" button on /unsubscribe submits a plain HTML form here.
//   2. Mail programs (Gmail, Yahoo, Apple Mail) POST here when the person presses their own
//      "Unsubscribe" button, because of the `List-Unsubscribe-Post: List-Unsubscribe=One-Click`
//      header (RFC 8058). They expect a 2xx answer.
// GET is deliberately NOT supported: mail scanners "click" links in emails, and a GET that
// changed state would unsubscribe people who never asked. (A GET gets 405 automatically.)
import { applyUnsubscribe } from "@/lib/unsubscribe-apply";

export async function POST(request: Request) {
  const result = await applyUnsubscribe(new URL(request.url).searchParams);
  // A mail program's one-click POST sends the body `List-Unsubscribe=One-Click` and wants plain
  // 2xx; a browser form wants a page. Tell them apart by the Accept header a browser sends.
  const wantsPage = (request.headers.get("accept") ?? "").includes("text/html");
  if (wantsPage) {
    const url = new URL("/unsubscribe", request.url);
    url.searchParams.set("result", result);
    // 303 turns the POST into a GET of the result page (so a refresh doesn't resubmit).
    return Response.redirect(url, 303);
  }
  return new Response(result === "done" ? "unsubscribed" : result, { status: result === "done" ? 200 : result === "invalid" ? 400 : 503 });
}
