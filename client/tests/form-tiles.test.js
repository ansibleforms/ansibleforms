import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { formsToolbar, tileColumns, tileCount } from '@/lib/formTiles';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(path.join(here, '../src', file), 'utf8');

describe('the forms page placeholders', () => {
  it('follow the grid columns', () => {
    expect(tileColumns(500)).toBe(1);
    expect(tileColumns(800)).toBe(2);
    expect(tileColumns(1200)).toBe(3);
    expect(tileColumns(1920)).toBe(4);
  });

  it('fill it : 9 on a laptop, 20 on a big screen', () => {
    expect(tileCount(500)).toBe(3);
    expect(tileCount(800)).toBe(6);
    expect(tileCount(1366)).toBe(9);
    expect(tileCount(1920)).toBe(20);
  });
});

describe('the forms page toolbar while it loads', () => {
  it('stands for the search, Favourites and the view switch', () => {
    expect(formsToolbar(null)).toEqual(['search', 'favourites', { view: 'tiles' }]);
    expect(formsToolbar('list')).toEqual(['search', 'favourites', { view: 'list' }]);
  });

  it('shows grey on the page and on the start-up screen alike', () => {
    const page = read('pages/index.vue');
    const loading = page.slice(
      page.indexOf('v-if="loading && !forms"'),
      page.indexOf('v-else-if="authenticated && loadError"'),
    );
    expect(loading).toMatch(
      /<template #headerActions>\s*<AppSkeleton shape="buttons" :widths="formsToolbar\(viewMode\)" \/>/,
    );
    const screen = read('components/AppFormsLoading.vue');
    expect(screen.match(/:widths="formsToolbar\(Helpers\.getCookie\('forms_view_mode'\)\)"/g)).toHaveLength(2);
  });

  it('shows at once on the start-up screen, as every other page there', () => {
    const screen = read('components/AppFormsLoading.vue');
    expect(screen.match(/<AppSkeleton shape="tiles" :count="tileCount" :delay="0" \/>/g)).toHaveLength(2);
  });
});
