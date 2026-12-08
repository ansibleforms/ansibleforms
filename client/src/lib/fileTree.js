/******************************************************************/
/*                                                                */
/*  The rows of a Designer file explorer (the forms, the          */
/*  categories and the constants, the playbooks, vars files and   */
/*  inventories, the EE images) : the paths of its files laid    */
/*  out as a tree, flat, one row a folder or a file, each with    */
/*  its depth. Every explorer lists them the same way : at each   */
/*  level the folders first, then the files, each by name ; a     */
/*  folded folder hides what is under it, and a search keeps the  */
/*  files whose path has it, with their folders, all open.        */
/*                                                                */
/*  One folder row stands at the top of them all : the section's  */
/*  own folder (explorerRoot), its files and folders under it,    */
/*  each relative to it - the deepest folder every file of a      */
/*  repository shares (its name, or the repository's when the     */
/*  files sit at its root), or a local folder's own name.         */
/*                                                                */
/*  What a section lists under a file (the forms of a forms file, */
/*  the images of an RTE file) is its own : it adds those rows    */
/*  itself (components/AppFileExplorer.vue, its row slot).        */
/*                                                                */
/******************************************************************/

// ─── keys ─────────────────────────────────────────────────────────────────────

/**
 * The key a row is folded by, by default : its type and its path ('folder:a/b', 'file:a/b.yaml').
 *
 * Args:
 *   type (string): 'folder' or 'file'.
 *   path (string): the folder's or the file's path.
 *
 * Returns:
 *   string: the key.
 */
export const defaultKeyOf = (type, path) => `${type}:${path}`;

/**
 * The key of the root row (treeRows' root) : its own kind, never a folder's of the same path (the
 * root may stand for the folder 'forms', whose key a Collapse all lists).
 *
 * Args:
 *   path (string): the folder of the listed paths the root stands for ('' : their top).
 *
 * Returns:
 *   string: the key.
 */
export const rootKeyOf = (path) => `root:${path || ''}`;

// ─── the folders ──────────────────────────────────────────────────────────────

/**
 * Every folder the files are in, each folder of a path as well ('a/b/c.yaml' : 'a' and 'a/b'),
 * sorted : the folders Collapse all folds.
 *
 * Args:
 *   paths (string[]): the files' paths.
 *   under (string, optional): the root's folder (explorerRoot's path) : only the folders below
 *     it, the ones its rows show ('' : every one).
 *
 * Returns:
 *   string[]: the folders' paths, each once.
 */
export function treeFolders(paths, under = '') {
  const set = new Set();
  for (const p of paths || []) {
    const parts = String(p || '').split('/');
    // each folder on the way, the file's own name left out
    for (let i = 1; i < parts.length; i++) set.add(parts.slice(0, i).join('/'));
  }
  const below = under ? [...set].filter((d) => d.startsWith(`${under}/`)) : [...set];
  return below.sort();
}

// ─── the root ─────────────────────────────────────────────────────────────────

/**
 * The deepest folder every path is in : 'forms' for 'forms/a.yaml' and 'forms/b/c.yaml', '' as
 * soon as one sits at the top. A section's base entry (an empty path) is left out, as it is no
 * file of the folder ; a folder made without a file yet counts as one of its paths.
 *
 * Args:
 *   paths (string[]): the paths ('a/b.yaml').
 *   folders (string[], optional): folders without a file yet ('a/b').
 *
 * Returns:
 *   string: the folder ('' : none shared, or no path).
 */
export function commonFolder(paths, folders = []) {
  // Step 1: the folders each path is in (a folder made : itself)
  const parents = [
    ...(paths || [])
      .map((p) => String(p ?? ''))
      .filter(Boolean)
      .map((p) => p.split('/').slice(0, -1)),
    ...(folders || [])
      .map((d) => String(d ?? ''))
      .filter(Boolean)
      .map((d) => d.split('/')),
  ];
  if (!parents.length) return '';

  // Step 2: the parts they all start with
  const shared = [...parents[0]];
  for (const parts of parents.slice(1)) {
    let i = 0;
    while (i < shared.length && i < parts.length && shared[i] === parts[i]) i++;
    shared.length = i;
  }
  return shared.join('/');
}

/**
 * The last name of a path, a local folder's ('/app/persistent/forms' : 'forms'), with '/' or '\\'.
 *
 * Args:
 *   path (string): the path.
 *
 * Returns:
 *   string: its name ('' for none).
 */
const lastName = (path) =>
  String(path || '')
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .at(-1) || '';

/**
 * The root row of a section's explorer : the folder its files are in, in reality. In a repository
 * the deepest folder every file shares (named by its own name, its path in the repository in the
 * tooltip), or the repository itself when they sit at its root ; for local content (no
 * repository), the local folder's own name, its absolute path in the tooltip, its rows as listed.
 *
 * A section whose paths start with a repository's name (the workflows' or the playbooks' other
 * repositories, the inventories) gives a root per prefix : a common folder starting with one of
 * them is in that repository, else in the section's own folder (prefix '').
 *
 * Args:
 *   paths (string[]): the listed paths.
 *   opts (object, optional): {
 *     roots (object[]): [{ prefix ('' : the section's own folder, else the name the paths of a
 *       repository start with), repository (its name ; null : a local folder), folder (where
 *       the listed paths are in the repository : 'playbooks', '' for its root), path (the local
 *       folder's absolute path) }],
 *     folders (string[]): folders made without a file yet, counted as paths,
 *     descend (boolean): false keeps the root at the top of the listed paths (the inventories :
 *       each folder at the top is an inventory, never the root) ; true by default,
 *     localName (string): the name of the local root, whose files are in the database ('Local'),
 *   }.
 *
 * Returns:
 *   object: { name, title (the full path), path (the folder of the listed paths the root stands
 *     for, its rows relative to it ; '' : their top) }.
 */
export function explorerRoot(paths, { roots = [], folders = [], descend = true, localName = 'Local' } = {}) {
  const own = roots.find((r) => !r.prefix) || roots[0] || { prefix: '', repository: null, folder: '', path: '' };
  const common = descend ? commonFolder(paths, folders) : '';
  const first = common.split('/')[0];
  // the paths all in one repository listed under its name : that repository's folder
  const prefixed = first ? roots.find((r) => r.prefix && r.prefix === first) : null;
  const base = prefixed || own;
  const join = (...parts) => parts.filter(Boolean).join('/');

  // Step 1: local content : in the database (no folder, its path /@content/local/<kind>), named
  // by the label given ; a local folder of before by its own name
  if (!base.repository) {
    if (!base.path || String(base.path).startsWith('/@content/')) return { name: localName, title: localName, path: '' };
    const name = lastName(base.path);
    return { name, title: String(base.path || name), path: '' };
  }

  // Step 2: a repository : the folder shared, in the repository ; its own name at its root
  const inner = prefixed ? common.split('/').slice(1).join('/') : common;
  const inRepository = join(base.folder, inner);
  return {
    name: inRepository ? lastName(inRepository) : base.repository,
    title: join(base.repository, inRepository),
    path: common,
  };
}

// ─── where a new item goes ────────────────────────────────────────────────────

// the folder each section's content goes in, in a repository holding none of it yet
export const SECTION_FOLDERS = Object.freeze({
  forms: 'forms',
  categories: 'categories',
  constants: 'constants',
  playbooks: 'playbooks',
  vars: 'vars',
  inventories: 'inventories',
  workflows: 'workflows',
  rte: 'rte',
});

/**
 * The folder a section's new item goes in by default (a New file's path, the folder of a new
 * execution environment). A section with files : the root's folder (explorerRoot), where the others
 * are. None yet in its repository : the section's own folder there (SECTION_FOLDERS, forms/), unless
 * the repository folder the section reads is that one already (a forms repository's forms
 * subfolder). Local content : its local folder itself (''). Existing files never move.
 *
 * Args:
 *   paths (string[]): the listed paths.
 *   opts (object): explorerRoot's { roots, folders, descend }, and convention (string : the
 *     section's folder, SECTION_FOLDERS).
 *
 * Returns:
 *   string: the folder, as the listed paths name it ('' : their top).
 */
export function newItemFolder(paths, { roots = [], folders = [], descend = true, convention = '' } = {}) {
  // Step 1: files there already : beside them, in the root's folder
  const listed = (paths || []).filter((p) => String(p ?? ''));
  if (listed.length || (folders || []).length) return explorerRoot(paths, { roots, folders, descend }).path;

  // Step 2: none : the repository it goes to (the section's own, else the one listed under its
  // name), its conventional folder
  const own = roots.find((r) => !r.prefix);
  const target = own?.repository ? own : roots.find((r) => r.prefix && r.repository);
  if (!target?.repository || !convention) return '';
  if (
    String(target.folder || '')
      .split('/')
      .at(-1) === convention
  )
    return target.prefix || '';
  return [target.prefix, convention].filter(Boolean).join('/');
}

// ─── the rows ─────────────────────────────────────────────────────────────────

/**
 * The explorer's rows : its folders and its files, flat, a folder before what is under it.
 *
 * Args:
 *   paths (string[]): the files' paths ('a/b.yaml' ; '' for a section's base file, listed at
 *     the top with an empty name).
 *   opts (object, optional): {
 *     collapsed (Set<string>): the keys of the rows folded,
 *     filter (string): the search ; trimmed, any case. Not empty, it keeps the files whose path
 *       has it and the folders on their way, folded or not,
 *     keyOf (function): (type, path) => a row's key (defaultKeyOf by default),
 *     folders (string[]): folders made without a file yet, listed empty (not while searching),
 *     root (object): the root row (explorerRoot) : { name, title, path } ; one folder row at the
 *       top, every other row under it, relative to its path (the folders up to it not shown,
 *       the base entry first in it). Folded (its key rootKeyOf), it hides them all ; a search
 *       keeps it open. None : the rows from the top, as listed,
 *   }.
 *
 * Returns:
 *   object[]: [{ type ('folder' or 'file'), key, name, path, depth, open }], open telling a
 *     folder's content is shown (unfolded, or searched) ; for a file, whether it is unfolded.
 *     The root row also has root: true and its title.
 */
export function treeRows(
  paths,
  { collapsed = new Set(), filter = '', keyOf = defaultKeyOf, folders = [], root = null } = {},
) {
  const needle = String(filter || '')
    .trim()
    .toLowerCase();

  // Step 1: the tree, one node a folder, its files by name (the search applied first)
  const tree = { folders: new Map(), files: new Set() };
  const folderAt = (parts) => {
    let node = tree;
    for (const part of parts) {
      if (!node.folders.has(part)) node.folders.set(part, { folders: new Map(), files: new Set() });
      node = node.folders.get(part);
    }
    return node;
  };
  // a path inside the root's folder : its parts below it (a path outside it, the base entry, in
  // the root itself)
  const top = root?.path ? String(root.path) : '';
  const below = (path) => (top && path.startsWith(`${top}/`) ? path.slice(top.length + 1) : top ? '' : path);
  for (const raw of paths || []) {
    const path = String(raw ?? '');
    if (needle && !path.toLowerCase().includes(needle)) continue;
    const parts = below(path).split('/');
    folderAt(parts.slice(0, -1)).files.add(path);
  }
  if (!needle)
    for (const folder of folders || []) if (below(String(folder || ''))) folderAt(below(String(folder)).split('/'));

  // Step 2: flat, each level its folders first then its files, by name
  const rows = [];
  const walk = (node, prefix, depth) => {
    for (const name of [...node.folders.keys()].sort((a, b) => a.localeCompare(b))) {
      const path = prefix ? `${prefix}/${name}` : name;
      const key = keyOf('folder', path);
      const open = !!needle || !collapsed.has(key);
      rows.push({ type: 'folder', key, name, path, depth, open });
      if (open) walk(node.folders.get(name), path, depth + 1);
    }
    const files = [...node.files].map((path) => ({ path, name: path.split('/').at(-1) }));
    for (const { path, name } of files.sort((a, b) => a.name.localeCompare(b.name))) {
      const key = keyOf('file', path);
      rows.push({ type: 'file', key, name, path, depth, open: !!needle || !collapsed.has(key) });
    }
  };
  if (!root) {
    walk(tree, '', 0);
    return rows;
  }

  // Step 3: the root row, everything under it
  const key = rootKeyOf(top);
  const open = !!needle || !collapsed.has(key);
  rows.push({ type: 'folder', key, name: root.name, title: root.title, path: top, depth: 0, open, root: true });
  if (open) walk(tree, top, 1);
  return rows;
}

// ─── the folders made in an explorer ──────────────────────────────────────────
// a New folder of an explorer is the explorer's own until a file is made in it (it is listed by
// treeRows' folders) : the path asked is checked as it is typed, and the folders that got a file
// are let go of

// a folder's name, one part of a folder's path : no dot first (no hidden folder, no '.' nor
// '..'), no slash, backslash nor space (the server's own check, lib/eeImages.js FOLDER_PART)
const FOLDER_PART = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;

/**
 * Why the path of a new folder is refused, as it is typed : a path relative to the section's (or
 * the repository's) root, its parts folder names, never '..', and no folder there has it already.
 *
 * Args:
 *   path (string): the path typed (a slash at its end is fine).
 *   existing (string[], optional): the folders there are.
 *
 * Returns:
 *   string: '' when it is fine (or empty), else the reason : invalid or taken.
 */
export function folderPathProblem(path, existing = []) {
  const p = String(path || '')
    .trim()
    .replace(/\/+$/, '');
  if (!p) return '';
  if (p.startsWith('/') || !p.split('/').every((part) => FOLDER_PART.test(part))) return 'invalid';
  if ((existing || []).includes(p)) return 'taken';
  return '';
}

/**
 * The folders made in an explorer that still have no file under them : the ones it keeps listing.
 *
 * Args:
 *   folders (string[]): the folders made.
 *   paths (string[]): the files' paths.
 *
 * Returns:
 *   string[]: the folders without a file, in their order.
 */
export function emptyFolders(folders, paths) {
  const files = paths || [];
  return (folders || []).filter((d) => !files.some((p) => String(p).startsWith(`${d}/`)));
}
