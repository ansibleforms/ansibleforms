// The rows of every Designer file explorer (lib/fileTree.js) and their folding and search
// (composables/useExplorer.js) : folders first then files, by name, at each level ; a folded
// folder hides what is under it, a search keeps the paths with it, all open.
import { describe, test, expect } from 'vitest';
import { nextTick } from 'vue';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  treeRows,
  treeFolders,
  defaultKeyOf,
  folderPathProblem,
  emptyFolders,
  commonFolder,
  explorerRoot,
  rootKeyOf,
  newItemFolder,
  SECTION_FOLDERS,
} from '@/lib/fileTree';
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

  test('the forms, the categories and constants, the files and the EE images draw AppFileExplorer', () => {
    // the forms' (AppFormsSection), and the one the categories and the constants share (AppKeySection)
    for (const f of ['components/AppFormsSection.vue', 'components/AppKeySection.vue']) {
      expect(read(f).match(/<AppFileExplorer\b/g), f).toHaveLength(1);
    }
    expect(read('pages/designer.vue')).not.toMatch(/<AppFileExplorer\b/);
    for (const f of ['components/AppProjectFiles.vue', 'components/AppEeImages.vue']) {
      expect(read(f), f).toMatch(/<AppFileExplorer\b/);
    }
  });

  test('its look in one stylesheet, no copy left in a section', () => {
    for (const f of [
      'pages/designer.vue',
      'components/AppFormsSection.vue',
      'components/AppKeySection.vue',
      'components/AppProjectFiles.vue',
      'components/AppEeImages.vue',
    ]) {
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

describe("the root row : the section's own folder", () => {
  test('the deepest folder every file shares, the base entry and folders made counted', () => {
    expect(commonFolder(['forms/a.yaml', 'forms/b/c.yaml'])).toBe('forms');
    expect(commonFolder(['forms/b/a.yaml', 'forms/b/c/d.yaml'])).toBe('forms/b');
    expect(commonFolder(['forms/a.yaml', 'top.yaml'])).toBe('');
    expect(commonFolder(['', 'forms/a.yaml'])).toBe('forms');
    expect(commonFolder(['forms/a.yaml'], ['other'])).toBe('');
    expect(commonFolder(['forms/a.yaml'], ['forms/new'])).toBe('forms');
    expect(commonFolder([])).toBe('');
  });

  test('a repository : the folder shared by its name, the repository at its root', () => {
    const roots = [{ prefix: '', repository: 'infra', folder: '' }];
    expect(explorerRoot(['forms/a.yaml', 'forms/b/c.yaml'], { roots })).toEqual({
      name: 'forms',
      title: 'infra/forms',
      path: 'forms',
    });
    expect(explorerRoot(['a.yaml', 'forms/b.yaml'], { roots })).toEqual({ name: 'infra', title: 'infra', path: '' });
    // the listed paths inside a folder of the repository (the playbooks folder)
    const inFolder = [{ prefix: '', repository: 'infra', folder: 'playbooks' }];
    expect(explorerRoot(['site.yaml'], { roots: inFolder })).toEqual({
      name: 'playbooks',
      title: 'infra/playbooks',
      path: '',
    });
    expect(explorerRoot(['web/site.yaml'], { roots: inFolder })).toMatchObject({ name: 'web', path: 'web' });
  });

  test("local content : the local folder's own name, its rows as listed", () => {
    const roots = [{ prefix: '', repository: null, folder: '', path: '/app/persistent/playbooks/' }];
    expect(explorerRoot(['team/a.yaml'], { roots })).toEqual({
      name: 'playbooks',
      title: '/app/persistent/playbooks/',
      path: '',
    });
    expect(explorerRoot([], { roots: [{ repository: null, path: 'C:\\af\\forms' }] }).name).toBe('forms');
  });

  test('local content of the database : named by the label given, Local by default', () => {
    const roots = [{ prefix: '', repository: null, folder: '', path: '/@content/local/categories' }];
    expect(explorerRoot(['a.yaml'], { roots })).toEqual({ name: 'Local', title: 'Local', path: '' });
    expect(explorerRoot(['a.yaml'], { roots, localName: 'Lokal' })).toEqual({ name: 'Lokal', title: 'Lokal', path: '' });
    // no path at all (the vars files, the inventories, the workflows)
    expect(explorerRoot([], { roots: [{ prefix: '', repository: null, folder: '', path: '' }] }).name).toBe('Local');
  });

  test("paths under a repository's name : that repository's folder, else the own one", () => {
    const roots = [
      { prefix: '', repository: null, folder: '', path: '/app/persistent/workflows' },
      { prefix: 'wf', repository: 'wf', folder: '' },
    ];
    expect(explorerRoot(['wf/workflows/a.yaml', 'wf/workflows/b.yaml'], { roots })).toEqual({
      name: 'workflows',
      title: 'wf/workflows',
      path: 'wf/workflows',
    });
    expect(explorerRoot(['wf/a.yaml'], { roots })).toEqual({ name: 'wf', title: 'wf', path: 'wf' });
    expect(explorerRoot(['wf/a.yaml', 'local.yaml'], { roots })).toMatchObject({ name: 'workflows', path: '' });
    // the inventories : the root kept at the top, each folder there an inventory
    expect(explorerRoot(['wf/inventory.yaml'], { roots, descend: false })).toMatchObject({
      name: 'workflows',
      path: '',
    });
  });

  test('one folder row on top, every row under it relative to it', () => {
    const root = { name: 'forms', title: 'infra/forms', path: 'forms' };
    const rows = treeRows(['forms/b.yaml', 'forms/a/c.yaml', ''], { root });
    expect(brief(rows)).toEqual(['forms/', '  a/', '    c.yaml', '  ', '  b.yaml']);
    expect(rows[0]).toEqual({
      type: 'folder',
      key: rootKeyOf('forms'),
      name: 'forms',
      title: 'infra/forms',
      path: 'forms',
      depth: 0,
      open: true,
      root: true,
    });
    // its rows keep their whole path, the root's folder not repeated in their names
    expect(rows[1]).toMatchObject({ key: 'folder:forms/a', name: 'a', path: 'forms/a', depth: 1 });
    expect(rows[2]).toMatchObject({ path: 'forms/a/c.yaml', depth: 2 });
  });

  test('folding the root folds all ; a search keeps it open ; Collapse all leaves it out', () => {
    const root = { name: 'forms', title: '', path: 'forms' };
    const paths = ['forms/a/c.yaml', 'forms/b.yaml'];
    expect(brief(treeRows(paths, { root, collapsed: new Set([rootKeyOf('forms')]) }))).toEqual(['forms/']);
    expect(brief(treeRows(paths, { root, collapsed: new Set([rootKeyOf('forms')]), filter: 'c.y' }))).toEqual([
      'forms/',
      '  a/',
      '    c.yaml',
    ]);
    expect(treeFolders(['forms/a/c.yaml', 'forms/b.yaml'], 'forms')).toEqual(['forms/a']);
    // a root at the top of the paths, folders made listed under it
    expect(brief(treeRows(['x.yaml'], { root: { name: 'infra', path: '' }, folders: ['new'] }))).toEqual([
      'infra/',
      '  new/',
      '  x.yaml',
    ]);
  });
});

describe("where a section's new item goes", () => {
  const repo = [{ prefix: '', repository: 'infra', folder: '' }];
  test('beside the files there, in the root folder', () => {
    expect(newItemFolder(['forms/a.yaml'], { roots: repo, convention: 'forms' })).toBe('forms');
    expect(newItemFolder(['a.yaml', 'b/c.yaml'], { roots: repo, convention: 'forms' })).toBe('');
  });
  test("the first one of a repository in the section's own folder", () => {
    expect(newItemFolder([], { roots: repo, convention: SECTION_FOLDERS.playbooks })).toBe('playbooks');
    // the base entry is no file of the section
    expect(newItemFolder([''], { roots: repo, convention: SECTION_FOLDERS.categories })).toBe('categories');
    // the repository's folder read is that one already (a forms subfolder)
    const sub = [{ prefix: '', repository: 'infra', folder: 'forms' }];
    expect(newItemFolder([], { roots: sub, convention: 'forms' })).toBe('');
    // a repository listed under its name (the workflows')
    const wf = [
      { prefix: '', repository: null, path: '/app/workflows' },
      { prefix: 'wf', repository: 'wf', folder: '' },
    ];
    expect(newItemFolder([], { roots: wf, convention: 'workflows' })).toBe('wf/workflows');
  });
  test('local content in its local folder, no folder added', () => {
    const local = [{ prefix: '', repository: null, path: '/app/persistent/playbooks' }];
    expect(newItemFolder([], { roots: local, convention: 'playbooks' })).toBe('');
    expect(newItemFolder(['team/a.yaml'], { roots: local, convention: 'playbooks' })).toBe('');
  });
});
