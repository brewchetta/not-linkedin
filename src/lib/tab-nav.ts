// The keyboard rule for a row of tabs (the pitch deck designer's per-slide tab bar): which tab a key moves to.
//
// This is the standard pattern for tabs: Left and Right arrows move to the previous or next tab and WRAP round at the ends, Home jumps to
// the first and End to the last. Any other key is not ours, so it answers null and the page leaves the key alone (Tab still moves on
// to the next control, because only the selected tab is in the tab order).
//
// Pure (no framework imports), so Node's test runner can load it: tab-nav.test.ts.

// `at` is the index of the selected tab and `count` how many tabs there are. Returns the index to select, or null for a key that is not
// a tab-navigation key (or a row with no tabs).
export function nextTabIndex(key: string, at: number, count: number): number | null {
  if (!Number.isInteger(count) || count < 1) return null;
  if (key === "ArrowRight") return (at + 1) % count;
  if (key === "ArrowLeft") return (at - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}
