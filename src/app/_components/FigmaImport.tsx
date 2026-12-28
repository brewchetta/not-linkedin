"use client";

// "Import from Figma" in the design tools (inside the "Start from a design system" card of DesignTools.tsx).
//
// The company pastes a Figma file link and a personal access token; the Server Action `importFromFigma`
// (src/app/design-tools-actions.ts) reads the file's colour, text and effect styles and hands back a checked token set,
// which this component passes to the tool with `onLoad`. Styles, not Variables: Figma's Variables API needs the Enterprise
// plan, styles work on every plan (see src/lib/figma-import.ts).
//
// THE TOKEN FIELD. A password field (never shown, not saved by the browser's autofill as a username), uncontrolled, so
// React clears it after every attempt (a form action resets uncontrolled fields): the token lives in the page only while it
// is being sent. The link is kept in state so a failed attempt can be retried without pasting it again.
//
// WHY A SEPARATE COMPONENT. It has its own form state (`useActionState`), and DesignTools.tsx re-mounts it (a new `key`)
// when another set is loaded, so an old "Imported N tokens" message never sits next to a set that came from somewhere else.
import { useActionState, useState } from "react";
import { parseTokenSet, type TokenSet } from "@/lib/design-tokens";
import { FIGMA_FIELDS, figmaImportErrorMessage, figmaImportSkipMessage, type FigmaImportState } from "@/lib/figma-import";
import { importFromFigma } from "@/app/design-tools-actions";

export default function FigmaImport({ onLoad }: { onLoad: (set: TokenSet) => void }) {
  const [url, setUrl] = useState("");
  const [state, formAction, pending] = useActionState(async (previous: FigmaImportState, formData: FormData): Promise<FigmaImportState> => {
    const next = await importFromFigma(previous, formData);
    if (next.status === "done") {
      // The server already checked the set; it is checked again here because the page must never trust a response it
      // didn't build (the same gate as a pasted file). A refusal is shown as "couldn't be converted".
      const checked = parseTokenSet(next.set);
      if (!checked.ok) return { status: "error", error: "no_usable" };
      onLoad(checked.set);
    }
    return next;
  }, { status: "idle" });

  return (
    <form action={formAction} className="grid grid-cols-[minmax(0,1fr)] gap-3 border-t border-line pt-4">
      <h3 className="m-0">Import from Figma</h3>
      <p className="m-0">
        Reads the colour, text and shadow <strong>styles</strong> of a Figma design file. (Figma only lets its Enterprise plan read variables through its
        API.) Styles in <code>Light/</code> and <code>Dark/</code> folders become light and dark modes.
      </p>
      <div className="grid grid-cols-1 gap-1">
        <label htmlFor="dt-figma-url">Figma file link</label>
        <input
          id="dt-figma-url"
          name={FIGMA_FIELDS.url}
          type="url"
          inputMode="url"
          required
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="https://www.figma.com/design/..."
          spellCheck={false}
          className="w-full text-left"
        />
      </div>
      <div className="grid grid-cols-1 gap-1">
        <label htmlFor="dt-figma-token">Figma personal access token</label>
        <input
          id="dt-figma-token"
          name={FIGMA_FIELDS.token}
          type="password"
          autoComplete="off"
          required
          spellCheck={false}
          aria-describedby="dt-figma-token-help"
          className="w-full text-left"
        />
        <p id="dt-figma-token-help" className="m-0 text-sm text-muted">
          In Figma: Settings, Security, Personal access tokens, Generate new token. Give it the read scopes <code>file_content:read</code> and{" "}
          <code>library_content:read</code> and the shortest expiry. It is used for this one import and never saved. Tokens from View or Collab seats get only
          a few file reads a month; use a Dev or Full seat if you can.
        </p>
      </div>
      <div className="flex flex-col items-center gap-3 sm:flex-row sm:flex-wrap">
        <button type="submit" className="btn" disabled={pending}>
          {pending ? "Importing..." : "Import from Figma"}
        </button>
      </div>
      {/* One live region for the outcome: an error sentence or the result, both fixed text plus counts and token names. */}
      <div role="status" className="grid grid-cols-[minmax(0,1fr)] gap-2">
        {state.status === "error" ? <p className="alert m-0">{figmaImportErrorMessage(state.error)}</p> : null}
        {state.status === "done" ? (
          <>
            <p className="m-0 font-bold">
              Imported {state.set.tokens.length} {state.set.tokens.length === 1 ? "token" : "tokens"} in {state.set.modes.length}{" "}
              {state.set.modes.length === 1 ? "mode" : "modes"}.
              {state.skipped.length + state.moreSkipped > 0 ? ` ${state.skipped.length + state.moreSkipped} styles could not be imported.` : ""}
            </p>
            {state.skipped.length > 0 ? (
              <details>
                <summary>What was left out, and why</summary>
                <ul>
                  {state.skipped.map((entry, index) => (
                    <li key={index}>
                      {entry.name !== undefined ? <code>{entry.name}</code> : "A style"}
                      {entry.mode !== undefined ? ` (${entry.mode})` : ""}: {figmaImportSkipMessage(entry.reason)}
                    </li>
                  ))}
                  {state.moreSkipped > 0 ? <li>…and {state.moreSkipped} more.</li> : null}
                </ul>
              </details>
            ) : null}
          </>
        ) : null}
      </div>
    </form>
  );
}
