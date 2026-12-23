"use client";
// The "Make a token" form on /workboard/connect. A Client Component only because the new token has to be
// shown ONCE, right after it is made, without ever being put in a URL: useActionState hands the Server
// Action's answer (the token) straight back to this form. Nothing here stores it; leaving the page loses it.
import { useActionState, useState } from "react";
import { createWorkboardToken, type CreateTokenState } from "../../workboard-token-actions";
import { MAX_TOKEN_LABEL, TOKEN_DAYS, claudeCodeCommand, tokenError } from "@/lib/workboard-mcp";

const INITIAL: CreateTokenState = { status: "idle" };

export default function CreateTokenForm({ endpoint }: { endpoint: string | null }) {
  const [state, formAction, pending] = useActionState(createWorkboardToken, INITIAL);
  const [copied, setCopied] = useState<"" | "token" | "command">("");

  async function copy(text: string, what: "token" | "command") {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
    } catch {
      // No clipboard permission: the text is on screen and selectable, so nothing is lost.
    }
  }

  if (state.status === "created") {
    const command = endpoint ? claudeCodeCommand(endpoint, state.token) : null;
    return (
      <section className="card grid grid-cols-1 gap-3 p-5" aria-labelledby="new-token-heading">
        <h2 id="new-token-heading" className="m-0">Your new token</h2>
        <p role="status" className="m-0">
          Copy it now: it is shown only this once and we keep only a scrambled copy. It is{" "}
          {state.canWrite ? "read-write" : "read-only"}. Anyone who has it can {state.canWrite ? "change" : "read"} your board,
          so treat it like a password.
        </p>
        {/* `break-all` lets the long token wrap on a phone instead of pushing the page sideways. */}
        <code className="block break-all">{state.token}</code>
        <div className="flex flex-wrap gap-3">
          <button type="button" className="btn" onClick={() => copy(state.token, "token")}>
            Copy token
          </button>
          {command && (
            <button type="button" className="btn-secondary" onClick={() => copy(command, "command")}>
              Copy the Claude Code command
            </button>
          )}
        </div>
        {/* Announced to screen readers, and not by colour alone: it says what was copied. */}
        <p role="status" className="m-0 text-sm">
          {copied === "token" ? "Token copied." : copied === "command" ? "Command copied." : ""}
        </p>
        {command && (
          <>
            <p className="m-0">To add your board to Claude Code, run:</p>
            <code className="block break-all">{command}</code>
          </>
        )}
      </section>
    );
  }

  const errorMessage = state.status === "error" ? tokenError(state.error) : null;
  return (
    <form action={formAction} className="card grid grid-cols-1 gap-3 p-5">
      <h2 className="m-0">Make a token</h2>
      {errorMessage && <p role="alert" className="alert m-0">{errorMessage}</p>}
      <label className="grid grid-cols-1 gap-1">
        <span>Name (so you can tell your tokens apart)</span>
        <input name="label" required maxLength={MAX_TOKEN_LABEL} placeholder="Claude on my laptop" autoComplete="off" />
      </label>
      <label className="grid grid-cols-1 gap-1">
        <span>What the assistant may do</span>
        <select name="access" defaultValue="write">
          <option value="write">Read and change my board</option>
          <option value="read">Only read my board</option>
        </select>
      </label>
      <label className="grid grid-cols-1 gap-1">
        <span>Works for</span>
        <select name="days" defaultValue="30">
          {TOKEN_DAYS.map((d) => (
            <option key={d} value={d}>
              {d === 365 ? "1 year" : `${d} days`}
            </option>
          ))}
        </select>
      </label>
      <div>
        <button type="submit" className="btn" disabled={pending}>
          {pending ? "Making the token..." : "Make a token"}
        </button>
      </div>
    </form>
  );
}
