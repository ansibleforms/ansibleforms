// The lists while they load (lib/listSkeleton.js) : each list's own columns, named by its address,
// as many grey rows as it showed the last time (up to its pager's), and the same on the start-up
// screen and the lists themselves.
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { LIST_COLUMNS, listKindAt, listColumns, listSkeletonRows, rememberListRows } from '@/lib/listSkeleton';
import { pageSkeleton, tableSkeleton } from '@/lib/pageSkeleton';
import { remembered } from '@/lib/menuMemory';
import { shapeKey } from '@/lib/pageShape';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(path.join(here, '../src', file), 'utf8');

beforeEach(() => sessionStorage.clear());

describe('the lists placeholders', () => {
  it('name a list by its address, never a record page', () => {
    expect(listKindAt('/settings/users')).toBe('users');
    expect(listKindAt('/settings/ssh/known-hosts')).toBe('ssh/known-hosts');
    expect(listKindAt('/jobs/scheduled')).toBe('scheduled');
    expect(listKindAt('/settings/users/3')).toBeNull();
    expect(listKindAt('/settings/general')).toBeNull();
  });

  it('give every list its columns, the menu last after the spacer when it has one', () => {
    for (const [kind, cols] of Object.entries(LIST_COLUMNS)) {
      expect(cols.length, kind).toBeGreaterThan(1);
      const menu = cols.findIndex((c) => c.kind === 'menu');
      if (menu >= 0) expect(cols[menu - 1]?.kind, kind).toBe('spacer');
    }
    expect(listColumns('users')[0]).toEqual({ width: 44, kind: 'check' });
    expect(listColumns('nothing')).toBeNull();
  });

  it('draw as many rows as the list showed, the usual ones up to a page the first time', () => {
    expect(listSkeletonRows('roles', 1000)).toBe(8);
    rememberListRows('roles', 2);
    expect(listSkeletonRows('roles', 1000)).toBe(2);
    // the rows it showed are its pager's page already (a size picked larger than the window holds)
    rememberListRows('users', 18);
    expect(listSkeletonRows('users', 1000)).toBe(18);
    expect(listSkeletonRows('audit-log', 1000)).toBe(10);
    rememberListRows('syslog', 1, 0);
    expect(listSkeletonRows('syslog', 1000)).toBe(1);
  });

  it('are the same on the start-up screen, the lists and the pages with a table of their own', () => {
    rememberListRows('credentials', 4);
    const look = pageSkeleton('/settings/credentials', { t: (k) => k, locale: 'en' }, {});
    expect(look.parts[0]).toEqual({ shape: 'table', count: 4, tableColumns: LIST_COLUMNS.credentials, empty: false });
    expect(read('components/AppAdminMulti.vue')).toMatch(
      /tableSkeleton\(router\.currentRoute\.value\.path, listKind\)/,
    );
    expect(read('components/AppAdminMulti.vue')).toMatch(/@shown="onShown"/);
    expect(read('pages/admin/roles.vue')).toMatch(/tableSkeleton\(router\.currentRoute\.value\.path, 'roles'\)/);
    expect(read('pages/admin/audit.vue')).toMatch(/tableSkeleton\(route\.path, 'audit-log'\)/);
  });

  it("draw a page's own table as it was when the page was last left", () => {
    remembered('pageShapes').value = {
      [shapeKey('/observability/audit-log')]: { table: { columns: [{ width: 120, head: 30, cell: 60 }], rows: 3 } },
    };
    expect(tableSkeleton('/observability/audit-log', 'audit-log')).toEqual({
      count: 3,
      tableColumns: [{ width: 120, head: 30, cell: 60 }],
      headless: false,
      rowHeights: null,
      empty: false,
    });
    remembered('pageShapes').value = {};
    expect(tableSkeleton('/observability/audit-log', 'audit-log').tableColumns).toBe(LIST_COLUMNS['audit-log']);
  });
});

describe('an empty list', () => {
  it('draws its empty line when it had no rows the last time', async () => {
    const { rememberListRows, listIsEmpty } = await import('@/lib/listSkeleton');
    rememberListRows('syslog', 1, 0);
    expect(listIsEmpty('syslog')).toBe(true);
    rememberListRows('syslog', 3, 3);
    expect(listIsEmpty('syslog')).toBe(false);
    expect(listIsEmpty(null)).toBe(false);
  });
});
