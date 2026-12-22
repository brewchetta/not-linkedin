"use client";

// The job-description editor: a plain <textarea> (named `description`, so it posts with the form
// exactly like before) plus a formatting toolbar, keyboard shortcuts and a live preview.
//
// Why a Client Component? The toolbar and the preview react to every keystroke, which needs the
// browser. Everything is a CONVENIENCE: the text is stored as markdown, and the Server Action
// (`addJobListing`) re-checks it with the same rules (src/lib/rich-text.ts) before saving, so
// skipping or tampering with this component can't store anything the server wouldn't accept.
//
// The text changes themselves (what `**` or `## ` does to the selection) are pure functions in
// src/lib/rich-text-edit.ts, tested on their own; this file only connects them to the DOM.
//
// Accessibility: the toolbar is a `role="toolbar"` with ONE tab stop and arrow keys / Home / End to
// move between its buttons (the standard pattern); every button has a text name; Ctrl/Cmd+B, I and
// K work inside the text box; the preview is a labelled region; and without JavaScript the box is
// still an ordinary textarea (the toolbar only appears once the page is interactive).
import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import RichText from "./RichText";
import { DESCRIPTION_TEMPLATE, applyFormat, type EditState, type FormatAction } from "@/lib/rich-text-edit";
import { DESCRIPTION_ERRORS, MAX_DESCRIPTION_CHARS, validateDescription } from "@/lib/rich-text";

// The buttons, in order. `label` is both the visible text and the accessible name; `hint` is the
// longer description shown as a tooltip.
const TOOLS: { action: FormatAction; label: string; hint: string }[] = [
  { action: "h2", label: "Heading", hint: "Section heading (## )" },
  { action: "h3", label: "Subheading", hint: "Smaller heading (### )" },
  { action: "bold", label: "Bold", hint: "Bold (Ctrl+B)" },
  { action: "italic", label: "Italic", hint: "Italic (Ctrl+I)" },
  { action: "mark", label: "Highlight", hint: "Highlight a few key words" },
  { action: "bullet", label: "Bullets", hint: "Bulleted list" },
  { action: "number", label: "Numbers", hint: "Numbered list" },
  { action: "quote", label: "Callout", hint: "Callout box for a note" },
  { action: "rule", label: "Divider", hint: "Horizontal divider line" },
  { action: "link", label: "Link", hint: "Link to an https:// page (Ctrl+K)" },
];

// "Is this the browser (after hydration) or the server render?" without an effect that sets state.
// The toolbar is drawn only in the browser, so people without JavaScript don't see dead buttons.
const subscribeToNothing = () => () => {};
function useIsInteractive(): boolean {
  return useSyncExternalStore(subscribeToNothing, () => true, () => false);
}

export default function RichTextEditor({
  name,
  defaultValue = "",
  maxLength = MAX_DESCRIPTION_CHARS,
  help,
  template = DESCRIPTION_TEMPLATE,
}: {
  name: string;
  defaultValue?: string;
  maxLength?: number;
  /** The hint under the box. Defaults to the job-posting hint; collab projects pass their own. */
  help?: string;
  /** What "Start from a template" fills in. Defaults to the job-posting outline. */
  template?: string;
}) {
  const [value, setValue] = useState(defaultValue);
  const interactive = useIsInteractive();
  const id = useId();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  // The one toolbar button that is a tab stop (the others are reached with the arrow keys).
  const [activeTool, setActiveTool] = useState(0);
  // A selection to apply once React has put the new text into the textarea (see the layout effect).
  const pendingSelection = useRef<{ start: number; end: number } | null>(null);

  // After a toolbar action the text changes, which makes the browser move the caret to the end.
  // Re-apply the selection the pure function asked for (runs before the browser paints).
  useLayoutEffect(() => {
    const ta = textareaRef.current;
    const sel = pendingSelection.current;
    if (ta && sel) {
      ta.focus();
      ta.setSelectionRange(sel.start, sel.end);
      pendingSelection.current = null;
    }
  });

  function run(action: FormatAction) {
    const ta = textareaRef.current;
    if (!ta) return;
    const before: EditState = { value: ta.value, start: ta.selectionStart, end: ta.selectionEnd };
    const next = applyFormat(before, action, maxLength);
    if (next === before) return; // nothing to do (or it would exceed the limit)
    // `execCommand("insertText")` types the new text into the box as if the person had pasted it, so
    // Ctrl+Z undoes a toolbar action like any edit. It is deprecated but universally supported for
    // text boxes; if a browser refuses, we set the text through React instead (no undo, same result).
    ta.focus();
    ta.setSelectionRange(0, ta.value.length);
    const typed = document.execCommand("insertText", false, next.value);
    if (!typed) setValue(next.value);
    pendingSelection.current = { start: next.start, end: next.end };
    // execCommand already fired an input event (React updated `value`); either way, apply the selection now.
    ta.setSelectionRange(next.start, next.end);
  }

  function onTextareaKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    const shortcut: Record<string, FormatAction> = { b: "bold", i: "italic", k: "link" };
    const action = Object.hasOwn(shortcut, e.key.toLowerCase()) ? shortcut[e.key.toLowerCase()] : undefined;
    if (!action) return;
    e.preventDefault();
    run(action);
  }

  // Arrow keys, Home and End move between toolbar buttons (the toolbar is ONE tab stop).
  function onToolbarKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const buttons = Array.from(toolbarRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    const current = buttons.findIndex((b) => b === document.activeElement);
    if (current === -1) return;
    let target = current;
    if (e.key === "ArrowRight") target = (current + 1) % buttons.length;
    else if (e.key === "ArrowLeft") target = (current - 1 + buttons.length) % buttons.length;
    else if (e.key === "Home") target = 0;
    else if (e.key === "End") target = buttons.length - 1;
    else return;
    e.preventDefault();
    setActiveTool(target);
    buttons[target].focus();
  }

  // The same rules the server will apply, shown while typing so a problem is seen BEFORE posting.
  // ("empty" is not worth a message while the box is simply empty.)
  const check = validateDescription(value);
  const problem = !check.ok && check.error !== "empty" ? DESCRIPTION_ERRORS[check.error] : null;
  const characters = Array.from(value).length;

  return (
    <div className="grid gap-3">
      {interactive && (
        <div className="flex flex-wrap items-center gap-2">
          <div
            ref={toolbarRef}
            role="toolbar"
            aria-label="Description formatting"
            aria-controls={`${id}-text`}
            onKeyDown={onToolbarKeyDown}
            className="flex flex-wrap gap-2"
          >
            {TOOLS.map((tool, i) => (
              <button
                key={tool.action}
                type="button"
                className="btn-secondary min-h-10 px-3 text-sm"
                title={tool.hint}
                tabIndex={i === activeTool ? 0 : -1}
                onFocus={() => setActiveTool(i)}
                onClick={() => run(tool.action)}
              >
                {tool.label}
              </button>
            ))}
          </div>
          {/* Outside the toolbar on purpose: it is a one-off shortcut, not a formatting tool, and it
              disappears as soon as there is text. */}
          {value.trim() === "" && (
            <button
              type="button"
              className="btn-quiet text-sm"
              onClick={() => {
                setValue(template);
                textareaRef.current?.focus();
              }}
            >
              Start from a template
            </button>
          )}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="grid content-start gap-2">
          <label htmlFor={`${id}-text`} className="eyebrow">
            Description
          </label>
          <textarea
            ref={textareaRef}
            id={`${id}-text`}
            name={name}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={onTextareaKeyDown}
            rows={16}
            maxLength={maxLength}
            required
            aria-describedby={`${id}-help ${id}-count`}
            className="w-full font-mono text-sm"
            spellCheck
          />
          <p id={`${id}-count`} className="m-0 text-sm text-muted">
            {characters.toLocaleString("en-US")} of {maxLength.toLocaleString("en-US")} characters
          </p>
          {/* A polite live region: announced when the problem text changes, not on every keystroke. */}
          <p role="status" className="m-0 text-sm text-danger">
            {problem}
          </p>
          <p id={`${id}-help`} className="m-0 text-sm text-muted">
            {help ?? (
              <>
            We match candidates by the skills named in your description. Name specific skills, and put must-haves under a
            &ldquo;Requirements&rdquo; heading and extras under &ldquo;Nice to have&rdquo;.
          </>
            )}
          </p>
          <details className="text-sm">
            <summary className="cursor-pointer">Formatting help</summary>
            <ul className="mt-2">
              <li>
                <code>## Heading</code> and <code>### Subheading</code>
              </li>
              <li>
                <code>**bold**</code>, <code>_italic_</code>, <code>==highlight==</code>
              </li>
              <li>
                <code>- bullet</code> or <code>1. numbered</code> (one level; indent a line to continue an item)
              </li>
              <li>
                <code>&gt; callout box</code> (a note set apart from the text)
              </li>
              <li>
                <code>---</code> on its own line for a divider
              </li>
              <li>
                <code>[link text](https://example.com)</code>: https links only, up to 20
              </li>
              <li>HTML tags and images aren&apos;t allowed. A backslash before a mark (<code>\*</code>) shows it as plain text.</li>
            </ul>
          </details>
        </div>

        <section aria-labelledby={`${id}-preview`} className="grid content-start gap-2">
          <h3 id={`${id}-preview`} className="eyebrow m-0">
            Preview
          </h3>
          <div className="card min-h-40 p-5">
            {value.trim() === "" ? (
              <p className="m-0 text-muted">Your formatted description appears here as you type.</p>
            ) : (
              <RichText markdown={value} />
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
