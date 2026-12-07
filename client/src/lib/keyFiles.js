/******************************************************************/
/*                                                                */
/*  The categories and the constants over the files of their      */
/*  repository, as the designer edits them : one text a file,     */
/*  the file as it is on disk (its top key controller_<key>:,     */
/*  every entry, its comments), joined into the section's whole   */
/*  text for everything else (the menu preview, the warnings).    */
/*  Each file is saved whole (PUT /api/v2/config/keyfiles/file) ; */
/*  the base configuration's text ('' : no file of their own yet) */
/*  is the value alone, saved with the configuration, the file    */
/*  of each entry sent with it (homes).                           */
/*                                                                */
/******************************************************************/
import YAML from 'yaml';
import { newYamlText } from '@/lib/newYamlText';

// the two sections and their key : the categories a list (named by name), the constants a map
export const KEY_SECTIONS = Object.freeze({ Categories: 'categories', Constants: 'constants' });
export const isList = (key) => key === 'categories';

/**
 * A key's entries by name, from its value.
 *
 * Args:
 *   value (any): the parsed value (a list of categories, a map of constants).
 *   key (string): categories or constants.
 *
 * Returns:
 *   Array<[string, any]>: [name, entry] in their order ; none for a value of another shape.
 */
export function entriesOf(value, key) {
  if (isList(key)) return Array.isArray(value) ? value.map((e) => [String(e?.name ?? ''), e]) : [];
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : [];
}

/**
 * The top key a file gives a section's entries by.
 *
 * Args:
 *   key (string): categories or constants.
 *
 * Returns:
 *   string: controller_categories or controller_constants.
 */
export const fileKeyOf = (key) => `controller_${key}`;

/**
 * Whether a section's text is a file's, whole (its top key) : every file but '', the base
 * configuration's text, which is the value alone.
 *
 * Args:
 *   file (string|boolean): the file ('' : the base configuration's ; true : a file's).
 *
 * Returns:
 *   boolean: true for a file's text.
 */
export const isFileText = (file) => !!file;

/**
 * A text's parsed value, or the reason it is not read.
 *
 * Args:
 *   text (string): the text.
 *
 * Returns:
 *   object: { value } ; { error } when it is not valid YAML.
 */
function parsed(text) {
  try {
    const doc = YAML.parseDocument(String(text ?? ''));
    if (doc.errors.length) return { error: doc.errors[0].message };
    return { value: doc.toJS() };
  } catch (e) {
    return { error: e.message };
  }
}

/**
 * A section's value in a text : a file's under its top key, the base configuration's the text's
 * own.
 *
 * Args:
 *   text (string): the text.
 *   key (string): categories or constants.
 *   file (string): the file ('' : the base configuration's text, the value alone).
 *
 * Returns:
 *   object: { value } ; { error } when it is not valid YAML, or a file's text is not a map.
 */
export function valueIn(text, key, file = '') {
  const read = parsed(text);
  if (read.error || !isFileText(file)) return read;
  const doc = read.value;
  if (doc === null || doc === undefined) return { value: undefined };
  if (typeof doc !== 'object' || Array.isArray(doc)) return { error: `not a map of ${fileKeyOf(key)}` };
  return { value: doc[fileKeyOf(key)] };
}

/**
 * The text of some entries, as the section writes them.
 *
 * Args:
 *   entries (Array<[string, any]>): [name, entry].
 *   key (string): categories or constants.
 *   file (string|boolean): the file ('' : the base configuration's text, the value alone ; true :
 *     a file's, whatever its name).
 *
 * Returns:
 *   string: the YAML text ; '' for none. A file's starts with the document start marker (---) :
 *     it is a new file's, or one written anew.
 */
export function textOf(entries, key, file = '') {
  if (!entries.length) return '';
  const value = isList(key) ? entries.map(([, e]) => e) : Object.fromEntries(entries);
  if (!isFileText(file)) return YAML.stringify(value);
  return newYamlText(YAML.stringify({ [fileKeyOf(key)]: value }));
}

/**
 * A node's value, as JSON : two entries holding the same read the same.
 *
 * Args:
 *   node (any): the node (or a plain value).
 *
 * Returns:
 *   string: its JSON.
 */
const jsonOf = (node) => JSON.stringify(YAML.isNode(node) ? node.toJSON() : node);

/**
 * Whether a list's items are the very nodes they were, in the same order.
 *
 * Args:
 *   was (any[]): the items before.
 *   now (any[]): the items after.
 *
 * Returns:
 *   boolean: true when nothing changed.
 */
const sameItems = (was, now) => was.length === now.length && was.every((item, i) => item === now[i]);

/**
 * A file's text with its entries set, its own kept : an entry as it is in the file keeps its node
 * (its comments, its quoting), one changed or new is written from its value, one gone is taken out.
 * The rest of the file (its first lines, the comments around the key) stays as it is.
 *
 * Args:
 *   text (string): the file's text, whole.
 *   key (string): categories or constants.
 *   entries (Array<[string, any]>): [name, entry], in their order.
 *
 * Returns:
 *   string|null: the new text ; null when the text is not read.
 */
export function withEntries(text, key, entries) {
  const fileKey = fileKeyOf(key);
  const doc = YAML.parseDocument(String(text ?? ''));
  if (doc.errors.length) return null;
  // an empty file : its key and its entries, as a new file writes them
  if (doc.contents === null || doc.contents === undefined) return textOf(entries, key, true);
  if (!YAML.isMap(doc.contents)) return null;
  const node = doc.get(fileKey, true);
  if (isList(key)) {
    const before = new Map();
    for (const item of YAML.isSeq(node) ? node.items : []) {
      const name = YAML.isMap(item) ? String(item.get('name') ?? '') : '';
      if (!before.has(name)) before.set(name, item);
    }
    const items = entries.map(([name, entry]) => {
      const old = before.get(name);
      return old !== undefined && jsonOf(old) === jsonOf(entry) ? old : doc.createNode(entry);
    });
    // every entry as it was : the text as it is
    if (YAML.isSeq(node) && sameItems(node.items, items)) return text;
    if (YAML.isSeq(node)) {
      node.items = items;
      node.flow = false;
    } else {
      const seq = doc.createNode([]);
      seq.items = items;
      doc.set(fileKey, seq);
    }
  } else {
    const before = new Map();
    for (const pair of YAML.isMap(node) ? node.items : []) {
      const name = String(YAML.isScalar(pair.key) ? pair.key.value : pair.key);
      if (!before.has(name)) before.set(name, pair);
    }
    const items = entries.map(([name, entry]) => {
      const old = before.get(name);
      return old !== undefined && jsonOf(old.value) === jsonOf(entry) ? old : doc.createPair(name, entry);
    });
    if (YAML.isMap(node) && sameItems(node.items, items)) return text;
    if (YAML.isMap(node)) {
      node.items = items;
      node.flow = false;
    } else {
      const map = doc.createNode({});
      map.items = items;
      doc.set(fileKey, map);
    }
  }
  // no line folded : a long value stays on its line, as it was written
  return doc.toString({ lineWidth: 0 });
}

/**
 * A text with its entries set : a file's through withEntries (its own kept), the base
 * configuration's written from the entries.
 *
 * Args:
 *   text (string): the text.
 *   key (string): categories or constants.
 *   entries (Array<[string, any]>): [name, entry].
 *   file (string): the file ('' : the base configuration's text).
 *
 * Returns:
 *   string|null: the new text ; null when a file's text is not read.
 */
function textWith(text, key, entries, file) {
  if (!isFileText(file)) return textOf(entries, key);
  // the last entry gone : the file's text empty (a save removes it, as a file left with none)
  if (!entries.length) return '';
  return withEntries(text, key, entries);
}

/**
 * A section's whole text split by file : each entry to the file homes gives it, else to the
 * fallback file. Files homes names that get no entry are kept, empty. A file's text it had
 * (buffers) keeps what it has besides : its entries unchanged, its comments (withEntries).
 *
 * Args:
 *   text (string): the section's whole text.
 *   key (string): categories or constants.
 *   homes (object): { name: file }.
 *   fallback (string): the file an entry without a home goes to.
 *   files (string[]): files to keep even when empty (the repository's own, new ones).
 *   buffers (object): { file: text } : the files' texts now ; none : each written anew.
 *
 * Returns:
 *   object|null: { file: text } ; null when the text is not read (it stays as it is).
 */
export function splitByFile(text, key, homes, fallback, files = [], buffers = {}) {
  const read = parsed(text);
  if (read.error) return null;
  const byFile = new Map(files.map((f) => [f, []]));
  for (const [name, entry] of entriesOf(read.value, key)) {
    const file = homes?.[name] || fallback;
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file).push([name, entry]);
  }
  return Object.fromEntries(
    [...byFile].map(([file, entries]) => {
      const had = buffers[file];
      const kept = isFileText(file) && had !== undefined ? textWith(had, key, entries, file) : null;
      return [file, kept ?? textOf(entries, key, file)];
    }),
  );
}

/**
 * The files' texts joined into the section's whole text, in the files' order.
 *
 * Args:
 *   buffers (object): { file: text }.
 *   key (string): categories or constants.
 *
 * Returns:
 *   object: { text } ; { error, file } when a file's text is not read (the section's text stays
 *     that file's, so the warnings name its error).
 */
export function joinFiles(buffers, key) {
  const all = [];
  for (const file of Object.keys(buffers).sort()) {
    const read = valueIn(buffers[file], key, file);
    if (read.error) return { error: read.error, file };
    all.push(...entriesOf(read.value, key));
  }
  return { text: isList(key) ? YAML.stringify(all.map(([, e]) => e)) : YAML.stringify(Object.fromEntries(all)) };
}

/**
 * The file each entry is in, as the files have them : what the save sends.
 *
 * Args:
 *   buffers (object): { file: text }.
 *   key (string): categories or constants.
 *
 * Returns:
 *   object: { name: file } ; a file not read gives none.
 */
export function homesOf(buffers, key) {
  const out = {};
  for (const file of Object.keys(buffers).sort()) {
    const read = valueIn(buffers[file], key, file);
    if (read.error) continue;
    for (const [name] of entriesOf(read.value, key)) if (name && !out[name]) out[name] = file;
  }
  return out;
}

/**
 * The names of a file's entries, for its rows in the explorer.
 *
 * Args:
 *   text (string): the file's text.
 *   key (string): categories or constants.
 *   file (string): the file ('' : the base configuration's text, the value alone).
 *
 * Returns:
 *   string[]|null: the names ; null when the text is not read.
 */
export function namesIn(text, key, file = '') {
  const read = valueIn(text, key, file);
  if (read.error) return null;
  return entriesOf(read.value, key).map(([name]) => name);
}

/**
 * A file's text with an entry added at its end : a new one (a name of its own), or one moved in.
 *
 * Args:
 *   text (string): the file's text.
 *   key (string): categories or constants.
 *   taken (string[]): every name the section has.
 *   moved ([string, any]|undefined): the entry moved in ; none : a new one.
 *   file (string): the file ('' : the base configuration's text, the value alone).
 *
 * Returns:
 *   string|null: the new text ; null when the text is not read.
 */
export function withEntry(text, key, taken, moved = undefined, file = '') {
  const read = valueIn(text, key, file);
  if (read.error) return null;
  const entries = entriesOf(read.value, key);
  if (moved) entries.push(moved);
  else {
    const base = isList(key) ? 'New category' : 'new_constant';
    const sep = isList(key) ? ' ' : '_';
    let name = base;
    for (let i = 2; taken.includes(name); i++) name = `${base}${sep}${i}`;
    entries.push([name, isList(key) ? { name, icon: 'folder' } : '']);
  }
  return textWith(text, key, entries, file);
}

/**
 * A file's text without an entry.
 *
 * Args:
 *   text (string): the file's text.
 *   key (string): categories or constants.
 *   name (string): the entry's name.
 *   file (string): the file ('' : the base configuration's text, the value alone).
 *
 * Returns:
 *   object|null: { text, entry ([name, entry] taken out, or undefined) } ; null when not read.
 */
export function withoutEntry(text, key, name, file = '') {
  const read = valueIn(text, key, file);
  if (read.error) return null;
  const entries = entriesOf(read.value, key);
  const at = entries.findIndex(([n]) => n === name);
  const entry = at >= 0 ? entries.splice(at, 1)[0] : undefined;
  const next = textWith(text, key, entries, file);
  return next === null ? null : { text: next, entry };
}

/**
 * The entries a section's files had that none of them has now : what its save would remove (an
 * entry moved to another file is not one of them).
 *
 * Args:
 *   before (object): { file: text } : the files as read.
 *   now (object): { file: text } : the files now.
 *   key (string): categories or constants.
 *
 * Returns:
 *   string[]: the names gone, in their order ; a file not read gives none, before or now.
 */
export function namesGone(before, now, key) {
  const namesOf = (files) => Object.entries(files || {}).flatMap(([file, text]) => namesIn(text, key, file) || []);
  const kept = new Set(namesOf(now));
  return namesOf(before).filter((name) => !kept.has(name));
}

/**
 * What is wrong with a file's text as a whole, before it is saved : not valid YAML, a top key other
 * than its own, or its own missing. An empty text is none (its save removes the file).
 *
 * Args:
 *   text (string): the file's text.
 *   fileKey (string|string[]): the one top key it may give (controller_categories,
 *     runner_execution_environments ...) ; a list : its own first, then the ones it had before
 *     (runner_execution_environments), one of them given.
 *
 * Returns:
 *   object|null: { error } (the parser's first line), { unknown } (the key), { missing } (its key) ;
 *     null when it is right.
 */
export function fileTextProblem(text, fileKey) {
  const doc = YAML.parseDocument(String(text ?? ''));
  if (doc.errors.length) return { error: doc.errors[0].message.split('\n')[0] };
  const value = doc.toJS();
  if (value === null || value === undefined) return null;
  const keys = [].concat(fileKey);
  if (typeof value !== 'object' || Array.isArray(value)) return { missing: keys[0] };
  const unknown = Object.keys(value).find((k) => !keys.includes(k));
  if (unknown !== undefined) return { unknown };
  // two of its keys (runner_execution_environments: and runner_execution_environments:) : the old one is too many
  const given = keys.filter((k) => k in value);
  if (given.length > 1) return { unknown: given[1] };
  return given.length ? null : { missing: keys[0] };
}
