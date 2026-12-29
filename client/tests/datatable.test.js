// The pure parts of BsDataTable : the HTML-to-text helper and the CSV cells.
import { describe, it, expect } from 'vitest';
import { compareRows, csvCell, htmlToText, inColumnOrder } from '../src/lib/dataTable.js';

describe('the order of two rows', () => {
  it('moments by their time, whatever the format shown, none first', () => {
    const shown = { a: '28/12/2026 10:00 UTC', b: '03/01/2027 10:00 UTC', none: '' };
    const rows = [
      { at: '2027-01-03T10:00:00Z', k: 'b' },
      { at: '2026-12-28T10:00:00Z', k: 'a' },
      { at: null, k: 'none' },
    ];
    const order = (dir) =>
      [...rows].sort((x, y) => compareRows(x, y, { key: 'at' }, dir, (r) => shown[r.k])).map((r) => r.k);
    expect(order(1)).toEqual(['none', 'a', 'b']);
    expect(order(-1)).toEqual(['b', 'a', 'none']);
  });
});

describe('a CSV cell', () => {
  it('quotes what needs quoting', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell(null)).toBe('');
  });

  it('shows the text, not the escaped html', () => {
    expect(csvCell('a &amp; b &lt;c&gt;')).toBe('a & b <c>');
  });

  it('never lets a cell run as a formula', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
  });

  it('a negative number stays a number', () => {
    expect(csvCell('-5')).toBe('-5');
    expect(csvCell('-5.25')).toBe('-5.25');
    expect(csvCell('-cmd')).toBe("'-cmd");
  });
});

describe('the plain text of rendered HTML', () => {
  it('keeps the text and drops the tags', () => {
    expect(htmlToText('<span class="badge">ok</span>')).toBe('ok');
    expect(htmlToText('a &amp; b')).toBe('a & b');
  });

  it('leaves no tag behind when tags are nested to dodge a strip', () => {
    expect(htmlToText('<scr<script>ipt>alert(1)</script>')).not.toContain('<script');
  });

  it('passes plain text and empty values through', () => {
    expect(htmlToText('plain')).toBe('plain');
    expect(htmlToText(null)).toBe('');
  });
});

// a list's own column order (settings.columnOrder) : the columns it names in its order, in the
// places they held, the others where they were
describe('inColumnOrder', () => {
  const cols = ['id', 'name', 'description', 'branch', 'head', 'status'].map((key) => ({ key }));
  const keys = (list) => list.map((c) => c.key);

  it('puts the named columns in its order, the others where they were', () => {
    expect(keys(inColumnOrder(cols, ['name', 'branch', 'head', 'description']))).toEqual([
      'id',
      'name',
      'branch',
      'head',
      'description',
      'status',
    ]);
  });

  it('leaves the columns as they are without an order, and skips a key that is no column', () => {
    expect(inColumnOrder(cols, undefined)).toBe(cols);
    expect(inColumnOrder(cols, [])).toBe(cols);
    expect(keys(inColumnOrder(cols, ['status', 'missing', 'id']))).toEqual([
      'status',
      'name',
      'description',
      'branch',
      'head',
      'id',
    ]);
  });
});
