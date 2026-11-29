// The pure parts of BsDataTable : the number filter, the HTML-to-text helper and the CSV cells.
import { describe, it, expect } from 'vitest';
import { parseNumberFilter, csvCell, htmlToText, inColumnOrder } from '../src/lib/dataTable.js';

describe('the number filter', () => {
  const pass = (expr, v) => parseNumberFilter(expr)(v);

  it('compares', () => {
    expect(pass('>50', 51)).toBe(true);
    expect(pass('>50', 50)).toBe(false);
    expect(pass('>=50', 50)).toBe(true);
    expect(pass('<20', 19)).toBe(true);
    expect(pass('<=20', 21)).toBe(false);
  });

  it('a bare number means equals, comma decimals included', () => {
    expect(pass('36', 36)).toBe(true);
    expect(pass('36,00', 36)).toBe(true);
    expect(pass('=0', 0)).toBe(true);
    expect(pass('36', 37)).toBe(false);
  });

  it('a range, in either order', () => {
    expect(pass('10-50', 10)).toBe(true);
    expect(pass('50-10', 30)).toBe(true);
    expect(pass('10-50', 51)).toBe(false);
  });

  it('anything else is not a number filter, so the text filter applies', () => {
    expect(parseNumberFilter('abc')).toBe(null);
    expect(parseNumberFilter('')).toBe(null);
    expect(parseNumberFilter('>')).toBe(null);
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
