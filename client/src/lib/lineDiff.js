// The difference between two texts, line by line : what the Designer's Diff shows (the changes
// since the last save) and what its Restore shows (an earlier version against the text open).
// One helper for both, as the one component that draws it (AppTextDiff).

// the most cells the line matching may fill (old lines x new lines, past the lines both texts
// start and end with) : beyond, the differing middle is shown as removed then added
export const MAX_DIFF_CELLS = 4_000_000;

/**
 * The lines of a text : its last line break gives no empty line of its own.
 *
 * Args:
 *   text (string): the text.
 *
 * Returns:
 *   string[]: its lines.
 */
function linesOf(text) {
  const s = String(text ?? '').replace(/\r\n/g, '\n');
  if (!s) return [];
  return (s.endsWith('\n') ? s.slice(0, -1) : s).split('\n');
}

/**
 * The difference between two texts, line by line : the lines both have (same), the ones only the
 * first has (removed) and the ones only the second has (added), in the order of the texts (the
 * longest common lines kept as they are).
 *
 * Args:
 *   before (string): the text before (an earlier version, as it was saved).
 *   after (string): the text after (the one open).
 *
 * Returns:
 *   object[]: { type ('same', 'removed' or 'added'), text }.
 */
export function lineDiff(before, after) {
  const a = linesOf(before);
  const b = linesOf(after);
  // step 1 : the lines both start with, and end with
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const head = a.slice(0, start).map((text) => ({ type: 'same', text }));
  const tail = a.slice(endA).map((text) => ({ type: 'same', text }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  // step 2 : too big a middle to match : removed, then added
  if (midA.length * midB.length > MAX_DIFF_CELLS) {
    return [
      ...head,
      ...midA.map((text) => ({ type: 'removed', text })),
      ...midB.map((text) => ({ type: 'added', text })),
      ...tail,
    ];
  }
  // step 3 : the longest common lines of the middle (from its end, so the walk below goes forward)
  const n = midA.length;
  const m = midB.length;
  const width = m + 1;
  const lcs = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] =
        midA[i] === midB[j]
          ? lcs[(i + 1) * width + j + 1] + 1
          : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
    }
  }
  // step 4 : walked forward : a common line kept, else the side that keeps more common lines
  const middle = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (midA[i] === midB[j]) {
      middle.push({ type: 'same', text: midA[i] });
      i++;
      j++;
    } else if (lcs[(i + 1) * width + j] >= lcs[i * width + j + 1]) {
      middle.push({ type: 'removed', text: midA[i++] });
    } else {
      middle.push({ type: 'added', text: midB[j++] });
    }
  }
  while (i < n) middle.push({ type: 'removed', text: midA[i++] });
  while (j < m) middle.push({ type: 'added', text: midB[j++] });
  return [...head, ...middle, ...tail];
}

/**
 * Whether a difference changes anything.
 *
 * Args:
 *   lines (object[]): what lineDiff gives.
 *
 * Returns:
 *   boolean: true when a line is removed or added.
 */
export const hasChanges = (lines) => (lines || []).some((l) => l.type !== 'same');
