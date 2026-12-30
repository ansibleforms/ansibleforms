// The jobs list's selection, as every other table's (BsDataTable, AppLinkedTable).
//
// Its header checkbox ticked the jobs of the page only, with no Select all, no count and no
// Clear selection : deleting 50 failed jobs on 5 pages took 5 pages of ticking. It now has
// the other tables' three, Select all covering every job the list shows (its status and its
// search) on all pages that can be deleted.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const page = readFileSync(join(import.meta.dirname, '../src/pages/jobs.vue'), 'utf8');

describe('the jobs list selection', () => {
  it('selects every job of the list that can be deleted, or a paused one resumed, on all pages', () => {
    // the server counts and lists them, over every job kept (server/src/models/job.model.js selectable)
    expect(page).toMatch(/const selectableCount = list\.selectable;/);
    expect(page).toMatch(
      /function canSelect\(j\) \{\s*return canDelete\(j\) \|\| \(j\.status === 'paused' && canManage\(j\)\);/,
    );
    // the search still being typed first ; an answer to another list (null) ticks nothing
    expect(page).toMatch(
      /async function selectAll\(\) \{\s*try \{\s*applySearch\(\);\s*const jobs = await list\.readSelectable\(\);\s*if \(jobs\) selected\.value = new Map\(jobs\.map\(\(j\) => \[j\.id, j\]\)\);/,
    );
    expect(page).toMatch(
      /function applySearch\(\) \{\s*clearTimeout\(searchTimer\);\s*searched\.value = search\.value\.trim\(\);/,
    );
  });

  it("lets a row be ticked by the rule of the header's checkbox and Select all", () => {
    // it asked canDelete : without allowJobDeletion a paused job could only be ticked by Select all
    const row = page.match(/<input[^>]*:checked="selected\.has\(j\.id\)"[^>]*>/)?.[0];
    expect(row).toContain(':disabled="!canSelect(j)"');
    expect(page).toMatch(/const pageSelectable = computed\(\(\) => displayedJobs\.value\.filter\(canSelect\)\)/);
  });

  it('shows the count, Clear selection and Select all as the other tables', () => {
    expect(page).toContain("t('dataTable.selected', selected.size)");
    expect(page).toContain("t('dataTable.clearSelection')");
    expect(page).toContain("t('dataTable.selectAll', { count: selectableCount })");
    // offered only while something is left to tick
    expect(page).toContain('v-if="selectableCount && selected.size < selectableCount"');
  });
});
