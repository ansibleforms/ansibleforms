/******************************************************************/
/*                                                                */
/*  The RTE images' YAML tab dialogs (AppRteImages) : a part of   */
/*  an image's draft set or added - its python, its ansible-core, */
/*  a collection, packages, its registry, its signing key. And    */
/*  the file of the images open, as its YAML tab edits it whole : */
/*  its runner_rte: list read, an image written back into its     */
/*  entry, the rest of the file as it is.                         */
/*                                                                */
/******************************************************************/

import YAML from 'yaml';

// a collection's name : namespace.name
export const COLLECTION_NAME = /^[a-z0-9_]+\.[a-z0-9_]+$/i;

// ===========================================================================
// THE LISTS KEPT AS TEXT
// ===========================================================================

/**
 * Lines added to a list kept as text (the packages), each once, the ones it has kept in place.
 *
 * Args:
 *   text (string): the list, one per line.
 *   added (string): the ones to add.
 *   split (RegExp): what splits the added ones (lines ; for OS packages, spaces and commas too).
 *
 * Returns:
 *   string: the list with them, one per line.
 */
export function withLines(text, added, split) {
  const have = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (const l of String(added || '')
    .split(split)
    .map((x) => x.trim())
    .filter(Boolean))
    if (!have.includes(l)) have.push(l);
  return have.join('\n');
}

// ===========================================================================
// A DIALOG APPLIED
// ===========================================================================

/**
 * Applies a YAML tab dialog to an image's draft (changed in place).
 *
 * Args:
 *   draft (object): the draft (AppRteImages draftOf).
 *   key (string): the dialog (rteArch, rtePython, rteCore, rteCollection, rtePythonPackages, rteOsPackages,
 *     rteRegistry, rteSigning).
 *   v (object): what it holds ({ arch, python, core, name, version, packages, path, registry (a
 *     Registry's name), signing }).
 *   fit (object): { fits(version, python) : whether an ansible-core runs on a python,
 *     newestFor(python) : the newest release that does }.
 *
 * Returns:
 *   string: '' once applied ; 'collectionName' when the collection is no namespace.name.
 */
export function applyRteInsert(draft, key, v, fit) {
  switch (key) {
    case 'rteArch':
      draft.arch = v.arch;
      break;
    case 'rtePython':
      // python leads : an ansible-core that does not run on it takes the newest that does
      draft.python = v.python;
      if (!draft.ansible_core || !fit.fits(draft.ansible_core, v.python)) draft.ansible_core = fit.newestFor(v.python);
      break;
    case 'rteCore':
      draft.ansible_core = v.core;
      break;
    case 'rteCollection': {
      const name = String(v.name || '').trim();
      if (!COLLECTION_NAME.test(name)) return 'collectionName';
      const version = String(v.version || '').trim();
      // one already there takes the version given
      const have = draft.collections.find((c) => c.name.trim() === name);
      if (have) have.version = version;
      else draft.collections.push({ name, version });
      break;
    }
    case 'rtePythonPackages':
      draft.python_packages = withLines(draft.python_packages, v.packages, /\r?\n/);
      break;
    case 'rteOsPackages':
      draft.os_packages = withLines(draft.os_packages, v.packages, /[\s,]+/);
      break;
    case 'rteRegistry':
      // the Registry by its name (Connections > Registries)
      draft.registry_name = v.registry || '';
      draft.registry_path = String(v.path || '').trim();
      break;
    case 'rteSigning':
      // none : not signed
      draft.sign = !!v.signing;
      draft.sign_credential = v.signing || '';
      break;
  }
  return '';
}

// ===========================================================================
// THE FILE OPEN : ITS runner_rte: LIST
// ===========================================================================

// the top key a file gives its images by
export const RTE_KEY = 'runner_rte';

/**
 * The runner_rte: list of a file's text, parsed.
 *
 * Args:
 *   text (string): the file's text.
 *
 * Returns:
 *   object: { list (the entries, plain), doc (the document) } ; { error } when the text does not
 *     read (the parser's first line), { notList: true } when it gives no runner_rte: list.
 */
export function rteListIn(text) {
  const doc = YAML.parseDocument(String(text ?? ''));
  if (doc.errors.length) return { error: doc.errors[0].message.split('\n')[0] };
  const value = doc.toJS();
  const list = value && typeof value === 'object' && !Array.isArray(value) ? value[RTE_KEY] : undefined;
  if (!Array.isArray(list)) return { notList: true };
  return { list, doc };
}

/**
 * The line an entry of a file's runner_rte: list starts on : the YAML tab's cursor put there.
 *
 * Args:
 *   text (string): the file's text.
 *   index (number): the entry's place in the list.
 *
 * Returns:
 *   number: its line (from 1) ; 0 when it is not found.
 */
export function rteEntryLine(text, index) {
  const read = rteListIn(text);
  if (!read.doc) return 0;
  const offset = read.doc.get(RTE_KEY, true)?.items?.[index]?.range?.[0];
  return typeof offset === 'number' ? String(text).slice(0, offset).split('\n').length : 0;
}

/**
 * A file's text with an image written back into its entry : only the fields that changed since it
 * was read, each set in its place, one gone taken out ; the entry's other fields, their comments
 * and the rest of the file as they are.
 *
 * Args:
 *   text (string): the file's text.
 *   index (number): the entry's place in the runner_rte: list.
 *   before (object): the image as it was read (its definition, as the editor gives it).
 *   now (object): the image now.
 *
 * Returns:
 *   string|null: the new text ; null when the text does not read or has no such entry.
 */
export function withImageFields(text, index, before, now) {
  const doc = YAML.parseDocument(String(text ?? ''));
  if (doc.errors.length) return null;
  const item = doc.get(RTE_KEY, true)?.items?.[index];
  if (!YAML.isMap(item)) return null;
  let changed = false;
  for (const key of new Set([...Object.keys(before || {}), ...Object.keys(now || {})])) {
    if (JSON.stringify(before?.[key]) === JSON.stringify(now?.[key])) continue;
    changed = true;
    if (now?.[key] === undefined) item.delete(key);
    else item.set(key, doc.createNode(now[key]));
  }
  // nothing changed : the text as it is ; no line folded : a long value stays on its line
  return changed ? doc.toString({ lineWidth: 0 }) : String(text);
}
