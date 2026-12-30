// A pager's boxes, from how many pages there are : a list the server pages (the logs) tells its pager how
// many entries it has, never a list of them all.
import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import { pageBoxes } from '../src/lib/pageBoxes.js';

// as they were worked out from the list of every page
const fromAll = (page, pages, shown) => {
  const all = Array.from({ length: pages }, (_, i) => i + 1);
  if (shown >= pages) return all;
  let from = Math.max(page - 1, 1);
  if (page >= pages - shown) from = pages - shown - 1;
  return all.slice(from, from + shown);
};

describe('the boxes of a pager', () => {
  it('are those around the page shown', () => {
    expect(pageBoxes(1, 1, 7)).toEqual([1]);
    expect(pageBoxes(1, 20, 7)).toEqual([2, 3, 4, 5, 6, 7, 8]);
    expect(pageBoxes(10, 20, 7)).toEqual([10, 11, 12, 13, 14, 15, 16]);
    expect(pageBoxes(20, 20, 7)).toEqual([13, 14, 15, 16, 17, 18, 19]);
    for (let pages = 1; pages < 25; pages++)
      for (let page = 1; page <= pages; page++) expect(pageBoxes(page, pages, 7)).toEqual(fromAll(page, pages, 7));
  });

  it('are as few with millions of entries', () => {
    expect(pageBoxes(150000, 150000, 7)).toHaveLength(7);
  });
});

it('the logs give their pager a total, not a list of every entry', () => {
  for (const page of ['pages/logs.vue', 'pages/admin/audit.vue']) {
    const text = fs.readFileSync(path.resolve(__dirname, '../src', page), 'utf8');
    expect(text, page).toMatch(/:total="total"/);
    expect(text, page).not.toMatch(/length: total\.value/);
  }
});
