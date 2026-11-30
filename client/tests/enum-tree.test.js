// An enum field's rows as a tree (issue #1606) : `childrenColumn` names the key holding a row's
// child rows, as deep as the data goes ; `selectableLevels` the levels a user may select (0 the
// top). The tree is laid out flat, depth first, one index across all levels, which the selection
// goes by. Rows start folded ; searching shows the rows that match and their ancestors, unfolded.
// A header sorts each level on its own, children kept under their parent.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  flattenTree,
  treeLabels,
  rowMatches,
  visibleTreeRows,
  ancestorsOf,
  selectableBelow,
  groupState,
} from '@/lib/enumTree';
import { sortRows, sortTreeRows } from '@/composables/useColumnSort';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, '..', p), 'utf8');

const GROUPS = [
  {
    name: 'weekly',
    description: 'Weekly jobs',
    jobs: [{ name: 'patch', owner: 'ops' }],
  },
  {
    name: 'nightly',
    description: 'Nightly jobs',
    jobs: [
      { name: 'rotate-logs', jobs: [{ name: 'gzip' }, { name: 'archive' }] },
      { name: 'backup-db', owner: 'dba' },
    ],
  },
  { name: 'adhoc', description: 'No jobs' },
];
const names = (rows) => rows.map((r) => r.value.name);

describe('the tree laid out flat', () => {
  const rows = flattenTree(GROUPS, 'jobs');

  it('depth first, one index across all levels', () => {
    expect(names(rows)).toEqual(['weekly', 'patch', 'nightly', 'rotate-logs', 'gzip', 'archive', 'backup-db', 'adhoc']);
    expect(rows.map((r) => r.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('each row its level, its parent and whether it has children', () => {
    expect(rows.map((r) => r.level)).toEqual([0, 1, 0, 1, 2, 2, 1, 0]);
    expect(rows.map((r) => r.parentIndex)).toEqual([-1, 0, -1, 2, 3, 3, 2, -1]);
    expect(rows.map((r) => r.hasChildren)).toEqual([true, false, true, true, false, false, false, false]);
  });

  it('a row whose key is not a list, or not an object, has no children', () => {
    const odd = flattenTree([{ name: 'a', jobs: 'none' }, 'text', null, { name: 'b', jobs: [] }], 'jobs');
    expect(odd.map((r) => r.hasChildren)).toEqual([false, false, false, false]);
    expect(odd).toHaveLength(4);
    expect(flattenTree(undefined, 'jobs')).toEqual([]);
  });

  it('the ancestors of a row, its parent first', () => {
    expect(ancestorsOf(rows, 4)).toEqual([3, 2]);
    expect(ancestorsOf(rows, 0)).toEqual([]);
  });
});

describe('the columns', () => {
  it('those of all rows on every level, in the order first met, the children key left out', () => {
    expect(treeLabels(flattenTree(GROUPS, 'jobs'), 'jobs')).toEqual(['name', 'description', 'owner']);
  });
});

describe('the rows shown', () => {
  const rows = flattenTree(GROUPS, 'jobs');

  it('folded : only the top level', () => {
    expect(names(visibleTreeRows(rows))).toEqual(['weekly', 'nightly', 'adhoc']);
  });

  it('a row unfolded shows its children, theirs only when unfolded too', () => {
    expect(names(visibleTreeRows(rows, { 2: true }))).toEqual([
      'weekly',
      'nightly',
      'rotate-logs',
      'backup-db',
      'adhoc',
    ]);
    expect(names(visibleTreeRows(rows, { 2: true, 3: true }))).toEqual([
      'weekly',
      'nightly',
      'rotate-logs',
      'gzip',
      'archive',
      'backup-db',
      'adhoc',
    ]);
    // a grandchild's parent unfolded but not the top : still hidden
    expect(names(visibleTreeRows(rows, { 3: true }))).toEqual(['weekly', 'nightly', 'adhoc']);
  });

  it('each row shown says whether it is open', () => {
    const shown = visibleTreeRows(rows, { 2: true });
    expect(shown.find((r) => r.value.name === 'nightly').open).toBe(true);
    expect(shown.find((r) => r.value.name === 'weekly').open).toBe(false);
  });

  it('searching : the rows that match and their ancestors, unfolded', () => {
    const matches = (v) => rowMatches(v, ['name'], 'GZ');
    const shown = visibleTreeRows(rows, {}, matches);
    expect(names(shown)).toEqual(['nightly', 'rotate-logs', 'gzip']);
    expect(shown.filter((r) => r.open).map((r) => r.value.name)).toEqual(['nightly', 'rotate-logs']);
  });

  it('searching : a parent unfolded by hand shows all its children', () => {
    const matches = (v) => rowMatches(v, ['name'], 'weekly');
    expect(names(visibleTreeRows(rows, {}, matches))).toEqual(['weekly']);
    expect(names(visibleTreeRows(rows, { 0: true }, matches))).toEqual(['weekly', 'patch']);
  });
});

describe('a row matched by the search', () => {
  it('any of the columns, regardless of case ; a column it lacks does not match', () => {
    expect(rowMatches({ name: 'Backup', owner: 'dba' }, ['name', 'owner'], 'DBA')).toBe(true);
    expect(rowMatches({ name: 'Backup' }, ['owner'], 'b')).toBe(false);
    expect(rowMatches({ name: 'Backup', jobs: [{ name: 'x' }] }, ['jobs'], 'x')).toBe(false);
  });

  it('a row that is not an object as a whole', () => {
    expect(rowMatches('kvm-10', [], '10')).toBe(true);
    expect(rowMatches(null, ['name'], 'a')).toBe(false);
  });
});

describe("a group's box (multiple, a row that may not be selected itself)", () => {
  const rows = flattenTree(GROUPS, 'jobs');
  const levels = (allowed) => (index) => allowed.includes(rows[index].level);

  it('acts on the rows below it that may be selected, on any level', () => {
    // [1] : the jobs ; nightly's grandchildren (level 2) are not
    expect(selectableBelow(rows, levels([1]))[2]).toEqual([3, 6]);
    // [2] : the grandchildren, under their group and under their parent
    expect(selectableBelow(rows, levels([2]))[2]).toEqual([4, 5]);
    expect(selectableBelow(rows, levels([2]))[3]).toEqual([4, 5]);
    // [1, 2] : both
    expect(selectableBelow(rows, levels([1, 2]))[2]).toEqual([3, 4, 5, 6]);
    // a row without children : none
    expect(selectableBelow(rows, levels([1]))[7]).toEqual([]);
  });

  it('all, some or none of them selected', () => {
    expect(groupState([3, 6], { 3: true, 6: true })).toBe('all');
    expect(groupState([3, 6], { 3: true })).toBe('some');
    expect(groupState([3, 6], { 0: true })).toBe('none');
    expect(groupState([], {})).toBe('none');
  });
});

describe('a tree sorted', () => {
  const rows = flattenTree(GROUPS, 'jobs');

  it('each level on its own, the children under their parent', () => {
    expect(names(sortTreeRows(rows, 'name', 1))).toEqual([
      'adhoc',
      'nightly',
      'backup-db',
      'rotate-logs',
      'archive',
      'gzip',
      'weekly',
      'patch',
    ]);
    expect(names(sortTreeRows(rows, 'name', -1))).toEqual([
      'weekly',
      'patch',
      'nightly',
      'rotate-logs',
      'gzip',
      'archive',
      'backup-db',
      'adhoc',
    ]);
  });

  it('the rows shown only (folded, searched) sort the same way', () => {
    const shown = visibleTreeRows(rows, { 2: true });
    expect(names(sortTreeRows(shown, 'name', 1))).toEqual(['adhoc', 'nightly', 'backup-db', 'rotate-logs', 'weekly']);
  });

  it('no column : the order they came in ; a flat list as sortRows', () => {
    expect(sortTreeRows(rows, '', 0)).toBe(rows);
    const flat = GROUPS.map((value, index) => ({ index, value, level: 0, parentIndex: -1 }));
    expect(sortTreeRows(flat, 'name', 1)).toEqual(sortRows(flat, 'name', 1));
  });
});

describe('the table and the field', () => {
  const table = read('src/components/BsInputSelectAdvancedTable.vue');

  it('the caret folds a row without selecting it, turned and never replaced', () => {
    expect(table).toMatch(/class="af-tree-caret"[\s\S]*?@click\.stop="toggleExpand\(v\.index\)"/);
    expect(table).toMatch(/<font-awesome-icon icon="caret-right" \/>/);
    expect(table).toMatch(/\.af-tree-caret\.af-tree-open \{\s*transform: rotate\(90deg\)/);
  });

  it('a row on a level that may not be selected folds instead of being selected', () => {
    expect(table).toMatch(/if \(!isSelectable\(i\)\) \{\s*if \(fromUser\) toggleExpand\(i\);\s*return;/);
    expect(table).toMatch(/'af-tree-unselectable': !isSelectable\(v\.index\)/);
  });

  it("a group's box : with multiple, on a row that may not be selected, its click stopped there", () => {
    expect(table).toMatch(
      /v-if="hasGroupBox\(v\.index\)"[\s\S]*?@click\.stop="disabled \? null : toggleGroup\(v\.index\)"/,
    );
    expect(table).toMatch(/props\.multiple && isTree\.value && !isSelectable\(index\)/);
    // its three states shown, not replaced (the dropdown's click-outside)
    for (const st of ['all', 'some', 'none'])
      expect(table).toMatch(new RegExp(`v-show="groupState\\(v\\.index\\) === '${st}'"`));
  });

  it("the header's box acts on all the tree's rows that may be selected, folded or not", () => {
    expect(table).toMatch(
      /function checkAllTargets\(\) \{[\s\S]*?return treeRows\.value[\s\S]*?isSelectable\(row\.index\)/,
    );
    expect(table).toMatch(/for \(const index of checkAllTargets\(\)\) selected\.value\[index\] = !all;/);
  });

  it('the field passes childrenColumn and selectableLevels down to the table', () => {
    const form = read('src/components/AppForm.vue');
    expect(form).toMatch(/:childrenColumn="field\.childrenColumn \|\| ''"/);
    expect(form).toMatch(/:selectableLevels="field\.selectableLevels \|\| \[0\]"/);
    for (const f of ['BsInputForForm.vue', 'BsInputSelectAdvanced.vue', 'BsInput.vue']) {
      expect(read(`src/components/${f}`)).toMatch(/:childrenColumn="childrenColumn/);
      expect(read(`src/components/${f}`)).toMatch(/:selectableLevels="selectableLevels"/);
    }
  });
});
