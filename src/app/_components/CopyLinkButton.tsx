"use client";
// "Copy link" for sharing a job anywhere that has no share page (Instagram, TikTok, a chat, an email...).
//
// A Client Component only because the clipboard lives in the browser. It copies the public preview address it is
// given (built on the server) and says so in a live region, so a screen reader hears "Link copied" too. If the
// browser refuses the clipboard (an old browser, or a page not served over https), it says so instead of
// pretending, and the address is still visible to copy by hand.
import { useState } from "react";
import SocialIcon from "./SocialIcon";

export default function CopyLinkButton({ url }: { url: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }

  return (
    <>
      <button type="button" onClick={copy} className="btn-secondary gap-2">
        <SocialIcon site="link" />
        Copy link
      </button>
      {/* Always in the page (empty until there is news), so screen readers already watch it when it changes. */}
      <span role="status" className="basis-full text-fg-soft">
        {status === "copied" && "Link copied."}
        {status === "failed" && `Couldn't copy. The link is ${url}`}
      </span>
    </>
  );
}
