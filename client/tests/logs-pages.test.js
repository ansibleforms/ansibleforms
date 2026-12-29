// The Audit log and the Server log as the Insights pages are : their controls, and what the server
// sorts and filters.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const read = (path) => readFileSync(resolve(__dirname, '../src', path), 'utf8');

describe('the pages of the logs', () => {
  const logs = read('pages/logs.vue');
  const audit = read('pages/admin/audit.vue');

  it('the logs have the controls of the Insights pages : the search, Columns and Export CSV', () => {
    for (const page of [logs, audit]) {
      const row = page.slice(page.indexOf('<template #controls>'), page.indexOf('<template #default>'));
      expect(row.match(/<(Bs|App)\w+|<select/g)).toEqual(['<BsSearch', '<BsColumnPicker', '<BsButton']);
      expect(row).toContain("t('dataTable.export')");
      expect(page).toContain('<AppInsight');
    }
  });

  it('the Audit log sorts and filters on the server, its export too', () => {
    for (const key of ['time', 'actor', 'action', 'outcome', 'ip']) expect(audit).toContain(`key: '${key}',`);
    expect(audit).toMatch(/watch\(askedFor, \(\) => authenticated\.value && applyFilters\(\)\)/);
    expect(audit).toMatch(/params\.set\('sort', sortKey\.value\)/);
    expect(audit).toMatch(/\/api\/v2\/audit\/download\?/);
  });
});
