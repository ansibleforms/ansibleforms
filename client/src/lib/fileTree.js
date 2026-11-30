/******************************************************************/
/*                                                                */
/*  The rows of a Designer file explorer (the forms, the          */
/*  categories and the constants, the playbooks, vars files and   */
/*  inventories, the RTE images) : the paths of its files laid    */
/*  out as a tree, flat, one row a folder or a file, each with    */
/*  its depth. Every explorer lists them the same way : at each   */
/*  level the folders first, then the files, each by name ; a     */
/*  folded folder hides what is under it, and a search keeps the  */
/*  files whose path has it, with their folders, all open.        */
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

// ─── the folders ──────────────────────────────────────────────────────────────

/**
 * Every folder the files are in, each folder of a path as well ('a/b/c.yaml' : 'a' and 'a/b'),
 * sorted : the folders Collapse all folds.
 *
 * Args:
 *   paths (string[]): the files' paths.
 *
 * Returns:
 *   string[]: the folders' paths, each once.
 */
export function treeFolders(paths) {
  const set = new Set();
  for (const p of paths || []) {
    const parts = String(p || '').split('/');
    // each folder on the way, the file's own name left out
    for (let i = 1; i < parts.length; i++) set.add(parts.slice(0, i).join('/'));
  }
  return [...set].sort();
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
 *   }.
 *
 * Returns:
 *   object[]: [{ type ('folder' or 'file'), key, name, path, depth, open }], open telling a
 *     folder's content is shown (unfolded, or searched) ; for a file, whether it is unfolded.
 */
export function treeRows(paths, { collapsed = new Set(), filter = '', keyOf = defaultKeyOf, folders = [] } = {}) {
  const needle = String(filter || '')
    .trim()
    .toLowerCase();

  // Step 1: the tree, one node a folder, its files by name (the search applied first)
  const root = { folders: new Map(), files: new Set() };
  const folderAt = (parts) => {
    let node = root;
    for (const part of parts) {
      if (!node.folders.has(part)) node.folders.set(part, { folders: new Map(), files: new Set() });
      node = node.folders.get(part);
    }
    return node;
  };
  for (const raw of paths || []) {
    const path = String(raw ?? '');
    if (needle && !path.toLowerCase().includes(needle)) continue;
    const parts = path.split('/');
    folderAt(parts.slice(0, -1)).files.add(path);
  }
  if (!needle) for (const folder of folders || []) if (folder) folderAt(String(folder).split('/'));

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
  walk(root, '', 0);
  return rows;
}

// ─── the folders made in an explorer ──────────────────────────────────────────
// a New folder of an explorer is the explorer's own until a file is made in it (it is listed by
// treeRows' folders) : the path asked is checked as it is typed, and the folders that got a file
// are let go of

// a folder's name, one part of a folder's path : no dot first (no hidden folder, no '.' nor
// '..'), no slash, backslash nor space (the server's own check, lib/rteImages.js FOLDER_PART)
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
