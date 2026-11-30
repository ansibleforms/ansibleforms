// The rows of every Designer file explorer (lib/fileTree.js) and their folding and search
// (composables/useExplorer.js) : folders first then files, by name, at each level ; a folded
// folder hides what is under it, a search keeps the paths with it, all open.
import { describe, test, expect } from 'vitest';
import { nextTick } from 'vue';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { treeRows, treeFolders, defaultKeyOf, folderPathProblem, emptyFolders } from '@/lib/fileTree';
import { useExplorer } from '@/composables/useExplorer';

const PATHS = ['b.yaml', 'a/z.yaml', 'a.yaml', 'a/c/d.yaml', 'B/x.yaml'];
const brief = (rows) => rows.map((r) => `${'  '.repeat(r.depth)}${r.type === 'folder' ? r.name + '/' : r.name}`);

describe('the rows of an explorer', () => {
  test('each level its folders first, then its files, by name', () => {
    expect(brief(treeRows(PATHS))).toEqual([
      'a/',
      '  c/',
      '    d.yaml',
      '  z.yaml',
      'B/',
      '  x.yaml',
      'a.yaml',
      'b.yaml',
    ]);
    const [folder, , file] = treeRows(PATHS);
    expect(folder).toEqual({ type: 'folder', key: 'folder:a', name: 'a', path: 'a', depth: 0, open: true });
    expect(file).toMatchObject({ type: 'file', key: 'file:a/c/d.yaml', name: 'd.yaml', path: 'a/c/d.yaml', depth: 2 });
  });

  test('a folded folder hides what is under it, its row kept', () => {
    const rows = treeRows(PATHS, { collapsed: new Set(['folder:a']) });
    expect(brief(rows)).toEqual(['a/', 'B/', '  x.yaml', 'a.yaml', 'b.yaml']);
    expect(rows[0].open).toBe(false);
    // a file folds too (the forms of a forms file) : its row says so, nothing to hide here
    expect(treeRows(['f.yaml'], { collapsed: new Set(['file:f.yaml']) })[0].open).toBe(false);
  });

  test('a search keeps the paths with it, any case, trimmed, with their folders all open', () => {
    const rows = treeRows(PATHS, { collapsed: new Set(['folder:a', 'folder:a/c']), filter: '  D.Y ' });
    expect(brief(rows)).toEqual(['a/', '  c/', '    d.yaml']);
    expect(rows.every((r) => r.open)).toBe(true);
    expect(treeRows(PATHS, { filter: 'nothing' })).toEqual([]);
  });

  test('the keys a section folds by, its empty folders, its base file', () => {
    const keyOf = (type, path) => (type === 'file' ? `file:${path || '__base__'}` : `folder:${path}`);
    expect(treeRows(['', 'x.yaml'], { keyOf }).map((r) => [r.key, r.name])).toEqual([
      ['file:__base__', ''],
      ['file:x.yaml', 'x.yaml'],
    ]);
    // a folder made without a file yet : listed, not while searching
    expect(brief(treeRows(['x.yaml'], { folders: ['new/sub'] }))).toEqual(['new/', '  sub/', 'x.yaml']);
    expect(brief(treeRows(['x.yaml'], { folders: ['new'], filter: 'x' }))).toEqual(['x.yaml']);
    expect(defaultKeyOf('folder', 'a/b')).toBe('folder:a/b');
  });

  test('every folder of the paths, for Collapse all', () => {
    expect(treeFolders(PATHS)).toEqual(['B', 'a', 'a/c']);
    expect(treeFolders(['', undefined, 'top.yaml'])).toEqual([]);
  });
});

describe('the folding and the search of an explorer', () => {
  test('a row folded and unfolded ; Collapse all folds the keys, then unfolds every row', () => {
    const { collapsed, isCollapsed, toggle, allCollapsed, toggleAll } = useExplorer();
    toggle('folder:a');
    expect(isCollapsed('folder:a')).toBe(true);
    toggle('folder:a');
    expect(isCollapsed('folder:a')).toBe(false);
    expect(allCollapsed([])).toBe(false);
    toggle('folder:hidden');
    toggleAll(['folder:a', 'folder:b']);
    expect([...collapsed.value]).toEqual(['folder:a', 'folder:b']);
    expect(allCollapsed(['folder:a', 'folder:b'])).toBe(true);
    toggleAll(['folder:a', 'folder:b']);
    expect(collapsed.value.size).toBe(0);
  });

  test('the box focused once shown, emptied when hidden ; its X empties it, kept open', async () => {
    const { searching, filter, query, searchInput, toggleSearch, clearSearch } = useExplorer();
    let focused = 0;
    searchInput.value = { focus: () => focused++ };
    toggleSearch();
    expect(searching.value).toBe(true);
    await nextTick();
    expect(focused).toBe(1);
    filter.value = '  Web ';
    expect(query.value).toBe('web');
    clearSearch();
    expect([filter.value, searching.value, focused]).toEqual(['', true, 2]);
    filter.value = 'x';
    toggleSearch();
    expect([filter.value, searching.value]).toEqual(['', false]);
  });

  test('a search shared with another explorer, the folding its own', () => {
    const forms = useExplorer();
    const keys = useExplorer({ searchOf: forms });
    expect(keys.filter).toBe(forms.filter);
    expect(keys.toggleSearch).toBe(forms.toggleSearch);
    keys.toggle('folder:a');
    expect(forms.isCollapsed('folder:a')).toBe(false);
  });
});

describe('every Designer section on the one explorer', () => {
  const read = (f) => readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../src', f), 'utf8');

  test('the forms, the categories and constants, the files and the RTE images draw AppFileExplorer', () => {
    expect(read('pages/designer.vue').match(/<AppFileExplorer\b/g)).toHaveLength(2);
    for (const f of ['components/AppProjectFiles.vue', 'components/AppRteImages.vue']) {
      expect(read(f), f).toMatch(/<AppFileExplorer\b/);
    }
  });

  test('its look in one stylesheet, no copy left in a section', () => {
    for (const f of ['pages/designer.vue', 'components/AppProjectFiles.vue', 'components/AppRteImages.vue']) {
      expect(read(f), f).not.toMatch(/^\.(file-tree-panel|tree-node|tree-add-btn) \{/m);
    }
    expect(read('styles/fileExplorer.scss')).toMatch(/^\.file-tree-panel \{/m);
  });
});

describe('the folders made in an explorer', () => {
  test('a new folder : a relative path of folder names, never .. nor absolute, none taken', () => {
    expect(folderPathProblem('')).toBe('');
    expect(folderPathProblem('team/infra/')).toBe('');
    for (const bad of ['/etc', '../out', 'a/../b', 'a//b', '.git', 'a/.hidden', 'a b', 'a\\b']) {
      expect(folderPathProblem(bad), bad).toBe('invalid');
    }
    expect(folderPathProblem('team', ['team'])).toBe('taken');
  });
  test('kept while no file is under them', () => {
    expect(emptyFolders(['a', 'b', 'c/d'], ['a/x.yaml', 'ab/y.yaml', 'c/d/e/f.yaml'])).toEqual(['b']);
    expect(emptyFolders(['a'], [])).toEqual(['a']);
  });
});
