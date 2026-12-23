// The toolbar of the job-description editor: pure text transformations.
//
// The editor (src/app/_components/RichTextEditor.tsx) is a plain <textarea>. Each toolbar button (and
// the Ctrl+B / Ctrl+I / Ctrl+K shortcuts) asks `applyFormat` "given this text and this selection,
// what should the text and the selection become?". Keeping that decision here, away from the DOM,
// means it can be unit-tested exactly (rich-text-edit.test.ts): the component only copies the answer
// back into the textarea.
//
// All positions are UTF-16 indexes, which is what a textarea's selectionStart / selectionEnd use.
//
// The syntax written here is the one rich-text.ts reads. Italic is written `_like this_` (and not
// `*like this*`) on purpose: "**_bold and italic_**" then reads back correctly, while "***text***"
// would not.

import { MAX_DESCRIPTION_CHARS } from "./rich-text.ts";

export type EditState = { value: string; start: number; end: number };

export type FormatAction = "h2" | "h3" | "bold" | "italic" | "mark" | "bullet" | "number" | "quote" | "rule" | "link";

// What appears (selected, ready to be typed over) when a button is used with nothing selected.
export const PLACEHOLDERS = {
  bold: "bold text",
  italic: "italic text",
  mark: "highlighted text",
  heading: "Heading",
  item: "List item",
  quote: "Callout text",
  link: "link text",
} as const;

// The address that is filled in (and selected) for a new link, so typing replaces it.
export const LINK_PLACEHOLDER = "https://";

// A starting layout for an empty description. It has the two headings the matcher gives different
// weights to. (The placeholder lines deliberately name no real skill: whatever is left in them
// unchanged would otherwise count as a mention.)
export const DESCRIPTION_TEMPLATE = [
  "## About the role",
  "Say what the person will do and why it matters.",
  "",
  "## Requirements",
  "- Name a must-have skill here",
  "- Name another must-have skill",
  "",
  "## Nice to have",
  "- Name a bonus skill here",
  "",
  "## What we offer",
  "- Say what you offer",
].join("\n");

const INLINE_MARKERS = { bold: "**", italic: "_", mark: "==" } as const;

// ---------- Inline formats (bold, italic, highlight) ----------

function toggleInline(s: EditState, kind: keyof typeof INLINE_MARKERS): EditState {
  const m = INLINE_MARKERS[kind];
  let { start, end } = s;
  const { value } = s;

  // Nothing selected: insert an empty pair around a placeholder word and select the word.
  if (start === end) {
    const word = PLACEHOLDERS[kind];
    return {
      value: value.slice(0, start) + m + word + m + value.slice(end),
      start: start + m.length,
      end: start + m.length + word.length,
    };
  }

  // Don't wrap spaces at the edges of the selection (double-clicking a word often selects the space
  // after it): "**word **" would not be bold.
  while (start < end && /\s/.test(value[start])) start += 1;
  while (end > start && /\s/.test(value[end - 1])) end -= 1;
  if (start === end) return s; // only spaces were selected: nothing to format

  const selected = value.slice(start, end);

  // Case 1: the selection includes the markers ("**text**" selected): take them off.
  if (selected.length > 2 * m.length && selected.startsWith(m) && selected.endsWith(m)) {
    const inner = selected.slice(m.length, selected.length - m.length);
    return { value: value.slice(0, start) + inner + value.slice(end), start, end: start + inner.length };
  }
  // Case 2: the markers sit just outside the selection: take them off.
  if (value.slice(start - m.length, start) === m && value.slice(end, end + m.length) === m) {
    return {
      value: value.slice(0, start - m.length) + selected + value.slice(end + m.length),
      start: start - m.length,
      end: end - m.length,
    };
  }
  // Otherwise: wrap the selection.
  return { value: value.slice(0, start) + m + selected + m + value.slice(end), start: start + m.length, end: end + m.length };
}

// ---------- Line formats (headings, lists, callout) ----------

// Any block prefix a line may already have, so switching "bullet" to "heading" replaces it.
const ANY_PREFIX = /^(?:#{1,6}\s+|[-*•]\s+|\d{1,3}[.)]\s+|>\s?)/;
const HAS_PREFIX: Record<"h2" | "h3" | "bullet" | "number" | "quote", RegExp> = {
  h2: /^## /,
  h3: /^### /,
  bullet: /^[-*•] /,
  number: /^\d{1,3}[.)] /,
  quote: /^> ?/,
};

function prefixFor(action: keyof typeof HAS_PREFIX, n: number): string {
  if (action === "h2") return "## ";
  if (action === "h3") return "### ";
  if (action === "bullet") return "- ";
  if (action === "number") return `${n}. `;
  return "> ";
}

function toggleLines(s: EditState, action: keyof typeof HAS_PREFIX): EditState {
  const { value, start, end } = s;
  // The lines the selection touches. A selection that ends right after a line break doesn't include
  // the next line.
  // (lastIndexOf with a negative start would still look at index 0, so a caret at 0 is special-cased.)
  const lineStart = start === 0 ? 0 : value.lastIndexOf("\n", start - 1) + 1;
  const endRef = end > start && value[end - 1] === "\n" ? end - 1 : end;
  const nl = value.indexOf("\n", endRef);
  const lineEnd = nl === -1 ? value.length : nl;
  const lines = value.slice(lineStart, lineEnd).split("\n");
  const filled = lines.filter((l) => l.trim() !== "");

  // Only blank lines (an empty line with the cursor on it): start a new block with a placeholder.
  if (filled.length === 0) {
    const placeholder =
      action === "bullet" || action === "number" ? PLACEHOLDERS.item : action === "quote" ? PLACEHOLDERS.quote : PLACEHOLDERS.heading;
    const prefix = prefixFor(action, 1);
    return {
      value: value.slice(0, lineStart) + prefix + placeholder + value.slice(lineEnd),
      start: lineStart + prefix.length,
      end: lineStart + prefix.length + placeholder.length,
    };
  }

  // If EVERY non-blank line already has this prefix, the button switches it off.
  const allHave = filled.every((l) => HAS_PREFIX[action].test(l));
  let n = 0;
  const changed = lines
    .map((line) => {
      if (line.trim() === "") return line;
      n += 1;
      const bare = line.replace(ANY_PREFIX, "");
      return allHave ? bare : prefixFor(action, n) + bare;
    })
    .join("\n");

  const newEnd = lineStart + changed.length;
  return {
    value: value.slice(0, lineStart) + changed + value.slice(lineEnd),
    // A caret stays a caret (at the end of the line); a selection stays a selection over the lines.
    start: start === end ? newEnd : lineStart,
    end: newEnd,
  };
}

// ---------- Divider and link ----------

function insertRule(s: EditState): EditState {
  const before = s.value.slice(0, s.end);
  const after = s.value.slice(s.end);
  // Blank lines around the "---" so it is read as a divider and not as the underline of the line above.
  const lead = before === "" || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const trail = after.startsWith("\n\n") ? "" : after.startsWith("\n") ? "\n" : "\n\n";
  const inserted = `${lead}---${trail}`;
  const caret = before.length + inserted.length;
  return { value: before + inserted + after, start: caret, end: caret };
}

function insertLink(s: EditState): EditState {
  const { value, start, end } = s;
  const selected = value.slice(start, end);
  // Nothing selected: "[link text](https://)" with the label selected.
  if (selected === "") {
    const text = `[${PLACEHOLDERS.link}](${LINK_PLACEHOLDER})`;
    return { value: value.slice(0, start) + text + value.slice(end), start: start + 1, end: start + 1 + PLACEHOLDERS.link.length };
  }
  // A selected web address becomes the TARGET: "[link text](<address>)" with the label selected.
  if (/^https:\/\/\S+$/i.test(selected)) {
    const text = `[${PLACEHOLDERS.link}](${selected})`;
    return { value: value.slice(0, start) + text + value.slice(end), start: start + 1, end: start + 1 + PLACEHOLDERS.link.length };
  }
  // Selected words become the label, and the address placeholder is selected, ready to paste over.
  const text = `[${selected}](${LINK_PLACEHOLDER})`;
  const urlStart = start + 1 + selected.length + 2; // "[" + label + "]("
  return { value: value.slice(0, start) + text + value.slice(end), start: urlStart, end: urlStart + LINK_PLACEHOLDER.length };
}

// ---------- The one entry point ----------

// Applies one toolbar action. If the result would be longer than `maxChars` the text is returned
// unchanged (a textarea's maxLength is not enforced for changes made by script).
export function applyFormat(s: EditState, action: FormatAction, maxChars: number = MAX_DESCRIPTION_CHARS): EditState {
  let next: EditState;
  if (action === "bold" || action === "italic" || action === "mark") next = toggleInline(s, action);
  else if (action === "rule") next = insertRule(s);
  else if (action === "link") next = insertLink(s);
  else next = toggleLines(s, action);
  return next.value.length > maxChars ? s : next;
}

// ---------- Toolbar layout ----------

// Which toolbar segments START a line once the browser has wrapped them. The toolbar is centred, so a
// wrapped row can begin anywhere across the strip, and CSS alone can't tell which segment is first on its
// row. The editor measures each segment's top edge (in screen pixels, in toolbar order) and this decides:
// the first segment always starts a line, and any later one whose top is lower than the segment before it
// has wrapped onto a new row. Those get no divider on their left, so a row never begins with a stray line.
// A difference of 1px or less counts as the same row: rounding can make the tops of two segments on one row
// differ by a fraction of a pixel.
export function lineStarts(tops: readonly number[]): boolean[] {
  return tops.map((top, i) => i === 0 || top > tops[i - 1] + 1);
}
