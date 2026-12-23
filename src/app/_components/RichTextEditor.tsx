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
import { PROFILE_PARSE, PROFILE_TEXT_ERRORS, PROFILE_TEXT_LIMITS, validateProfileText, type ProfileTextField } from "@/lib/profile-text";

// TWO MODES. By default this is the job-posting / collab description editor (every tool, a
// template, a required box). With `profileField` set it edits one of the short profile texts
// ("About me", "What I'm working toward"): only the basic tools (bold, italic, lists, link), an
// OPTIONAL box, the field's own limit, the profile rules for the live check, and a preview drawn
// exactly as the profile page will draw it (PROFILE_PARSE). The mode is chosen by a plain string
// prop rather than by passing a validation function because the edit page is a Server Component,
// and functions can't be sent from the server to a Client Component.

// The tools a profile text may use (the "basic" flavor in src/lib/rich-text.ts).
const BASIC_ACTIONS: ReadonlySet<FormatAction> = new Set<FormatAction>(["bold", "italic", "bullet", "number", "link"]);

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
  maxLength: maxLengthProp,
  help,
  template = DESCRIPTION_TEMPLATE,
  label = "Description",
  profileField,
}: {
  name: string;
  defaultValue?: string;
  /** Ignored in profile mode, where the field's own limit (PROFILE_TEXT_LIMITS) applies. */
  maxLength?: number;
  /** The hint under the box. Defaults to the job-posting hint; collab projects pass their own. */
  help?: string;
  /** What "Start from a template" fills in. Defaults to the job-posting outline. Not offered in profile mode. */
  template?: string;
  /** The visible label of the text box (also names the toolbar). */
  label?: string;
  /** Set to edit a profile text instead of a description (see TWO MODES above). */
  profileField?: ProfileTextField;
}) {
  const profile = profileField !== undefined;
  const maxLength = profileField ? PROFILE_TEXT_LIMITS[profileField] : (maxLengthProp ?? MAX_DESCRIPTION_CHARS);
  const tools = profile ? TOOLS.filter((tool) => BASIC_ACTIONS.has(tool.action)) : TOOLS;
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
  // ("empty" is not worth a message while the box is simply empty; a profile text may be empty.)
  let problem: string | null = null;
  if (profileField) {
    const check = validateProfileText(profileField, value);
    if (!check.ok) problem = PROFILE_TEXT_ERRORS[check.error];
  } else {
    const check = validateDescription(value);
    if (!check.ok && check.error !== "empty") problem = DESCRIPTION_ERRORS[check.error];
  }
  const characters = Array.from(value).length;

  return (
    // Spacing (owner, Dec 23 2026: "space out the pills a bit more"): the toolbar buttons are pill-shaped
    // `.btn-secondary`s, and the worker look adds an offset shadow to each, so 8px between them read as one
    // cramped strip. They now get 12px each way (`gap-3`, also between rows when they wrap on a phone), and
    // the toolbar gets 24px below it (`gap-4` plus `mb-2`; the offset shadow eats a few) so it no longer
    // sits on top of the box's label.
    <div className="grid gap-4">
      {interactive && (
        <div className="mb-2 flex flex-wrap items-center gap-3">
          <div
            ref={toolbarRef}
            role="toolbar"
            aria-label={`${label} formatting`}
            aria-controls={`${id}-text`}
            onKeyDown={onToolbarKeyDown}
            className="flex flex-wrap gap-3"
          >
            {tools.map((tool, i) => (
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
          {!profile && value.trim() === "" && (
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

      {/* grid-cols-1 below lg: without it a grid column grows to its widest content (a long line in the
          textarea) and the page would clip it sideways (CLAUDE.md, "a grid label needs grid-cols-1"). */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="grid content-start gap-2">
          <label htmlFor={`${id}-text`} className="eyebrow">
            {label}
          </label>
          <textarea
            ref={textareaRef}
            id={`${id}-text`}
            name={name}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={onTextareaKeyDown}
            rows={profile ? 6 : 16}
            maxLength={maxLength}
            required={!profile}
            aria-describedby={`${id}-help ${id}-count`}
            // `bg-field`: a darker ground than the card, so the box is easy to find (owner, Dec 23 2026); the
            // placeholder colour moves to fg-soft to stay above 4.5:1 on it. Tokens only, so both looks work.
            className="w-full bg-field font-mono text-sm placeholder:text-fg-soft"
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
            {help ?? (profile ? null : (
              <>
            We match candidates by the skills named in your description. Name specific skills, and put must-haves under a
            &ldquo;Requirements&rdquo; heading and extras under &ldquo;Nice to have&rdquo;.
          </>
            ))}
          </p>
          <details className="text-sm">
            <summary className="cursor-pointer">Formatting help</summary>
            {profile ? (
              <ul className="mt-2">
                <li>
                  <code>**bold**</code> and <code>_italic_</code>
                </li>
                <li>
                  <code>- bullet</code> or <code>1. numbered</code> (one level)
                </li>
                <li>
                  <code>[link text](https://example.com)</code>: https links only, up to 5
                </li>
                <li>HTML tags and images aren&apos;t allowed. A backslash before a mark (<code>\*</code>) shows it as plain text.</li>
              </ul>
            ) : (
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
            )}
          </details>
        </div>

        <section aria-labelledby={`${id}-preview`} className="grid content-start gap-2">
          <h3 id={`${id}-preview`} className="eyebrow m-0">
            Preview
          </h3>
          <div className={`card p-5 ${profile ? "min-h-24" : "min-h-40"}`}>
            {value.trim() === "" ? (
              <p className="m-0 text-muted">Your formatted {profile ? "text" : "description"} appears here as you type.</p>
            ) : (
              <RichText markdown={value} options={profile ? PROFILE_PARSE : undefined} />
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
