// The jobs list while it loads (lib/jobsTableSkeleton.js) : its title line's controls by the user's
// rights, its table's columns as the page lays them out, and as many rows as its pager will show.
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { JOBS_COLUMNS, jobsListControls, jobsSkeletonRows } from '@/lib/jobsTableSkeleton';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(path.join(here, '../src', file), 'utf8');

beforeEach(() => {
  document.cookie = 'pagination_jobs_perPage=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
});

describe('the jobs list placeholders', () => {
  it('draw Select all only for a user who may delete jobs', () => {
    expect(jobsListControls({})).toEqual(['search', 'selectAll:jobs', 'columns', 'refreshJobs']);
    expect(jobsListControls({ allowJobDeletion: false })).toEqual(['search', 'columns', 'refreshJobs']);
  });

  it('have the table columns as the page lays them out, the spacer before the menu', () => {
    const kinds = JOBS_COLUMNS.map((c) => c.kind || 'text');
    expect(kinds).toEqual([
      'check',
      'text',
      'empty',
      'text',
      'text',
      'text',
      'text',
      'text',
      'pill',
      'text',
      'spacer',
      'menu',
    ]);
    expect(JOBS_COLUMNS[1]).toMatchObject({ width: 67, align: 'end' });
  });

  it('show as many rows as the pager : the size picked, else what fits the window', () => {
    expect(jobsSkeletonRows(1000)).toBe(10);
    expect(jobsSkeletonRows(1400)).toBe(20);
    document.cookie = 'pagination_jobs_perPage=50; path=/';
    expect(jobsSkeletonRows(1000)).toBe(50);
  });

  it('are the same on the start-up screen and on the page', () => {
    expect(read('lib/pageSkeleton.js')).toMatch(/tableColumns: JOBS_COLUMNS/);
    expect(read('pages/jobs.vue')).toMatch(/:tableColumns="JOBS_COLUMNS"/);
    expect(read('pages/jobs.vue')).toMatch(/<AppSkeleton shape="buttons" :widths="\['selectAll:jobs'\]" \/>/);
  });
});
