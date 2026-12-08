// The left menus' width (config/sidebar.js) : dragged by the line on a menu's edge, kept between
// its smallest and its largest, remembered in the browser, and read by every menu.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { SIDEBAR_WIDTH, clampSidebarWidth, sidebarWidthAfterDrag } from '@/config/sidebar';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, '..', p), 'utf8');

describe('the left menus width', () => {
  it('keeps a width between the smallest and the largest', () => {
    expect(clampSidebarWidth(10)).toBe(SIDEBAR_WIDTH.min);
    expect(clampSidebarWidth(99)).toBe(SIDEBAR_WIDTH.max);
    expect(clampSidebarWidth(24.333)).toBe(24.33);
  });

  it('falls back to the default width for anything that is not a number', () => {
    expect(clampSidebarWidth(NaN)).toBe(SIDEBAR_WIDTH.start);
    expect(clampSidebarWidth('20')).toBe(SIDEBAR_WIDTH.start);
  });

  it('follows the mouse : dragged right wider, left narrower, in rem', () => {
    expect(sidebarWidthAfterDrag(21, 32, 16)).toBe(23);
    expect(sidebarWidthAfterDrag(21, -40, 20)).toBe(19);
    expect(sidebarWidthAfterDrag(21, -1000, 16)).toBe(SIDEBAR_WIDTH.min);
  });

  it('is read by every left menu, which carries the line that sizes it', () => {
    expect(read('src/components/BsSidebar.vue')).toMatch(/width: var\(--af-sidebar-width\)/);
    expect(read('src/styles/bootstrap-override.scss')).toMatch(/width: var\(--af-sidebar-width\)/);
    expect(read('src/components/BsSidebar.vue')).toMatch(/<AppSidebarHandle \/>/);
    expect(read('src/components/AppFormsMenu.vue')).toMatch(/<AppSidebarHandle \/>/);
  });
});
