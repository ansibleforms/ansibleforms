// The difference between two texts, line by line (lib/lineDiff.js) : what the Designer's Diff and
// its Restore dialog draw (AppTextDiff). The common lines kept, the others removed then added.
import { describe, it, expect } from 'vitest';
import { lineDiff, hasChanges, MAX_DIFF_CELLS } from '@/lib/lineDiff';

const marks = (lines) => lines.map((l) => `${l.type === 'added' ? '+' : l.type === 'removed' ? '-' : ' '}${l.text}`);

describe('a line diff', () => {
  it('keeps the common lines, a line inserted shifting nothing', () => {
    expect(marks(lineDiff('a\nb\nc\n', 'a\nx\nb\nc\n'))).toEqual([' a', '+x', ' b', ' c']);
  });

  it('shows a line changed as removed then added', () => {
    expect(marks(lineDiff('a: 1\nb: 2\n', 'a: 1\nb: 3\n'))).toEqual([' a: 1', '-b: 2', '+b: 3']);
  });

  it('gives no empty line for the last line break, and none for an empty text', () => {
    expect(lineDiff('', '')).toEqual([]);
    expect(marks(lineDiff('', 'a\n'))).toEqual(['+a']);
    expect(hasChanges(lineDiff('a\r\nb\n', 'a\nb'))).toBe(false);
  });

  it('says whether anything changes', () => {
    expect(hasChanges(lineDiff('a\n', 'a\n'))).toBe(false);
    expect(hasChanges(lineDiff('a\n', 'b\n'))).toBe(true);
  });

  it('shows too big a middle removed then added, its common start and end kept', () => {
    const side = Math.ceil(Math.sqrt(MAX_DIFF_CELLS)) + 1;
    const before = ['top', ...Array.from({ length: side }, (_, i) => `a${i}`), 'end'].join('\n');
    const after = ['top', ...Array.from({ length: side }, (_, i) => `b${i}`), 'end'].join('\n');
    const lines = lineDiff(before, after);
    expect(lines[0]).toEqual({ type: 'same', text: 'top' });
    expect(lines[1].type).toBe('removed');
    expect(lines[side + 1].type).toBe('added');
    expect(lines.at(-1)).toEqual({ type: 'same', text: 'end' });
  });
});
