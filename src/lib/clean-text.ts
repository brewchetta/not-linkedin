// Small text-cleaning helpers shared by the education rules and the resume import.
//
// No framework imports, so Server Actions, Client Components and Node's test runner can all use it.

// Control characters (NUL, line breaks, tabs, DEL...) and the invisible "bidirectional override"
// characters (U+202A-202E, U+2066-2069) that can make text DISPLAY in a different order from how it
// is stored (a classic trick to disguise a name). None of them belong in a one-line profile field.
const UNSAFE_CHARS = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g;

// Turns any value into one tidy line of text: tabs and line breaks turned into spaces, other control and
// direction-override characters removed, runs of whitespace collapsed to one space, ends trimmed. Anything that isn't a string (a number, null,
// an object from a hand-made request) becomes "" instead of "[object Object]", so callers never store
// the text of an object by accident.
export function cleanLine(value: unknown): string {
  if (typeof value !== "string") return "";
  return (
    value
      // Tab, line feed, vertical tab, form feed and carriage return become SPACES first: a resume's
      // bullet points arrive separated by line breaks, and deleting those would glue words together
      // ("end" + "start" = "endstart").
      .replace(/[\t\n\v\f\r]/g, " ")
      .replace(UNSAFE_CHARS, "")
      .replace(/\s+/g, " ")
      .trim()
  );
}

// Like cleanLine, but for a MULTI-LINE text such as a contact message: line breaks are kept so the person's
// paragraphs survive. Each line is cleaned exactly like cleanLine (tabs become spaces, control and
// direction-override characters removed, runs of spaces collapsed, ends trimmed), a Windows line break
// (\r\n) or an old-Mac one (\r) counts as ONE line break, three or more line breaks in a row shrink to
// one blank line (so a message can't be padded with hundreds of empty lines), and the whole text is
// trimmed. Anything that isn't a string becomes "" (never "[object Object]").
//
// It is built on cleanLine on purpose: one definition of "unsafe character" for every text field.
export function cleanParagraphs(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => cleanLine(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Cuts text to at most `max` whole characters (code points, so an emoji is never cut in half),
// adding "…" when something was removed. The result is never longer than `max` characters.
export function truncateText(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return chars.slice(0, Math.max(0, max - 1)).join("") + "…";
}
