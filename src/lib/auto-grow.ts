// How tall a growing message box (textarea) should be: one line when empty, taller as the text wraps
// onto more lines, up to a cap, after which it stops growing and scrolls inside instead.
// Used by the Barter / Trade chat composer (src/app/_components/BarterChat.tsx).
//
// Why JavaScript and not the CSS `field-sizing: content` property? That property does exactly this,
// but not every browser our members use supports it yet, and a box that never grows would hide what
// people type. So the component measures the box and this function does the arithmetic.
//
// Why a separate file? The arithmetic is the part that can be wrong (off by the padding, the border,
// half a line), and plain TypeScript with no `@/` imports can be unit-tested with Node's runner
// (auto-grow.test.ts). The component only does the measuring, which needs a real browser.

export type GrowInput = {
  contentHeight: number; // the text's own height in px (the textarea's scrollHeight minus its vertical padding)
  lineHeight: number; // px per line (computed line-height)
  padding: number; // top + bottom padding in px
  border: number; // top + bottom border in px
  maxLines: number; // stop growing after this many lines
};

// The box's CSS height (border-box, so padding and border are included) and whether its text is taller
// than the cap, in which case the box scrolls. Never shorter than one line, so an empty box keeps its
// shape. A half-pixel of slack stops a rounding error (scrollHeight is a whole number, line heights are
// not) from adding a scrollbar to text that fits.
export function growHeight({ contentHeight, lineHeight, padding, border, maxLines }: GrowInput): { height: number; scrolls: boolean } {
  const cap = lineHeight * Math.max(1, maxLines);
  const content = Math.max(lineHeight, contentHeight);
  const scrolls = content > cap + 0.5;
  return { height: Math.min(content, cap) + padding + border, scrolls };
}

// A computed line-height in px. Browsers report the keyword "normal" as-is, not as a number, so it is
// treated as 1.2 times the font size (what browsers typically use for "normal").
export function lineHeightPx(lineHeight: string, fontSize: string): number {
  const px = Number.parseFloat(lineHeight);
  if (Number.isFinite(px) && px > 0) return px;
  const font = Number.parseFloat(fontSize);
  return (Number.isFinite(font) && font > 0 ? font : 16) * 1.2;
}
